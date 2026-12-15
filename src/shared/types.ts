/**
 * Shared type vocabulary for the extension. Types only — no runtime logic here.
 */

/** How a provider is configured: a native preset or a user-supplied endpoint. */
export type ProviderKind = "custom" | "deepseek";

/** A user-configured OpenAI-compatible provider (spec §8.6). */
export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  baseURL: string;
  apiKey: string;
  model: string;
  /** Append `/v1` when the URL does not already end with it. Absence = true. */
  appendV1?: boolean;
  extraHeaders?: Record<string, string>;
  overrides?: {
    concurrency?: number;
    maxRPS?: number;
    temperature?: number;
    systemPrompt?: string;
  };
  createdAt: number;
  lastUsedAt?: number;
}

/** One contextual word or phrase annotation returned with a translation. */
export interface GlossaryNote {
  /** Exact source substring; validated against the source paragraph. */
  surface: string;
  /** Optional part of speech, e.g. `v.` or `n.`. */
  pos?: string;
  /** Context-specific meaning in the target language. */
  meaning: string;
  /** Optional short source example; legacy caches only, never rendered. */
  example?: string;
  /** How this word appears verbatim in the paragraph's translation. */
  translated?: string;
  /** Extra-language meanings, e.g. `{ es: "sobrevivir a" }`. */
  glosses?: Record<string, string>;
}

/** Translation domain preset; only general/tech/custom have UI in v1. */
export type DomainPreset = "general" | "tech" | "legal" | "medical" | "literary" | "custom";

/** User-owned translation preference layer (style only, never format). */
export interface TranslationPreference {
  domain: DomainPreset;
  instructions: string;
  /** Reserved: term glossary. No UI in v1. */
  terms?: Array<{ from: string; to: string }>;
}

/** How the claim effect is chosen on the hover card. */
export interface EffectSettings {
  mode: "rotate" | "fixed";
  fixedId?: string;
  /** Empty array = every registered effect. */
  enabledIds: string[];
  animations: boolean;
}

export type LearningGrade = "again" | "hard" | "good";
export type WordStatus = "learning" | "mastered";

/** Scheduling state captured before a review, so the review can be undone once. */
export interface ReviewSnapshot {
  box: number;
  dueAt: number | null;
  status: WordStatus;
  reviewsCount: number;
  correctCount: number;
  checksSinceSpot: number;
}

export interface ReviewEntry {
  at: number;
  grade: LearningGrade;
  box: number;
  spot?: boolean;
  spotCorrect?: boolean;
  termLang?: string;
  glossLang?: string;
  /** Pre-review snapshot; only the newest entry of a word keeps one. */
  before?: ReviewSnapshot;
}

/** One memorisation picture for a word, generated once and kept. */
export interface WordMnemonic {
  /** A single line of concrete imagery, capped by `MNEMONIC_MAX_CHARS`. */
  caption: string;
  lang: string;
  at: number;
}

export interface WordContext {
  /** Source sentence containing the word, capped at 240 chars. */
  sentence: string;
  pageUrl: string;
  pageTitle?: string;
  at: number;
}

export interface WordGloss {
  lang: string;
  meaning: string;
  /** translation = returned with page translation; lookup = backfilled later. */
  source: "translation" | "lookup";
  at: number;
}

export interface LearningWord {
  /** `${termLang}:${normalizeSurface(surface)}` */
  id: string;
  termLang: string;
  surface: string;
  pos?: string;
  glosses: WordGloss[];
  /** Default answer language for reviews; equals targetLang when captured. */
  glossLang: string;
  contexts: WordContext[];
  status: WordStatus;
  box: number;
  dueAt: number | null;
  mascotId?: string;
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number;
  reviews: ReviewEntry[];
  /** Absent until the review scene has asked for one; never regenerated after. */
  mnemonic?: WordMnemonic;
  reviewsCount: number;
  correctCount: number;
  checksSinceSpot: number;
}

export interface LearningStats {
  /** Local date YYYY-MM-DD; todayReviewed resets when the day changes. */
  day: string;
  todayReviewed: number;
}

export interface LearningState {
  version: 1;
  words: LearningWord[];
  stats: LearningStats;
  updatedAt: number;
}

/** Persisted global settings (spec §9). */
export interface Settings {
  providers: ProviderConfig[];
  activeProviderId: string;
  targetLang: string;
  concurrency: number;
  maxRPS: number;
  temperature: number;
  /** @deprecated Mirrors `preference.instructions`; kept readable for old code. */
  systemPrompt: string;
  /** @deprecated Derived per request; no longer written. */
  promptVersion: string;
  /** Answer language for reviews; empty = each word's captured language. */
  reviewAnswerLang?: string;
  triggerMode: "shortcut" | "auto-current-site";
  siteRules: Record<string, "auto" | "never">;
  theme: "system" | "light" | "dark";
  /** Show model-annotated words and their hover definitions. Defaults to true. */
  glossaryEnabled: boolean;
  /** Minimum trimmed paragraph length; shorter pieces are skipped. */
  minParagraphLength: number;
  /** Skip secondary page regions (asides, captions, metadata, breadcrumbs). */
  contentOnly: boolean;
  /** Languages whose pages get annotations; defaults to ["en"], max 4. */
  learningLangs: string[];
  /** Daily review target shown as progress; defaults to 20. */
  dailyGoal: number;
  /** Claim a short word/phrase automatically after an "explain" answer. */
  autoClaimOnExplain: boolean;
  /** User-owned translation style layer. */
  preference: TranslationPreference;
  /** Claim effects. The property name is legacy; the storage key never changes. */
  mascot: EffectSettings;
}

/** Per-paragraph translation state machine (spec §8.4). */
export type ParagraphStatus = "unseen" | "queued" | "inflight" | "done" | "failed" | "skipped";

/** A paragraph queued for translation (spec §8.11). */
export interface TranslateItem {
  id: string;
  text: string;
  hash: string;
}

/** Normalized provider error codes (spec §8.6). */
export type ErrorCode =
  | "auth"
  | "rate_limit"
  | "timeout"
  | "network"
  | "bad_response"
  | "aborted"
  | "unknown";

/** A model returned by `GET {baseURL}/models`. */
export interface ModelInfo {
  id: string;
  ownedBy?: string;
}

/** A single chat message sent to an OpenAI-compatible endpoint. */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Local context around the text the user selected. Source text only; injected
 * translations are stripped before this reaches the chat request.
 */
export interface SelectionContext {
  /** Nearest heading above the selection, capped by the content script. */
  heading?: string;
  /** Source text of the block containing the selection, capped and possibly windowed. */
  paragraph: string;
  /** Up to two preceding blocks, ordered oldest → nearest. */
  preceding: string[];
}

/** Page context supplied to side-panel chat (spec §8.9). */
export interface ChatContext {
  pageUrl: string;
  title: string;
  quotes: string[];
  recentParagraphs: Array<{ source: string; translation: string }>;
  selectionContext?: SelectionContext;
}

/** A persisted side-panel message (spec §9). */
export interface SessionMessage {
  role: "user" | "assistant";
  content: string;
  quote?: string;
  ts: number;
}

/** A side-panel conversation pinned to the page where it started (spec §9). */
export interface Session {
  id: string;
  tabId: number;
  pageUrl: string;
  pageTitle: string;
  createdAt: number;
  messages: SessionMessage[];
}

/** Messages sent from the content script to the background translate port. */
export type ClientToBackground =
  | { type: "translate"; requestId: string; tabId: number; items: TranslateItem[] }
  | { type: "abort"; requestId: string }
  | { type: "ping" };

/** Messages sent from the background translate port back to the content script. */
export type BackgroundToClient =
  | { type: "delta"; requestId: string; id: string; text: string }
  | {
      type: "result";
      requestId: string;
      items: Array<{ id: string; text: string; glossary?: GlossaryNote[] }>;
    }
  | { type: "error"; requestId: string; code: ErrorCode; message: string; retryable: boolean; ids: string[] }
  | { type: "finish"; requestId: string }
  | { type: "pong" }
  | { type: "page-navigated" };

/** Trusted runtime messages that ask the content script to start work. */
export interface ActivateMessage {
  type: "activate";
}

export interface AskSelectionMessage {
  type: "ask-selection";
}

export type ContentRuntimeMessage = ActivateMessage | AskSelectionMessage;

/** Ask the content script for its most recent finished translations. */
export interface RecentTranslationsMessage {
  type: "get-recent-translations";
}

export interface RecentTranslationsResponse {
  paragraphs: Array<{ source: string; translation: string }>;
}

/** Ask the background to open the extension options page (error banner action). */
export interface OpenOptionsMessage {
  type: "open-options";
}

/** Messages sent from the side panel to the background chat port. */
export type ChatClientToBackground =
  | {
      type: "chat";
      requestId: string;
      sessionId: string;
      messages: ChatMessage[];
      context: ChatContext;
      /** DeepSeek only; true omits the thinking field. */
      thinking?: boolean;
    }
  | { type: "abort"; requestId: string };

/** Messages sent from the background chat port back to the side panel. */
export type ChatBackgroundToClient =
  | { type: "delta"; requestId: string; text: string }
  | { type: "finish"; requestId: string; usage?: ChatUsage }
  | { type: "error"; requestId: string; code: ErrorCode; message: string; retryable: boolean };

/** Token usage reported when a chat response finishes. */
export interface ChatUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

/**
 * Runtime message the content script sends (via `chrome.runtime.sendMessage`)
 * to ask the background to open the side panel with a selected quote. A runtime
 * message, not a port message.
 */
export interface OpenChatMessage {
  type: "open-chat";
  text: string;
  mode: "explain" | "follow-up";
  context?: SelectionContext;
  /** Page language of the selection; lets the panel claim it without the DOM. */
  termLang?: string;
}

/** Content → background: claim a hovered word into the learning store. */
export interface LearnWordMessage {
  type: "learn-word";
  surface: string;
  /** Detected by the content script. */
  termLang: string;
  /** Equals the current target language. */
  glossLang: string;
  pos?: string;
  meaning: string;
  /** Extra-language meanings taken from `GlossaryNote.glosses`. */
  glosses?: Record<string, string>;
  sentence: string;
  pageUrl: string;
  pageTitle?: string;
  mascotId?: string;
}

export interface LearnWordResponse {
  ok: true;
  /** false = the word was already in the store. */
  created: boolean;
  /** Stable card id (`termLang:surface`); lets the panel undo the claim. */
  id?: string;
  dueAt: number | null;
  nextDueLabel: string;
}

/** Side panel → background: remove one claimed word (inline undo). */
export interface DeleteWordMessage {
  type: "delete-word";
  id: string;
}

export interface DeleteWordResponse {
  ok: boolean;
}

/** Side panel → background: rewrite one meaning without touching scheduling. */
export interface UpdateWordMessage {
  type: "update-word";
  id: string;
  meaning: string;
  glossLang?: string;
}

export type UpdateWordResponse =
  | { ok: true; word: LearningWord }
  | { ok: false };

/** Side panel → background: make a graduated word due again, keeping its history. */
export interface ResetWordMessage {
  type: "reset-word";
  id: string;
}

export type ResetWordResponse =
  | { ok: true; word: LearningWord }
  | { ok: false };

/** Side panel → background: put a just-deleted card back (library undo). */
export interface RestoreWordMessage {
  type: "restore-word";
  word: LearningWord;
}

export type RestoreWordResponse =
  | { ok: true; word: LearningWord }
  | { ok: false };

/** Side panel → background: record one self-assessment. */
export interface ReviewAnswerMessage {
  type: "review-answer";
  id: string;
  grade: LearningGrade;
  glossLang?: string;
  spot?: boolean;
  spotCorrect?: boolean;
}

export interface ReviewAnswerResponse {
  ok: true;
  word: LearningWord;
  /** The persisted stats after this answer; lets the panel tell the truth now. */
  stats?: LearningStats;
}

/** Side panel → background: undo the most recent review, at most once. */
export interface ReviewUndoMessage {
  type: "review-undo";
  id: string;
}

export type ReviewUndoFailure = "unknown-word" | "not-latest" | "unsupported" | "too-old";

export type ReviewUndoResponse =
  | { ok: true; word: LearningWord }
  /** No `reason` means a transient failure; the panel may offer a retry. */
  | { ok: false; reason?: ReviewUndoFailure };

/** Ask for the one-line picture the review scene performs. Cached per word. */
export interface MnemonicMessage {
  type: "mnemonic";
  id: string;
  /** Ask for a fresh picture even when the word already has a cached one. */
  refresh?: boolean;
}

export type MnemonicFailure = "no-provider" | "failed" | "unknown-word";

export type MnemonicResponse =
  | { ok: true; mnemonic: WordMnemonic }
  | { ok: false; reason: MnemonicFailure };

export interface GetLearningMessage {
  type: "get-learning";
}

export interface GetLearningResponse {
  ok: true;
  state: LearningState;
}

/** Side panel → background: merge a local vocabulary JSON export. */
export interface ImportLearningMessage {
  type: "import-learning";
  raw: string;
}

export type ImportLearningFailure = "too-large" | "empty" | "invalid" | "no-words";

export type ImportLearningResponse =
  | {
      ok: true;
      state: LearningState;
      added: number;
      updated: number;
      skipped: number;
    }
  | { ok: false; error: ImportLearningFailure };

/** Reserved: backfill one gloss. V1 answers `{ ok: false, reason: "not-implemented" }`. */
export interface LookupGlossMessage {
  type: "lookup-gloss";
  termLang: string;
  glossLang: string;
  surface: string;
  sentence: string;
}
