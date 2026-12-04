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

/** One part of the context bar, by what it holds. */
export interface ContextPart {
  key: "cached" | "fresh" | "used" | "free";
  label: string;
  tokens: number;
}

/**
 * The context as the composer's card draws it: how much is used, of what
 * window, and the bar's parts.
 *
 * The parts are Cached, New this turn and Free when the CLI wrote the
 * newest turn's split; Used and Free when it did not. No Free part when the
 * window is not known. Never a breakdown the transcript does not keep.
 */
export function contextParts(facts: AgentFacts): {
  used: number;
  window: number | null;
  guessed: boolean;
  share: number | null;
  free: number | null;
  cached: number | null;
  fresh: number | null;
  parts: ContextPart[];
} | null {
  const use = contextUse(facts);
  if (!facts.context || !use) return null;
  const used = facts.context.tokens;
  const cached = facts.context.cached ?? null;
  const fresh = facts.context.fresh ?? null;
  const split = cached !== null && fresh !== null;
  const free = use.window !== null ? Math.max(use.window - used, 0) : null;
  const parts: ContextPart[] =
    cached !== null && fresh !== null
      ? [
          { key: "cached", label: "Cached", tokens: cached },
          { key: "fresh", label: "New this turn", tokens: fresh },
        ]
      : [{ key: "used", label: "Used", tokens: used }];
  if (free !== null) parts.push({ key: "free", label: "Free", tokens: free });
  return {
    used,
    window: use.window,
    guessed: use.guessed,
    share: use.share,
    free,
    // Both or neither, so the table never shows half a split.
    cached: split ? cached : null,
    fresh: split ? fresh : null,
    parts,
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
