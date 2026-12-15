import {
  applyReviewAnswer,
  deleteWord,
  getLearning,
  mergeLearnedWord,
  resetWord,
  restoreWord,
  undoReviewAnswer,
  updateWordMeaning,
} from "../shared/learning-storage";
import { mergeImportedLearning, parseLearningImport } from "../shared/learning-import";
import { formatDueLabel } from "../shared/srs";
import type {
  DeleteWordMessage,
  DeleteWordResponse,
  ImportLearningMessage,
  ImportLearningResponse,
  LearnWordMessage,
  LearnWordResponse,
  MnemonicMessage,
  ResetWordMessage,
  ResetWordResponse,
  RestoreWordMessage,
  RestoreWordResponse,
  ReviewAnswerMessage,
  ReviewAnswerResponse,
  ReviewUndoMessage,
  ReviewUndoResponse,
  UpdateWordMessage,
  UpdateWordResponse,
} from "../shared/types";
import { createMnemonicDeps, generateMnemonic } from "./mnemonic";
import type { RequestQueue } from "./queue";
import { runLearningUpdate } from "./storage-queue";
import { refreshBadge } from "./badge";

export interface LearningDeps {
  /** Shared scheduler; keeps mnemonic work behind the same global caps. */
  queue?: RequestQueue;
}

const LEARNING_TYPES = new Set([
  "learn-word",
  "delete-word",
  "restore-word",
  "update-word",
  "reset-word",
  "review-answer",
  "review-undo",
  "get-learning",
  "import-learning",
  "lookup-gloss",
  "mnemonic",
]);

export function isLearningMessageType(type: unknown): boolean {
  return typeof type === "string" && LEARNING_TYPES.has(type);
}

/**
 * Handle one learning runtime message. Writes are serialized; reads may race.
 * Unknown types return null so the caller can fall through to other handlers.
 */
export async function handleLearningMessage(
  message: unknown,
  deps: LearningDeps = {},
): Promise<unknown> {
  if (!message || typeof message !== "object") return null;
  const msg = message as { type?: unknown };

  switch (msg.type) {
    case "learn-word": {
      const input = msg as LearnWordMessage;
      const now = Date.now();
      const merged = await runLearningUpdate((state) => {
        const next = mergeLearnedWord(state, input, now);
        return { state: next.state, result: next };
      });
      const response: LearnWordResponse = {
        ok: true,
        created: merged.created,
        id: merged.word.id,
        dueAt: merged.word.dueAt,
        nextDueLabel: formatDueLabel(merged.word.dueAt, now),
      };
      void refreshBadge();
      return response;
    }
    case "delete-word": {
      const input = msg as DeleteWordMessage;
      if (typeof input.id !== "string" || input.id.length === 0) {
        return { ok: false } satisfies DeleteWordResponse;
      }
      const now = Date.now();
      const result = await runLearningUpdate((state) => {
        const next = deleteWord(state, input.id, now);
        return { state: next.state, result: next };
      });
      if (!result.deleted) return { ok: false } satisfies DeleteWordResponse;
      void refreshBadge();
      return { ok: true } satisfies DeleteWordResponse;
    }
    case "restore-word": {
      const input = msg as RestoreWordMessage;
      const now = Date.now();
      const restored = await runLearningUpdate((state) => {
        const next = restoreWord(state, input.word, now);
        return { state: next.state, result: next.word };
      });
      if (!restored) return { ok: false } satisfies RestoreWordResponse;
      void refreshBadge();
      return { ok: true, word: restored } satisfies RestoreWordResponse;
    }
    case "update-word": {
      const input = msg as UpdateWordMessage;
      if (
        typeof input.id !== "string" ||
        input.id.length === 0 ||
        typeof input.meaning !== "string" ||
        (input.glossLang !== undefined && typeof input.glossLang !== "string")
      ) {
        return { ok: false } satisfies UpdateWordResponse;
      }
      const now = Date.now();
      const updated = await runLearningUpdate((state) => {
        const next = updateWordMeaning(state, input, now);
        return { state: next.state, result: next.word };
      });
      if (!updated) return { ok: false } satisfies UpdateWordResponse;
      void refreshBadge();
      return { ok: true, word: updated } satisfies UpdateWordResponse;
    }
    case "reset-word": {
      const input = msg as ResetWordMessage;
      if (typeof input.id !== "string" || input.id.length === 0) {
        return { ok: false } satisfies ResetWordResponse;
      }
      const now = Date.now();
      const reset = await runLearningUpdate((state) => {
        const next = resetWord(state, input.id, now);
        return { state: next.state, result: next.word };
      });
      if (!reset) return { ok: false } satisfies ResetWordResponse;
      void refreshBadge();
      return { ok: true, word: reset } satisfies ResetWordResponse;
    }
    case "review-answer": {
      const input = msg as ReviewAnswerMessage;
      const now = Date.now();
      const answered = await runLearningUpdate((state) => {
        const next = applyReviewAnswer(state, input, now);
        return { state: next.state, result: { word: next.word, stats: next.state.stats } };
      });
      if (!answered.word) return { ok: false };
      const response: ReviewAnswerResponse = {
        ok: true,
        word: answered.word,
        stats: answered.stats,
      };
      void refreshBadge();
      return response;
    }
    case "review-undo": {
      const input = msg as ReviewUndoMessage;
      const now = Date.now();
      const undone = await runLearningUpdate((state) => {
        const next = undoReviewAnswer(state, input, now);
        return { state: next.state, result: next };
      });
      if (!undone.word) {
        const response: ReviewUndoResponse = { ok: false, reason: undone.reason };
        return response;
      }
      const response: ReviewUndoResponse = { ok: true, word: undone.word };
      void refreshBadge();
      return response;
    }
    case "get-learning":
      return { ok: true, state: await getLearning() };
    case "import-learning": {
      const input = msg as ImportLearningMessage;
      if (typeof input.raw !== "string") {
        return { ok: false, error: "invalid" } satisfies ImportLearningResponse;
      }
      const parsed = parseLearningImport(input.raw);
      if (!parsed.ok) {
        return { ok: false, error: parsed.error } satisfies ImportLearningResponse;
      }
      const now = Date.now();
      const merged = await runLearningUpdate((state) => {
        const next = mergeImportedLearning(
          state,
          parsed.value.state,
          now,
          parsed.value.skipped,
        );
        return { state: next.state, result: next };
      });
      void refreshBadge();
      return {
        ok: true,
        state: merged.state,
        added: merged.added,
        updated: merged.updated,
        skipped: merged.skipped,
      } satisfies ImportLearningResponse;
    }
    case "lookup-gloss":
      return { ok: false, reason: "not-implemented" };
    case "mnemonic": {
      const input = msg as MnemonicMessage;
      if (typeof input.id !== "string" || input.id.length === 0) {
        return { ok: false, reason: "unknown-word" };
      }
      return generateMnemonic(
        input.id,
        createMnemonicDeps(deps.queue ? { queue: deps.queue } : {}),
        input.refresh === true,
      );
    }
    default:
      return null;
  }
}
