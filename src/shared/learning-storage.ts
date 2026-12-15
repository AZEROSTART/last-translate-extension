import { INTERVALS_MS, applyGrade } from "./srs";
import type {
  LearnWordMessage,
  LearningGrade,
  LearningState,
  LearningWord,
  ReviewEntry,
  ReviewSnapshot,
  ReviewUndoFailure,
  WordContext,
  WordGloss,
} from "./types";

export const LEARNING_KEY = "learning";
export const MAX_WORDS = 2000;
const MAX_CONTEXTS = 3;
const MAX_REVIEWS = 10;
const MAX_SENTENCE = 240;

/** Trim, collapse whitespace, lowercase. Two surfaces match iff ids match. */
export function normalizeSurface(surface: string): string {
  return surface.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

/** A card identity: same spelling in two languages is two cards. */
export function wordId(termLang: string, surface: string): string {
  return `${termLang}:${normalizeSurface(surface)}`;
}

/** The preferred answer language, then the word's own, then the first gloss. */
export function primaryMeaning(word: LearningWord, preferred?: string): string {
  const wanted = preferred?.trim() ?? "";
  const primary =
    (wanted ? word.glosses.find((gloss) => gloss.lang === wanted) : undefined) ??
    word.glosses.find((gloss) => gloss.lang === word.glossLang) ??
    word.glosses[0];
  return primary?.meaning.trim() ?? "";
}

/** Keep a link only when it is a real web address; never run or open anything else. */
export function safeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The page label that needs no path: just the host. */
export function urlHostname(safeUrl: string): string {
  try {
    return new URL(safeUrl).hostname;
  } catch {
    return "";
  }
}

/**
 * Rewrite one meaning without touching scheduling. `glossLang` targets a
 * specific language; otherwise the card's own language wins, then the first
 * gloss, and only an empty card grows a new gloss.
 */
export function updateWordMeaning(
  state: LearningState,
  input: { id: string; meaning: string; glossLang?: string },
  now: number,
): { state: LearningState; word: LearningWord | null } {
  const meaning = input.meaning.trim();
  if (!meaning) return { state, word: null };
  const existing = state.words.find((word) => word.id === input.id);
  if (!existing) return { state, word: null };

  const preferred = input.glossLang?.trim() ?? "";
  let glosses: WordGloss[];
  if (preferred) {
    glosses = existing.glosses.some((gloss) => gloss.lang === preferred)
      ? existing.glosses.map((gloss) =>
          gloss.lang === preferred ? { ...gloss, meaning } : gloss,
        )
      : [{ lang: preferred, meaning, source: "lookup", at: now }, ...existing.glosses];
  } else {
    const ownLang = existing.glossLang;
    const ownGloss = existing.glosses.findIndex((gloss) => gloss.lang === ownLang);
    if (ownGloss >= 0) {
      glosses = existing.glosses.map((gloss, index) =>
        index === ownGloss ? { ...gloss, meaning } : gloss,
      );
    } else if (existing.glosses.length > 0) {
      glosses = existing.glosses.map((gloss, index) =>
        index === 0 ? { ...gloss, meaning } : gloss,
      );
    } else {
      glosses = [
        { lang: ownLang || "zh-CN", meaning, source: "lookup", at: now },
      ];
    }
  }

  const word: LearningWord = { ...existing, glosses, updatedAt: now };
  return {
    state: {
      ...state,
      words: state.words.map((item) => (item.id === word.id ? word : item)),
      updatedAt: now,
    },
    word,
  };
}

/**
 * Make a graduated (or scheduled) word due now again. Everything the user
 * invested — meanings, contexts, mascot, mnemonic and review history — stays.
 */
export function resetWord(
  state: LearningState,
  id: string,
  now: number,
): { state: LearningState; word: LearningWord | null } {
  const existing = state.words.find((word) => word.id === id);
  if (!existing) return { state, word: null };
  const word: LearningWord = {
    ...existing,
    status: "learning",
    box: 0,
    dueAt: now,
    updatedAt: now,
  };
  return {
    state: {
      ...state,
      words: state.words.map((item) => (item.id === word.id ? word : item)),
      updatedAt: now,
    },
    word,
  };
}

export function emptyLearningState(): LearningState {
  return {
    version: 1,
    words: [],
    stats: { day: "", todayReviewed: 0 },
    updatedAt: 0,
  };
}

/** The local calendar day (`YYYY-MM-DD`) a timestamp falls on. */
export function localDay(now: number): string {
  const date = new Date(now);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Whole local days between `day` (YYYY-MM-DD) and today: 0 = today, 1 =
 * yesterday, negative = future. Empty or impossible dates have no answer.
 * Midnight-to-midnight with rounding keeps DST from turning a day into 23/25h.
 */
export function daysSinceDay(day: string, now: number): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const then = new Date(year, month - 1, date);
  // A date like 2026-13-40 rolls over instead of failing; reject the rollover.
  if (
    then.getFullYear() !== year ||
    then.getMonth() !== month - 1 ||
    then.getDate() !== date
  ) {
    return null;
  }
  const today = new Date(now);
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((midnight.getTime() - then.getTime()) / (24 * 60 * 60 * 1000));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function parseGlosses(value: unknown): WordGloss[] {
  if (!Array.isArray(value)) return [];
  const out: WordGloss[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const lang = asString(item.lang);
    const meaning = asString(item.meaning);
    if (!lang || !meaning) continue;
    out.push({
      lang,
      meaning,
      source: item.source === "lookup" ? "lookup" : "translation",
      at: asNumber(item.at, 0),
    });
  }
  return out;
}

function parseContexts(value: unknown): WordContext[] {
  if (!Array.isArray(value)) return [];
  const out: WordContext[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const sentence = asString(item.sentence);
    const pageUrl = asString(item.pageUrl);
    if (!sentence || !pageUrl) continue;
    const context: WordContext = { sentence, pageUrl, at: asNumber(item.at, 0) };
    if (typeof item.pageTitle === "string") context.pageTitle = item.pageTitle;
    out.push(context);
  }
  return out.slice(-MAX_CONTEXTS);
}

function parseSnapshot(value: unknown): ReviewSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.box !== "number" || !Number.isFinite(value.box)) return undefined;
  const dueAt = value.dueAt;
  if (dueAt !== null && (typeof dueAt !== "number" || !Number.isFinite(dueAt))) return undefined;
  const status = value.status;
  if (status !== "learning" && status !== "mastered") return undefined;
  const counts = ["reviewsCount", "correctCount", "checksSinceSpot"] as const;
  const parsed: number[] = [];
  for (const key of counts) {
    const count = value[key];
    if (typeof count !== "number" || !Number.isFinite(count)) return undefined;
    parsed.push(count);
  }
  const [reviewsCount, correctCount, checksSinceSpot] = parsed;
  return { box: value.box, dueAt, status, reviewsCount, correctCount, checksSinceSpot };
}

function parseReviews(value: unknown): ReviewEntry[] {
  if (!Array.isArray(value)) return [];
  const out: ReviewEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const grade = item.grade;
    if (grade !== "again" && grade !== "hard" && grade !== "good") continue;
    const entry: ReviewEntry = {
      at: asNumber(item.at, 0),
      grade,
      box: asNumber(item.box, 0),
    };
    if (typeof item.spot === "boolean") entry.spot = item.spot;
    if (typeof item.spotCorrect === "boolean") entry.spotCorrect = item.spotCorrect;
    if (typeof item.termLang === "string") entry.termLang = item.termLang;
    if (typeof item.glossLang === "string") entry.glossLang = item.glossLang;
    // A broken snapshot drops the undo offer, never the entry itself.
    const before = parseSnapshot(item.before);
    if (before) entry.before = before;
    out.push(entry);
  }
  return out.slice(-MAX_REVIEWS);
}

function parseMnemonic(value: unknown): LearningWord["mnemonic"] | undefined {
  if (!isRecord(value)) return undefined;
  const caption = asString(value.caption).trim();
  if (!caption) return undefined;
  return {
    caption,
    lang: asString(value.lang) || "zh-CN",
    at: asNumber(value.at, 0),
  };
}

function parseWord(value: unknown): LearningWord | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const termLang = asString(value.termLang);
  const surface = asString(value.surface);
  const glossLang = asString(value.glossLang);
  if (!id || !termLang || !surface) return null;

  const status = value.status === "mastered" ? "mastered" : "learning";
  const word: LearningWord = {
    id,
    termLang,
    surface,
    glosses: parseGlosses(value.glosses),
    glossLang: glossLang || "zh-CN",
    contexts: parseContexts(value.contexts),
    status,
    box: asNumber(value.box, 0),
    dueAt:
      value.dueAt === null || status === "mastered"
        ? null
        : typeof value.dueAt === "number" && Number.isFinite(value.dueAt)
          ? value.dueAt
          : 0,
    createdAt: asNumber(value.createdAt, 0),
    updatedAt: asNumber(value.updatedAt, 0),
    lastSeenAt: asNumber(value.lastSeenAt, 0),
    reviews: parseReviews(value.reviews),
    reviewsCount: asNumber(value.reviewsCount, 0),
    correctCount: asNumber(value.correctCount, 0),
    checksSinceSpot: asNumber(value.checksSinceSpot, 0),
  };
  if (typeof value.pos === "string") word.pos = value.pos;
  if (typeof value.mascotId === "string") word.mascotId = value.mascotId;
  const mnemonic = parseMnemonic(value.mnemonic);
  if (mnemonic) word.mnemonic = mnemonic;
  return word;
}

/** Never throws: any malformed part falls back to a safe default. */
export function parseLearningState(raw: unknown): LearningState {
  if (!isRecord(raw)) return emptyLearningState();
  const words = Array.isArray(raw.words)
    ? raw.words.map(parseWord).filter((word): word is LearningWord => word !== null)
    : [];
  const stats = isRecord(raw.stats)
    ? {
        day: asString(raw.stats.day),
        todayReviewed: asNumber(raw.stats.todayReviewed, 0),
      }
    : { day: "", todayReviewed: 0 };
  return {
    version: 1,
    words,
    stats,
    updatedAt: asNumber(raw.updatedAt, 0),
  };
}

function mergeGlosses(
  existing: WordGloss[],
  glossLang: string,
  meaning: string,
  extra: Record<string, string> | undefined,
  now: number,
): WordGloss[] {
  const byLang = new Map<string, WordGloss>();
  for (const gloss of existing) byLang.set(gloss.lang, gloss);
  if (meaning) {
    byLang.set(glossLang, { lang: glossLang, meaning, source: "translation", at: now });
  }
  for (const [lang, value] of Object.entries(extra ?? {})) {
    if (typeof value !== "string" || !value.trim()) continue;
    byLang.set(lang, { lang, meaning: value, source: "translation", at: now });
  }
  return [...byLang.values()];
}

function mergeContexts(existing: WordContext[], incoming: WordContext): WordContext[] {
  const deduped = existing.filter((context) => context.sentence !== incoming.sentence);
  deduped.push(incoming);
  return deduped.slice(-MAX_CONTEXTS);
}

function pruneWords(words: LearningWord[]): LearningWord[] {
  if (words.length <= MAX_WORDS) return words;
  const next = [...words];
  while (next.length > MAX_WORDS) {
    const mastered = next.filter((word) => word.status === "mastered");
    const pool = mastered.length > 0 ? mastered : next;
    let oldest = 0;
    for (let i = 1; i < pool.length; i++) {
      if (pool[i].updatedAt < pool[oldest].updatedAt) oldest = i;
    }
    next.splice(next.indexOf(pool[oldest]), 1);
  }
  return next;
}

export interface MergeResult {
  state: LearningState;
  created: boolean;
  word: LearningWord;
}

/** Idempotent capture: merging never resets scheduling or the claimed mascot. */
export function mergeLearnedWord(
  state: LearningState,
  input: LearnWordMessage,
  now: number,
): MergeResult {
  const id = wordId(input.termLang, input.surface);
  const sentence = input.sentence.slice(0, MAX_SENTENCE);
  const context: WordContext = {
    sentence,
    pageUrl: input.pageUrl,
    at: now,
  };
  if (input.pageTitle) context.pageTitle = input.pageTitle;

  const existing = state.words.find((word) => word.id === id);
  if (existing) {
    const word: LearningWord = {
      ...existing,
      surface: input.surface,
      glosses: mergeGlosses(existing.glosses, input.glossLang, input.meaning, input.glosses, now),
      contexts: mergeContexts(existing.contexts, context),
      updatedAt: now,
      lastSeenAt: now,
    };
    if (input.pos) word.pos = input.pos;
    const words = state.words.map((item) => (item.id === id ? word : item));
    return {
      state: { ...state, words: pruneWords(words), updatedAt: now },
      created: false,
      word,
    };
  }

  const word: LearningWord = {
    id,
    termLang: input.termLang,
    surface: input.surface,
    glosses: mergeGlosses([], input.glossLang, input.meaning, input.glosses, now),
    glossLang: input.glossLang,
    contexts: [context],
    status: "learning",
    box: 0,
    dueAt: now + INTERVALS_MS[0],
    createdAt: now,
    updatedAt: now,
    lastSeenAt: now,
    reviews: [],
    reviewsCount: 0,
    correctCount: 0,
    checksSinceSpot: 0,
  };
  if (input.pos) word.pos = input.pos;
  if (input.mascotId) word.mascotId = input.mascotId;

  const words = pruneWords([...state.words, word]);
  return {
    state: { ...state, words, updatedAt: now },
    created: true,
    word,
  };
}

export interface AnswerInput {
  id: string;
  grade: LearningGrade;
  glossLang?: string;
  spot?: boolean;
  spotCorrect?: boolean;
}

export interface AnswerResult {
  state: LearningState;
  word: LearningWord | null;
}

/** Record one self-assessment and advance the shared box. */
export function applyReviewAnswer(
  state: LearningState,
  input: AnswerInput,
  now: number,
): AnswerResult {
  const existing = state.words.find((word) => word.id === input.id);
  if (!existing) return { state, word: null };

  const graded = applyGrade(existing, input.grade, now);
  const entry: ReviewEntry = {
    at: now,
    grade: input.grade,
    box: graded.box,
    termLang: existing.termLang,
    glossLang: input.glossLang ?? existing.glossLang,
    before: {
      box: existing.box,
      dueAt: existing.dueAt,
      status: existing.status,
      reviewsCount: existing.reviewsCount,
      correctCount: existing.correctCount,
      checksSinceSpot: existing.checksSinceSpot,
    },
  };
  if (input.spot !== undefined) entry.spot = input.spot;
  if (input.spotCorrect !== undefined) entry.spotCorrect = input.spotCorrect;

  const word: LearningWord = {
    ...existing,
    status: graded.status,
    box: graded.box,
    dueAt: graded.dueAt,
    // Exactly one snapshot per word: the newest entry keeps it, older ones lose it.
    reviews: [...existing.reviews.map(withoutSnapshot), entry].slice(-MAX_REVIEWS),
    reviewsCount: existing.reviewsCount + 1,
    correctCount: existing.correctCount + (graded.correct ? 1 : 0),
    checksSinceSpot: input.spot ? 0 : existing.checksSinceSpot + 1,
    updatedAt: now,
  };

  const day = localDay(now);
  const stats =
    state.stats.day === day
      ? { day, todayReviewed: state.stats.todayReviewed + 1 }
      : { day, todayReviewed: 1 };

  return {
    state: {
      ...state,
      words: state.words.map((item) => (item.id === word.id ? word : item)),
      stats,
      updatedAt: now,
    },
    word,
  };
}

/** How long after a review its undo stays available. Not a UI countdown. */
export const UNDO_WINDOW_MS = 10 * 60 * 1000;

export interface UndoResult {
  state: LearningState;
  word: LearningWord | null;
  reason?: ReviewUndoFailure;
}

function withoutSnapshot(entry: ReviewEntry): ReviewEntry {
  if (!entry.before) return entry;
  const { before: _previous, ...rest } = entry;
  return rest;
}

/**
 * Roll back the newest review of one word. One step only: the entry must still
 * carry the snapshot written by `applyReviewAnswer`, and must be recent.
 */
export function undoReviewAnswer(
  state: LearningState,
  input: { id: string },
  now: number,
): UndoResult {
  const existing = state.words.find((word) => word.id === input.id);
  if (!existing) return { state, word: null, reason: "unknown-word" };

  const last = existing.reviews.at(-1);
  if (!last) return { state, word: null, reason: "not-latest" };
  if (!last.before) return { state, word: null, reason: "unsupported" };
  if (now - last.at > UNDO_WINDOW_MS) return { state, word: null, reason: "too-old" };

  const before: ReviewSnapshot = last.before;
  const word: LearningWord = {
    ...existing,
    box: before.box,
    dueAt: before.dueAt,
    status: before.status,
    // Older entries already lost their snapshot; strip any legacy leftovers so
    // undoing once cannot expose a second step.
    reviews: existing.reviews.slice(0, -1).map(withoutSnapshot),
    reviewsCount: before.reviewsCount,
    correctCount: before.correctCount,
    checksSinceSpot: before.checksSinceSpot,
    updatedAt: now,
  };

  const sameDay = localDay(last.at) === localDay(now);
  const nextState: LearningState = {
    ...state,
    words: state.words.map((item) => (item.id === word.id ? word : item)),
    stats: sameDay
      ? { ...state.stats, todayReviewed: Math.max(0, state.stats.todayReviewed - 1) }
      : state.stats,
    updatedAt: now,
  };
  return { state: nextState, word };
}

export interface DeleteResult {
  state: LearningState;
  deleted: boolean;
}

/**
 * Remove one card by id. An unknown id is a no-op that keeps the same state
 * reference, so a stale undo cannot rewrite (or corrupt) the store.
 */
export function deleteWord(state: LearningState, id: string, now: number): DeleteResult {
  if (!state.words.some((word) => word.id === id)) return { state, deleted: false };
  return {
    state: {
      ...state,
      words: state.words.filter((word) => word.id !== id),
      updatedAt: now,
    },
    deleted: true,
  };
}

/**
 * Put a deleted card back exactly as it was, as long as its id is absent and
 * the store still has room. The raw payload is re-parsed through the same
 * sanitizer every stored word uses.
 */
export function restoreWord(
  state: LearningState,
  rawWord: unknown,
  now: number,
): { state: LearningState; word: LearningWord | null } {
  const parsed = parseLearningState({ version: 1, words: [rawWord] });
  const word = parsed.words[0];
  if (!word) return { state, word: null };
  if (state.words.some((item) => item.id === word.id)) return { state, word: null };
  if (state.words.length >= MAX_WORDS) return { state, word: null };
  return {
    state: { ...state, words: [...state.words, word], updatedAt: now },
    word,
  };
}

export async function getLearning(): Promise<LearningState> {
  const stored = (await chrome.storage.local.get(LEARNING_KEY))[LEARNING_KEY];
  return parseLearningState(stored);
}

export async function saveLearning(state: LearningState): Promise<void> {
  await chrome.storage.local.set({ [LEARNING_KEY]: state });
}
