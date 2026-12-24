import { GitCompareIcon } from "@hugeicons/core-free-icons";
import {
  type ContextSource,
  type ContextUsage,
  type ContextUsageCategory,
  type ContextUsagePart,
  categorySource,
  partSource,
} from "#/../shared/context-usage";
import type { Turn } from "#/../shared/conversation";
import type { AgentFacts } from "#/../shared/terminal";
import {
  type AntigravityQuotaGroup,
  historyKey,
  type UsageHistory,
} from "#/../shared/usage-forecast";
import type { UsageSnapshot } from "#/stores/context-usage";
import type { Fact } from "./facts";
import { claudeWindow, tokenText } from "./facts.utils";

export const exact = (value: number) => value.toLocaleString("en-US");

/** Why a Claude total lags its transcript: it is saved now and then. */
export const STALE_NOTE =
  "As Claude last saved it: it saves when it is left or quit, so the turns since are not counted yet.";

/**
 * The prompt-cache lifetime a Claude chat shows (BE-26): its value, and
 * where it was learned. Nothing for other agents or an unknown TTL.
 */
export function cacheTtlRow(
  facts: AgentFacts,
): { value: string; hint: string } | null {
  if (facts.agent !== "claude" || !facts.cacheTtl) return null;
  const { value, source } = facts.cacheTtl;
  return {
    value: value === "1h" ? "1 hour" : "5 minutes",
    hint:
      source === "transcript"
        ? "From the last cache write"
        : "Set when the session started",
  };
}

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

/** The tone a category of the CLI's breakdown is drawn in (FE-224). */
export type UsageTone =
  | "prompt"
  | "tools"
  | "mcp"
  | "memory"
  | "skills"
  | "agents"
  | "messages"
  | "other"
  | "buffer"
  | "free";

/** One row of the breakdown: a category, and its parts when it has some. */
export interface UsageRow {
  key: string;
  label: string;
  tokens: number;
  tone: UsageTone;
  /** Who put it in the window (FE-227/D12); null when it cannot be told. */
  source: ContextSource | null;
  parts: (ContextUsagePart & { source: ContextSource | null })[];
}

/** A source's name, as the context card labels a row with it (FE-227). */
export const SOURCE_LABEL: Record<ContextSource, string> = {
  lanework: "Lanework",
  yours: "Yours",
  cli: "CLI",
};

/** What each source label means, for its tooltip. */
export const SOURCE_HINT: Record<ContextSource, string> = {
  lanework: "Added by Lanework: its board, search and control servers.",
  yours: "Yours: your skills, memory files, agents and your own MCP servers.",
  cli: "Claude Code's own: its system prompt, tools and built-in skills. Lanework's start hints are counted in the system prompt.",
};

function toneOf(category: ContextUsageCategory): UsageTone {
  if (category.kind === "free") return "free";
  if (category.kind === "buffer") return "buffer";
  const id = category.id;
  if (id === "system_prompt") return "prompt";
  if (id.startsWith("system_tools")) return "tools";
  if (id.startsWith("mcp_")) return "mcp";
  if (id === "memory_files") return "memory";
  if (id === "skills") return "skills";
  if (id === "custom_agents" || id === "agents") return "agents";
  if (id === "messages") return "messages";
  return "other";
}

const rowOf = (category: ContextUsageCategory): UsageRow => ({
  key: category.id,
  label: category.name,
  tokens: category.tokens,
  tone: toneOf(category),
  source: categorySource(category),
  parts: category.parts.map((part) => ({
    ...part,
    source: partSource(category.id, part),
  })),
});

/**
 * The CLI's breakdown as the context card draws it (FE-224/D2a).
 *
 * `rows` are the bar's parts in the CLI's order: what the window holds
 * (they add up to `used`), then the autocompact buffer, then Free. `deferred`
 * are the tools loaded on demand, outside the window and the bar. A category
 * of 0 tokens is left out.
 */
export function usageRows(usage: ContextUsage): {
  used: number;
  window: number | null;
  share: number | null;
  free: number | null;
  rows: UsageRow[];
  deferred: UsageRow[];
} {
  const of = (kind: ContextUsageCategory["kind"]) =>
    usage.categories.filter(
      (category) => category.kind === kind && category.tokens > 0,
    );
  const buffer = of("buffer");
  const given = of("free");
  const held = buffer.reduce((total, category) => total + category.tokens, 0);
  const free =
    given.length > 0
      ? given.reduce((total, category) => total + category.tokens, 0)
      : usage.window !== null
        ? Math.max(usage.window - usage.used - held, 0)
        : null;
  const rows = [...of("used"), ...buffer].map(rowOf);
  if (free !== null)
    rows.push({
      key: "free",
      label: "Free",
      tokens: free,
      tone: "free",
      source: null,
      parts: [],
    });
  return {
    used: usage.used,
    window: usage.window,
    share: usage.window ? usage.used / usage.window : null,
    free,
    rows,
    deferred: of("deferred").map(rowOf),
  };
}

/**
 * The context's share, as the composer's ring, its popover and the agent
 * view header's ring all show it (FE-224): one figure, so they never
 * disagree.
 *
 * - `cli`: the CLI's own answer, still the newest count.
 * - `cli-window`: a turn has run since the answer, or the answer is the
 *   count main kept from an earlier turn's end. Used is the newest turn's
 *   tokens (the same measure: what the turn sent, cache included), the
 *   window still the CLI's, which holds for the model it was asked on.
 * - `model`: no answer for this model, the window guessed as before.
 */
export function contextFigure(
  facts: AgentFacts,
  snapshot: UsageSnapshot | null,
): {
  used: number;
  window: number | null;
  share: number | null;
  guessed: boolean;
  source: "cli" | "cli-window" | "model";
} | null {
  const use = contextUse(facts);
  if (snapshot && snapshot.model === facts.model) {
    const window = snapshot.usage.window ?? use?.window ?? null;
    const now = facts.context?.tokens ?? null;
    // A kept count (`live: false`) may be from any earlier turn: Used is
    // always the newest turn's then, never the kept one's.
    const newer =
      now !== null && (now !== snapshot.tokens || !snapshot.usage.live);
    const used = newer ? now : snapshot.usage.used;
    return {
      used,
      window,
      share: window ? used / window : null,
      guessed: snapshot.usage.window === null && (use?.guessed ?? false),
      source: newer ? "cli-window" : "cli",
    };
  }
  if (!facts.context || !use) return null;
  return {
    used: facts.context.tokens,
    window: use.window,
    share: use.share,
    guessed: use.guessed,
    source: "model",
  };
}

/**
 * A window kept smaller than the model's own: the CLI answers the size it
 * compacts within as its window, which reads as all the model can hold.
 */
export interface ContextLimit {
  /** Whose limit it is, as the card names it. */
  label: string;
  hint: string;
  /** The window in use, in tokens: the share is of this. */
  window: number;
  /** The model's own window, in tokens. */
  maximum: number;
}

/**
 * The limit the conversation runs within, or null when it has the model's
 * whole window, or when that one is not known: only Claude 5 and later are
 * sure to hold 1M.
 *
 * It is Lanework's when the running process compacts where Lanework set it
 * (`compactAt`), or for a conductor whose process has ended, which cannot
 * say; else the CLI's own.
 */
export function contextLimit(
  facts: AgentFacts,
  snapshot: UsageSnapshot | null,
  { compactAt, conductor }: { compactAt?: number; conductor: boolean },
): ContextLimit | null {
  const figure = contextFigure(facts, snapshot);
  if (!snapshot || !figure?.window || figure.source === "model") return null;
  if (!/^claude-[a-z]+-([5-9]|\d{2})\b/.test(facts.model ?? "")) return null;
  const maximum = claudeWindow(facts.model, figure.used);
  if (maximum === null || figure.window >= maximum) return null;
  const lanework =
    compactAt !== undefined || (conductor && !snapshot.usage.live);
  return {
    label: lanework ? "Lanework limit" : "Claude Code limit",
    hint: lanework
      ? "Lanework compacts this chat early, so each reply re-reads less. Change it in Settings, Power saver."
      : "Claude Code compacts this chat before the model's window is full.",
    window: figure.window,
    maximum,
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

/**
 * The context popover's nudge for a conductor past HANDOFF_NUDGE_THRESHOLD
 * (PD-12): hand the heavy work to a session, so this context stays lean.
 */
export function handoffNote(tokens: number): string {
  return `This conversation holds ${tokenText(tokens)} tokens. Hand long work to a session (edits across files, build and test loops, large reads) so it stays lean; the session reports back here.`;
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

/**
 * An Antigravity chat's facts, from its newest turn that carries agy's
 * `usage_update` (BE-25): the context's fill and the model's window, as agy
 * sent them. Null until a turn has one: no ring, never a guessed window.
 */
export function antigravityFacts(
  turns: readonly Turn[],
  model: string | null,
): AgentFacts | null {
  if (!model) return null;
  for (let at = turns.length - 1; at >= 0; at--) {
    const turn = turns[at];
    const context = turn?.role === "assistant" ? turn.usage?.context : null;
    if (!context) continue;
    return {
      agent: "antigravity",
      model: turn?.role === "assistant" ? (turn.model ?? model) : model,
      effort: null,
      costUSD: null,
      stale: false,
      tokens: null,
      context: { tokens: context.tokens, window: context.window },
      lines: null,
      duration: null,
      recap: null,
      partial: false,
    };
  }
  return null;
}

/**
 * The quota group an Antigravity model draws on: Gemini for `gemini-*`,
 * Claude and GPT for `claude-*` and `gpt-*`. The same test main applies to
 * `agy usage`'s group names (`quotaGroupOf`, `usage-home.ts`), run on the
 * model id with or without its `agy:` prefix. Null for any other id.
 */
export function antigravityModelGroup(
  model: string | null,
): AntigravityQuotaGroup | null {
  if (!model) return null;
  const id = model.replace(/^agy:/, "");
  if (/gemini/i.test(id)) return "gemini";
  if (/claude|gpt/i.test(id)) return "claude-gpt";
  return null;
}

/** One quota window of the model's group, as the Limits rows draw it. */
export interface AntigravityLimit {
  window: "five-hour" | "weekly";
  label: string;
  /** 0..100, never negative. */
  left: number;
  /** Epoch ms; null when agy did not say. */
  resetsAt: number | null;
}

/**
 * The Limits of an Antigravity chat's model: both windows of its quota
 * group, from the newest recorded `agy usage` sample of each.
 *
 * A window that reset since its sample says nothing of now and is left out.
 * Empty when the readings are not loaded or the model's group is unknown, so
 * the popover hides the section rather than show zeros.
 */
export function antigravityLimits(
  history: UsageHistory | null,
  model: string | null,
  now: number,
): AntigravityLimit[] {
  const group = antigravityModelGroup(model);
  if (!history || !group) return [];
  const out: AntigravityLimit[] = [];
  for (const [window, label] of [
    ["five-hour", "5h"],
    ["weekly", "Weekly"],
  ] as const) {
    const sample =
      history[historyKey("antigravity", window, null, group)]?.at(-1);
    if (!sample || (sample.resetsAt !== null && sample.resetsAt <= now))
      continue;
    out.push({
      window,
      label,
      left: Math.max(0, Math.min(100, 100 - sample.usedPercent)),
      resetsAt: sample.resetsAt,
    });
  }
  return out;
}
