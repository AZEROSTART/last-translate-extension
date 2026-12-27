import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLibraryView,
  filterLibraryWords,
  libraryCopyText,
} from "../../src/panel/library";
import { mountReview, type ReviewOptions } from "../../src/panel/review";
import {
  deleteWord as deleteWordFromState,
  localDay,
  resetWord as resetWordInState,
  restoreWord as restoreWordInState,
  updateWordMeaning,
} from "../../src/shared/learning-storage";
import type {
  LearningState,
  LearningWord,
  RestoreWordMessage,
  RestoreWordResponse,
  UpdateWordMessage,
  UpdateWordResponse,
} from "../../src/shared/types";

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function word(index: number, over: Partial<LearningWord> = {}): LearningWord {
  return {
    id: `en:word${index}`,
    termLang: "en",
    surface: `word${index}`,
    glosses: [{ lang: "zh", meaning: `词${index}`, source: "translation", at: NOW }],
    glossLang: "zh",
    contexts: [],
    status: "learning",
    box: 0,
    dueAt: NOW + HOUR,
    createdAt: NOW - index * 1000,
    updatedAt: NOW,
    lastSeenAt: NOW,
    reviews: [],
    reviewsCount: 0,
    correctCount: 0,
    checksSinceSpot: 0,
    ...over,
  };
}

function state(words: LearningWord[], day = ""): LearningState {
  return {
    version: 1,
    words,
    stats: { day, todayReviewed: 0 },
    updatedAt: NOW,
  };
}

function mountLibrary(words: LearningWord[], over: Partial<ReviewOptions> = {}) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  let current = state(words);
  const answer = vi.fn().mockResolvedValue({ ok: false });
  const updateWord = vi.fn(async (message: UpdateWordMessage): Promise<UpdateWordResponse> => {
    const next = updateWordMeaning(current, message, NOW);
    if (!next.word) return { ok: false };
    current = next.state;
    return { ok: true, word: next.word };
  });
  const resetWord = vi.fn(async (message: { id: string }) => {
    const next = resetWordInState(current, message.id, NOW);
    if (!next.word) return { ok: false as const };
    current = next.state;
    return { ok: true as const, word: next.word };
  });
  const deleteWord = vi.fn(async (message: { id: string }) => {
    const next = deleteWordFromState(current, message.id, NOW);
    if (!next.deleted) return { ok: false as const };
    current = next.state;
    return { ok: true as const };
  });
  const restoreWord = vi.fn(
    async (message: RestoreWordMessage): Promise<RestoreWordResponse> => {
      const next = restoreWordInState(current, message.word, NOW);
      if (!next.word) return { ok: false };
      current = next.state;
      return { ok: true, word: next.word };
    },
  );
  const download = vi.fn();
  const view = mountReview(root, {
    getState: async () => current,
    answer,
    resetWord,
    deleteWord,
    restoreWord,
    download,
    now: () => NOW,
    updateWord,
    ...over,
  });
  return {
    root,
    view,
    answer,
    updateWord,
    resetWord,
    deleteWord,
    restoreWord,
    download,
    store: () => current,
  };
}

async function openLibrary(root: HTMLElement): Promise<void> {
  const toggle = root.querySelector<HTMLButtonElement>(".ilmt-review-library-toggle");
  expect(toggle?.textContent).toBe("管理词库");
  toggle!.click();
  expect(root.querySelector(".ilmt-library")).toBeTruthy();
}

function rows(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(".ilmt-library-item")];
}

beforeEach(() => {
  document.body.innerHTML = "";
  sessionStorage.clear();
});

describe("library shell", () => {
  it("keeps shelf first, comeback second, toggle third, and hides the toggle when empty", async () => {
    const returning = document.createElement("div");
    document.body.appendChild(returning);
    const store = state(
      [word(1, { dueAt: NOW - HOUR }), word(2, { status: "mastered", dueAt: null })],
      localDay(NOW - 5 * DAY),
    );
    const view2 = mountReview(returning, {
      getState: async () => store,
      now: () => NOW,
    });
    await view2.refresh();

    const shelf = returning.querySelector(".ilmt-review-shelf")!;
    const comeback = returning.querySelector(".ilmt-review-return")!;
    const toggle = returning.querySelector(".ilmt-review-library-toggle")!;
    expect(returning.querySelector(".ilmt-review")!.firstElementChild).toBe(shelf);
    expect(shelf.nextElementSibling).toBe(comeback);
    expect(comeback.nextElementSibling).toBe(toggle);

    await openLibrary(returning);
    const libraryShelf = returning.querySelector(".ilmt-review-shelf")!;
    const libraryComeback = returning.querySelector(".ilmt-review-return")!;
    const libraryToggle =
      returning.querySelector<HTMLButtonElement>(".ilmt-review-library-toggle")!;
    expect(returning.querySelector(".ilmt-review")!.firstElementChild).toBe(libraryShelf);
    expect(libraryShelf.nextElementSibling).toBe(libraryComeback);
    expect(libraryComeback.nextElementSibling).toBe(libraryToggle);
    expect(libraryToggle.textContent).toBe("返回复习");

    libraryToggle.click();
    await vi.waitFor(() => expect(returning.querySelector(".ilmt-library")).toBeNull());
    view2.destroy();

    const empty = document.createElement("div");
    document.body.appendChild(empty);
    const emptyView = mountReview(empty, { getState: async () => state([]), now: () => NOW });
    await emptyView.refresh();
    expect(empty.querySelector(".ilmt-review-done-title")?.textContent).toBe("还没有收录的词");
    expect(empty.querySelector(".ilmt-review-library-toggle")).toBeNull();
    emptyView.destroy();
  });

  it("sorts newest first with a stable id tie-breaker", () => {
    const words = [
      word(1, { id: "en:b", createdAt: 10 }),
      word(2, { id: "en:a", createdAt: 30 }),
      word(3, { id: "en:a2", createdAt: 30 }),
    ];
    expect(filterLibraryWords(words, { filter: "all", query: "" }).map((w) => w.id)).toEqual([
      "en:a",
      "en:a2",
      "en:b",
    ]);
  });
});

describe("filters and search", () => {
  it("filters by status and searches surface or meaning case-insensitively", async () => {
    const { root, view } = mountLibrary([
      word(1, { surface: "Outlive", glosses: [{ lang: "zh", meaning: "比…久", source: "translation", at: NOW }] }),
      word(2, { surface: "actual", glosses: [{ lang: "zh", meaning: "当前的", source: "translation", at: NOW }] }),
      word(3, { surface: "kept", status: "mastered", dueAt: null }),
    ]);
    await view.refresh();
    await openLibrary(root);
    expect(rows(root)).toHaveLength(3);

    const mastered = root.querySelector<HTMLButtonElement>('[data-filter="mastered"]')!;
    mastered.click();
    expect(mastered.getAttribute("aria-pressed")).toBe("true");
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:word3"]);

    root.querySelector<HTMLButtonElement>('[data-filter="all"]')!.click();
    const search = root.querySelector<HTMLInputElement>(".ilmt-library-search")!;
    search.focus();
    search.value = "OUT";
    search.dispatchEvent(new Event("input"));
    expect(document.activeElement).toBe(search);
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:word1"]);

    search.value = "当前";
    search.dispatchEvent(new Event("input"));
    expect(document.activeElement).toBe(search);
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:word2"]);

    search.value = "zzz";
    search.dispatchEvent(new Event("input"));
    expect(root.querySelector(".ilmt-library-empty")?.textContent).toBe("没有匹配的词");
    expect(document.activeElement).toBe(search);
    view.destroy();
  });
});

describe("multi-language meanings", () => {
  it("shows other glosses, edits the preferred one, and adds a new language", async () => {
    const { root, view, updateWord, store } = mountLibrary(
      [
        word(1, {
          surface: "outlive",
          glosses: [
            { lang: "zh", meaning: "比…久", source: "translation", at: NOW },
            { lang: "es", meaning: "sobrevivir", source: "translation", at: NOW },
          ],
          glossLang: "zh",
        }),
      ],
      { defaultGlossLang: () => "es" },
    );
    await view.refresh();
    await openLibrary(root);
    expect(root.querySelector(".ilmt-library-meaning")?.textContent).toBe("sobrevivir");
    expect(root.querySelector(".ilmt-library-other-glosses")?.textContent).toBe("中文：比…久");

    root.querySelector<HTMLButtonElement>(".ilmt-library-edit")!.click();
    const select = root.querySelector<HTMLSelectElement>(".ilmt-library-edit-lang")!;
    const input = root.querySelector<HTMLInputElement>(".ilmt-library-edit-input")!;
    expect(select.value).toBe("es");
    expect(input.value).toBe("sobrevivir");

    select.value = "ja";
    select.dispatchEvent(new Event("change"));
    expect(input.value).toBe("");
    expect(root.querySelector<HTMLButtonElement>(".ilmt-library-save")!.disabled).toBe(true);
    input.value = "長生きする";
    input.dispatchEvent(new Event("input"));
    root.querySelector<HTMLFormElement>(".ilmt-library-edit-form")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );

    await vi.waitFor(() => {
      expect(updateWord).toHaveBeenCalledWith({
        type: "update-word",
        id: "en:word1",
        meaning: "長生きする",
        glossLang: "ja",
      });
    });
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-other-glosses")?.textContent).toBe(
        "日语：長生きする · 中文：比…久",
      );
    });
    expect(store().words[0].glosses.map((gloss) => gloss.lang)).toEqual(["ja", "zh", "es"]);
    view.destroy();
  });
});

describe("due filter", () => {
  it("shows only learning cards whose due time has passed", async () => {
    const words = [
      word(1, { id: "en:due", surface: "due", dueAt: NOW - HOUR }),
      word(2, { id: "en:later", surface: "later", dueAt: NOW + HOUR }),
      word(3, { id: "en:kept", surface: "kept", status: "mastered", dueAt: null }),
    ];
    expect(
      filterLibraryWords(words, { filter: "due", query: "", now: NOW }).map((item) => item.id),
    ).toEqual(["en:due"]);

    const { root, view } = mountLibrary(words);
    await view.refresh();
    await openLibrary(root);
    const button = root.querySelector<HTMLButtonElement>('[data-filter="due"]')!;
    expect(button.textContent).toBe("已到期");
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:due"]);
    view.destroy();
  });
});

describe("search across contexts", () => {
  it("matches source sentences, page titles and URLs as well as surface and meaning", () => {
    const words = [
      word(1, {
        surface: "outlive",
        contexts: [
          {
            sentence: "Small tools outlive their makers.",
            pageUrl: "https://journal.example.test/posts/long-read",
            pageTitle: "The Long Read",
            at: NOW,
          },
        ],
      }),
      word(2, {
        surface: "gamma",
        contexts: [
          {
            sentence: "Completely unrelated sentence.",
            pageUrl: "https://news.example.test/x",
            pageTitle: "Daily Briefing",
            at: NOW,
          },
        ],
      }),
    ];
    const ids = (query: string) =>
      filterLibraryWords(words, { filter: "all", query }).map((item) => item.id);
    expect(ids("tools")).toEqual(["en:word1"]);
    expect(ids("long read")).toEqual(["en:word1"]);
    expect(ids("daily briefing")).toEqual(["en:word2"]);
    expect(ids("journal.example")).toEqual(["en:word1"]);
    expect(ids("OUTLIVE")).toEqual(["en:word1"]);
  });
});

describe("language filter", () => {
  it("filters by term language and keeps unknown codes selectable from the toolbar", async () => {
    const words = [
      word(1, { id: "en:outlive", termLang: "en", surface: "outlive" }),
      word(2, { id: "ja:outlive", termLang: "ja", surface: "長生きする" }),
      word(3, { id: "de:outlive", termLang: "de", surface: "überleben" }),
    ];
    expect(
      filterLibraryWords(words, { filter: "all", query: "", lang: "ja" }).map((item) => item.id),
    ).toEqual(["ja:outlive"]);
    expect(
      filterLibraryWords(words, { filter: "all", query: "", lang: "all" }).map((item) => item.id),
    ).toHaveLength(3);

    const { root, view } = mountLibrary(words);
    await view.refresh();
    await openLibrary(root);
    const select = root.querySelector<HTMLSelectElement>(".ilmt-library-lang")!;
    expect([...select.options].map((option) => option.value)).toEqual(["all", "de", "en", "ja"]);

    select.value = "ja";
    select.dispatchEvent(new Event("change"));
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["ja:outlive"]);

    select.value = "de";
    select.dispatchEvent(new Event("change"));
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["de:outlive"]);
    expect(root.querySelector(".ilmt-library-stats")).toBeTruthy();
    view.destroy();
  });
});

describe("source site filter", () => {
  it("matches words by any context hostname and ignores non-http URLs", () => {
    const words = [
      word(1, {
        id: "en:a",
        contexts: [{ sentence: "a", pageUrl: "https://news.example.test/a", at: NOW }],
      }),
      word(2, {
        id: "en:b",
        contexts: [
          { sentence: "b", pageUrl: "https://blog.other.test/b", at: NOW },
          { sentence: "b2", pageUrl: "https://news.example.test/c", at: NOW },
        ],
      }),
      word(3, {
        id: "en:c",
        contexts: [{ sentence: "c", pageUrl: "javascript:alert(1)", at: NOW }],
      }),
    ];
    const ids = (source: string) =>
      filterLibraryWords(words, { filter: "all", query: "", source, now: NOW }).map(
        (item) => item.id,
      );
    expect(ids("news.example.test")).toEqual(["en:a", "en:b"]);
    expect(ids("blog.other.test")).toEqual(["en:b"]);
    expect(ids("all")).toEqual(["en:a", "en:b", "en:c"]);
    expect(ids("")).toEqual([]);
  });

  it("lists source hosts in the toolbar and narrows the list, exports, and copy control", async () => {
    const words = [
      word(1, {
        id: "en:a",
        surface: "alpha",
        contexts: [{ sentence: "a", pageUrl: "https://news.example.test/a", at: NOW }],
      }),
      word(2, {
        id: "en:b",
        surface: "beta",
        contexts: [{ sentence: "b", pageUrl: "https://blog.other.test/b", at: NOW }],
      }),
    ];
    const { root, view } = mountLibrary(words);
    await view.refresh();
    await openLibrary(root);
    const select = root.querySelector<HTMLSelectElement>(".ilmt-library-source-filter")!;
    expect(root.querySelector(".ilmt-library-toolbar select.ilmt-library-source-filter")).toBe(
      select,
    );
    expect(root.querySelector(".ilmt-library-item .ilmt-library-source")?.tagName).toBe("DIV");
    expect([...select.options].map((option) => option.value)).toEqual([
      "all",
      "blog.other.test",
      "news.example.test",
    ]);
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:a", "en:b"]);

    select.value = "news.example.test";
    select.dispatchEvent(new Event("change"));
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:a"]);
    expect(
      root.querySelector<HTMLButtonElement>('.ilmt-library-export[data-format="csv"]')?.textContent,
    ).toBe("导出 CSV（1）");
    expect(root.querySelector<HTMLButtonElement>(".ilmt-library-copy")?.textContent).toBe(
      "复制词表（1）",
    );

    select.value = "all";
    select.dispatchEvent(new Event("change"));
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:a", "en:b"]);
    expect(root.querySelector<HTMLButtonElement>(".ilmt-library-copy")?.textContent).toBe(
      "复制词表",
    );
    view.destroy();
  });
});

describe("sorting", () => {
  it("orders by newest, alphabet, earliest due, and review count", () => {
    const words = [
      word(1, { id: "en:beta", surface: "beta", createdAt: 20, dueAt: NOW + 3000, reviewsCount: 2 }),
      word(2, { id: "en:alpha", surface: "alpha", createdAt: 10, dueAt: null, status: "mastered", reviewsCount: 9 }),
      word(3, { id: "en:Gamma", surface: "Gamma", createdAt: 30, dueAt: NOW + 1000, reviewsCount: 5 }),
    ];
    const ids = (sort: "newest" | "alphabetical" | "due" | "reviews") =>
      filterLibraryWords(words, { filter: "all", query: "", sort }).map((item) => item.id);
    expect(ids("newest")).toEqual(["en:Gamma", "en:beta", "en:alpha"]);
    expect(ids("alphabetical")).toEqual(["en:alpha", "en:beta", "en:Gamma"]);
    expect(ids("due")).toEqual(["en:Gamma", "en:beta", "en:alpha"]);
    expect(ids("reviews")).toEqual(["en:alpha", "en:Gamma", "en:beta"]);
  });

  it("switches sort order from the toolbar without losing the search box", async () => {
    const { root, view } = mountLibrary([
      word(1, { id: "en:beta", surface: "beta", createdAt: 20, dueAt: NOW + 3000 }),
      word(2, { id: "en:alpha", surface: "alpha", createdAt: 10, dueAt: NOW + 1000 }),
    ]);
    await view.refresh();
    await openLibrary(root);
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:beta", "en:alpha"]);

    const sort = root.querySelector<HTMLSelectElement>(".ilmt-library-sort")!;
    sort.value = "alphabetical";
    sort.dispatchEvent(new Event("change"));
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:alpha", "en:beta"]);

    sort.value = "due";
    sort.dispatchEvent(new Event("change"));
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:alpha", "en:beta"]);
    expect(root.querySelector<HTMLInputElement>(".ilmt-library-search")).toBeTruthy();
    view.destroy();
  });
});

describe("inline editing", () => {
  it("saves, cancels and cancels with Escape without losing the store", async () => {
    const { root, view, updateWord, store } = mountLibrary([
      word(1, { surface: "outlive" }),
    ]);
    await view.refresh();
    await openLibrary(root);

    root.querySelector<HTMLButtonElement>(".ilmt-library-edit")!.click();
    const input = root.querySelector<HTMLInputElement>(".ilmt-library-edit-input")!;
    expect(input.value).toBe("词1");
    const save = root.querySelector<HTMLButtonElement>(".ilmt-library-save")!;

    input.value = "   ";
    input.dispatchEvent(new Event("input"));
    expect(save.disabled).toBe(true);
    input.value = "新的释义";
    input.dispatchEvent(new Event("input"));
    expect(save.disabled).toBe(false);
    save.click();

    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-meaning")?.textContent).toBe("新的释义");
    });
    expect(updateWord).toHaveBeenCalledWith({
      type: "update-word",
      id: "en:word1",
      meaning: "新的释义",
      glossLang: "zh",
    });
    expect(store().words[0].glosses[0].meaning).toBe("新的释义");

    root.querySelector<HTMLButtonElement>(".ilmt-library-edit")!.click();
    root.querySelector<HTMLButtonElement>(".ilmt-library-cancel")!.click();
    expect(root.querySelector(".ilmt-library-edit-form")).toBeNull();

    root.querySelector<HTMLButtonElement>(".ilmt-library-edit")!.click();
    const second = root.querySelector<HTMLInputElement>(".ilmt-library-edit-input")!;
    second.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(root.querySelector(".ilmt-library-edit-form")).toBeNull();
    view.destroy();
  });

  it("surfaces a failed save as an alert and keeps the editor", async () => {
    const { root, view } = mountLibrary([word(1)], {
      updateWord: vi.fn().mockResolvedValue({ ok: false }),
    });
    await view.refresh();
    await openLibrary(root);

    root.querySelector<HTMLButtonElement>(".ilmt-library-edit")!.click();
    const input = root.querySelector<HTMLInputElement>(".ilmt-library-edit-input")!;
    input.value = "失败";
    input.dispatchEvent(new Event("input"));
    root.querySelector<HTMLButtonElement>(".ilmt-library-save")!.click();

    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-error")?.getAttribute("role")).toBe("alert");
    });
    expect(root.querySelector(".ilmt-library-error")?.textContent).toContain("没保存上");
    expect(root.querySelector(".ilmt-library-edit-form")).toBeTruthy();
    view.destroy();
  });
});

describe("reset and delete", () => {
  it("offers 重新复习 only on mastered rows and re-queues the word on return", async () => {
    const { root, view, store } = mountLibrary([
      word(1, { status: "mastered", box: 5, dueAt: null }),
      word(2),
    ]);
    await view.refresh();
    await openLibrary(root);

    expect(rows(root)[0].querySelector(".ilmt-library-reset")).toBeTruthy();
    expect(rows(root)[1].querySelector(".ilmt-library-reset")).toBeNull();

    rows(root)[0].querySelector<HTMLButtonElement>(".ilmt-library-reset")!.click();
    await vi.waitFor(() => {
      expect(rows(root)[0].querySelector(".ilmt-library-reset")).toBeNull();
    });
    expect(store().words[0]).toMatchObject({ status: "learning", box: 0, dueAt: NOW });

    root.querySelector<HTMLButtonElement>(".ilmt-review-library-toggle")!.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-review-word")?.textContent).toBe("word1");
    });
    view.destroy();
  });

  it("arms one row at a time, exits edit, cancels, and confirms the delete", async () => {
    const { root, view, deleteWord, store } = mountLibrary([word(1), word(2)]);
    await view.refresh();
    await openLibrary(root);

    root.querySelector<HTMLButtonElement>(".ilmt-library-edit")!.click();
    expect(root.querySelector(".ilmt-library-edit-form")).toBeTruthy();

    rows(root)[0].querySelector<HTMLButtonElement>(".ilmt-library-delete")!.click();
    expect(root.querySelector(".ilmt-library-edit-form")).toBeNull();
    expect(root.querySelectorAll(".ilmt-library-confirm-delete")).toHaveLength(1);

    // Arming another row disarms the first.
    rows(root)[1].querySelector<HTMLButtonElement>(".ilmt-library-delete")!.click();
    expect(root.querySelectorAll(".ilmt-library-confirm-delete")).toHaveLength(1);
    expect(rows(root)[1].querySelector(".ilmt-library-confirm-delete")).toBeTruthy();

    rows(root)[1].querySelector<HTMLButtonElement>(".ilmt-library-cancel-delete")!.click();
    expect(root.querySelector(".ilmt-library-confirm-delete")).toBeNull();
    expect(store().words).toHaveLength(2);

    rows(root)[0].querySelector<HTMLButtonElement>(".ilmt-library-delete")!.click();
    rows(root)[0].querySelector<HTMLButtonElement>(".ilmt-library-confirm-delete")!.click();
    await vi.waitFor(() => expect(store().words).toHaveLength(1));
    expect(deleteWord).toHaveBeenCalledWith({ type: "delete-word", id: "en:word1" });
    view.destroy();
  });

  it("stays on the library with an empty note after deleting the last word", async () => {
    const { root, view, store } = mountLibrary([word(1)]);
    await view.refresh();
    await openLibrary(root);

    root.querySelector<HTMLButtonElement>(".ilmt-library-delete")!.click();
    root.querySelector<HTMLButtonElement>(".ilmt-library-confirm-delete")!.click();

    await vi.waitFor(() => expect(store().words).toHaveLength(0));
    await vi.waitFor(() => expect(root.querySelector(".ilmt-library-undo-text")?.textContent).toBe("已删除「word1」"));
    expect(root.querySelector(".ilmt-library-empty")?.textContent).toBe("没有匹配的词");
    expect(root.querySelector(".ilmt-review-library-toggle")).toBeNull();
    view.destroy();
  });

  it("restores a deleted card from the inline undo bar, and retries a failure", async () => {
    const { root, view, store, restoreWord } = mountLibrary([word(1), word(2)]);
    await view.refresh();
    await openLibrary(root);

    root.querySelector<HTMLButtonElement>(".ilmt-library-delete")!.click();
    root.querySelector<HTMLButtonElement>(".ilmt-library-confirm-delete")!.click();
    await vi.waitFor(() => expect(store().words).toHaveLength(1));
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLElement>(".ilmt-library-undo")!.hidden).toBe(false),
    );
    expect(root.querySelector(".ilmt-library-undo-text")?.textContent).toBe("已删除「word1」");
    expect(rows(root)).toHaveLength(1);

    restoreWord.mockResolvedValueOnce({ ok: false });
    root.querySelector<HTMLButtonElement>(".ilmt-library-undo-delete")!.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-undo-error")?.textContent).toBe(
        "撤销失败 · 再试一次",
      );
    });
    expect(store().words).toHaveLength(1);

    root.querySelector<HTMLButtonElement>(".ilmt-library-undo-delete")!.click();
    await vi.waitFor(() => expect(rows(root)).toHaveLength(2));
    expect(restoreWord).toHaveBeenLastCalledWith({
      type: "restore-word",
      word: expect.objectContaining({ id: "en:word1", surface: "word1" }),
    });
    expect((root.querySelector<HTMLElement>(".ilmt-library-undo") as HTMLElement).hidden).toBe(true);
    view.destroy();
  });

  it("selects rows one by one, selects only the visible view, and clears the selection", async () => {
    const { root, view } = mountLibrary([
      word(1, { contexts: [{ sentence: "a", pageUrl: "https://a.example/1", at: NOW }] }),
      word(2, { contexts: [{ sentence: "b", pageUrl: "https://b.example/1", at: NOW }] }),
    ]);
    await view.refresh();
    await openLibrary(root);

    const bar = () => root.querySelector<HTMLElement>(".ilmt-library-selection")!;
    expect(bar().hidden).toBe(true);

    rows(root)[0].querySelector<HTMLInputElement>(".ilmt-library-select-input")!.click();
    expect(bar().hidden).toBe(false);
    expect(root.querySelector(".ilmt-library-selection-count")?.textContent).toBe("已选 1 个");
    expect(root.querySelector<HTMLButtonElement>(".ilmt-library-bulk-delete")?.textContent).toBe(
      "删除所选",
    );
    expect(rows(root)[0].classList.contains("is-selected")).toBe(true);

    // Select all only marks what the current source filter shows.
    const source = root.querySelector<HTMLSelectElement>(".ilmt-library-source-filter")!;
    source.value = "a.example";
    source.dispatchEvent(new Event("change"));
    root.querySelector<HTMLButtonElement>(".ilmt-library-select-visible")!.click();
    expect(root.querySelector(".ilmt-library-selection-count")?.textContent).toBe("已选 1 个");
    expect(
      rows(root)
        .filter((row) => row.querySelector<HTMLInputElement>(".ilmt-library-select-input")!.checked)
        .map((row) => row.dataset.wordId),
    ).toEqual(["en:word1"]);

    root.querySelector<HTMLButtonElement>(".ilmt-library-bulk-clear")!.click();
    expect(bar().hidden).toBe(true);
    expect(root.querySelector<HTMLInputElement>(".ilmt-library-select-input")!.checked).toBe(false);
    view.destroy();
  });

  it("deletes the selected rows in one batch and restores them all from undo", async () => {
    const { root, view, deleteWord, restoreWord, store } = mountLibrary([
      word(1),
      word(2),
      word(3),
    ]);
    await view.refresh();
    await openLibrary(root);

    rows(root)[0].querySelector<HTMLInputElement>(".ilmt-library-select-input")!.click();
    rows(root)[2].querySelector<HTMLInputElement>(".ilmt-library-select-input")!.click();
    expect(root.querySelector<HTMLButtonElement>(".ilmt-library-bulk-delete")?.textContent).toBe(
      "删除所选（2）",
    );
    root.querySelector<HTMLButtonElement>(".ilmt-library-bulk-delete")!.click();

    await vi.waitFor(() => expect(store().words.map((item) => item.id)).toEqual(["en:word2"]));
    expect(deleteWord).toHaveBeenCalledTimes(2);
    expect(root.querySelector(".ilmt-library-undo-text")?.textContent).toBe("已删除 2 个词");
    expect(root.querySelector<HTMLElement>(".ilmt-library-selection")!.hidden).toBe(true);

    root.querySelector<HTMLButtonElement>(".ilmt-library-undo-delete")!.click();
    await vi.waitFor(() => expect(store().words).toHaveLength(3));
    expect(restoreWord).toHaveBeenCalledTimes(2);
    expect(root.querySelector<HTMLElement>(".ilmt-library-undo")!.hidden).toBe(true);
    expect(rows(root)).toHaveLength(3);
    view.destroy();
  });

  it("keeps the remaining selection when a bulk delete stops on an error", async () => {
    const { root, view, deleteWord, store } = mountLibrary([word(1), word(2), word(3)]);
    await view.refresh();
    await openLibrary(root);
    deleteWord.mockResolvedValueOnce({ ok: false as const });

    const name = (index: number) => `选择 word${index}`;
    for (const index of [1, 2, 3]) {
      rows(root)
        .find((row) => row.dataset.wordId === `en:word${index}`)!
        .querySelector<HTMLInputElement>(`input[aria-label="${name(index)}"]`)!
        .click();
    }
    root.querySelector<HTMLButtonElement>(".ilmt-library-bulk-delete")!.click();

    await vi.waitFor(() =>
      expect(root.querySelector(".ilmt-library-bulk-error")?.textContent).toBe(
        "有词没删掉 · 再试一次",
      ),
    );
    // The state did not change for the first row, so every selection stays.
    expect(store().words).toHaveLength(3);
    expect(root.querySelector(".ilmt-library-selection-count")?.textContent).toBe("已选 3 个");
    view.destroy();
  });

  it("drops a pending selection when the user leaves and reopens the library", async () => {
    const { root, view } = mountLibrary([word(1), word(2)]);
    await view.refresh();
    await openLibrary(root);

    root.querySelector<HTMLInputElement>(".ilmt-library-select-input")!.click();
    expect(root.querySelector<HTMLElement>(".ilmt-library-selection")!.hidden).toBe(false);

    root.querySelector<HTMLButtonElement>(".ilmt-review-library-toggle")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector(".ilmt-review-library-toggle")?.textContent).toBe("管理词库"),
    );
    root.querySelector<HTMLButtonElement>(".ilmt-review-library-toggle")!.click();
    expect(root.querySelector<HTMLElement>(".ilmt-library-selection")!.hidden).toBe(true);
    expect(root.querySelector(".ilmt-library-selection-count")?.textContent).toBe("已选 0 个");
    view.destroy();
  });

  it("resets only the mastered words in the selection back into review", async () => {
    const { root, view, resetWord, store } = mountLibrary([
      word(1, { status: "mastered", dueAt: null }),
      word(2),
      word(3, { status: "mastered", dueAt: null }),
    ]);
    await view.refresh();
    await openLibrary(root);

    const reset = root.querySelector<HTMLButtonElement>(".ilmt-library-reset-selected")!;
    expect(reset.disabled).toBe(true);
    expect(reset.textContent).toBe("重新复习所选");

    for (const input of root.querySelectorAll<HTMLInputElement>(".ilmt-library-select-input")) {
      input.click();
    }
    expect(reset.disabled).toBe(false);
    expect(reset.textContent).toBe("重新复习所选（2）");
    expect(reset.title).toBe("把所选里 2 个已毕业词放回复习");
    reset.click();

    await vi.waitFor(() =>
      expect(root.querySelector(".ilmt-library-selection-status")?.textContent).toBe(
        "已把 2 个已毕业词重新加入复习",
      ),
    );
    expect(resetWord).toHaveBeenCalledTimes(2);
    expect(resetWord.mock.calls.map(([message]) => message.id)).toEqual(["en:word1", "en:word3"]);
    expect(store().words.map((item) => item.status)).toEqual(["learning", "learning", "learning"]);
    // The learning word stays ticked; no mastered word is left to reset.
    expect(root.querySelector(".ilmt-library-selection-count")?.textContent).toBe("已选 1 个");
    expect(reset.disabled).toBe(true);

    root.querySelector<HTMLButtonElement>(".ilmt-library-bulk-clear")!.click();
    expect(root.querySelector<HTMLElement>(".ilmt-library-selection-status")!.hidden).toBe(true);
    view.destroy();
  });

  it("reports a bulk reset failure and keeps the words ticked", async () => {
    const { root, view, resetWord, store } = mountLibrary([
      word(1, { status: "mastered", dueAt: null }),
      word(2, { status: "mastered", dueAt: null }),
    ]);
    await view.refresh();
    await openLibrary(root);
    resetWord.mockResolvedValueOnce({ ok: false });
    for (const input of root.querySelectorAll<HTMLInputElement>(".ilmt-library-select-input")) {
      input.click();
    }
    root.querySelector<HTMLButtonElement>(".ilmt-library-reset-selected")!.click();

    await vi.waitFor(() =>
      expect(root.querySelector(".ilmt-library-bulk-error")?.textContent).toBe(
        "有词没重置 · 再试一次",
      ),
    );
    expect(store().words.every((item) => item.status === "mastered")).toBe(true);
    expect(root.querySelector(".ilmt-library-selection-count")?.textContent).toBe("已选 2 个");
    expect(root.querySelector<HTMLElement>(".ilmt-library-selection-status")!.hidden).toBe(true);
    view.destroy();
  });
});

describe("local export", () => {
  it("downloads CSV and JSON with the right filename, MIME and contents", async () => {
    class FakeBlob {
      constructor(
        public parts: string[],
        public options: { type: string },
      ) {}
      get type(): string {
        return this.options.type;
      }
    }
    const createObjectURL = vi.fn((_blob: unknown) => "blob:test");
    const revokeObjectURL = vi.fn();
    const originalBlob = globalThis.Blob;
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    vi.stubGlobal("Blob", FakeBlob as unknown as typeof Blob);
    URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    let downloaded: { name: string; href: string } | null = null;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloaded = { name: this.download, href: this.href };
      });

    const root = document.createElement("div");
    document.body.appendChild(root);
    const current = state([word(1, { surface: "outlive" })]);
    const view = mountReview(root, { getState: async () => current, now: () => NOW });
    await view.refresh();
    await openLibrary(root);

    root.querySelector<HTMLButtonElement>('.ilmt-library-export[data-format="csv"]')!.click();
    const csvBlob = createObjectURL.mock.calls[0][0] as unknown as FakeBlob;
    expect(csvBlob.type).toBe("text/csv;charset=utf-8");
    expect(csvBlob.parts[0].startsWith("\uFEFFword,pos,meaning,language,status,sentence,source_url")).toBe(
      true,
    );
    expect(csvBlob.parts[0]).toContain("outlive");
    expect(downloaded).toEqual({
      name: `ilmt-vocabulary-${localDay(NOW)}.csv`,
      href: "blob:test",
    });

    root.querySelector<HTMLButtonElement>('.ilmt-library-export[data-format="json"]')!.click();
    const jsonBlob = createObjectURL.mock.calls[1][0] as unknown as FakeBlob;
    expect(jsonBlob.type).toBe("application/json;charset=utf-8");
    expect(jsonBlob.parts[0]).toContain('"surface": "outlive"');
    expect(downloaded).toEqual({
      name: `ilmt-vocabulary-${localDay(NOW)}.json`,
      href: "blob:test",
    });

    click.mockRestore();
    vi.stubGlobal("Blob", originalBlob);
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    view.destroy();
  });

  it("exports only the words the current filter, search and language show", async () => {
    const download = vi.fn();
    const { root, view } = mountLibrary(
      [
        word(1, { id: "en:alpha", surface: "alpha" }),
        word(2, { id: "en:beta", surface: "beta" }),
        word(3, { id: "ja:gamma", termLang: "ja", surface: "gamma" }),
      ],
      { download },
    );
    await view.refresh();
    await openLibrary(root);

    const csv = root.querySelector<HTMLButtonElement>('.ilmt-library-export[data-format="csv"]')!;
    const json = root.querySelector<HTMLButtonElement>('.ilmt-library-export[data-format="json"]')!;
    expect(csv.textContent).toBe("导出 CSV");
    expect(csv.title).toBe("导出全部词库");
    csv.click();
    expect(download).toHaveBeenLastCalledWith(
      "csv",
      expect.arrayContaining([
        expect.objectContaining({ id: "en:alpha" }),
        expect.objectContaining({ id: "en:beta" }),
        expect.objectContaining({ id: "ja:gamma" }),
      ]),
    );
    expect(download.mock.calls.at(-1)![1]).toHaveLength(3);

    const search = root.querySelector<HTMLInputElement>(".ilmt-library-search")!;
    search.value = "beta";
    search.dispatchEvent(new Event("input"));
    expect(csv.textContent).toBe("导出 CSV（1）");
    expect(csv.title).toBe("导出当前筛选的 1 个词");
    json.click();
    expect(download).toHaveBeenLastCalledWith("json", [
      expect.objectContaining({ id: "en:beta" }),
    ]);

    search.value = "";
    search.dispatchEvent(new Event("input"));
    const lang = root.querySelector<HTMLSelectElement>(".ilmt-library-lang")!;
    lang.value = "ja";
    lang.dispatchEvent(new Event("change"));
    expect(csv.textContent).toBe("导出 CSV（1）");
    csv.click();
    expect(download).toHaveBeenLastCalledWith("csv", [
      expect.objectContaining({ id: "ja:gamma" }),
    ]);

    root.querySelector<HTMLButtonElement>('.ilmt-library-filter[data-filter="due"]')!.click();
    expect(rows(root)).toHaveLength(0);
    expect(csv.disabled).toBe(true);
    const calls = download.mock.calls.length;
    csv.click();
    expect(download).toHaveBeenCalledTimes(calls);

    root.querySelector<HTMLButtonElement>('.ilmt-library-filter[data-filter="all"]')!.click();
    expect(csv.disabled).toBe(false);
    view.destroy();
  });

  it("writes only the scoped words through the real local download", async () => {
    class FakeBlob {
      constructor(
        public parts: string[],
        public options: { type: string },
      ) {}
      get type(): string {
        return this.options.type;
      }
    }
    const createObjectURL = vi.fn((_blob: unknown) => "blob:scoped");
    const revokeObjectURL = vi.fn();
    const originalBlob = globalThis.Blob;
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    vi.stubGlobal("Blob", FakeBlob as unknown as typeof Blob);
    URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeObjectURL as unknown as typeof URL.revokeObjectURL;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const root = document.createElement("div");
    document.body.appendChild(root);
    const current = state([
      word(1, { id: "en:alpha", surface: "alpha" }),
      word(2, { id: "en:beta", surface: "beta" }),
    ]);
    const view = mountReview(root, { getState: async () => current, now: () => NOW });
    await view.refresh();
    await openLibrary(root);

    const search = root.querySelector<HTMLInputElement>(".ilmt-library-search")!;
    search.value = "alpha";
    search.dispatchEvent(new Event("input"));
    root.querySelector<HTMLButtonElement>('.ilmt-library-export[data-format="csv"]')!.click();
    const csv = (createObjectURL.mock.calls[0][0] as unknown as FakeBlob).parts[0];
    expect(csv).toContain("alpha");
    expect(csv).not.toContain("beta");

    root.querySelector<HTMLButtonElement>('.ilmt-library-export[data-format="json"]')!.click();
    const json = (createObjectURL.mock.calls[1][0] as unknown as FakeBlob).parts[0];
    expect(json).toContain('"surface": "alpha"');
    expect(json).not.toContain('"surface": "beta"');
    expect(json).toContain('"stats"');

    click.mockRestore();
    vi.stubGlobal("Blob", originalBlob);
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    view.destroy();
  });

  it("exports only the ticked words as CSV or JSON even when a filter hides them", async () => {
    const download = vi.fn();
    const { root, view } = mountLibrary(
      [
        word(1, { id: "en:alpha", surface: "alpha" }),
        word(2, { id: "en:beta", surface: "beta" }),
        word(3, { id: "ja:gamma", termLang: "ja", surface: "gamma" }),
      ],
      { download },
    );
    await view.refresh();
    await openLibrary(root);

    const csv = root.querySelector<HTMLButtonElement>(
      '.ilmt-library-export-selected[data-format="csv"]',
    )!;
    const json = root.querySelector<HTMLButtonElement>(
      '.ilmt-library-export-selected[data-format="json"]',
    )!;
    expect(csv.disabled).toBe(true);
    expect(json.disabled).toBe(true);
    expect(csv.textContent).toBe("导出所选 CSV");

    const tick = (id: string) =>
      rows(root)
        .find((row) => row.dataset.wordId === id)!
        .querySelector<HTMLInputElement>(".ilmt-library-select-input")!
        .click();
    tick("en:alpha");
    tick("ja:gamma");
    expect(csv.disabled).toBe(false);
    expect(csv.textContent).toBe("导出所选 CSV（2）");
    expect(csv.title).toBe("只导出当前勾选的 2 个词");

    csv.click();
    expect(download).toHaveBeenLastCalledWith("csv", [
      expect.objectContaining({ id: "en:alpha" }),
      expect.objectContaining({ id: "ja:gamma" }),
    ]);

    const search = root.querySelector<HTMLInputElement>(".ilmt-library-search")!;
    search.value = "beta";
    search.dispatchEvent(new Event("input"));
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:beta"]);
    expect(json.textContent).toBe("导出所选 JSON（2）");
    json.click();
    expect(download).toHaveBeenLastCalledWith("json", [
      expect.objectContaining({ id: "en:alpha" }),
      expect.objectContaining({ id: "ja:gamma" }),
    ]);

    root.querySelector<HTMLButtonElement>(".ilmt-library-bulk-clear")!.click();
    expect(csv.disabled).toBe(true);
    const calls = download.mock.calls.length;
    csv.click();
    expect(download).toHaveBeenCalledTimes(calls);
    view.destroy();
  });
});

describe("copy list", () => {
  it("copies the visible words as tab-separated lines with status and failure notes", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const { root, view } = mountLibrary([
      word(1, { id: "en:alpha", surface: "alpha" }),
      word(2, {
        id: "en:beta",
        surface: "beta",
        glosses: [{ lang: "zh", meaning: "测试", source: "translation", at: NOW }],
      }),
    ]);
    await view.refresh();
    await openLibrary(root);

    const copy = root.querySelector<HTMLButtonElement>(".ilmt-library-copy")!;
    expect(copy.textContent).toBe("复制词表");
    expect(copy.title).toBe("复制全部词库（单词与释义，Tab 分隔）");
    copy.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-copy-status")?.textContent).toBe(
        "已复制 2 个词（Tab 分隔）",
      );
    });
    expect(writeText).toHaveBeenLastCalledWith("alpha\t词1\nbeta\t测试");
    expect(
      root.querySelector(".ilmt-library-copy-status")?.classList.contains("success"),
    ).toBe(true);

    const search = root.querySelector<HTMLInputElement>(".ilmt-library-search")!;
    search.value = "alpha";
    search.dispatchEvent(new Event("input"));
    expect(copy.textContent).toBe("复制词表（1）");
    expect(copy.title).toBe("复制当前筛选的 1 个词（单词与释义，Tab 分隔）");
    copy.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-copy-status")?.textContent).toBe(
        "已复制 1 个词（Tab 分隔）",
      );
    });
    expect(writeText).toHaveBeenLastCalledWith("alpha\t词1");

    writeText.mockRejectedValueOnce(new Error("denied"));
    copy.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-copy-status")?.textContent).toBe(
        "复制失败 · 请改用导出",
      );
    });
    expect(
      root.querySelector(".ilmt-library-copy-status")?.classList.contains("error"),
    ).toBe(true);

    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
    const calls = writeText.mock.calls.length;
    copy.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-copy-status")?.textContent).toBe(
        "复制失败 · 请改用导出",
      );
    });
    expect(writeText).toHaveBeenCalledTimes(calls);

    search.value = "no-such-word";
    search.dispatchEvent(new Event("input"));
    expect(copy.disabled).toBe(true);

    search.value = "";
    search.dispatchEvent(new Event("input"));
    expect(copy.disabled).toBe(false);
    view.destroy();
  });

  it("leaves no trailing tab for a word without a meaning", () => {
    const entry = word(1, { id: "en:bare", surface: "bare", glosses: [] });
    expect(libraryCopyText([entry])).toBe("bare");
  });

  it("copies only the selected words, including ones a filter currently hides", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const { root, view } = mountLibrary([word(1), word(2), word(3)]);
    await view.refresh();
    await openLibrary(root);

    const copy = root.querySelector<HTMLButtonElement>(".ilmt-library-copy-selected")!;
    expect(copy.disabled).toBe(true);

    const box = (index: number) =>
      rows(root)
        .find((row) => row.dataset.wordId === `en:word${index}`)!
        .querySelector<HTMLInputElement>(".ilmt-library-select-input")!;
    box(1).click();
    box(3).click();
    expect(copy.textContent).toBe("复制所选（2）");
    copy.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-copy-status")?.textContent).toBe(
        "已复制 2 个所选词（Tab 分隔）",
      );
    });
    expect(writeText).toHaveBeenLastCalledWith("word1\t词1\nword3\t词3");

    const search = root.querySelector<HTMLInputElement>(".ilmt-library-search")!;
    search.value = "word2";
    search.dispatchEvent(new Event("input"));
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:word2"]);
    copy.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenLastCalledWith("word1\t词1\nword3\t词3");

    writeText.mockRejectedValueOnce(new Error("denied"));
    copy.click();
    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-copy-status")?.textContent).toBe(
        "复制失败 · 请改用导出",
      );
    });

    root.querySelector<HTMLButtonElement>(".ilmt-library-bulk-clear")!.click();
    expect(copy.disabled).toBe(true);

    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
    view.destroy();
  });
});

describe("keyboard and sources", () => {
  it("ignores every review shortcut while the library is open", async () => {
    const { root, view, answer } = mountLibrary([word(1)]);
    await view.refresh();
    await openLibrary(root);

    for (const value of ["1", "2", " ", "Enter", "z"]) {
      const event = new KeyboardEvent("keydown", {
        key: value,
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(event);
      expect(event.defaultPrevented, value).toBe(false);
    }
    expect(root.querySelector(".ilmt-review-lesson")).toBeNull();
    expect(root.querySelector(".ilmt-review-meaning")).toBeNull();
    expect(answer).not.toHaveBeenCalled();
    view.destroy();
  });

  it("links only safe sources and falls back to a label", async () => {
    const { root, view } = mountLibrary([
      word(1, {
        surface: "safe",
        contexts: [
          {
            sentence: "A safe sentence.",
            pageUrl: "https://example.test/story",
            pageTitle: "The Story",
            at: NOW,
          },
        ],
      }),
      word(2, {
        surface: "unsafe",
        contexts: [
          {
            sentence: "An unsafe sentence.",
            pageUrl: "javascript:alert(1)",
            pageTitle: "Old Source",
            at: NOW,
          },
        ],
      }),
      word(3, {
        surface: "bare",
        contexts: [
          {
            sentence: "A bare sentence.",
            pageUrl: "https://news.example.test/x",
            at: NOW,
          },
        ],
      }),
    ]);
    await view.refresh();
    await openLibrary(root);

    const safe = rows(root)[0].querySelector<HTMLAnchorElement>(".ilmt-library-source-link")!;
    expect(safe.textContent).toBe("来自：The Story");
    expect(safe.getAttribute("href")).toBe("https://example.test/story");
    expect(safe.target).toBe("_blank");
    expect(safe.rel).toBe("noopener noreferrer");

    expect(rows(root)[1].querySelector(".ilmt-library-source-link")).toBeNull();
    expect(rows(root)[1].querySelector(".ilmt-library-source-label")?.textContent).toBe(
      "来自：Old Source",
    );

    expect(rows(root)[2].querySelector(".ilmt-library-source-link")?.textContent).toBe(
      "来自：news.example.test",
    );
    view.destroy();
  });
});

describe("daily goal progress", () => {
  it("shows goal progress in review and the library, and hides it for goal 0", async () => {
    const store = state([word(1)], localDay(NOW));
    store.stats.todayReviewed = 3;
    const { root, view } = mountLibrary([], {
      getState: async () => store,
      dailyGoal: () => 3,
    });
    await view.refresh();

    const line = root.querySelector<HTMLElement>(".ilmt-review-goal")!;
    expect(root.querySelector(".ilmt-review-goal-text")?.textContent).toBe(
      "今日目标 3/3 · 已达成",
    );
    expect(line.dataset.done).toBe("true");
    expect(root.querySelector<HTMLProgressElement>(".ilmt-review-goal-meter")?.value).toBe(3);

    await openLibrary(root);
    expect(root.querySelector(".ilmt-library-goal-text")?.textContent).toBe(
      "今日目标 3/3 · 已达成",
    );
    expect(root.querySelector<HTMLProgressElement>(".ilmt-library-goal-meter")?.max).toBe(3);
    view.destroy();

    const hidden = mountLibrary([word(1)], { dailyGoal: () => 0 });
    await hidden.view.refresh();
    expect(hidden.root.querySelector(".ilmt-review-goal")).toBeNull();
    await openLibrary(hidden.root);
    expect((hidden.root.querySelector(".ilmt-library-goal") as HTMLElement).hidden).toBe(true);
    hidden.view.destroy();
  });
});

describe("study stats strip", () => {
  it("shows totals, today's reviews, streak and accuracy in the library", async () => {
    const reviewed = word(1, {
      dueAt: NOW - HOUR,
      reviewsCount: 2,
      correctCount: 1,
      reviews: [{ at: NOW, grade: "good", box: 1 }],
    });
    const store = state(
      [reviewed, word(2, { status: "mastered", dueAt: null })],
      localDay(NOW),
    );
    store.stats.todayReviewed = 3;
    const { root, view } = mountLibrary([], { getState: async () => store });
    await view.refresh();
    await openLibrary(root);

    const value = (key: string): string | undefined =>
      root.querySelector(`.ilmt-library-stat[data-stat="${key}"] .ilmt-library-stat-value`)
        ?.textContent ?? undefined;
    expect(value("total")).toBe("2");
    expect(value("mastered")).toBe("1");
    expect(value("due")).toBe("1");
    expect(value("today")).toBe("3");
    expect(value("streak")).toBe("1 天");
    expect(value("accuracy")).toBe("50%");
    view.destroy();
  });

  it("uses the due card to show only due words and marks it pressed", async () => {
    const words = [
      word(1, { dueAt: NOW - HOUR }),
      word(2, { dueAt: NOW + DAY }),
      word(3, { status: "mastered", dueAt: null }),
    ];
    const { root, view } = mountLibrary(words);
    await view.refresh();
    await openLibrary(root);

    const card = root.querySelector<HTMLButtonElement>('.ilmt-library-stat[data-stat="due"]')!;
    expect(card.tagName).toBe("BUTTON");
    expect(card.textContent).toContain("已到期");
    expect(card.getAttribute("aria-pressed")).toBe("false");

    const dueCard = () =>
      root.querySelector<HTMLButtonElement>('.ilmt-library-stat[data-stat="due"]')!;
    card.click();
    expect(dueCard().getAttribute("aria-pressed")).toBe("true");
    expect(
      root
        .querySelector<HTMLButtonElement>('.ilmt-library-filter[data-filter="due"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(rows(root).map((row) => row.dataset.wordId)).toEqual(["en:word1"]);

    root.querySelector<HTMLButtonElement>('.ilmt-library-filter[data-filter="all"]')!.click();
    expect(dueCard().getAttribute("aria-pressed")).toBe("false");
    expect(rows(root)).toHaveLength(3);
    view.destroy();
  });
});

describe("JSON import", () => {
  it("imports a file, reports counts, and keeps failures readable", async () => {
    const { root, view } = mountLibrary([word(1, { surface: "outlive" })], {
      importLearning: async () => ({
        ok: true,
        state: state([
          word(1, { surface: "outlive" }),
          word(2, { surface: "actual", glosses: [{ lang: "zh", meaning: "实际的", source: "translation", at: NOW }] }),
        ]),
        added: 1,
        updated: 0,
        skipped: 1,
      }),
    });
    await view.refresh();
    await openLibrary(root);

    const input = root.querySelector<HTMLInputElement>(".ilmt-library-import-input")!;
    const file = new File(['{"version":1,"words":[]}'], "vocab.json", { type: "application/json" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));

    await vi.waitFor(() => {
      expect(root.querySelector(".ilmt-library-import-status")?.textContent).toBe(
        "已导入：新增 1 个，跳过 1 个",
      );
    });
    expect(rows(root)).toHaveLength(2);

    const failing = mountLibrary([word(1)], {
      importLearning: async () => ({ ok: false, error: "invalid" }),
    });
    await failing.view.refresh();
    await openLibrary(failing.root);
    const badInput = failing.root.querySelector<HTMLInputElement>(".ilmt-library-import-input")!;
    Object.defineProperty(badInput, "files", {
      value: [new File(["oops"], "bad.json", { type: "application/json" })],
      configurable: true,
    });
    badInput.dispatchEvent(new Event("change"));
    await vi.waitFor(() => {
      expect(failing.root.querySelector(".ilmt-library-import-status")?.textContent).toBe(
        "不是有效的词库 JSON 或 CSV",
      );
    });
    view.destroy();
    failing.view.destroy();
  });
});

describe("createLibraryView", () => {
  it("renders an empty note without a state", () => {
    const controller = createLibraryView({
      now: () => NOW,
      preferredLang: () => "",
      updateWord: async () => null,
      resetWord: async () => null,
      deleteWord: async () => null,
      restoreWord: async () => null,
      download: () => {},
      importJson: async () => ({ ok: false, error: "invalid" }),
      dailyGoal: () => 20,
    });
    controller.sync(state([]));
    expect(controller.element.querySelector(".ilmt-library-empty")?.textContent).toBe(
      "没有匹配的词",
    );
  });
});
