import { describe, expect, it } from "vitest";
import { computeLearningStats } from "../../src/shared/learning-stats";
import { localDay } from "../../src/shared/learning-storage";
import type { LearningState, LearningWord } from "../../src/shared/types";

function at(year: number, month: number, day: number, hour = 12): number {
  return new Date(year, month - 1, day, hour).getTime();
}

function word(index: number, over: Partial<LearningWord> = {}): LearningWord {
  return {
    id: `en:w${index}`,
    termLang: "en",
    surface: `w${index}`,
    glosses: [{ lang: "zh", meaning: "义", source: "translation", at: 1 }],
    glossLang: "zh",
    contexts: [],
    status: "learning",
    box: 0,
    dueAt: at(2026, 12, 15, 9),
    createdAt: 1,
    updatedAt: 1,
    lastSeenAt: 1,
    reviews: [],
    reviewsCount: 0,
    correctCount: 0,
    checksSinceSpot: 0,
    ...over,
  };
}

describe("computeLearningStats", () => {
  it("counts totals, due cards, today's reviews and accuracy", () => {
    const now = at(2026, 12, 15);
    const state: LearningState = {
      version: 1,
      words: [
        word(1, { dueAt: now - 1000, reviewsCount: 4, correctCount: 3 }),
        word(2, { dueAt: now + 1000, reviewsCount: 1, correctCount: 0 }),
        word(3, { status: "mastered", dueAt: null, box: 5, reviewsCount: 5, correctCount: 5 }),
      ],
      stats: { day: localDay(now), todayReviewed: 2 },
      updatedAt: now,
    };
    const summary = computeLearningStats(state, now);
    expect(summary).toMatchObject({
      total: 3,
      mastered: 1,
      learning: 2,
      due: 1,
      reviewedToday: 2,
      totalReviews: 10,
      correctCount: 8,
      accuracy: 80,
    });
  });

  it("resets today's counter when stats belong to another day", () => {
    const now = at(2026, 12, 15);
    const summary = computeLearningStats(
      {
        version: 1,
        words: [],
        stats: { day: localDay(now - 86_400_000), todayReviewed: 9 },
        updatedAt: now,
      },
      now,
    );
    expect(summary.reviewedToday).toBe(0);
    expect(summary.accuracy).toBeNull();
  });

  it("counts consecutive review days and keeps a streak alive until today is reviewed", () => {
    const now = at(2026, 12, 15);
    const state: LearningState = {
      version: 1,
      words: [
        word(1, {
          reviews: [
            { at: at(2026, 12, 13), grade: "good", box: 1 },
            { at: at(2026, 12, 14), grade: "good", box: 2 },
          ],
          reviewsCount: 2,
          correctCount: 2,
        }),
        word(2, {
          reviews: [{ at: at(2026, 12, 12), grade: "good", box: 1 }],
          reviewsCount: 1,
          correctCount: 1,
        }),
      ],
      stats: { day: "", todayReviewed: 0 },
      updatedAt: now,
    };
    expect(computeLearningStats(state, now).streakDays).toBe(3);

    state.stats = { day: localDay(now), todayReviewed: 1 };
    state.words[0].reviews.push({ at: now, grade: "good", box: 3 });
    expect(computeLearningStats(state, now).streakDays).toBe(4);

    // A missed day in between breaks the run at the gap.
    state.words = [
      word(1, {
        reviews: [
          { at: at(2026, 12, 12), grade: "good", box: 1 },
          { at: at(2026, 12, 14), grade: "good", box: 2 },
        ],
        reviewsCount: 2,
        correctCount: 2,
      }),
    ];
    state.stats = { day: "", todayReviewed: 0 };
    expect(computeLearningStats(state, now).streakDays).toBe(1);
  });
});
