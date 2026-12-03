import { GitCompareIcon } from "@hugeicons/core-free-icons";
import type { AgentFacts } from "#/../shared/terminal";
import type { Fact } from "./facts";
import { claudeWindow, tokenText } from "./facts.utils";

export const exact = (value: number) => value.toLocaleString("en-US");

/** Why a Claude total lags its transcript: it is saved now and then. */
export const STALE_NOTE =
  "As Claude last saved it: it saves when it is left or quit, so the turns since are not counted yet.";

/** The context's window and how full it is: Claude's guessed from its model. */
export function contextUse(
  facts: AgentFacts,
): { window: number | null; share: number | null; guessed: boolean } | null {
  if (!facts.context) return null;
  const known = facts.context.window;
  const window = known ?? claudeWindow(facts.model, facts.context.tokens);
  return {
    window,
    share: window ? facts.context.tokens / window : null,
    guessed: !known && window !== null,
  };
}

/**
 * What a long conversation costs (FE-178), one short paragraph: each reply
 * re-reads about `tokens`; a fresh one starts near `fresh`, and a long pause
 * makes the next reply write the whole cache again.
 */
export function contextCostNote(tokens: number, fresh: number): string {
  const ratio = fresh > 0 ? Math.round(tokens / fresh) : 0;
  const less = ratio >= 2 ? `, about ${ratio}× less` : "";
  return `Each reply re-reads about ${tokenText(tokens)} tokens. A fresh conversation starts near ${tokenText(fresh)}${less}. After a long pause, the next reply rewrites the whole cache.`;
}

/** What it wrote, by Claude's own count; null when the CLI wrote none. */
export function linesFact(facts: AgentFacts): Fact | null {
  if (!facts.lines) return null;
  const stale = facts.stale ? `\n${STALE_NOTE}` : "";
  return {
    key: "lines",
    label: "Lines added and removed",
    icon: GitCompareIcon,
    text: `+${exact(facts.lines.added)} −${exact(facts.lines.removed)}`,
    title: `${exact(facts.lines.added)} lines added, ${exact(facts.lines.removed)} removed by Claude's own count, all along — committed ones too${stale}`,
  };
}
