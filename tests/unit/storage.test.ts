import { describe, it, expect, beforeEach } from "vitest";
import { DEFAULT_SETTINGS, getSettings, parseSiteRuleHost, saveSettings, upsertProvider, removeProvider, getActiveProvider, resetPreferencesToDefaults, resolveSiteRule } from "../../src/shared/storage";

beforeEach(() => chrome.storage.local.clear());

describe("settings storage", () => {
  it("returns defaults when empty", async () => {
    const s = await getSettings();
    expect(s.targetLang).toBe("zh-CN");
    expect(s.concurrency).toBe(3);
    expect(s.maxRPS).toBe(5);
    expect(s.providers).toEqual([]);
    expect(s.triggerMode).toBe("shortcut");
    expect(s.glossaryEnabled).toBe(true);
  });

  it("resolves exact site rules before parent domains and ignores TLD-only rules", () => {
    const rules = {
      "example.test": "auto" as const,
      "news.example.test": "never" as const,
      "com": "never" as const,
    };
    expect(resolveSiteRule(rules, "news.example.test")).toEqual({
      host: "news.example.test",
      rule: "never",
      exact: true,
    });
    expect(resolveSiteRule(rules, "m.news.example.test")).toEqual({
      host: "news.example.test",
      rule: "never",
      exact: false,
    });
    expect(resolveSiteRule(rules, "blog.example.test")).toEqual({
      host: "example.test",
      rule: "auto",
      exact: false,
    });
    expect(resolveSiteRule(rules, "a.b.com")).toBeNull();
    expect(resolveSiteRule(rules, "")).toBeNull();
    expect(resolveSiteRule({ "WWW.Example.Test.": "auto" as const }, "www.example.test")).toBeNull();
  });

  it("reads a rule host from a bare host, a URL, or a wildcard", () => {
    expect(parseSiteRuleHost("Example.COM")).toBe("example.com");
    expect(parseSiteRuleHost("  news.example.com  ")).toBe("news.example.com");
    expect(parseSiteRuleHost("*.example.com")).toBe("example.com");
    expect(parseSiteRuleHost("https://News.Example.com:8443/path?q=1")).toBe(
      "news.example.com",
    );
    expect(parseSiteRuleHost("example.com/path")).toBe("example.com");
    expect(parseSiteRuleHost("example.com.")).toBe("example.com");
    expect(parseSiteRuleHost("localhost")).toBe("localhost");
    expect(parseSiteRuleHost("")).toBeNull();
    expect(parseSiteRuleHost("   ")).toBeNull();
    expect(parseSiteRuleHost("not a host")).toBeNull();
    expect(parseSiteRuleHost("-bad.example.com")).toBeNull();
    expect(parseSiteRuleHost("foo..bar")).toBeNull();
    expect(parseSiteRuleHost("ftp://")).toBeNull();
  });

  it("normalizes site rule hosts to lowercase without trailing dots", async () => {
    await chrome.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, siteRules: { "A.Example.Test.": "never" } },
    });
    expect((await getSettings()).siteRules).toEqual({ "a.example.test": "never" });
  });

  it("resets preferences to defaults while preserving providers", () => {
    const current = {
      ...DEFAULT_SETTINGS,
      providers: [{ id: "p", name: "P", kind: "custom" as const, baseURL: "https://x", apiKey: "k", model: "m", createdAt: 1 }],
      activeProviderId: "p",
      targetLang: "ja",
      theme: "dark" as const,
      dailyGoal: 5,
      siteRules: { "a.test": "never" as const },
      autoClaimOnExplain: false,
      learningLangs: ["ja"],
      preference: { domain: "tech" as const, instructions: "x" },
      mascot: { mode: "fixed" as const, fixedId: "magnet", enabledIds: ["magnet"], animations: false },
    };
    const next = resetPreferencesToDefaults(current);
    expect(next.providers).toEqual(current.providers);
    expect(next.providers[0]).not.toBe(current.providers[0]);
    expect(next.activeProviderId).toBe("p");
    expect(next.targetLang).toBe("zh-CN");
    expect(next.theme).toBe("system");
    expect(next.dailyGoal).toBe(20);
    expect(next.siteRules).toEqual({});
    expect(next.autoClaimOnExplain).toBe(true);
    expect(next.learningLangs).toEqual(["en"]);
    expect(next.preference).toEqual({ domain: "general", instructions: "" });
    expect(next.mascot).toEqual({ mode: "rotate", enabledIds: [], animations: true });
    expect(current.targetLang).toBe("ja");
  });

  it("defaults the daily goal to 20 and clamps malformed values", async () => {
    expect((await getSettings()).dailyGoal).toBe(20);
    await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, dailyGoal: 35 } });
    expect((await getSettings()).dailyGoal).toBe(35);
    for (const bad of [0, -5, "30", Number.NaN]) {
      await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, dailyGoal: bad } });
      expect((await getSettings()).dailyGoal).toBe(20);
    }
    await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, dailyGoal: 9999 } });
    expect((await getSettings()).dailyGoal).toBe(500);
  });

  it("defaults to a 10-character minimum and content-only translation", async () => {
    const s = await getSettings();
    expect(s.minParagraphLength).toBe(10);
    expect(s.contentOnly).toBe(true);
  });

  it("preserves valid granularity settings", async () => {
    await chrome.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, minParagraphLength: 4, contentOnly: false },
    });
    const s = await getSettings();
    expect(s.minParagraphLength).toBe(4);
    expect(s.contentOnly).toBe(false);
  });

  it("normalizes invalid granularity settings", async () => {
    await chrome.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, minParagraphLength: "20", contentOnly: "yes" },
    });
    let s = await getSettings();
    expect(s.minParagraphLength).toBe(10);
    expect(s.contentOnly).toBe(true);

    await chrome.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, minParagraphLength: 0, contentOnly: false },
    });
    s = await getSettings();
    expect(s.minParagraphLength).toBe(1);

    await chrome.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, minParagraphLength: 250 },
    });
    s = await getSettings();
    expect(s.minParagraphLength).toBe(100);
  });

  it("preserves an explicit glossaryEnabled false", async () => {
    await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, glossaryEnabled: false } });
    expect((await getSettings()).glossaryEnabled).toBe(false);
  });

  it("normalizes a non-boolean glossaryEnabled to the default", async () => {
    await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, glossaryEnabled: "yes" } });
    expect((await getSettings()).glossaryEnabled).toBe(true);
  });

  it("defaults autoClaimOnExplain to true for a fresh store", async () => {
    expect((await getSettings()).autoClaimOnExplain).toBe(true);
  });

  it("preserves an explicit autoClaimOnExplain false", async () => {
    await chrome.storage.local.set({ settings: { autoClaimOnExplain: false } });
    expect((await getSettings()).autoClaimOnExplain).toBe(false);
  });

  it("turns autoClaimOnExplain on when the stored value is missing or malformed", async () => {
    await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, autoClaimOnExplain: "no" } });
    expect((await getSettings()).autoClaimOnExplain).toBe(true);
  });

  it("round-trips providers and keeps the active one", async () => {
    await saveSettings(DEFAULT_SETTINGS);
    await upsertProvider({ id: "a", name: "网关", kind: "custom", baseURL: "https://x.test", apiKey: "k", model: "m", createdAt: 1 });
    const s = await getSettings();
    expect(s.providers).toHaveLength(1);
    expect(getActiveProvider(s)?.id).toBe("a");
  });

  it("removes a provider and clears active when it was active", async () => {
    await saveSettings(DEFAULT_SETTINGS);
    await upsertProvider({ id: "a", name: "A", kind: "custom", baseURL: "u", apiKey: "k", model: "m", createdAt: 1 });
    await removeProvider("a");
    const s = await getSettings();
    expect(s.providers).toEqual([]);
    expect(s.activeProviderId).toBe("");
  });

  it("fills missing fields from defaults instead of returning undefined", async () => {
    await chrome.storage.local.set({ settings: { targetLang: "ja" } });
    const s = await getSettings();
    expect(s.targetLang).toBe("ja");
    expect(s.maxRPS).toBe(5);
  });

  it("defaults learning settings", async () => {
    const s = await getSettings();
    expect(s.learningLangs).toEqual(["en"]);
    expect(s.preference).toEqual({ domain: "general", instructions: "" });
    expect(s.mascot).toEqual({ mode: "rotate", enabledIds: [], animations: true });
  });

  it("migrates a user-edited system prompt into custom instructions", async () => {
    const legacy = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    delete legacy.preference;
    await chrome.storage.local.set({
      settings: { ...legacy, systemPrompt: "尽量口语化，别用术语" },
    });
    const s = await getSettings();
    expect(s.preference.domain).toBe("custom");
    expect(s.preference.instructions).toBe("尽量口语化，别用术语");
  });

  it("migrates the legacy default prompt to general", async () => {
    const legacy = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    delete legacy.preference;
    await chrome.storage.local.set({ settings: legacy });
    const s = await getSettings();
    expect(s.preference).toEqual({ domain: "general", instructions: "" });
  });

  it("keeps a stored preference and drops unknown languages", async () => {
    await chrome.storage.local.set({
      settings: {
        ...DEFAULT_SETTINGS,
        preference: { domain: "tech", instructions: "保留英文术语" },
        learningLangs: ["en", "xx", "es", "fr", "ja", "de"],
      },
    });
    const s = await getSettings();
    expect(s.preference.domain).toBe("tech");
    expect(s.learningLangs).toEqual(["en", "es", "fr", "ja"]);
  });

  it("preserves unknown stored keys while merging over defaults", async () => {
    await chrome.storage.local.set({ settings: { targetLang: "ko", futureOption: true } });
    const s = (await getSettings()) as typeof DEFAULT_SETTINGS & { futureOption: boolean };
    expect(s.targetLang).toBe("ko");
    expect(s.futureOption).toBe(true);
  });

  it("normalizes missing and unknown provider kinds to custom", async () => {
    await chrome.storage.local.set({
      settings: {
        ...DEFAULT_SETTINGS,
        providers: [
          { id: "a", name: "A", baseURL: "u", apiKey: "k", model: "m", createdAt: 1 },
          { id: "b", name: "B", kind: "legacy", baseURL: "u", apiKey: "k", model: "m", createdAt: 2 },
          { id: "c", name: "C", kind: "deepseek", baseURL: "https://api.deepseek.com", apiKey: "k", model: "deepseek-flash", createdAt: 3 },
        ],
      },
    });

    const s = await getSettings();
    expect(s.providers.map((p) => p.kind)).toEqual(["custom", "custom", "deepseek"]);
    expect(s.providers[2]).toMatchObject({ name: "C", baseURL: "https://api.deepseek.com" });
  });
});
