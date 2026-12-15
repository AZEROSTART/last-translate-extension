/**
 * Vocabulary import: read the JSON written by `exportLearningJson` (or a bare
 * array of words) back into the store. Nothing is trusted: every word goes
 * through `parseLearningState`, ids are re-derived from language + surface, and
 * an existing card only changes when the imported copy is strictly newer.
 */

import {
  MAX_WORDS,
  parseLearningState,
  wordId,
} from "./learning-storage";
import type { LearningState, LearningWord } from "./types";

/** The same ceiling as a single exported file; keeps a pasted blob bounded. */
export const MAX_LEARNING_IMPORT_CHARS = 1_000_000;

export interface ParsedLearningImport {
  state: LearningState;
  /** Number of entries in the file that failed validation or duplicated an id. */
  skipped: number;
  /** Number of valid, deduplicated words. */
  total: number;
}

export type ParseLearningImportResult =
  | { ok: true; value: ParsedLearningImport }
  | { ok: false; error: "too-large" | "empty" | "invalid" | "no-words" };

export interface MergedLearningImport {
  state: LearningState;
  added: number;
  updated: number;
  skipped: number;
}

/**
 * Validate raw JSON from a local file. Accepts the exported `LearningState`
 * shape and a plain array of words; anything else is rejected with a stable
 * error code the UI can translate.
 */
export function parseLearningImport(raw: string): ParseLearningImportResult {
  if (raw.length > MAX_LEARNING_IMPORT_CHARS) return { ok: false, error: "too-large" };
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { ok: false, error: "empty" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid" };
  }

  let root: unknown;
  if (Array.isArray(parsed)) {
    root = { version: 1, words: parsed };
  } else if (parsed && typeof parsed === "object") {
    if (!Array.isArray((parsed as { words?: unknown }).words)) return { ok: false, error: "invalid" };
    root = parsed;
  } else {
    return { ok: false, error: "invalid" };
  }

  const rawWords = (root as { words: unknown[] }).words;
  const parsedState = parseLearningState(root);
  const byId = new Map<string, LearningWord>();
  for (const word of parsedState.words) {
    const normalized = { ...word, id: wordId(word.termLang, word.surface) };
    byId.set(normalized.id, normalized);
  }
  const words = [...byId.values()];
  if (words.length === 0) return { ok: false, error: "no-words" };

  return {
    ok: true,
    value: {
      state: { ...parsedState, words },
      skipped: Math.max(0, rawWords.length - words.length),
      total: words.length,
    },
  };
}

function mergeGlosses(
  newer: LearningWord,
  older: LearningWord,
): LearningWord["glosses"] {
  const byLang = new Map(older.glosses.map((gloss) => [gloss.lang, gloss]));
  for (const gloss of newer.glosses) byLang.set(gloss.lang, gloss);
  return [...byLang.values()];
}

function mergeContexts(
  newer: LearningWord,
  older: LearningWord,
): LearningWord["contexts"] {
  const seen = new Set<string>();
  const unique = [...older.contexts, ...newer.contexts].filter((context) => {
    const key = `${context.sentence}\u0000${context.pageUrl}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  unique.sort((a, b) => a.at - b.at);
  return unique.slice(-3);
}

/**
 * Merge imported cards into the live store. New ids are appended; an existing
 * id is replaced only when the imported card has a strictly newer
 * `updatedAt` (same timestamp = skip), with missing glosses/contexts carried
 * over from the current card. The result never exceeds `MAX_WORDS`.
 */
export function mergeImportedLearning(
  current: LearningState,
  incoming: LearningState,
  now: number,
  fileSkipped = 0,
): MergedLearningImport {
  const before = new Map(current.words.map((word) => [word.id, word]));
  const wordsById = new Map(current.words.map((word) => [word.id, word]));
  let skipped = fileSkipped;

  for (const word of incoming.words) {
    const old = before.get(word.id);
    if (!old) {
      wordsById.set(word.id, word);
      continue;
    }
    if (word.updatedAt <= old.updatedAt) {
      skipped += 1;
      continue;
    }
    wordsById.set(word.id, {
      ...word,
      glosses: mergeGlosses(word, old),
      contexts: mergeContexts(word, old),
      createdAt:
        old.createdAt > 0 && word.createdAt > 0
          ? Math.min(word.createdAt, old.createdAt)
          : word.createdAt || old.createdAt,
      updatedAt: word.updatedAt,
    });
  }

  let words = [...wordsById.values()];
  while (words.length > MAX_WORDS) {
    const mastered = words.filter((word) => word.status === "mastered");
    const pool = mastered.length > 0 ? mastered : words;
    let oldest = 0;
    for (let i = 1; i < pool.length; i += 1) {
      if (pool[i].updatedAt < pool[oldest].updatedAt) oldest = i;
    }
    const removeId = pool[oldest].id;
    words = words.filter((word) => word.id !== removeId);
  }

  let added = 0;
  let updated = 0;
  for (const word of words) {
    const old = before.get(word.id);
    if (!old) added += 1;
    else if (old !== word) updated += 1;
  }

  return {
    state: { ...current, words, updatedAt: now },
    added,
    updated,
    skipped,
  };
}
