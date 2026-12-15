/**
 * Portable preferences backup. Only user-facing preferences are exported;
 * providers, API keys and legacy prompts never leave the device in this file.
 * Import validates and normalizes every field before producing a patch.
 */

import { normalizeThemePreference } from "./theme";
import {
  normalizeEffectSettings,
  normalizeLearningLangs,
  normalizePreference,
  normalizeSiteRules,
} from "./storage";
import type { Settings } from "./types";

export const PREFERENCES_BACKUP_KIND = "ilmt-preferences";
export const MAX_PREFERENCES_BACKUP_CHARS = 200_000;

type PreferenceKey =
  | "targetLang"
  | "concurrency"
  | "maxRPS"
  | "temperature"
  | "triggerMode"
  | "siteRules"
  | "theme"
  | "glossaryEnabled"
  | "minParagraphLength"
  | "contentOnly"
  | "learningLangs"
  | "dailyGoal"
  | "autoClaimOnExplain"
  | "reviewAnswerLang"
  | "preference"
  | "mascot";

export type PreferencesPatch = Pick<Settings, PreferenceKey>;

/** JSON text with a stable wrapper so unrelated JSON files are rejected. */
export function exportPreferencesJson(settings: Settings): string {
  const payload: PreferencesPatch = {
    targetLang: settings.targetLang,
    concurrency: settings.concurrency,
    maxRPS: settings.maxRPS,
    temperature: settings.temperature,
    triggerMode: settings.triggerMode,
    siteRules: settings.siteRules,
    theme: settings.theme,
    glossaryEnabled: settings.glossaryEnabled,
    minParagraphLength: settings.minParagraphLength,
    contentOnly: settings.contentOnly,
    learningLangs: settings.learningLangs,
    dailyGoal: settings.dailyGoal,
    autoClaimOnExplain: settings.autoClaimOnExplain,
    reviewAnswerLang: settings.reviewAnswerLang ?? "",
    preference: settings.preference,
    mascot: settings.mascot,
  };
  return JSON.stringify(
    { kind: PREFERENCES_BACKUP_KIND, version: 1, settings: payload },
    null,
    2,
  );
}

export function preferencesBackupFilename(day: string): string {
  return `ilmt-preferences-${day}.json`;
}

export type ParsePreferencesResult =
  | { ok: true; patch: Partial<Settings> }
  | { ok: false; error: "too-large" | "empty" | "invalid" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function intIn(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function numberIn(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, value));
}

export function parsePreferencesBackup(raw: string): ParsePreferencesResult {
  if (raw.length > MAX_PREFERENCES_BACKUP_CHARS) return { ok: false, error: "too-large" };
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { ok: false, error: "empty" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid" };
  }
  if (!isRecord(parsed) || parsed.kind !== PREFERENCES_BACKUP_KIND || parsed.version !== 1) {
    return { ok: false, error: "invalid" };
  }
  const source = parsed.settings;
  if (!isRecord(source)) return { ok: false, error: "invalid" };

  const patch: Partial<PreferencesPatch> = {};
  if (typeof source.targetLang === "string" && source.targetLang.trim()) {
    patch.targetLang = source.targetLang.trim().slice(0, 35);
  }
  const concurrency = intIn(source.concurrency, 1, 10);
  if (concurrency !== null) patch.concurrency = concurrency;
  const maxRPS = intIn(source.maxRPS, 1, 20);
  if (maxRPS !== null) patch.maxRPS = maxRPS;
  const temperature = numberIn(source.temperature, -2, 2);
  if (temperature !== null) patch.temperature = temperature;
  if (
    source.triggerMode === "shortcut" ||
    source.triggerMode === "auto-current-site" ||
    source.triggerMode === "auto"
  ) {
    patch.triggerMode =
      source.triggerMode === "shortcut" ? "shortcut" : "auto-current-site";
  }
  if (source.siteRules !== undefined) patch.siteRules = normalizeSiteRules(source.siteRules);
  if (source.theme !== undefined) patch.theme = normalizeThemePreference(source.theme);
  if (typeof source.glossaryEnabled === "boolean") {
    patch.glossaryEnabled = source.glossaryEnabled;
  }
  const minParagraphLength = intIn(source.minParagraphLength, 1, 100);
  if (minParagraphLength !== null) patch.minParagraphLength = minParagraphLength;
  if (typeof source.contentOnly === "boolean") patch.contentOnly = source.contentOnly;
  if (source.learningLangs !== undefined) {
    patch.learningLangs = normalizeLearningLangs(source.learningLangs);
  }
  const dailyGoal = intIn(source.dailyGoal, 1, 500);
  if (dailyGoal !== null) patch.dailyGoal = dailyGoal;
  if (typeof source.autoClaimOnExplain === "boolean") {
    patch.autoClaimOnExplain = source.autoClaimOnExplain;
  }
  if (typeof source.reviewAnswerLang === "string") {
    patch.reviewAnswerLang = source.reviewAnswerLang.trim().slice(0, 35);
  }
  if (source.preference !== undefined) {
    patch.preference = normalizePreference(source.preference);
  }
  if (source.mascot !== undefined) {
    patch.mascot = normalizeEffectSettings(source.mascot);
  }

  if (Object.keys(patch).length === 0) return { ok: false, error: "invalid" };
  return { ok: true, patch };
}
