import { describe, expect, it } from "vitest";
import {
  exportPreferencesJson,
  MAX_PREFERENCES_BACKUP_CHARS,
  parsePreferencesBackup,
  preferencesBackupFilename,
} from "../../src/shared/settings-backup";
import { DEFAULT_SETTINGS, getSettings, saveSettings } from "../../src/shared/storage";
import type { ProviderConfig, Settings } from "../../src/shared/types";

const provider: ProviderConfig = {
  id: "p1",
  name: "Secret Provider",
  kind: "custom",
  baseURL: "https://api.example.test",
  apiKey: "sk-secret-key",
  model: "m1",
  createdAt: 1,
};

function customSettings(over: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    providers: [provider],
    activeProviderId: provider.id,
    targetLang: "ja",
    concurrency: 4,
    maxRPS: 8,
    temperature: 0.3,
    triggerMode: "auto-current-site",
    siteRules: { "example.test": "never" },
    theme: "dark",
    glossaryEnabled: false,
    minParagraphLength: 25,
    contentOnly: false,
    learningLangs: ["en", "ja"],
    dailyGoal: 30,
    autoClaimOnExplain: false,
    reviewAnswerLang: "ja",
    preference: { domain: "tech", instructions: "保留术语" },
    mascot: { mode: "fixed", fixedId: "magnet", enabledIds: ["magnet"], animations: false },
    ...over,
  };
}

describe("preferences backup export", () => {
  it("exports preferences without providers, keys, or prompts", () => {
    const json = exportPreferencesJson(customSettings());
    expect(json).toContain('"kind": "ilmt-preferences"');
    expect(json).toContain('"targetLang": "ja"');
    expect(json).toContain('"dailyGoal": 30');
    expect(json).not.toContain("sk-secret-key");
    expect(json).not.toContain("Secret Provider");
    expect(json).not.toContain("apiKey");
    expect(json).not.toContain("providers");
    expect(json).not.toContain("systemPrompt");
  });

  it("names the file by local day", () => {
    expect(preferencesBackupFilename("2026-12-15")).toBe("ilmt-preferences-2026-12-15.json");
  });
});

describe("preferences backup import", () => {
  it("round-trips exported preferences into a patch without providers", () => {
    const source = customSettings();
    const parsed = parsePreferencesBackup(exportPreferencesJson(source));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.patch).toMatchObject({
      targetLang: "ja",
      concurrency: 4,
      maxRPS: 8,
      temperature: 0.3,
      triggerMode: "auto-current-site",
      siteRules: { "example.test": "never" },
      theme: "dark",
      glossaryEnabled: false,
      minParagraphLength: 25,
      contentOnly: false,
      learningLangs: ["en", "ja"],
      dailyGoal: 30,
      autoClaimOnExplain: false,
      reviewAnswerLang: "ja",
      preference: { domain: "tech", instructions: "保留术语" },
      mascot: { mode: "fixed", fixedId: "magnet", enabledIds: ["magnet"], animations: false },
    });
    expect(parsed.patch).not.toHaveProperty("providers");
    expect(parsed.patch).not.toHaveProperty("apiKey");
  });

  it("normalizes malformed values instead of trusting them", () => {
    const parsed = parsePreferencesBackup(
      JSON.stringify({
        kind: "ilmt-preferences",
        version: 1,
        settings: {
          targetLang: "  fr  ",
          concurrency: 99,
          maxRPS: 0,
          temperature: 9,
          triggerMode: "auto",
          siteRules: { "A.Test.": "never", "b.test": "bogus" },
          theme: "neon",
          minParagraphLength: -3,
          dailyGoal: 9999,
          learningLangs: ["xx", "ja", "ja"],
          mascot: { mode: "weird", enabledIds: [1, "magnet"], animations: "no" },
        },
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.patch).toMatchObject({
      targetLang: "fr",
      concurrency: 10,
      maxRPS: 1,
      temperature: 2,
      triggerMode: "auto-current-site",
      siteRules: { "a.test": "never" },
      theme: "system",
      minParagraphLength: 1,
      dailyGoal: 500,
      learningLangs: ["ja"],
      mascot: { mode: "rotate", enabledIds: ["magnet"], animations: true },
    });
  });

  it("imports into the real settings store while keeping model providers", async () => {
    await chrome.storage.local.clear();
    await saveSettings(customSettings());
    const parsed = parsePreferencesBackup(
      exportPreferencesJson(customSettings({ targetLang: "es", dailyGoal: 12 })),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const current = await getSettings();
    await saveSettings({ ...current, ...parsed.patch });
    const next = await getSettings();
    expect(next.targetLang).toBe("es");
    expect(next.dailyGoal).toBe(12);
    expect(next.providers).toEqual([provider]);
    expect(next.activeProviderId).toBe("p1");
  });

  it("rejects unrelated, empty, huge, and malformed backups", () => {
    expect(parsePreferencesBackup("  ")).toEqual({ ok: false, error: "empty" });
    expect(parsePreferencesBackup("{oops")).toEqual({ ok: false, error: "invalid" });
    expect(parsePreferencesBackup(JSON.stringify({ kind: "other", version: 1, settings: {} }))).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(
      parsePreferencesBackup(JSON.stringify({ kind: "ilmt-preferences", version: 2, settings: {} })),
    ).toEqual({ ok: false, error: "invalid" });
    expect(
      parsePreferencesBackup(
        JSON.stringify({ kind: "ilmt-preferences", version: 1, settings: { targetLang: 5 } }),
      ),
    ).toEqual({ ok: false, error: "invalid" });
    expect(parsePreferencesBackup("x".repeat(MAX_PREFERENCES_BACKUP_CHARS + 1))).toEqual({
      ok: false,
      error: "too-large",
    });
  });
});
