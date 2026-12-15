import { describe, expect, it } from "vitest";
import {
  MAX_LEARNING_IMPORT_CHARS,
  mergeImportedLearning,
  parseLearningImport,
} from "../../src/shared/learning-import";
import { emptyLearningState } from "../../src/shared/learning-storage";
import { exportLearningJson } from "../../src/shared/learning-export";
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
