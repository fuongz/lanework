import type { Turn } from "#/../shared/conversation";
import { FRESH_CONTEXT_GUESS } from "#/stores/context-cost";

/**
 * What a fresh conversation of this conductor would start near: the
 * context of this one's first reply when the page holds it (its first turn
 * carries the same rules), else a guess.
 */
export function freshContextEstimate(
  turns: readonly Turn[],
  truncated: boolean,
  tokens: number,
): number {
  if (truncated) return FRESH_CONTEXT_GUESS;
  const first = turns.find((turn) => turn.role === "assistant");
  const usage = first?.role === "assistant" ? first.usage : null;
  const size = usage ? usage.input + usage.cached : 0;
  // NOTE: A first turn that ran many tools may count more than its start.
  return size > 0 && size < tokens ? size : FRESH_CONTEXT_GUESS;
}
