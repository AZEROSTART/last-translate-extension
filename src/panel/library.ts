/**
 * The personal vocabulary library: the same store as review, but browsable.
 * Its toolbar is built once and the list is replaced under it, so typing in the
 * search box never loses focus — not even when storage syncs underneath.
 */

import { formatDueLabel, isDue } from "../shared/srs";
import { computeLearningStats } from "../shared/learning-stats";
import {
  primaryMeaning,
  safeHttpUrl,
  urlHostname,
} from "../shared/learning-storage";
import type {
  ImportLearningResponse,
  LearningState,
  LearningWord,
} from "../shared/types";

const IMPORT_ERRORS: Record<string, string> = {
  "too-large": "文件太大（最多 1 MB）",
  empty: "文件是空的",
  invalid: "不是有效的词库 JSON 或 CSV",
  "no-words": "文件里没有可导入的词",
};

export type LibraryFilter = "all" | "learning" | "mastered" | "due";
export type LibrarySort = "newest" | "alphabetical" | "due" | "reviews";

export interface LibraryQuery {
  filter: LibraryFilter;
  query: string;
  sort?: LibrarySort;
  /** Term language code, or "all". */
  lang?: string;
  /** Source page hostname, or "all". */
  source?: string;
  /** Clock used by the "due" filter; defaults to Date.now(). */
  now?: number;
}

/**
 * Plain-text copy of the given words: one per line, term and primary meaning
 * separated by a tab so Anki and spreadsheets split out the two columns.
 */
export function libraryCopyText(
  words: readonly LearningWord[],
  preferredLang = "",
): string {
  return words
    .map((word) => `${word.surface}\t${primaryMeaning(word, preferredLang)}`.trimEnd())
    .join("\n");
}

/** Filtered, sorted with a stable id tie-break. Default order is newest first. */
export function filterLibraryWords(
  words: readonly LearningWord[],
  { filter, query, sort = "newest", lang = "all", source = "all", now = Date.now() }: LibraryQuery,
): LearningWord[] {
  const needle = query.trim().toLocaleLowerCase();
  const sourceHost = source.trim().toLocaleLowerCase();
  const filtered = words
    .filter((word) => {
      if (filter === "all") return true;
      if (filter === "due") return isDue(word, now);
      return word.status === filter;
    })
    .filter((word) => lang === "all" || word.termLang === lang)
    .filter(
      (word) =>
        sourceHost === "all" ||
        (sourceHost.length > 0 &&
          word.contexts.some((context) => urlHostname(context.pageUrl) === sourceHost)),
    )
    .filter(
      (word) =>
        !needle ||
        word.surface.toLocaleLowerCase().includes(needle) ||
        word.glosses.some((gloss) => gloss.meaning.toLocaleLowerCase().includes(needle)) ||
        word.contexts.some(
          (context) =>
            context.sentence.toLocaleLowerCase().includes(needle) ||
            (context.pageTitle ?? "").toLocaleLowerCase().includes(needle) ||
            context.pageUrl.toLocaleLowerCase().includes(needle),
        ),
    );
  const byId = (a: LearningWord, b: LearningWord): number => a.id.localeCompare(b.id);
  switch (sort) {
    case "alphabetical":
      return filtered.sort(
        (a, b) =>
          a.surface.localeCompare(b.surface, undefined, { sensitivity: "base" }) || byId(a, b),
      );
    case "due":
      return filtered.sort((a, b) => {
        const left = a.dueAt ?? Number.POSITIVE_INFINITY;
        const right = b.dueAt ?? Number.POSITIVE_INFINITY;
        return left - right || b.createdAt - a.createdAt || byId(a, b);
      });
    case "reviews":
      return filtered.sort((a, b) => b.reviewsCount - a.reviewsCount || byId(a, b));
    case "newest":
    default:
      return filtered.sort((a, b) => b.createdAt - a.createdAt || byId(a, b));
  }
}

export interface LibraryViewOptions {
  now(): number;
  preferredLang(): string;
  updateWord(id: string, meaning: string, glossLang?: string): Promise<LearningState | null>;
  resetWord(id: string): Promise<LearningState | null>;
  deleteWord(id: string): Promise<LearningState | null>;
  restoreWord(word: LearningWord): Promise<LearningState | null>;
  /** Export the given words (the current view) or the whole store when omitted. */
  download(format: "csv" | "json", words?: readonly LearningWord[]): void;
  importJson(raw: string): Promise<ImportLearningResponse>;
  dailyGoal(): number;
}

export interface LibraryController {
  element: HTMLElement;
  sync(state: LearningState): void;
  resetTransient(): void;
}

const FILTERS: Array<[LibraryFilter, string]> = [
  ["all", "全部"],
  ["learning", "学习中"],
  ["mastered", "已毕业"],
  ["due", "已到期"],
];

const EXTRA_GLOSS_LANGS = ["zh-CN", "en", "ja", "es", "fr"];
const LANG_NAMES: Record<string, string> = {
  zh: "中文",
  "zh-CN": "中文",
  "zh-TW": "繁体中文",
  en: "英语",
  ja: "日语",
  es: "西语",
  fr: "法语",
  de: "德语",
  ko: "韩语",
};

function langName(lang: string): string {
  return LANG_NAMES[lang] ?? LANG_NAMES[lang.split(/[-_]/)[0]] ?? lang;
}

/** The gloss shown in the row: preferred language, own language, then first. */
function primaryGlossLang(word: LearningWord, preferred: string): string {
  const wanted = preferred.trim();
  if (wanted && word.glosses.some((gloss) => gloss.lang === wanted)) return wanted;
  if (word.glosses.some((gloss) => gloss.lang === word.glossLang)) return word.glossLang;
  return word.glosses[0]?.lang ?? word.glossLang;
}

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function statusLabel(word: LearningWord, now: number): string {
  if (word.status === "mastered") return "已毕业";
  if (word.dueAt === null || word.dueAt <= now) return "已到期";
  return formatDueLabel(word.dueAt, now);
}

export function createLibraryView(options: LibraryViewOptions): LibraryController {
  const element = node("div", "ilmt-library");
  const toolbar = node("div", "ilmt-library-toolbar");
  const filters = node("div", "ilmt-library-filters");
  const search = node("input", "ilmt-library-search");
  const sort = node("select", "ilmt-library-sort");
  sort.setAttribute("aria-label", "排序词库");
  for (const [value, label] of [
    ["newest", "最新收录"],
    ["alphabetical", "字母顺序"],
    ["due", "最快到期"],
    ["reviews", "复习最多"],
  ] as Array<[LibrarySort, string]>) {
    const option = node("option", "", label);
    option.value = value;
    sort.appendChild(option);
  }
  sort.value = "newest";
  const langSelect = node("select", "ilmt-library-lang");
  langSelect.setAttribute("aria-label", "按语言筛选");
  const allOption = node("option", "", "全部语言");
  allOption.value = "all";
  langSelect.appendChild(allOption);
  langSelect.value = "all";
  const sourceSelect = node("select", "ilmt-library-source-filter");
  sourceSelect.setAttribute("aria-label", "按来源站点筛选");
  const allSources = node("option", "", "全部来源");
  allSources.value = "all";
  sourceSelect.appendChild(allSources);
  sourceSelect.value = "all";
  const exports = node("div", "ilmt-library-exports");
  const importInput = node("input", "ilmt-library-import-input");
  importInput.type = "file";
  importInput.accept = ".json,.csv,application/json,text/csv";
  importInput.hidden = true;
  const importStatus = node("p", "ilmt-library-import-status");
  importStatus.setAttribute("role", "status");
  importStatus.hidden = true;
  const copyStatus = node("p", "ilmt-library-copy-status");
  copyStatus.setAttribute("role", "status");
  copyStatus.hidden = true;
  const selectionBar = node("div", "ilmt-library-selection");
  selectionBar.setAttribute("role", "region");
  selectionBar.setAttribute("aria-label", "批量操作");
  selectionBar.hidden = true;
  const selectionCount = node("span", "ilmt-library-selection-count");
  const selectVisible = node("button", "ilmt-library-select-visible", "全选当前");
  selectVisible.type = "button";
  const resetSelected = node("button", "ilmt-library-reset-selected", "重新复习所选");
  resetSelected.type = "button";
  resetSelected.disabled = true;
  resetSelected.title = "先勾选已毕业的词";
  const copySelected = node("button", "ilmt-library-copy-selected", "复制所选");
  copySelected.type = "button";
  const exportSelected = (["csv", "json"] as const).map((format) => {
    const button = node(
      "button",
      "ilmt-library-export-selected",
      `导出所选 ${format.toUpperCase()}`,
    );
    button.type = "button";
    button.dataset.format = format;
    button.disabled = true;
    button.title = "只导出当前勾选的词";
    button.addEventListener("click", () => {
      const words = selectedWords();
      if (words.length === 0 || mutatingId) return;
      options.download(format, words);
    });
    return button;
  });
  const bulkDelete = node("button", "ilmt-library-bulk-delete", "删除所选");
  bulkDelete.type = "button";
  const bulkClear = node("button", "ilmt-library-bulk-clear", "取消选择");
  bulkClear.type = "button";
  const bulkErrorEl = node("span", "ilmt-library-bulk-error");
  bulkErrorEl.setAttribute("role", "alert");
  selectionBar.append(
    selectionCount,
    selectVisible,
    resetSelected,
    copySelected,
    ...exportSelected,
    bulkDelete,
    bulkClear,
    bulkErrorEl,
  );
  const selectionStatus = node("p", "ilmt-library-selection-status");
  selectionStatus.setAttribute("role", "status");
  selectionStatus.hidden = true;
  selectVisible.addEventListener("click", () => selectAllVisible());
  resetSelected.addEventListener("click", () => void resetSelectedWords());
  copySelected.addEventListener("click", () => void copySelectedWords());
  bulkDelete.addEventListener("click", () => void removeSelected());
  bulkClear.addEventListener("click", () => clearSelection());
  const stats = node("div", "ilmt-library-stats");
  const goalBox = node("div", "ilmt-library-goal");
  goalBox.hidden = true;
  const undoBar = node("div", "ilmt-library-undo");
  undoBar.setAttribute("role", "status");
  undoBar.hidden = true;
  const list = node("div", "ilmt-library-list");

  let all: LearningState | null = null;
  let filter: LibraryFilter = "all";
  let query = "";
  let sortOrder: LibrarySort = "newest";
  let langFilter = "all";
  let langOptionsKey: string | null = null;
  let sourceFilter = "all";
  let sourceOptionsKey: string | null = null;
  let editingId: string | null = null;
  let confirmingId: string | null = null;
  let errorId: string | null = null;
  let errorText = "";
  let mutatingId: string | null = null;
  let deletedWords: LearningWord[] = [];
  let undoError = "";
  const selectedIds = new Set<string>();
  let bulkError = "";

  function selectFilter(value: LibraryFilter): void {
    filter = value;
    renderToolbarState();
    renderList();
  }

  const filterButtons: HTMLButtonElement[] = [];
  for (const [value, label] of FILTERS) {
    const button = node("button", "ilmt-library-filter", label);
    button.type = "button";
    button.dataset.filter = value;
    button.setAttribute("aria-pressed", String(value === filter));
    button.addEventListener("click", () => selectFilter(value));
    filterButtons.push(button);
    filters.appendChild(button);
  }

  search.type = "search";
  search.placeholder = "搜索单词、释义或例句";
  search.setAttribute("aria-label", "搜索词库");
  search.autocomplete = "off";
  search.addEventListener("input", () => {
    query = search.value;
    renderList();
  });
  sort.addEventListener("change", () => {
    sortOrder = sort.value as LibrarySort;
    renderList();
  });
  langSelect.addEventListener("change", () => {
    langFilter = langSelect.value;
    renderList();
  });
  sourceSelect.addEventListener("change", () => {
    sourceFilter = sourceSelect.value;
    renderList();
  });

  const exportButtons: HTMLButtonElement[] = [];
  for (const [format, label] of [
    ["csv", "导出 CSV"],
    ["json", "导出 JSON"],
  ] as const) {
    const button = node("button", "ilmt-library-export", label);
    button.type = "button";
    button.dataset.format = format;
    button.addEventListener("click", () => {
      const words = visibleWords();
      if (words.length === 0) return;
      options.download(format, words);
    });
    exportButtons.push(button);
    exports.appendChild(button);
  }
  const copyButton = node("button", "ilmt-library-copy", "复制词表");
  copyButton.type = "button";
  copyButton.addEventListener("click", () => void copyVisibleWords());
  exports.appendChild(copyButton);

  /** One line of status under the toolbar for the copy button only. */
  function showCopyStatus(text: string, ok: boolean): void {
    copyStatus.textContent = text;
    copyStatus.className = `ilmt-library-copy-status ${ok ? "success" : "error"}`;
    copyStatus.hidden = false;
  }

  async function copyVisibleWords(): Promise<void> {
    const words = visibleWords();
    if (words.length === 0) return;
    const text = libraryCopyText(words, options.preferredLang());
    try {
      const clipboard = navigator.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        showCopyStatus("复制失败 · 请改用导出", false);
        return;
      }
      await clipboard.writeText(text);
      showCopyStatus(`已复制 ${words.length} 个词（Tab 分隔）`, true);
    } catch {
      showCopyStatus("复制失败 · 请改用导出", false);
    }
  }

  /** What the toolbar currently shows: the export set, in view order. */
  function visibleWords(): LearningWord[] {
    if (!all) return [];
    return filterLibraryWords(all.words, {
      filter,
      query,
      sort: sortOrder,
      lang: langFilter,
      source: sourceFilter,
      now: options.now(),
    });
  }

  /** Say on the button itself when an export covers only the filtered view. */
  function renderExportState(count: number): void {
    const narrowed =
      filter !== "all" ||
      langFilter !== "all" ||
      sourceFilter !== "all" ||
      query.trim() !== "";
    for (const button of exportButtons) {
      const format = (button.dataset.format ?? "").toUpperCase();
      button.disabled = !all || count === 0;
      button.textContent = narrowed ? `导出 ${format}（${count}）` : `导出 ${format}`;
      button.title = narrowed ? `导出当前筛选的 ${count} 个词` : "导出全部词库";
    }
    copyButton.disabled = !all || count === 0;
    copyButton.textContent = narrowed ? `复制词表（${count}）` : "复制词表";
    copyButton.title = narrowed
      ? `复制当前筛选的 ${count} 个词（单词与释义，Tab 分隔）`
      : "复制全部词库（单词与释义，Tab 分隔）";
  }

  const importButton = node("button", "ilmt-library-import", "导入 JSON / CSV");
  importButton.type = "button";
  importButton.addEventListener("click", () => importInput.click());
  importInput.addEventListener("change", () => {
    const file = importInput.files?.[0];
    if (!file) return;
    void runImport(file);
  });
  exports.append(importButton, importInput);
  toolbar.append(filters, search, sort, langSelect, sourceSelect, exports);
  element.append(
    toolbar,
    selectionBar,
    selectionStatus,
    copyStatus,
    importStatus,
    stats,
    goalBox,
    undoBar,
    list,
  );

  function renderUndo(): void {
    undoBar.replaceChildren();
    if (deletedWords.length === 0) {
      undoBar.hidden = true;
      return;
    }
    undoBar.hidden = false;
    const busy = mutatingId !== null;
    const row = node("div", "ilmt-library-undo-row");
    const label =
      deletedWords.length === 1
        ? `已删除「${deletedWords[0].surface}」`
        : `已删除 ${deletedWords.length} 个词`;
    row.appendChild(node("span", "ilmt-library-undo-text", label));
    const undo = node("button", "ilmt-library-undo-delete", "撤销");
    undo.type = "button";
    undo.disabled = busy;
    undo.addEventListener("click", () => void undoDelete());
    row.appendChild(undo);
    undoBar.appendChild(row);
    if (undoError) {
      const error = node("p", "ilmt-library-undo-error", undoError);
      error.setAttribute("role", "alert");
      undoBar.appendChild(error);
    }
  }

  async function undoDelete(): Promise<void> {
    if (deletedWords.length === 0 || mutatingId) return;
    mutatingId = "__undo__";
    undoError = "";
    renderUndo();
    const pending: LearningWord[] = [];
    let failed = false;
    for (const word of deletedWords) {
      if (failed) {
        pending.push(word);
        continue;
      }
      const next = await options.restoreWord(word);
      if (!next) {
        failed = true;
        pending.push(word);
        continue;
      }
      all = next;
    }
    mutatingId = null;
    deletedWords = pending;
    if (failed) undoError = "撤销失败 · 再试一次";
    renderUndo();
    renderList();
  }

  /** Selected words in the library's current sort, including ones a filter hides. */
  function selectedWords(): LearningWord[] {
    if (!all) return [];
    return filterLibraryWords(all.words, {
      filter: "all",
      query: "",
      sort: sortOrder,
      now: options.now(),
    }).filter((word) => selectedIds.has(word.id));
  }

  function setSelectionStatus(text: string): void {
    selectionStatus.textContent = text;
    selectionStatus.hidden = text.length === 0;
  }

  /** Put the mastered words among the selection back into the review queue. */
  async function resetSelectedWords(): Promise<void> {
    if (mutatingId || !all) return;
    const words = selectedWords().filter((word) => word.status === "mastered");
    if (words.length === 0) return;
    mutatingId = "__reset__";
    clearError();
    bulkError = "";
    setSelectionStatus("");
    renderList();
    let done = 0;
    let failed = false;
    for (const word of words) {
      const next = await options.resetWord(word.id);
      if (!next) {
        failed = true;
        break;
      }
      all = next;
      selectedIds.delete(word.id);
      done += 1;
    }
    mutatingId = null;
    if (failed) bulkError = "有词没重置 · 再试一次";
    if (done > 0) setSelectionStatus(`已把 ${done} 个已毕业词重新加入复习`);
    renderList();
  }

  async function copySelectedWords(): Promise<void> {
    const words = selectedWords();
    if (words.length === 0 || mutatingId) return;
    const text = libraryCopyText(words, options.preferredLang());
    try {
      const clipboard = navigator.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        showCopyStatus("复制失败 · 请改用导出", false);
        return;
      }
      await clipboard.writeText(text);
      showCopyStatus(`已复制 ${words.length} 个所选词（Tab 分隔）`, true);
    } catch {
      showCopyStatus("复制失败 · 请改用导出", false);
    }
  }

  /** The bar appears with the first checkbox and follows the visible set. */
  function updateSelectionBar(): void {
    const count = selectedIds.size;
    selectionBar.hidden = count === 0;
    selectionCount.textContent = `已选 ${count} 个`;
    const visible = visibleWords();
    const allVisible = visible.length > 0 && visible.every((word) => selectedIds.has(word.id));
    const busy = mutatingId !== null;
    selectVisible.disabled = visible.length === 0 || busy;
    selectVisible.textContent = allVisible
      ? `已全选当前 ${visible.length} 个`
      : `全选当前 ${visible.length} 个`;
    const masteredCount = selectedWords().filter((word) => word.status === "mastered").length;
    resetSelected.disabled = masteredCount === 0 || busy;
    resetSelected.textContent =
      masteredCount > 1 ? `重新复习所选（${masteredCount}）` : "重新复习所选";
    resetSelected.title =
      masteredCount > 0
        ? `把所选里 ${masteredCount} 个已毕业词放回复习`
        : "先勾选已毕业的词";
    copySelected.disabled = count === 0 || busy;
    copySelected.textContent = count > 1 ? `复制所选（${count}）` : "复制所选";
    for (const button of exportSelected) {
      const format = (button.dataset.format ?? "").toUpperCase();
      button.disabled = count === 0 || busy;
      button.textContent = count > 1 ? `导出所选 ${format}（${count}）` : `导出所选 ${format}`;
      button.title = count > 0 ? `只导出当前勾选的 ${count} 个词` : "只导出当前勾选的词";
    }
    bulkDelete.disabled = count === 0 || busy;
    bulkDelete.textContent = count > 1 ? `删除所选（${count}）` : "删除所选";
    bulkClear.disabled = count === 0 || busy;
    bulkErrorEl.textContent = bulkError;
  }

  function selectAllVisible(): void {
    if (mutatingId) return;
    for (const word of visibleWords()) selectedIds.add(word.id);
    bulkError = "";
    setSelectionStatus("");
    renderList();
  }

  function clearSelection(): void {
    if (mutatingId) return;
    selectedIds.clear();
    bulkError = "";
    setSelectionStatus("");
    renderList();
  }

  /** Delete every selected word one by one; the undo bar restores the batch. */
  async function removeSelected(): Promise<void> {
    if (mutatingId || !all || selectedIds.size === 0) return;
    const words = all.words.filter((word) => selectedIds.has(word.id));
    if (words.length === 0) {
      selectedIds.clear();
      renderList();
      return;
    }
    mutatingId = "__bulk__";
    clearError();
    bulkError = "";
    setSelectionStatus("");
    renderList();
    const removed: LearningWord[] = [];
    let failed = false;
    for (const word of words) {
      const next = await options.deleteWord(word.id);
      if (!next) {
        failed = true;
        break;
      }
      all = next;
      removed.push(word);
      selectedIds.delete(word.id);
    }
    mutatingId = null;
    if (failed) bulkError = "有词没删掉 · 再试一次";
    if (removed.length > 0) {
      deletedWords = removed;
      undoError = "";
      confirmingId = null;
      if (editingId && removed.some((word) => word.id === editingId)) editingId = null;
    }
    renderUndo();
    renderList();
  }

  function renderGoal(summary: ReturnType<typeof computeLearningStats>): void {
    goalBox.replaceChildren();
    const goal = Math.max(0, Math.trunc(options.dailyGoal()));
    if (goal <= 0) {
      goalBox.hidden = true;
      return;
    }
    goalBox.hidden = false;
    const done = summary.reviewedToday;
    goalBox.dataset.done = String(done >= goal);
    const line = node(
      "p",
      "ilmt-library-goal-text",
      done >= goal ? `今日目标 ${done}/${goal} · 已达成` : `今日目标 ${done}/${goal}`,
    );
    const meter = document.createElement("progress");
    meter.className = "ilmt-library-goal-meter";
    meter.setAttribute("aria-label", "每日复习目标");
    meter.max = goal;
    meter.value = Math.min(done, goal);
    goalBox.append(line, meter);
  }

  function renderStats(): void {
    stats.replaceChildren();
    if (!all) return;
    const summary = computeLearningStats(all, options.now());
    const metrics: Array<[string, string, string]> = [
      ["total", "收录", String(summary.total)],
      ["mastered", "已毕业", String(summary.mastered)],
      ["due", "已到期", String(summary.due)],
      ["today", "今日复习", String(summary.reviewedToday)],
      ["streak", "连续天数", `${summary.streakDays} 天`],
      ["accuracy", "正确率", summary.accuracy === null ? "—" : `${summary.accuracy}%`],
    ];
    for (const [key, label, value] of metrics) {
      if (key === "due") {
        const card = node("button", "ilmt-library-stat is-action");
        card.type = "button";
        card.dataset.stat = key;
        card.title = "只看已到期的词";
        card.setAttribute("aria-label", `已到期 ${value} 个，只看已到期`);
        if (filter === "due") {
          card.classList.add("is-active");
          card.setAttribute("aria-pressed", "true");
        } else {
          card.setAttribute("aria-pressed", "false");
        }
        card.addEventListener("click", () => selectFilter("due"));
        card.append(
          node("span", "ilmt-library-stat-value", value),
          node("span", "ilmt-library-stat-label", label),
        );
        stats.appendChild(card);
        continue;
      }
      const card = node("div", "ilmt-library-stat");
      card.dataset.stat = key;
      card.append(
        node("span", "ilmt-library-stat-value", value),
        node("span", "ilmt-library-stat-label", label),
      );
      stats.appendChild(card);
    }
    renderGoal(summary);
  }

  function showImportStatus(text: string, ok: boolean): void {
    importStatus.textContent = text;
    importStatus.className = `ilmt-library-import-status ${ok ? "success" : "error"}`;
    importStatus.hidden = false;
  }

  async function runImport(file: File): Promise<void> {
    if (mutatingId) return;
    mutatingId = "__import__";
    showImportStatus("导入中…", true);
    let response: ImportLearningResponse;
    try {
      const raw = await file.text();
      response = await options.importJson(raw);
    } catch {
      response = { ok: false, error: "invalid" };
    } finally {
      importInput.value = "";
      mutatingId = null;
    }
    if (!response || response.ok !== true) {
      showImportStatus(IMPORT_ERRORS[response?.error ?? ""] ?? "导入失败 · 再试一次", false);
      return;
    }
    const parts = [`新增 ${response.added} 个`];
    if (response.updated > 0) parts.push(`更新 ${response.updated} 个`);
    if (response.skipped > 0) parts.push(`跳过 ${response.skipped} 个`);
    showImportStatus(`已导入：${parts.join("，")}`, response.added + response.updated > 0);
    if (response.added + response.updated > 0) {
      all = response.state;
      renderList();
    }
  }

  function renderToolbarState(): void {
    for (const button of filterButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
    }
  }

  function setError(id: string, message: string): void {
    errorId = id;
    errorText = message;
  }

  function clearError(): void {
    errorId = null;
    errorText = "";
  }

  function beginEdit(word: LearningWord): void {
    editingId = word.id;
    confirmingId = null;
    clearError();
    renderList();
    const input = list.querySelector<HTMLInputElement>(".ilmt-library-edit-input");
    input?.focus();
    input?.select();
  }

  function cancelEdit(): void {
    editingId = null;
    clearError();
    renderList();
  }

  async function saveEdit(word: LearningWord, input: HTMLInputElement, lang: string): Promise<void> {
    const meaning = input.value.trim();
    if (!meaning || mutatingId) return;
    mutatingId = word.id;
    clearError();
    const next = await options.updateWord(word.id, meaning, lang || undefined);
    mutatingId = null;
    if (!next) {
      setError(word.id, "没保存上 · 再试一次");
      renderList();
      return;
    }
    all = next;
    editingId = null;
    renderList();
  }

  async function reset(word: LearningWord): Promise<void> {
    if (mutatingId) return;
    mutatingId = word.id;
    clearError();
    const next = await options.resetWord(word.id);
    mutatingId = null;
    if (!next) {
      setError(word.id, "没重置成功 · 再试一次");
      renderList();
      return;
    }
    all = next;
    renderList();
  }

  async function remove(word: LearningWord): Promise<void> {
    if (mutatingId) return;
    mutatingId = word.id;
    clearError();
    const next = await options.deleteWord(word.id);
    mutatingId = null;
    if (!next) {
      setError(word.id, "没删掉 · 再试一次");
      renderList();
      return;
    }
    all = next;
    confirmingId = null;
    editingId = null;
    deletedWords = [word];
    selectedIds.delete(word.id);
    undoError = "";
    setSelectionStatus("");
    renderUndo();
    renderList();
  }

  function glossLangs(word: LearningWord): string[] {
    const existing = word.glosses.map((gloss) => gloss.lang);
    const extra = EXTRA_GLOSS_LANGS.filter((lang) => !existing.includes(lang));
    return [...existing, ...extra];
  }

  function renderEditForm(word: LearningWord): HTMLElement {
    const form = node("form", "ilmt-library-edit-form");
    const initialLang = primaryGlossLang(word, options.preferredLang());
    const langSelect = node("select", "ilmt-library-edit-lang");
    langSelect.setAttribute("aria-label", "编辑释义语言");
    for (const lang of glossLangs(word)) {
      const option = node("option", "", langName(lang));
      option.value = lang;
      option.selected = lang === initialLang;
      langSelect.appendChild(option);
    }
    langSelect.value = initialLang;
    const meaningFor = (lang: string): string =>
      word.glosses.find((gloss) => gloss.lang === lang)?.meaning ?? "";

    const input = node("input", "ilmt-library-edit-input");
    input.type = "text";
    input.setAttribute("aria-label", "修改释义");
    input.value = meaningFor(initialLang);
    const save = node("button", "ilmt-library-save", "保存");
    save.type = "submit";
    save.disabled = !input.value.trim();
    input.addEventListener("input", () => {
      save.disabled = !input.value.trim();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancelEdit();
    });
    langSelect.addEventListener("change", () => {
      input.value = meaningFor(langSelect.value);
      save.disabled = !input.value.trim();
      input.focus();
    });
    const cancel = node("button", "ilmt-library-cancel", "取消");
    cancel.type = "button";
    cancel.addEventListener("click", cancelEdit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (save.disabled) return;
      void saveEdit(word, input, langSelect.value);
    });
    form.append(langSelect, input, save, cancel);
    return form;
  }

  function renderSource(word: LearningWord): HTMLElement | null {
    const context = word.contexts.at(-1);
    if (!context) return null;
    const safeUrl = safeHttpUrl(context.pageUrl ?? "");
    const label = context.pageTitle?.trim() || (safeUrl ? urlHostname(safeUrl) : "");
    const source = node("div", "ilmt-library-source");
    if (safeUrl) {
      const link = node("a", "ilmt-library-source-link", `来自：${label}`);
      link.href = safeUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = label;
      source.appendChild(link);
    } else if (label) {
      const span = node("span", "ilmt-library-source-label", `来自：${label}`);
      span.title = label;
      source.appendChild(span);
    }
    return source.childElementCount > 0 ? source : null;
  }

  function renderActions(word: LearningWord): HTMLElement {
    const actions = node("div", "ilmt-library-item-actions");
    const busy = mutatingId === word.id;

    if (confirmingId === word.id) {
      const confirm = node("button", "ilmt-library-confirm-delete", "确认删除");
      confirm.type = "button";
      confirm.disabled = busy;
      confirm.addEventListener("click", () => void remove(word));
      const cancel = node("button", "ilmt-library-cancel-delete", "取消");
      cancel.type = "button";
      cancel.disabled = busy;
      cancel.addEventListener("click", () => {
        confirmingId = null;
        clearError();
        renderList();
      });
      actions.append(confirm, cancel);
      return actions;
    }

    const edit = node("button", "ilmt-library-edit", "编辑");
    edit.type = "button";
    edit.disabled = busy;
    edit.addEventListener("click", () => beginEdit(word));
    actions.appendChild(edit);

    if (word.status === "mastered") {
      const resetButton = node("button", "ilmt-library-reset", "重新复习");
      resetButton.type = "button";
      resetButton.disabled = busy;
      resetButton.addEventListener("click", () => void reset(word));
      actions.appendChild(resetButton);
    }

    const removeButton = node("button", "ilmt-library-delete", "删除");
    removeButton.type = "button";
    removeButton.disabled = busy;
    removeButton.addEventListener("click", () => {
      // Only one row may be armed, and confirming never coexists with an edit.
      confirmingId = word.id;
      editingId = null;
      clearError();
      renderList();
    });
    actions.appendChild(removeButton);
    return actions;
  }

  function renderItem(word: LearningWord): HTMLElement {
    const item = node("div", "ilmt-library-item");
    item.dataset.wordId = word.id;
    if (selectedIds.has(word.id)) item.classList.add("is-selected");

    const head = node("div", "ilmt-library-head");
    const selectLabel = node("label", "ilmt-library-select");
    const select = node("input", "ilmt-library-select-input");
    select.type = "checkbox";
    select.checked = selectedIds.has(word.id);
    select.setAttribute("aria-label", `选择 ${word.surface}`);
    select.disabled = mutatingId !== null;
    select.addEventListener("change", () => {
      if (select.checked) selectedIds.add(word.id);
      else selectedIds.delete(word.id);
      item.classList.toggle("is-selected", select.checked);
      setSelectionStatus("");
      updateSelectionBar();
    });
    selectLabel.appendChild(select);
    head.appendChild(selectLabel);
    head.appendChild(node("span", "ilmt-library-word", word.surface));
    if (word.pos) head.appendChild(node("span", "ilmt-library-pos", word.pos));
    head.appendChild(node("span", "ilmt-library-status", statusLabel(word, options.now())));
    item.appendChild(head);

    if (editingId === word.id) {
      item.appendChild(renderEditForm(word));
    } else {
      const preferred = options.preferredLang();
      const meaning = primaryMeaning(word, preferred);
      const line = node("p", "ilmt-library-meaning", meaning || "释义还没生成");
      if (!meaning) line.classList.add("is-placeholder");
      item.appendChild(line);
      const shownLang = primaryGlossLang(word, preferred);
      const others = word.glosses.filter((gloss) => gloss.lang !== shownLang && gloss.meaning.trim());
      if (others.length > 0) {
        item.appendChild(
          node(
            "p",
            "ilmt-library-other-glosses",
            others.map((gloss) => `${langName(gloss.lang)}：${gloss.meaning}`).join(" · "),
          ),
        );
      }
    }

    const source = renderSource(word);
    if (source) item.appendChild(source);

    item.appendChild(renderActions(word));

    if (errorId === word.id && errorText) {
      const error = node("p", "ilmt-library-error", errorText);
      error.setAttribute("role", "alert");
      item.appendChild(error);
    }
    return item;
  }

  function renderLangOptions(): void {
    if (!all) return;
    const langs = [...new Set(all.words.map((word) => word.termLang))].sort((a, b) =>
      a.localeCompare(b),
    );
    const key = langs.join("\u0000");
    if (key !== langOptionsKey) {
      langOptionsKey = key;
      langSelect.replaceChildren();
      const allOption = node("option", "", "全部语言");
      allOption.value = "all";
      langSelect.appendChild(allOption);
      for (const lang of langs) {
        const option = node("option", "", langName(lang));
        option.value = lang;
        langSelect.appendChild(option);
      }
    }
    if (langFilter !== "all" && !langs.includes(langFilter)) langFilter = "all";
    langSelect.value = langFilter;
  }

  /** Hosts that saved words came from, so one site's words can be isolated. */
  function renderSourceOptions(): void {
    if (!all) return;
    const hosts = [
      ...new Set(
        all.words.flatMap((word) =>
          word.contexts.map((context) => urlHostname(context.pageUrl)),
        ),
      ),
    ]
      .filter((host) => host.length > 0)
      .sort((a, b) => a.localeCompare(b));
    const key = hosts.join("\u0000");
    if (key !== sourceOptionsKey) {
      sourceOptionsKey = key;
      sourceSelect.replaceChildren();
      const allOption = node("option", "", "全部来源");
      allOption.value = "all";
      sourceSelect.appendChild(allOption);
      for (const host of hosts) {
        const option = node("option", "", host);
        option.value = host;
        sourceSelect.appendChild(option);
      }
    }
    if (sourceFilter !== "all" && !hosts.includes(sourceFilter)) sourceFilter = "all";
    sourceSelect.value = sourceFilter;
  }

  function renderList(): void {
    renderStats();
    renderLangOptions();
    renderSourceOptions();
    list.replaceChildren();
    if (!all) {
      selectedIds.clear();
      renderExportState(0);
      updateSelectionBar();
      return;
    }
    for (const id of [...selectedIds]) {
      if (!all.words.some((word) => word.id === id)) selectedIds.delete(id);
    }
    const words = visibleWords();
    renderExportState(words.length);
    updateSelectionBar();
    if (words.length === 0) {
      list.appendChild(node("p", "ilmt-library-empty", "没有匹配的词"));
      return;
    }
    for (const word of words) list.appendChild(renderItem(word));
  }

  return {
    element,
    sync(state: LearningState): void {
      all = state;
      for (const id of [...selectedIds]) {
        if (!state.words.some((word) => word.id === id)) selectedIds.delete(id);
      }
      if (editingId && !state.words.some((word) => word.id === editingId)) editingId = null;
      if (confirmingId && !state.words.some((word) => word.id === confirmingId)) {
        confirmingId = null;
      }
      if (errorId && !state.words.some((word) => word.id === errorId)) {
        errorId = null;
        errorText = "";
      }
      renderToolbarState();
      renderList();
    },
    resetTransient(): void {
      editingId = null;
      confirmingId = null;
      mutatingId = null;
      deletedWords = [];
      selectedIds.clear();
      bulkError = "";
      undoError = "";
      setSelectionStatus("");
      clearError();
      renderUndo();
      renderList();
    },
  };
}
