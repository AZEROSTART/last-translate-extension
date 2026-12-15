import { describe, expect, it } from "vitest";
import {
  MAX_LEARNING_IMPORT_CHARS,
  mergeImportedLearning,
  parseLearningImport,
} from "../../src/shared/learning-import";
import { emptyLearningState } from "../../src/shared/learning-storage";
import { exportLearningCsv, exportLearningJson } from "../../src/shared/learning-export";
import type { LearningState, LearningWord } from "../../src/shared/types";

const NOW = 1_700_000_000_000;

function word(over: Partial<LearningWord> = {}): LearningWord {
  return {
    id: "en:outlive",
    termLang: "en",
    surface: "outlive",
    pos: "v.",
    glosses: [{ lang: "zh", meaning: "比…久", source: "translation", at: NOW }],
    glossLang: "zh",
    contexts: [
      { sentence: "Small tools outlive their makers.", pageUrl: "https://a.test/", at: NOW },
    ],
    status: "learning",
    box: 2,
    dueAt: NOW + 1000,
    createdAt: NOW - 5000,
    updatedAt: NOW,
    lastSeenAt: NOW,
    reviews: [],
    reviewsCount: 2,
    correctCount: 2,
    checksSinceSpot: 2,
    ...over,
  };
}

function state(words: LearningWord[]): LearningState {
  return { version: 1, words, stats: { day: "", todayReviewed: 0 }, updatedAt: NOW };
}

describe("parseLearningImport", () => {
  it("accepts an exported JSON state and a bare array", () => {
    const exported = exportLearningJson(state([word()]));
    const fromState = parseLearningImport(exported);
    expect(fromState.ok).toBe(true);
    if (fromState.ok) {
      expect(fromState.value.state.words).toHaveLength(1);
      expect(fromState.value.skipped).toBe(0);
      expect(fromState.value.total).toBe(1);
    }

    const fromArray = parseLearningImport(JSON.stringify([word()]));
    expect(fromArray.ok).toBe(true);
  });

  it("strips a BOM and reports invalid or duplicate entries as skipped", () => {
    const result = parseLearningImport(
      `\uFEFF${JSON.stringify({
        version: 1,
        words: [word(), word(), { nonsense: true }, null],
      })}`,
    );
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.value.state.words).toHaveLength(1);
      expect(result.value.skipped).toBe(3);
    }
  });

  it("normalizes the card id from language and surface", () => {
    const result = parseLearningImport(JSON.stringify([word({ id: "legacy-id" })]));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.state.words[0].id).toBe("en:outlive");
  });

  it("rejects empty, oversized, malformed and wordless input", () => {
    expect(parseLearningImport("   ")).toEqual({ ok: false, error: "empty" });
    expect(parseLearningImport("{not json")).toEqual({ ok: false, error: "invalid" });
    expect(parseLearningImport('{"version":1}')).toEqual({ ok: false, error: "invalid" });
    expect(parseLearningImport("[]")).toEqual({ ok: false, error: "no-words" });
    expect(parseLearningImport("x".repeat(MAX_LEARNING_IMPORT_CHARS + 1))).toEqual({
      ok: false,
      error: "too-large",
    });
  });
});

describe("CSV import", () => {
  it("round-trips its own CSV export, including quoting and contexts", () => {
    const original = [
      word({
        surface: "say, \"yes\"",
        pos: "phr.",
        glosses: [{ lang: "zh", meaning: "回答是", source: "translation", at: NOW }],
        contexts: [
          {
            sentence: "One, two\nthree",
            pageUrl: "https://a.test/?x=1,y=2",
            pageTitle: "A",
            at: NOW,
          },
        ],
      }),
      word({
        id: "en:kept",
        surface: "kept",
        status: "mastered",
        box: 5,
        dueAt: null,
        contexts: [],
      }),
    ];
    const csv = exportLearningCsv(original);
    const parsed = parseLearningImport(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const words = parsed.value.state.words;
    expect(words).toHaveLength(2);
    expect(words[0]).toMatchObject({
      id: "en:say, \"yes\"",
      surface: "say, \"yes\"",
      pos: "phr.",
      glossLang: "zh",
      glosses: [{ meaning: "回答是" }],
      status: "learning",
    });
    expect(words[0].contexts[0]).toMatchObject({
      sentence: "One, two\nthree",
      pageUrl: "https://a.test/?x=1,y=2",
    });
    expect(words[1]).toMatchObject({ surface: "kept", status: "mastered", box: 5, dueAt: null });
  });

  it("keeps the chosen gloss language, box, due time and review counts", () => {
    const original = [
      word({
        surface: "outlive",
        glossLang: "zh",
        glosses: [
          { lang: "zh", meaning: "比…久", source: "translation", at: NOW },
          { lang: "es", meaning: "sobrevivir", source: "translation", at: NOW },
        ],
        box: 3,
        dueAt: NOW + 86_400_000,
        reviewsCount: 7,
        correctCount: 5,
      }),
    ];
    const parsed = parseLearningImport(exportLearningCsv(original, "es"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.state.words[0]).toMatchObject({
      surface: "outlive",
      glossLang: "es",
      glosses: [{ lang: "es", meaning: "sobrevivir" }],
      box: 3,
      dueAt: NOW + 86_400_000,
      reviewsCount: 7,
      correctCount: 5,
    });
  });

  it("undoes the CSV formula guard and skips incomplete or duplicate rows", () => {
    const csv = [
      "word,meaning,language",
      "'=SUM(A1),公式,en",
      "dup,一,en",
      "dup,二,en",
      ",缺词,en",
      "missing,,",
    ].join("\r\n");
    const parsed = parseLearningImport(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.state.words.map((item) => item.surface)).toEqual(["=SUM(A1)", "dup"]);
    expect(parsed.value.state.words[1].glosses[0].meaning).toBe("二");
    expect(parsed.value.skipped).toBe(3);
  });

  it("rejects CSV without the required columns or with an open quote", () => {
    expect(parseLearningImport("foo,bar\n1,2")).toEqual({ ok: false, error: "invalid" });
    expect(parseLearningImport('word,meaning\n"open,义')).toEqual({ ok: false, error: "invalid" });
  });
});

describe("mergeImportedLearning", () => {
  it("adds new cards and skips existing cards that are not newer", () => {
    const current = state([word()]);
    const incoming = state([
      word({ glosses: [{ lang: "zh", meaning: "旧释义", source: "translation", at: NOW }] }),
      word({
        id: "en:actual",
        surface: "actual",
        glosses: [{ lang: "zh", meaning: "实际的", source: "translation", at: NOW }],
      }),
    ]);
    const merged = mergeImportedLearning(current, incoming, NOW + 10, 1);
    expect(merged.added).toBe(1);
    expect(merged.updated).toBe(0);
    expect(merged.skipped).toBe(2);
    expect(merged.state.words.map((item) => item.id)).toEqual(["en:outlive", "en:actual"]);
    expect(merged.state.words[0].glosses[0].meaning).toBe("比…久");
  });

  it("updates a newer card while keeping missing glosses and contexts", () => {
    const current = state([
      word({
        glosses: [
          { lang: "zh", meaning: "旧", source: "translation", at: NOW },
          { lang: "es", meaning: "sobrevivir", source: "translation", at: NOW },
        ],
      }),
    ]);
    const incoming = state([
      word({
        updatedAt: NOW + 100,
        box: 4,
        glosses: [{ lang: "zh", meaning: "新", source: "translation", at: NOW + 100 }],
        contexts: [
          { sentence: "A second sentence.", pageUrl: "https://b.test/", at: NOW + 100 },
        ],
      }),
    ]);
    const merged = mergeImportedLearning(current, incoming, NOW + 200);
    expect(merged.updated).toBe(1);
    expect(merged.added).toBe(0);
    const saved = merged.state.words[0];
    expect(saved.box).toBe(4);
    expect(saved.glosses.map((gloss) => [gloss.lang, gloss.meaning])).toEqual([
      ["zh", "新"],
      ["es", "sobrevivir"],
    ]);
    expect(saved.contexts).toHaveLength(2);
    expect(saved.createdAt).toBe(NOW - 5000);
  });

  it("never exceeds the word cap and drops the oldest card first", () => {
    const current: LearningState = emptyLearningState();
    current.words = Array.from({ length: 2000 }, (_, index) =>
      word({
        id: `en:w${index}`,
        surface: `w${index}`,
        status: index === 0 ? "mastered" : "learning",
        dueAt: index === 0 ? null : NOW + 1000,
        updatedAt: NOW - 10_000 + index,
      }),
    );
    const incoming = state([word({ id: "en:new", surface: "new", updatedAt: NOW + 1 })]);
    const merged = mergeImportedLearning(current, incoming, NOW + 1000);
    expect(merged.state.words).toHaveLength(2000);
    expect(merged.added).toBe(1);
    expect(merged.state.words.some((item) => item.id === "en:w0")).toBe(false);
    expect(merged.state.words.some((item) => item.id === "en:new")).toBe(true);
  });
});
