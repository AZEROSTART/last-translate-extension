/**
 * Side-panel chat UI. Vanilla DOM only — no framework, no inline scripts.
 *
 * Owns the `ilmt-chat` port and the conversation state. Session logic lives in
 * `session.ts` (pure, tested); this file renders the state, wires the port, and
 * persists history under `chat.history`.
 *
 * The chat context includes the local paragraph around an explicit selection
 * (when the content script could capture it) plus the last finished
 * translations. The content script answers `get-recent-translations` with its
 * last finished records; a failed/slow fetch degrades to no paragraphs rather
 * than blocking the conversation.
 */

import { appendMessage, buildChatContext, buildChatHistory, createSession } from "./session";
import { renderMarkdown } from "./markdown";
import { exportChatFilename, formatSessionMarkdown } from "../shared/chat-export";
import { autoClaimRequest } from "../shared/auto-claim";
import { mountReview, type ReviewView } from "./review";
import { getSettings, saveSettings } from "../shared/storage";
import { getLearning } from "../shared/learning-storage";
import { dueCount } from "../shared/srs";
import { SELECTION_CONTEXT_LIMITS } from "../shared/selection-context-limits";
import { applyDocumentTheme, watchSystemTheme } from "../shared/theme";
import type {
  ChatBackgroundToClient,
  ChatClientToBackground,
  ChatContext,
  ChatMessage,
  DeleteWordMessage,
  DeleteWordResponse,
  ErrorCode,
  LearnWordResponse,
  OpenOptionsMessage,
  RecentTranslationsMessage,
  SelectionContext,
  Session,
  SessionMessage,
  Settings,
} from "../shared/types";
import cssText from "../styles/panel.css?inline";
import themeCss from "../styles/theme.css?inline";

const HISTORY_KEY = "chat.history";
const PENDING_QUOTE_KEY = "chat.pendingQuote";
const MAX_SESSIONS = 10;
const CONTEXT_NOTE = "参考选中段落与已翻译内容";

/** Minimal port surface this module touches; defaulted to `chrome.runtime`. */
interface ChatPort {
  postMessage(message: ChatClientToBackground): void;
  onMessage: { addListener(listener: (message: ChatBackgroundToClient) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  disconnect(): void;
}

interface PendingQuote {
  text: string;
  mode: "explain" | "follow-up";
  /** Tab that requested the panel; used when the initial active-tab query races. */
  tabId?: number;
  context?: SelectionContext;
  termLang?: string;
}

interface ActiveTab {
  id: number;
  url: string;
  title: string;
}

type RecentParagraph = { source: string; translation: string };

/** How long the panel waits for the content script before sending anyway. */
const RECENT_TIMEOUT_MS = 500;
const EXPLAIN_QUESTION = "这是什么意思？";
const CHINESE_ERRORS: Record<ErrorCode, string> = {
  auth: "鉴权失败，请检查 API key",
  rate_limit: "请求过于频繁，请稍后重试",
  timeout: "请求超时",
  network: "网络错误",
  bad_response: "模型返回异常",
  aborted: "已取消",
  unknown: "请求失败",
};

const scope = globalThis as typeof globalThis & {
  __ilmtPanel?: {
    ready: Promise<void>;
    session: Session | null;
    streaming: boolean;
  };
};

// --- module state ---
let started = false;
let session: Session | null = null;
let sessions: Session[] = [];
let port: ChatPort | null = null;
let currentRequestId: string | null = null;
let streaming = false;
let activeTab: ActiveTab | null = null;
let pendingQuote: PendingQuote | null = null;
let lastRequest: {
  text: string;
  quote?: string;
  selectionContext?: SelectionContext;
  termLang?: string;
  explain?: boolean;
} | null = null;
let panelSettings: Settings | null = null;
let requestIdCounter = 0;
let thinkingEnabled = false;

// --- DOM refs ---
let root: HTMLElement;
let msgList: HTMLElement;
let input: HTMLTextAreaElement;
let sendBtn: HTMLButtonElement;
let stopBtn: HTMLButtonElement;
let banner: HTMLElement;
let bannerTitle: HTMLElement;
let bannerButton: HTMLButtonElement;
let quoteChip: HTMLElement;
let quoteTextEl: HTMLElement;
let providerSelect: HTMLSelectElement;
let providerModel: HTMLElement;
let thinkingToggle: HTMLLabelElement;
let thinkingInput: HTMLInputElement;
let providerSettingsBtn: HTMLButtonElement;
let providerNewSession: HTMLButtonElement;
let providerExport: HTMLButtonElement;
let providerHistory: HTMLButtonElement;
let historyPanel: HTMLElement;
let historyList: HTMLElement;
let historySearch: HTMLInputElement;
let historyClear: HTMLButtonElement;
let historyOpen = false;
let historyQuery = "";
let confirmingClearHistory = false;
let confirmingHistoryId: string | null = null;
let assistantEl: HTMLElement | null = null;

// --- view switching (chat | review) ---
let chatView: HTMLElement;
let reviewView: HTMLElement;
let chatTab: HTMLButtonElement;
let reviewTab: HTMLButtonElement;
let review: ReviewView | null = null;
let dueReviews = 0;

let resolveReady!: () => void;
const ready = new Promise<void>((resolve) => (resolveReady = resolve));
scope.__ilmtPanel = {
  ready,
  get session() {
    return session;
  },
  get streaming() {
    return streaming;
  },
};

export function runPanel(): Promise<void> {
  if (started) return ready;
  started = true;
  void start();
  return ready;
}

async function start(): Promise<void> {
  document.documentElement.dataset.theme = "quantum";
  applyDocumentTheme(document, "system");
  buildDom();
  injectStyles();
  void refreshDueReviews();
  await loadPanelSettings();
  watchSystemTheme(window, () => {
    applyDocumentTheme(document, panelSettings?.theme ?? "system");
  });
  sessions = await loadSessions();
  const quote = await readPendingQuote();
  await refreshActiveTab();
  // Opening the side panel can race the first `tabs.query`: the panel may not
  // be attached to the window yet, so the query returns no active tab. The
  // background already recorded the requesting tab alongside the quote, so
  // resolve that tab directly instead of losing the explain request.
  const quoteTab = quote?.tabId !== undefined ? await getTab(quote.tabId) : null;
  if (quoteTab) activeTab = quoteTab;
  const tab = activeTab;
  session = findSession(sessions, tab?.id, tab?.url ?? "") ?? (tab ? createSession(tab.url, tab.title, tab.id) : createSession("", "", 0));
  renderAll();
  updateBanner();
  connectPort();
  wireTabs();
  wireStorage();
  // Consume the popup's review request before the quote: if both exist, the
  // explicit quote is the more specific intent and must land on Chat.
  await consumePendingReview();
  applyPendingQuote(quote);
  resolveReady();
}

/** The popup asks for the review view via `storage.session`; consume it once. */
async function consumePendingReview(): Promise<void> {
  try {
    const session = chrome.storage.session;
    if (!session) return;
    const stored = await session.get("reviewPending");
    if (!stored?.reviewPending) return;
    await session.remove("reviewPending");
    showView("review");
  } catch {
    // No session storage or a firewall on it: chat is a safe default.
  }
}

/** Best-effort clear of a consumed review request; never throws into a listener. */
function clearPendingReview(): void {
  try {
    const removal = chrome.storage.session?.remove("reviewPending");
    if (removal && typeof removal.catch === "function") void removal.catch(() => {});
  } catch {
    // Session storage is unavailable in this host.
  }
}

// --- DOM construction ---

function buildDom(): void {
  root = document.getElementById("root") ?? document.body;
  root.replaceChildren();

  const tabs = document.createElement("div");
  tabs.className = "panel-tabs";
  tabs.setAttribute("role", "tablist");
  chatTab = document.createElement("button");
  chatTab.type = "button";
  chatTab.className = "panel-tab is-active";
  chatTab.dataset.view = "chat";
  chatTab.setAttribute("role", "tab");
  chatTab.setAttribute("aria-selected", "true");
  chatTab.textContent = "对话";
  chatTab.addEventListener("click", () => showView("chat"));
  reviewTab = document.createElement("button");
  reviewTab.type = "button";
  reviewTab.className = "panel-tab";
  reviewTab.dataset.view = "review";
  reviewTab.setAttribute("role", "tab");
  reviewTab.setAttribute("aria-selected", "false");
  reviewTab.textContent = "复习";
  reviewTab.addEventListener("click", () => showView("review"));
  tabs.append(chatTab, reviewTab);
  root.appendChild(tabs);

  chatView = document.createElement("div");
  chatView.className = "panel-view panel-view--chat";

  const note = document.createElement("div");
  note.className = "context-note";
  note.textContent = CONTEXT_NOTE;
  chatView.appendChild(note);

  banner = document.createElement("div");
  banner.className = "banner";
  banner.hidden = true;
  bannerTitle = document.createElement("span");
  bannerTitle.className = "banner-title";
  bannerButton = document.createElement("button");
  bannerButton.type = "button";
  bannerButton.className = "banner-action";
  bannerButton.textContent = "针对新页面开新会话";
  bannerButton.addEventListener("click", handleNewSession);
  banner.append(bannerTitle, bannerButton);
  chatView.appendChild(banner);

  quoteChip = document.createElement("div");
  quoteChip.className = "quote-chip";
  quoteChip.hidden = true;
  quoteTextEl = document.createElement("span");
  quoteTextEl.className = "quote-chip-text";
  const quoteRemove = document.createElement("button");
  quoteRemove.type = "button";
  quoteRemove.className = "quote-chip-remove";
  quoteRemove.textContent = "×";
  quoteRemove.setAttribute("aria-label", "清除引用");
  quoteRemove.addEventListener("click", clearQuoteChip);
  quoteChip.append(quoteTextEl, quoteRemove);
  chatView.appendChild(quoteChip);

  const providerBar = document.createElement("div");
  providerBar.className = "provider-bar";
  providerSelect = document.createElement("select");
  providerSelect.className = "provider-select";
  providerSelect.setAttribute("aria-label", "选择模型提供商");
  providerSelect.addEventListener("change", handleProviderChange);
  providerModel = document.createElement("span");
  providerModel.className = "provider-model";

  thinkingToggle = document.createElement("label");
  thinkingToggle.className = "thinking-toggle";
  thinkingToggle.hidden = true;
  thinkingToggle.title = "仅影响聊天；默认关闭";

  thinkingInput = document.createElement("input");
  thinkingInput.type = "checkbox";
  thinkingInput.className = "thinking-input";
  thinkingInput.checked = false;
  thinkingInput.addEventListener("change", () => {
    thinkingEnabled = thinkingInput.checked;
  });

  const thinkingText = document.createElement("span");
  thinkingText.textContent = "思考模式";
  thinkingToggle.append(thinkingInput, thinkingText);

  providerSettingsBtn = document.createElement("button");
  providerSettingsBtn.type = "button";
  providerSettingsBtn.className = "provider-settings";
  providerSettingsBtn.textContent = "设置";
  providerSettingsBtn.hidden = true;
  providerSettingsBtn.addEventListener("click", handleOpenOptions);

  providerNewSession = document.createElement("button");
  providerNewSession.type = "button";
  providerNewSession.className = "provider-new-session";
  providerNewSession.textContent = "新会话";
  providerNewSession.addEventListener("click", handleManualNewSession);

  providerHistory = document.createElement("button");
  providerHistory.type = "button";
  providerHistory.className = "provider-history";
  providerHistory.textContent = "历史";
  providerHistory.setAttribute("aria-expanded", "false");
  providerHistory.addEventListener("click", () => toggleHistory());

  providerExport = document.createElement("button");
  providerExport.type = "button";
  providerExport.className = "provider-export";
  providerExport.textContent = "导出";
  providerExport.title = "导出当前对话为 Markdown";
  providerExport.addEventListener("click", () => exportCurrentSession());

  providerBar.append(
    providerSelect,
    providerModel,
    thinkingToggle,
    providerSettingsBtn,
    providerHistory,
    providerExport,
    providerNewSession,
  );
  chatView.appendChild(providerBar);

  historyPanel = document.createElement("div");
  historyPanel.className = "history-panel";
  historyPanel.hidden = true;
  historyPanel.setAttribute("role", "dialog");
  historyPanel.setAttribute("aria-label", "历史会话");
  const historyHead = document.createElement("div");
  historyHead.className = "history-head";
  const historyTitle = document.createElement("span");
  historyTitle.className = "history-title";
  historyTitle.textContent = "历史会话";
  historyClear = document.createElement("button");
  historyClear.type = "button";
  historyClear.className = "history-clear";
  historyClear.textContent = "清空历史";
  historyClear.hidden = true;
  historyClear.addEventListener("click", () => void clearAllHistory());
  const historyClose = document.createElement("button");
  historyClose.type = "button";
  historyClose.className = "history-close";
  historyClose.textContent = "关闭";
  historyClose.addEventListener("click", () => toggleHistory(false));
  historyHead.append(historyTitle, historyClear, historyClose);
  historySearch = document.createElement("input");
  historySearch.type = "search";
  historySearch.className = "history-search";
  historySearch.placeholder = "搜索标题、网址或对话内容";
  historySearch.setAttribute("aria-label", "搜索历史会话");
  historySearch.autocomplete = "off";
  historySearch.addEventListener("input", () => {
    historyQuery = historySearch.value;
    confirmingHistoryId = null;
    renderHistory();
  });
  historyList = document.createElement("div");
  historyList.className = "history-list";
  historyPanel.append(historyHead, historySearch, historyList);
  chatView.appendChild(historyPanel);

  msgList = document.createElement("div");
  msgList.className = "msg-list";
  chatView.appendChild(msgList);

  const composer = document.createElement("div");
  composer.className = "composer";
  input = document.createElement("textarea");
  input.className = "composer-input";
  input.placeholder = "输入问题…";
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  });
  sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "composer-send";
  sendBtn.textContent = "发送";
  sendBtn.addEventListener("click", handleSend);
  stopBtn = document.createElement("button");
  stopBtn.type = "button";
  stopBtn.className = "composer-stop";
  stopBtn.textContent = "停止";
  stopBtn.hidden = true;
  stopBtn.addEventListener("click", handleStop);
  composer.append(input, sendBtn, stopBtn);
  chatView.appendChild(composer);

  reviewView = document.createElement("div");
  reviewView.className = "panel-view panel-view--review";
  reviewView.hidden = true;
  reviewView.setAttribute("role", "tabpanel");

  root.append(chatView, reviewView);
}

function showView(view: "chat" | "review"): void {
  const isReview = view === "review";
  chatView.hidden = isReview;
  reviewView.hidden = !isReview;
  chatTab.classList.toggle("is-active", !isReview);
  reviewTab.classList.toggle("is-active", isReview);
  chatTab.setAttribute("aria-selected", String(!isReview));
  reviewTab.setAttribute("aria-selected", String(isReview));

  if (isReview) {
    if (!review) {
      review = mountReview(reviewView, {
        defaultGlossLang: () => panelSettings?.reviewAnswerLang ?? "",
        dailyGoal: () => panelSettings?.dailyGoal ?? 20,
      });
    }
    void review.refresh();
  }
}

/** Count today's due cards and reflect it on the review tab. */
async function refreshDueReviews(): Promise<void> {
  try {
    const state = await getLearning();
    dueReviews = dueCount(state.words, Date.now());
  } catch {
    dueReviews = 0;
  }
  reviewTab.textContent = dueReviews > 0 ? `复习 (${dueReviews})` : "复习";
}

function injectStyles(): void {
  if (document.querySelector("style[data-ilmt-panel]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-ilmt-panel", "");
  style.textContent = themeCss + cssText;
  (document.head ?? document.documentElement).appendChild(style);
}

function renderAll(): void {
  msgList.replaceChildren();
  assistantEl = null;
  if (!session || session.messages.length === 0) {
    renderChatEmpty();
    updateNewSessionButton();
    return;
  }

  const lastIndex = session.messages.length - 1;
  session.messages.forEach((message, index) => {
    const isStreaming = streaming && index === lastIndex && message.role === "assistant";
    const el = renderMessage(message, { isStreaming });
    msgList.appendChild(el);
    if (message.role === "assistant") assistantEl = el.querySelector(".msg-body");
  });
  updateNewSessionButton();
  msgList.scrollTop = msgList.scrollHeight;
}

function renderChatEmpty(): void {
  const empty = document.createElement("div");
  empty.className = "chat-empty";
  const primary = document.createElement("p");
  primary.className = "chat-empty-primary";
  primary.textContent = "选中文字点「解释」或按 ⌥Q，也可以直接提问";
  const secondary = document.createElement("p");
  secondary.className = "chat-empty-secondary";
  secondary.textContent = "当前页面的标题与已译段落会自动作为上下文";
  empty.append(primary, secondary);
  msgList.appendChild(empty);
}

function renderMessage(
  message: SessionMessage,
  options: { isStreaming?: boolean } = {},
): HTMLElement {
  const el = document.createElement("div");
  el.className = `msg msg--${message.role}`;
  if (message.quote) {
    const quote = document.createElement("div");
    quote.className = "msg-quote";
    quote.textContent = message.quote;
    el.appendChild(quote);
  }
  const body = document.createElement("div");
  body.className = "msg-body";
  if (message.role === "assistant") {
    body.replaceChildren(renderMarkdown(message.content));
  } else {
    body.textContent = message.content;
  }
  el.appendChild(body);

  if (message.role === "assistant" && !options.isStreaming) {
    ensureCopyButton(el, message.content);
  }
  return el;
}

/** Add the copy affordance once, with a transient success/failure label. */
function ensureCopyButton(msgEl: HTMLElement, rawContent: string): void {
  if (rawContent.trim().length === 0) return;
  if (msgEl.querySelector(".msg-copy")) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "msg-copy";
  button.textContent = "复制";

  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  const flash = (label: string): void => {
    if (resetTimer !== null) clearTimeout(resetTimer);
    button.textContent = label;
    resetTimer = setTimeout(() => {
      resetTimer = null;
      button.textContent = "复制";
    }, 1500);
  };

  button.addEventListener("click", () => {
    if (resetTimer !== null) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    try {
      const clipboard = navigator.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        flash("复制失败");
        return;
      }
      const result = clipboard.writeText(rawContent);
      if (result && typeof result.then === "function") {
        void result.then(
          () => flash("已复制"),
          () => flash("复制失败"),
        );
      } else {
        flash("已复制");
      }
    } catch {
      flash("复制失败");
    }
  });

  msgEl.appendChild(button);
}

function updateNewSessionButton(): void {
  providerNewSession.disabled = streaming || !session || session.messages.length === 0;
  if (providerHistory) providerHistory.disabled = streaming;
  if (providerExport) {
    providerExport.disabled = streaming || !session || session.messages.length === 0;
  }
}

/** Write the open conversation to a local Markdown file; never touches the network. */
function exportCurrentSession(): void {
  if (!session || session.messages.length === 0 || streaming) return;
  const now = Date.now();
  const content = formatSessionMarkdown(session, now);
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = exportChatFilename(now);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// --- provider switcher (spec §8.9) ---

async function loadPanelSettings(): Promise<void> {
  try {
    panelSettings = await getSettings();
  } catch {
    panelSettings = null;
  }
  applyDocumentTheme(document, panelSettings?.theme ?? "system");
  renderProviderBar();
}

function renderProviderBar(): void {
  const providers = panelSettings?.providers ?? [];
  if (providers.length === 0) {
    providerSelect.replaceChildren();
    providerSelect.hidden = true;
    providerSettingsBtn.hidden = false;
    providerModel.textContent = "尚未配置模型";
    thinkingToggle.hidden = true;
    return;
  }

  const configured = panelSettings?.activeProviderId ?? "";
  const activeId = providers.some((provider) => provider.id === configured)
    ? configured
    : providers[0].id;

  const options = providers.map((provider) => {
    const option = document.createElement("option");
    option.value = provider.id;
    option.textContent = provider.name || provider.id;
    return option;
  });
  providerSelect.replaceChildren(...options);
  providerSelect.value = activeId;
  providerSelect.hidden = false;
  providerSettingsBtn.hidden = true;

  const active = providers.find((provider) => provider.id === activeId);
  providerModel.textContent = active?.model ?? "";
  thinkingToggle.hidden = active?.kind !== "deepseek";
  thinkingInput.checked = thinkingEnabled;
}

function handleProviderChange(): void {
  if (!panelSettings) return;
  const provider = panelSettings.providers.find((candidate) => candidate.id === providerSelect.value);
  if (!provider) return;

  panelSettings = { ...panelSettings, activeProviderId: provider.id };
  // Update the read-only label immediately; the write is best-effort.
  providerModel.textContent = provider.model;
  void saveSettings(panelSettings).catch(() => {
    void refreshSettingsFromStorage();
  });
}

async function refreshSettingsFromStorage(): Promise<void> {
  try {
    panelSettings = await getSettings();
  } catch {
    return;
  }
  applyDocumentTheme(document, panelSettings.theme);
  renderProviderBar();
}

function handleOpenOptions(): void {
  try {
    const pending = chrome.runtime.sendMessage({ type: "open-options" } satisfies OpenOptionsMessage);
    if (pending && typeof pending.catch === "function") {
      void pending.catch(() => {});
    }
  } catch {
    // Nothing to open; never surface this in the panel.
  }
}

// --- quoting ---

function showQuoteChip(): void {
  if (!pendingQuote) return;
  quoteTextEl.textContent = pendingQuote.text;
  quoteChip.hidden = false;
}

function clearQuoteChip(): void {
  pendingQuote = null;
  quoteTextEl.textContent = "";
  quoteChip.hidden = true;
}

function parseSelectionContext(value: unknown): SelectionContext | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as { heading?: unknown; paragraph?: unknown; preceding?: unknown };
  if (typeof raw.paragraph !== "string") return undefined;

  const paragraph = raw.paragraph.trim().slice(0, SELECTION_CONTEXT_LIMITS.paragraph);
  if (!paragraph) return undefined;

  const heading =
    typeof raw.heading === "string"
      ? raw.heading.trim().slice(0, SELECTION_CONTEXT_LIMITS.heading)
      : "";
  const preceding = Array.isArray(raw.preceding)
    ? raw.preceding
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().slice(0, SELECTION_CONTEXT_LIMITS.preceding))
        .filter(Boolean)
        .slice(0, SELECTION_CONTEXT_LIMITS.precedingBlocks)
    : [];

  return {
    ...(heading ? { heading } : {}),
    paragraph,
    preceding,
  };
}

function parsePendingQuote(value: unknown): PendingQuote | null {
  if (!value || typeof value !== "object") return null;
  const quote = value as {
    text?: unknown;
    mode?: unknown;
    tabId?: unknown;
    context?: unknown;
    termLang?: unknown;
  };
  if (typeof quote.text !== "string" || quote.text.trim() === "") return null;
  const tabId =
    typeof quote.tabId === "number" && Number.isInteger(quote.tabId) && quote.tabId > 0
      ? quote.tabId
      : undefined;
  const context = parseSelectionContext(quote.context);
  const termLang =
    typeof quote.termLang === "string" && quote.termLang.trim() ? quote.termLang : undefined;
  return {
    text: quote.text,
    mode: quote.mode === "follow-up" ? "follow-up" : "explain",
    ...(tabId !== undefined ? { tabId } : {}),
    ...(context ? { context } : {}),
    ...(termLang ? { termLang } : {}),
  };
}

async function readPendingQuote(): Promise<PendingQuote | null> {
  let quote: PendingQuote | null = null;
  try {
    const stored = await chrome.storage.local.get(PENDING_QUOTE_KEY);
    quote = parsePendingQuote(stored[PENDING_QUOTE_KEY]);
  } catch {
    // Unreadable storage: proceed without a pending quote.
  }
  try {
    await chrome.storage.local.remove(PENDING_QUOTE_KEY);
  } catch {
    // Best-effort clear; a stale quote is harmless.
  }
  return quote;
}

/**
 * Explain requests are sent immediately; follow-ups become an editable
 * composer prefill. When the panel has no live session/tab (or is busy) the
 * quote is offered as a prefill rather than dropped.
 */
function applyPendingQuote(quote: PendingQuote | null): void {
  if (!quote) return;
  // A selection-driven quote always belongs to the conversation, even when the
  // user was looking at the review tab a moment ago.
  showView("chat");

  const canAutoSend =
    !!session &&
    !!activeTab &&
    session.tabId > 0 &&
    activeTab.id === session.tabId &&
    (quote.tabId === undefined || quote.tabId === session.tabId) &&
    !streaming;

  if (quote.mode === "explain" && canAutoSend) {
    clearQuoteChip();
    input.value = "";
    void sendRequest({
      text: EXPLAIN_QUESTION,
      quote: quote.text,
      selectionContext: quote.context,
      termLang: quote.termLang,
      explain: true,
      appendUser: true,
    });
    return;
  }

  pendingQuote = {
    text: quote.text,
    mode: quote.mode,
    ...(quote.tabId !== undefined ? { tabId: quote.tabId } : {}),
    ...(quote.context ? { context: quote.context } : {}),
    ...(quote.termLang ? { termLang: quote.termLang } : {}),
  };
  showQuoteChip();
  input.value = quote.text;
}

function wireStorage(): void {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    // The popup routes to Review through session storage; consume the flag and
    // switch immediately, without waiting for a panel reload.
    if (areaName === "session") {
      if (changes.reviewPending?.newValue) {
        clearPendingReview();
        showView("review");
      }
      return;
    }

    if (areaName !== "local") return;

    const pending = changes[PENDING_QUOTE_KEY];
    if (pending) {
      const quote = parsePendingQuote(pending.newValue);
      if (quote) {
        void chrome.storage.local
          .remove(PENDING_QUOTE_KEY)
          .catch(() => {
            // A stale quote is harmless; never leave the panel blocked.
          });
        applyPendingQuote(quote);
      }
    }

    if (changes.settings) void refreshSettingsFromStorage();

    if (changes.learning) {
      void refreshDueReviews();
      void review?.refresh();
    }
  });
}

// --- active tab / page pinning ---

async function refreshActiveTab(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const first = tabs[0];
    if (first && first.id !== undefined) {
      activeTab = { id: first.id, url: first.url ?? "", title: first.title ?? "" };
      updateBanner();
    }
  } catch {
    // No active tab accessible: leave the banner state unchanged.
  }
}

/** Resolve the tab recorded with a pending quote; a closed tab is null. */
async function getTab(tabId: number): Promise<ActiveTab | null> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.id === undefined) return null;
    return { id: tab.id, url: tab.url ?? "", title: tab.title ?? "" };
  } catch {
    return null;
  }
}

function wireTabs(): void {
  chrome.tabs.onActivated.addListener(() => {
    void refreshActiveTab();
  });
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (tab.active && (changeInfo.status === "complete" || changeInfo.url)) {
      void refreshActiveTab();
    }
  });
  // SPA history changes do not always surface as `tabs.onUpdated` URL changes.
  // The panel has the `webNavigation` permission, so it can observe the same
  // navigation signal the background forwards to content scripts.
  const nav = chrome.webNavigation;
  nav?.onCommitted?.addListener((details) => {
    if (details.frameId === 0) void refreshActiveTab();
  });
  nav?.onHistoryStateUpdated?.addListener((details) => {
    if (details.frameId === 0) void refreshActiveTab();
  });
}

/**
 * The session is still pinned to the active tab, but that tab has navigated to
 * a different URL. The conversation stays, yet its page context no longer
 * describes what the user is looking at.
 */
function isContextStale(): boolean {
  return (
    !!activeTab &&
    !!session &&
    session.pageUrl !== "" &&
    activeTab.id === session.tabId &&
    activeTab.url !== session.pageUrl
  );
}

function updateBanner(): void {
  const switched = !!activeTab && !!session && activeTab.id !== session.tabId;
  const stale = !switched && isContextStale();
  banner.hidden = !switched && !stale;
  bannerButton.disabled = streaming;
  if (switched) {
    const label = activeTab!.title || activeTab!.url;
    bannerTitle.textContent = label ? `当前页面已切换：${label}` : "当前页面已切换";
  } else if (stale) {
    bannerTitle.textContent = "上下文已失效";
  }
}

function handleNewSession(): void {
  const tab = activeTab;
  // Never swap sessions under an in-flight response: the new (empty) session
  // would swallow the remaining deltas and lose the partial answer.
  if (!tab || streaming) return;
  persistHistory();
  // In the stale state the tab still holds the old session id. Reusing it would
  // keep the panel pinned to a page the user has already left, so start a fresh
  // session against the page that is active now.
  const existing = isContextStale() ? null : findSession(sessions, tab.id, tab.url);
  session = existing ?? createSession(tab.url, tab.title, tab.id);
  renderAll();
  updateBanner();
}

/** Toolbar "新会话": persist the old conversation and start a blank one. */
function handleManualNewSession(): void {
  if (!session || streaming) return;
  persistHistory();
  const tab = activeTab;
  const url = tab?.url ?? session.pageUrl;
  const title = tab?.title ?? session.pageTitle;
  const tabId = tab?.id ?? session.tabId;
  session = createSession(url, title, tabId);
  lastRequest = null;
  clearQuoteChip();
  removeError();
  renderAll();
  updateBanner();
}

// --- conversation history (chat.history, max 10 sessions) ---

function sessionLastTs(item: Session): number {
  return item.messages.at(-1)?.ts ?? item.createdAt;
}

function historyTimeLabel(ts: number): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hours}:${minutes}`;
  return `${date.getMonth() + 1}/${date.getDate()} ${hours}:${minutes}`;
}

function historyPreview(item: Session): string {
  const first = item.messages.find((message) => message.content.trim());
  if (!first) return "空会话";
  const text = first.content.replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

function toggleHistory(open = !historyOpen): void {
  if (streaming) return;
  if (open && !historyOpen) {
    historyQuery = "";
    historySearch.value = "";
  }
  historyOpen = open;
  confirmingHistoryId = null;
  confirmingClearHistory = false;
  historyPanel.hidden = !historyOpen;
  providerHistory.setAttribute("aria-expanded", String(historyOpen));
  if (historyOpen) renderHistory();
}

/** Title, URL, or any message body; case-insensitive substring. */
function historyMatches(item: Session, needle: string): boolean {
  if ((item.pageTitle ?? "").toLocaleLowerCase().includes(needle)) return true;
  if (item.pageUrl.toLocaleLowerCase().includes(needle)) return true;
  return item.messages.some((message) =>
    message.content.toLocaleLowerCase().includes(needle),
  );
}

function renderHistory(): void {
  historyList.replaceChildren();
  const saved = sessions.filter((item) => item.messages.length > 0);
  historyClear.hidden = saved.length === 0;
  historyClear.textContent = confirmingClearHistory ? "确认清空" : "清空历史";
  historyClear.classList.toggle("danger", confirmingClearHistory);
  const needle = historyQuery.trim().toLocaleLowerCase();
  const items = saved
    .filter((item) => !needle || historyMatches(item, needle))
    .sort((a, b) => sessionLastTs(b) - sessionLastTs(a));
  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = saved.length === 0 ? "还没有历史会话" : "没有匹配的会话";
    historyList.appendChild(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "history-item";
    row.dataset.sessionId = item.id;
    if (session?.id === item.id) row.classList.add("is-current");

    const open = document.createElement("button");
    open.type = "button";
    open.className = "history-open";
    const title = document.createElement("span");
    title.className = "history-item-title";
    title.textContent = item.pageTitle?.trim() || item.pageUrl || "未命名页面";
    const preview = document.createElement("span");
    preview.className = "history-item-preview";
    preview.textContent = historyPreview(item);
    const meta = document.createElement("span");
    meta.className = "history-item-meta";
    meta.textContent = `${historyTimeLabel(sessionLastTs(item))} · ${item.messages.length} 条`;
    open.append(title, preview, meta);
    open.addEventListener("click", () => openHistorySession(item.id));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "history-delete";
    const confirming = confirmingHistoryId === item.id;
    remove.textContent = confirming ? "确认删除" : "删除";
    if (confirming) remove.classList.add("danger");
    remove.addEventListener("click", () => {
      confirmingClearHistory = false;
      if (confirmingHistoryId !== item.id) {
        confirmingHistoryId = item.id;
        renderHistory();
        return;
      }
      void deleteHistorySession(item.id);
    });

    row.append(open, remove);
    historyList.appendChild(row);
  }
}

function openHistorySession(id: string): void {
  if (streaming) return;
  const target = sessions.find((item) => item.id === id);
  if (!target) return;
  if (session?.id === target.id) {
    toggleHistory(false);
    return;
  }
  persistHistory();
  const selected = sessions.find((item) => item.id === id) ?? target;
  session = selected;
  lastRequest = null;
  clearQuoteChip();
  removeError();
  toggleHistory(false);
  renderAll();
  updateBanner();
  updateNewSessionButton();
}

async function deleteHistorySession(id: string): Promise<void> {
  if (streaming) return;
  sessions = sessions.filter((item) => item.id !== id);
  confirmingHistoryId = null;
  confirmingClearHistory = false;
  try {
    await chrome.storage.local.set({ [HISTORY_KEY]: sessions });
  } catch {
    // The in-memory list is still consistent if storage is unavailable.
  }
  if (session?.id === id) {
    const tab = activeTab;
    session = tab
      ? findSession(sessions, tab.id, tab.url) ?? createSession(tab.url, tab.title, tab.id)
      : createSession("", "", 0);
    lastRequest = null;
    clearQuoteChip();
    removeError();
    renderAll();
    updateBanner();
  }
  if (historyOpen) renderHistory();
  updateNewSessionButton();
}

/** Two-step wipe of the saved archive; the conversation on screen stays put. */
async function clearAllHistory(): Promise<void> {
  if (streaming) return;
  confirmingHistoryId = null;
  if (!confirmingClearHistory) {
    confirmingClearHistory = true;
    renderHistory();
    return;
  }
  confirmingClearHistory = false;
  sessions = [];
  historyQuery = "";
  historySearch.value = "";
  try {
    await chrome.storage.local.set({ [HISTORY_KEY]: [] });
  } catch {
    // The in-memory archive is already empty.
  }
  renderHistory();
}

// --- send / stream / abort ---

function handleSend(): void {
  const text = input.value.trim();
  const quote = pendingQuote?.text;
  const selectionContext = pendingQuote?.context;
  // A typed follow-up must never auto-claim, even when it carries a quote. An
  // explain quote still auto-claims when it is sent from the chip: the request
  // originated from 划词「解释」, auto-send was just blocked.
  const termLang = pendingQuote?.termLang;
  const explain = pendingQuote?.mode === "explain" ? true : undefined;
  if (!text || streaming) return;
  clearQuoteChip();
  input.value = "";
  void sendRequest({ text, quote, selectionContext, termLang, explain, appendUser: true });
}

interface SendRequestOptions {
  text: string;
  quote?: string;
  selectionContext?: SelectionContext;
  termLang?: string;
  /** Only the explain auto-send path sets this; it gates auto-claim. */
  explain?: boolean;
  /** Retry keeps the existing user turn; a fresh send appends one. */
  appendUser: boolean;
}

async function sendRequest(options: SendRequestOptions): Promise<void> {
  const { text, quote, selectionContext, termLang, explain, appendUser } = options;
  if (!session || streaming) return;

  const now = Date.now();
  // Set the guard before the first await so a double click cannot start a
  // second request while the recent-paragraph fetch is pending.
  streaming = true;
  lastRequest = { text, quote, selectionContext, termLang, explain };
  setInputEnabled(false);

  if (appendUser) {
    session = appendMessage(session, { role: "user", content: text, quote, ts: now });
  }
  renderAll();
  persistHistory();

  // Once the pinned page navigates away, never keep injecting the old page's
  // title/URL/paragraphs. The conversation itself is preserved.
  const recentParagraphs = isContextStale() ? [] : await fetchRecentParagraphs(session.tabId);

  const messages: ChatMessage[] = buildChatHistory(session.messages);
  const context: ChatContext = isContextStale()
    ? { pageUrl: "", title: "", quotes: quote ? [quote] : [], recentParagraphs: [] }
    : buildChatContext(session, quote ? [quote] : [], recentParagraphs, selectionContext);
  session = appendMessage(session, { role: "assistant", content: "", ts: now + 1 });
  renderAll();
  persistHistory();

  const requestId = newRequestId();
  currentRequestId = requestId;

  send({ type: "chat", requestId, sessionId: session.id, messages, context, thinking: thinkingEnabled });
}

/**
 * Ask the loaded content script for its last finished translations. A missing
 * receiver, a slow answer, or a malformed payload all degrade to an empty list
 * so chat never waits on page state.
 */
function fetchRecentParagraphs(tabId: number): Promise<RecentParagraph[]> {
  if (tabId <= 0) return Promise.resolve([]);

  return new Promise((resolve) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const finish = (paragraphs: RecentParagraph[]): void => {
      if (settled) return;
      settled = true;
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      resolve(paragraphs);
    };

    timeoutId = setTimeout(() => finish([]), RECENT_TIMEOUT_MS);

    let response: Promise<unknown>;
    try {
      response = chrome.tabs.sendMessage(tabId, {
        type: "get-recent-translations",
      } satisfies RecentTranslationsMessage);
    } catch {
      finish([]);
      return;
    }

    Promise.resolve(response).then(
      (value) => finish(extractRecentParagraphs(value)),
      () => finish([]),
    );
  });
}

function extractRecentParagraphs(value: unknown): RecentParagraph[] {
  if (!value || typeof value !== "object") return [];
  const paragraphs = (value as { paragraphs?: unknown }).paragraphs;
  if (!Array.isArray(paragraphs) || !paragraphs.every(isRecentParagraph)) return [];
  return paragraphs;
}

function isRecentParagraph(value: unknown): value is RecentParagraph {
  if (!value || typeof value !== "object") return false;
  const paragraph = value as { source?: unknown; translation?: unknown };
  return typeof paragraph.source === "string" && typeof paragraph.translation === "string";
}

function handleStop(): void {
  const requestId = currentRequestId;
  if (!requestId) return;
  currentRequestId = null;
  streaming = false;
  const targetMsgEl = (assistantEl?.closest(".msg") as HTMLElement | null) ?? null;
  const rawContent = session?.messages.at(-1)?.content ?? "";
  assistantEl = null;
  send({ type: "abort", requestId });
  persistHistory();
  if (targetMsgEl) ensureCopyButton(targetMsgEl, rawContent);
  showError("已中断，重新发送", "重新发送");
  setInputEnabled(true);
}

function handleRetry(): void {
  removeError();
  if (!session || streaming || !lastRequest) return;
  const request = lastRequest;

  // Drop the failed/partial assistant turn and keep the original user turn
  // exactly once. `sendRequest` then sends history without an empty assistant
  // placeholder and appends a fresh one for the new stream.
  const messages = session.messages.slice();
  while (messages.length > 0 && messages.at(-1)!.role === "assistant") messages.pop();
  if (!messages.some((message) => message.role === "user")) {
    messages.push({ role: "user", content: request.text, quote: request.quote, ts: Date.now() });
  }
  session = { ...session, messages };
  renderAll();
  persistHistory();

  void sendRequest({
    text: request.text,
    quote: request.quote,
    selectionContext: request.selectionContext,
    ...(request.termLang ? { termLang: request.termLang } : {}),
    explain: request.explain,
    appendUser: false,
  });
}

function setInputEnabled(enabled: boolean): void {
  input.disabled = !enabled;
  sendBtn.hidden = !enabled;
  stopBtn.hidden = enabled;
  updateNewSessionButton();
  updateBanner();
}

function showError(message: string, actionLabel: string): void {
  removeError();
  const el = document.createElement("div");
  el.className = "error-block";
  const text = document.createElement("span");
  text.className = "error-text";
  text.textContent = message;
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "error-retry";
  retry.textContent = actionLabel;
  retry.addEventListener("click", handleRetry);
  el.append(text, retry);
  msgList.appendChild(el);
  msgList.scrollTop = msgList.scrollHeight;
}

function removeError(): void {
  msgList.querySelectorAll(".error-block").forEach((el) => el.remove());
}

// --- port routing ---

function connectPort(): void {
  try {
    port = chrome.runtime.connect({ name: "ilmt-chat" }) as unknown as ChatPort;
    port.onMessage.addListener(route);
    port.onDisconnect.addListener(handleDisconnect);
  } catch {
    port = null;
  }
}

function send(message: ChatClientToBackground): void {
  if (!port) connectPort();
  if (!port) {
    handleConnectionError();
    return;
  }
  try {
    port.postMessage(message);
  } catch {
    handleConnectionError();
  }
}

function route(raw: ChatBackgroundToClient): void {
  switch (raw.type) {
    case "delta":
      handleDelta(raw);
      break;
    case "finish":
      handleFinish(raw);
      break;
    case "error":
      handleError(raw);
      break;
    default:
      break;
  }
}

function handleDelta(message: Extract<ChatBackgroundToClient, { type: "delta" }>): void {
  if (message.requestId !== currentRequestId || !session) return;
  const last = session.messages.at(-1);
  if (!last || last.role !== "assistant") return;
  const content = last.content + message.text;
  session = replaceLastMessage(session, content);
  // Rendered synchronously as Markdown so streamed bold/code appears at once.
  if (assistantEl) assistantEl.replaceChildren(renderMarkdown(content));
}

function handleFinish(message: Extract<ChatBackgroundToClient, { type: "finish" }>): void {
  if (message.requestId !== currentRequestId) return;
  currentRequestId = null;
  streaming = false;
  // Anchor the inline claim pill to the answer that just finished, not to
  // whatever message happens to be last when the claim round-trip returns.
  const targetMsgEl = (assistantEl?.closest(".msg") as HTMLElement | null) ?? null;
  const rawContent = session?.messages.at(-1)?.content ?? "";
  assistantEl = null;
  persistHistory();
  // Append the copy button directly (never rebuild the list mid-turn) so the
  // v7 claim pill lands beneath it.
  if (targetMsgEl) ensureCopyButton(targetMsgEl, rawContent);
  setInputEnabled(true);
  void autoClaimExplanation(targetMsgEl);
}

/** After an "explain" answer, quietly claim short words/phrases. */
async function autoClaimExplanation(targetMsgEl: HTMLElement | null): Promise<void> {
  const request = lastRequest;
  const current = session;
  if (!request?.explain || !request.quote || !current || !panelSettings) return;
  if (panelSettings.autoClaimOnExplain === false) return;
  const answer = current.messages.at(-1);
  if (!answer || answer.role !== "assistant") return;

  const message = autoClaimRequest({
    quote: request.quote,
    termLang: request.termLang,
    answer: answer.content,
    paragraph: request.selectionContext?.paragraph,
    pageUrl: current.pageUrl,
    pageTitle: current.pageTitle,
    glossLang: panelSettings.targetLang,
    learningLangs: panelSettings.learningLangs,
  });
  if (!message) return;

  const sessionId = current.id;
  try {
    const response = (await chrome.runtime.sendMessage(message)) as LearnWordResponse | undefined;
    // The answer may have been replaced (new send, new session, retry) while
    // the claim was in flight; an undo pill on the wrong bubble is worse than
    // showing none.
    if (
      !response?.ok ||
      !response.created ||
      typeof response.id !== "string" ||
      !response.id ||
      !targetMsgEl?.isConnected ||
      session?.id !== sessionId ||
      lastRequest !== request ||
      streaming
    ) {
      return;
    }
    appendClaimPill(targetMsgEl, message.surface, response.id);
  } catch {
    // Auto-claim is a convenience; never interrupt the conversation.
    console.debug("auto-claim failed");
  }
}

/** Inline "已收录 … 撤销" chip on the assistant turn that caused the claim. */
function appendClaimPill(msgEl: HTMLElement, surface: string, id: string): void {
  const pill = document.createElement("div");
  pill.className = "msg-claim-pill";
  pill.setAttribute("role", "status");

  const text = document.createElement("span");
  text.className = "msg-claim-pill-text";
  text.textContent = `已收录「${surface}」`;

  const undo = document.createElement("button");
  undo.type = "button";
  undo.className = "msg-claim-pill-undo";
  undo.textContent = "撤销";

  let undoing = false;
  undo.addEventListener("click", () => {
    if (undoing) return;
    undoing = true;
    undo.disabled = true;
    void (async () => {
      try {
        const response = (await chrome.runtime.sendMessage({
          type: "delete-word",
          id,
        } satisfies DeleteWordMessage)) as DeleteWordResponse | undefined;
        if (response?.ok) {
          text.textContent = "已撤回收录";
          undo.remove();
          return;
        }
        text.textContent = "撤销失败";
      } catch {
        text.textContent = "撤销失败";
      }
      // Failure is retryable: release the lock and re-enable the button.
      undoing = false;
      undo.disabled = false;
    })();
  });

  pill.append(text, undo);
  msgEl.appendChild(pill);
}

function handleError(message: Extract<ChatBackgroundToClient, { type: "error" }>): void {
  if (message.requestId !== currentRequestId) return;
  currentRequestId = null;
  streaming = false;
  const targetMsgEl = (assistantEl?.closest(".msg") as HTMLElement | null) ?? null;
  const rawContent = session?.messages.at(-1)?.content ?? "";
  assistantEl = null;
  persistHistory();
  if (targetMsgEl) ensureCopyButton(targetMsgEl, rawContent);
  // The provider's raw message is English and can leak internals; show only
  // the normalized Chinese copy (the dispatch layer already logs failures).
  showError(CHINESE_ERRORS[message.code] ?? CHINESE_ERRORS.unknown, "重新发送");
  setInputEnabled(true);
}

function handleDisconnect(): void {
  port = null;
  if (!streaming) return;
  streaming = false;
  currentRequestId = null;
  const targetMsgEl = (assistantEl?.closest(".msg") as HTMLElement | null) ?? null;
  const rawContent = session?.messages.at(-1)?.content ?? "";
  assistantEl = null;
  persistHistory();
  if (targetMsgEl) ensureCopyButton(targetMsgEl, rawContent);
  showError("已中断，重新发送", "重新发送");
  setInputEnabled(true);
}

function handleConnectionError(): void {
  if (!streaming) return;
  streaming = false;
  currentRequestId = null;
  const targetMsgEl = (assistantEl?.closest(".msg") as HTMLElement | null) ?? null;
  const rawContent = session?.messages.at(-1)?.content ?? "";
  assistantEl = null;
  if (targetMsgEl) ensureCopyButton(targetMsgEl, rawContent);
  showError("连接失败", "重新发送");
  setInputEnabled(true);
}

// --- history persistence ---

async function loadSessions(): Promise<Session[]> {
  try {
    const stored = await chrome.storage.local.get(HISTORY_KEY);
    const value = stored[HISTORY_KEY];
    if (Array.isArray(value)) return value.filter(isSession);
  } catch {
    // Unreadable storage: start with no history.
  }
  return [];
}

function persistHistory(): void {
  if (!session || session.messages.length === 0) return;
  upsertSession(session);
  chrome.storage.local.set({ [HISTORY_KEY]: sessions }).catch(() => {});
}

/** Insert/update the session at the front of the list and prune the oldest. */
function upsertSession(s: Session): void {
  const rest = sessions.filter((x) => x.id !== s.id);
  sessions = [s, ...rest].slice(0, MAX_SESSIONS);
}

// --- small helpers ---

function findSession(list: Session[], tabId: number | undefined, pageUrl: string): Session | null {
  if (tabId === undefined) return null;
  return list.find((s) => s.tabId === tabId && s.pageUrl === pageUrl) ?? null;
}

function isSession(value: unknown): value is Session {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return typeof s.id === "string" && typeof s.tabId === "number" && Array.isArray(s.messages);
}

function replaceLastMessage(s: Session, content: string): Session {
  const messages = s.messages.slice();
  const last = messages.at(-1);
  if (!last) return s;
  messages[messages.length - 1] = { ...last, content };
  return { ...s, messages };
}

function newRequestId(): string {
  return `c_${Date.now()}_${++requestIdCounter}`;
}

// Auto-run on load.
void runPanel();
