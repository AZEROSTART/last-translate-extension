/**
 * Read-only study summary derived from the learning store. No extra storage
 * keys: every number comes from words, review history and the existing daily
 * counter, so imports and older stores stay compatible.
 */

import { localDay } from "./learning-storage";
import { dueCount } from "./srs";
import type { LearningState } from "./types";

export interface LearningStatsSummary {
  total: number;
  mastered: number;
  learning: number;
  due: number;
  reviewedToday: number;
  totalReviews: number;
  correctCount: number;
  /** Integer percent 0–100, or null when nothing has been reviewed yet. */
  accuracy: number | null;
  /** Consecutive local days with at least one review; today may still be open. */
  streakDays: number;
}

export function computeLearningStats(state: LearningState, now: number): LearningStatsSummary {
  const words = state.words;
  const mastered = words.filter((word) => word.status === "mastered").length;
  let totalReviews = 0;
  let correctCount = 0;
  const days = new Set<string>();

  for (const word of words) {
    totalReviews += Math.max(0, Math.trunc(word.reviewsCount || 0));
    correctCount += Math.max(0, Math.trunc(word.correctCount || 0));
    for (const review of word.reviews) {
      if (Number.isFinite(review.at) && review.at > 0) days.add(localDay(review.at));
    }
  }

  const reviewedToday = state.stats.day === localDay(now) ? Math.max(0, state.stats.todayReviewed || 0) : 0;
  if (reviewedToday > 0) days.add(localDay(now));

  let streakDays = 0;
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  for (let offset = 0; offset < 3700; offset += 1) {
    const day = new Date(cursor);
    day.setDate(cursor.getDate() - offset);
    if (days.has(localDay(day.getTime()))) {
      streakDays += 1;
    } else if (offset > 0) {
      // Today being empty is fine (the day is still open); a missed past day
      // ends the run.
      break;
    }
  }

  return {
    total: words.length,
    mastered,
    learning: words.length - mastered,
    due: dueCount(words, now),
    reviewedToday,
    totalReviews,
    correctCount,
    accuracy: totalReviews > 0 ? Math.round((correctCount / totalReviews) * 100) : null,
    streakDays,
  };
}
