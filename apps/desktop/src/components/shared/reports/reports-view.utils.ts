// The Reports page's arithmetic (PD-13): rows in, the tables' rows out.
//
// Pure functions over `ReportsResponse`, so every number the page draws comes
// from one place and the CSV export writes the same numbers the table shows.

import {
  type LocDayRow,
  type QuotaDayRow,
  REPORT_AGENTS,
  type ReportAgent,
  type ReportDay,
  shiftDay,
  type TokenDayRow,
  tokenTotal,
} from "#/../shared/reports";
import {
  ANTIGRAVITY_QUOTA_GROUPS,
  type AntigravityQuotaGroup,
  type ForecastWindow,
} from "#/../shared/usage-forecast";
import { estimateUSD, priceOf } from "#/lib/session-cost";

/** What a harness is called in the tables. */
export const AGENT_NAMES: Record<ReportAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

/** A row the transcript named no model for (PD-13/D25). */
export const UNKNOWN_MODEL = "Unknown model";

/** A conversation no project here holds (PD-13/D25). */
export const OUTSIDE_LANEWORK = "Outside Lanework";

/**
 * The model group an Antigravity quota row is of: its rows name the group
 * (`gemini`, `claude-gpt`) where another harness's name an account (BE-25).
 */
export function quotaGroupOfInstance(
  instance: string | null,
): AntigravityQuotaGroup | null {
  return ANTIGRAVITY_QUOTA_GROUPS.find((group) => group === instance) ?? null;
}

export const WINDOW_NAMES: Record<ForecastWindow, string> = {
  "five-hour": "5h",
  weekly: "Weekly",
};

// ── Tokens ──────────────────────────────────────────────────────────────────

export interface TokenSums {
  input: number;
  output: number;
  cached: number;
  total: number;
  /** The sum of the costs that were given; null when none was. */
  costUsd: number | null;
  /** Some rows gave no cost, so `costUsd` is a lower bound. */
  costPartial: boolean;
}

export const EMPTY_SUMS: TokenSums = {
  input: 0,
  output: 0,
  cached: 0,
  total: 0,
  costUsd: null,
  costPartial: false,
};

export function sumTokens(rows: readonly TokenDayRow[]): TokenSums {
  let input = 0;
  let output = 0;
  let cached = 0;
  let cost: number | null = null;
  let missing = false;
  for (const row of rows) {
    input += row.input;
    output += row.output;
    cached += row.cached;
    if (row.costUsd === null) missing = true;
    else cost = (cost ?? 0) + row.costUsd;
  }
  return {
    input,
    output,
    cached,
    total: tokenTotal({ input, output, cached }),
    costUsd: cost,
    costPartial: cost !== null && missing,
  };
}

/** One harness and its models, biggest first. */
export interface TokenAgentGroup {
  agent: ReportAgent;
  sums: TokenSums;
  models: { model: string | null; sums: TokenSums }[];
}

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = groups.get(k);
    if (list) list.push(row);
    else groups.set(k, [row]);
  }
  return groups;
}

/** One model's sums under its harness; an unlisted model holds the unknown row. */
interface ModelGroup<T> {
  model: string | null;
  sums: T;
}

/**
 * Rows by harness, then by model within it: unknown model last, the rest in
 * the order `valueOrder` gives the sums.
 */
function byModel<T>(
  rows: readonly TokenDayRow[],
  sums: (entries: TokenDayRow[]) => T,
  valueOrder: (a: T, b: T) => number,
): { agent: ReportAgent; sums: T; models: ModelGroup<T>[] }[] {
  const byAgent = groupBy(rows, (row) => row.agent);
  return REPORT_AGENTS.flatMap((agent) => {
    const list = byAgent.get(agent);
    if (!list?.length) return [];
    const models = [...groupBy(list, (row) => row.model)]
      .map(([model, entries]) => ({ model, sums: sums(entries) }))
      .sort((a, b) =>
        a.model === null
          ? 1
          : b.model === null
            ? -1
            : valueOrder(a.sums, b.sums),
      );
    return [{ agent, sums: sums(list), models }];
  });
}

/** Tokens by harness, then by model; an unknown model sorts last. */
export function tokensByModel(rows: readonly TokenDayRow[]): TokenAgentGroup[] {
  return byModel(rows, sumTokens, (a, b) => b.total - a.total);
}

/** Tokens per day, every day of the window, newest first. */
export function tokensByDay(
  rows: readonly TokenDayRow[],
  days: readonly ReportDay[],
): { day: ReportDay; sums: TokenSums }[] {
  const byDay = groupBy(rows, (row) => row.day);
  return [...days]
    .reverse()
    .map((day) => ({ day, sums: sumTokens(byDay.get(day) ?? []) }));
}

/** Tokens per project, Outside Lanework (null) last. */
export function tokensByProject(
  rows: readonly TokenDayRow[],
): { project: string | null; sums: TokenSums }[] {
  return [...groupBy(rows, (row) => row.project)]
    .map(([project, entries]) => ({ project, sums: sumTokens(entries) }))
    .sort((a, b) =>
      a.project === null
        ? 1
        : b.project === null
          ? -1
          : b.sums.total - a.sums.total,
    );
}

// ── Cost ────────────────────────────────────────────────────────────────────

/**
 * One row's cost at API prices and what its cache reads saved.
 *
 * - `reported`: the transcript gave a cost (OpenCode); used as it is.
 * - `estimated`: none given, priced from the tokens with the app's own table
 *   ({@link estimateUSD}, the sessions popover's). Claude's rows count cache
 *   writes as input, so a write is priced at the input rate, a little under.
 * - `unpriced`: no cost and a model the table does not know (Codex, an
 *   unknown model): left out of every dollar figure, its tokens counted.
 *
 * `savings` is the cache reads at the input price minus at the cache-read
 * price; null when the model has no known price.
 */
export interface RowCost {
  usd: number | null;
  source: "reported" | "estimated" | "unpriced";
  savings: number | null;
}

export function rowCost(row: TokenDayRow): RowCost {
  // The prices of the day the tokens were used on, where they change by date.
  const on = new Date(`${row.day}T12:00:00`);
  const price = priceOf(row.model, Number.isNaN(on.getTime()) ? undefined : on);
  const savings = price
    ? (row.cached * (price.input - price.cacheRead)) / 1_000_000
    : null;
  if (row.costUsd !== null)
    return { usd: row.costUsd, source: "reported", savings };
  const usd = estimateUSD(
    {
      input: row.input,
      output: row.output,
      cacheRead: row.cached,
      cacheWrite: null,
      subagents: false,
    },
    row.model,
    Number.isNaN(on.getTime()) ? undefined : on,
  );
  return usd === null
    ? { usd: null, source: "unpriced", savings: null }
    : { usd, source: "estimated", savings };
}

export interface CostSums {
  /** Every priced row's cost. */
  usd: number;
  /** Of `usd`, what transcripts reported rather than the table priced. */
  reportedUsd: number;
  savings: number;
  /** Tokens of rows with no price, left out of `usd`. */
  unpricedTokens: number;
  /** Every token, priced or not. */
  tokens: number;
}

export const EMPTY_COST: CostSums = {
  usd: 0,
  reportedUsd: 0,
  savings: 0,
  unpricedTokens: 0,
  tokens: 0,
};

export function sumCost(rows: readonly TokenDayRow[]): CostSums {
  const sums = { ...EMPTY_COST };
  for (const row of rows) {
    const cost = rowCost(row);
    const tokens = tokenTotal(row);
    sums.tokens += tokens;
    if (cost.usd === null) sums.unpricedTokens += tokens;
    else {
      sums.usd += cost.usd;
      if (cost.source === "reported") sums.reportedUsd += cost.usd;
    }
    sums.savings += cost.savings ?? 0;
  }
  return sums;
}

/** Cost by harness, then by model, dearest first; unknown model last. */
export function costByModel(rows: readonly TokenDayRow[]): {
  agent: ReportAgent;
  sums: CostSums;
  models: { model: string | null; sums: CostSums }[];
}[] {
  return byModel(rows, sumCost, (a, b) => b.usd - a.usd || b.tokens - a.tokens);
}

/** Cost per day, every day of the window, newest first. */
export function costByDay(
  rows: readonly TokenDayRow[],
  days: readonly ReportDay[],
): { day: ReportDay; sums: CostSums }[] {
  const byDay = groupBy(rows, (row) => row.day);
  return [...days]
    .reverse()
    .map((day) => ({ day, sums: sumCost(byDay.get(day) ?? []) }));
}

/**
 * One value per harness per day, oldest day first: the daily chart's
 * series. Only harnesses with any row in the window.
 */
export function dailyByAgent(
  rows: readonly TokenDayRow[],
  days: readonly ReportDay[],
  value: (row: TokenDayRow) => number,
): { agent: ReportAgent; values: number[]; total: number }[] {
  const byAgent = groupBy(rows, (row) => row.agent);
  const index = new Map(days.map((day, at) => [day, at]));
  return REPORT_AGENTS.flatMap((agent) => {
    const list = byAgent.get(agent);
    if (!list?.length) return [];
    const values = days.map(() => 0);
    for (const row of list) {
      const at = index.get(row.day);
      if (at !== undefined) values[at] = (values[at] ?? 0) + value(row);
    }
    return [{ agent, values, total: values.reduce((a, b) => a + b, 0) }];
  });
}

// ── Quota ───────────────────────────────────────────────────────────────────

/** One instance's one window, across the days of the report. */
export interface QuotaSeries {
  agent: ReportAgent;
  instance: string | null;
  window: ForecastWindow;
  /** Keyed by day; a day with no reading is absent. */
  days: Map<ReportDay, QuotaDayRow>;
  /** The highest peak of the window's days. */
  peak: number;
  /** The mean of the days' peaks, over the days that had readings. */
  average: number;
  /** Days whose peak reached 100%. */
  spentDays: number;
}

const WINDOW_ORDER: Record<ForecastWindow, number> = {
  "five-hour": 0,
  weekly: 1,
};

/** Quota by harness, instance and window: one series each. */
export function quotaSeries(rows: readonly QuotaDayRow[]): QuotaSeries[] {
  const grouped = groupBy(
    rows,
    (row) => `${row.agent}\u0000${row.instance ?? ""}\u0000${row.window}`,
  );
  return [...grouped.values()]
    .map((entries) => {
      const first = entries[0] as QuotaDayRow;
      const days = new Map(entries.map((row) => [row.day, row]));
      const peaks = entries.map((row) => row.peakPercent);
      return {
        agent: first.agent,
        instance: first.instance,
        window: first.window,
        days,
        peak: Math.max(...peaks),
        average: peaks.reduce((sum, value) => sum + value, 0) / peaks.length,
        spentDays: peaks.filter((value) => value >= 100).length,
      };
    })
    .sort(
      (a, b) =>
        REPORT_AGENTS.indexOf(a.agent) - REPORT_AGENTS.indexOf(b.agent) ||
        // The default instance (null) first, then the others by id.
        (a.instance ?? "").localeCompare(b.instance ?? "") ||
        WINDOW_ORDER[a.window] - WINDOW_ORDER[b.window],
    );
}

// ── Weekly quota used per day ───────────────────────────────────────────────

/**
 * How far back a weekly day's previous reading may be and still share its
 * window: two readings 7 days apart can never both fall in one week.
 */
export const WEEKLY_LOOKBACK_DAYS = 6;

/** How much of the weekly quota one day used, and how that was worked out. */
export type WeeklyUsed =
  /**
   * `end − previous end`, the previous recorded day in the same window:
   * usually the day before, else up to {@link WEEKLY_LOOKBACK_DAYS} back.
   */
  | { kind: "delta"; used: number; previousDay: ReportDay }
  /**
   * The day's end percent: a known reset fell after the previous recorded
   * day (`reset-time`), or the end went down (`went-down`).
   */
  | { kind: "reset"; used: number; why: "reset-time" | "went-down" }
  /**
   * No previous reading in the window to subtract: the first day recorded,
   * or none for a week.
   */
  | { kind: "unknown" };

/**
 * Each day's use of one weekly window: its end percent minus the end percent
 * of the previous recorded day, or the day's own end percent when the window
 * reset in between. Never 0 or the full percent for want of a previous day:
 * that day is `unknown`.
 *
 * @param rows One agent's one instance's weekly rows, in any order, read
 *   from {@link WEEKLY_LOOKBACK_DAYS} before the first day wanted.
 * @param resetDays Days a known reset (from the usage readings) fell on.
 */
export function weeklyUsedByDay(
  rows: readonly QuotaDayRow[],
  resetDays: ReadonlySet<ReportDay>,
): Map<ReportDay, WeeklyUsed> {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day));
  const out = new Map<ReportDay, WeeklyUsed>();
  sorted.forEach((row, index) => {
    const end = Math.max(0, row.endPercent);
    const previous = index > 0 ? sorted[index - 1] : undefined;
    const resetSince = (from: ReportDay) =>
      [...resetDays].some((day) => day > from && day <= row.day);
    if (!previous || previous.day < shiftDay(row.day, -WEEKLY_LOOKBACK_DAYS)) {
      // Nothing to subtract; a known reset that day still says it all.
      out.set(
        row.day,
        resetDays.has(row.day)
          ? { kind: "reset", used: end, why: "reset-time" }
          : { kind: "unknown" },
      );
    } else if (resetSince(previous.day))
      out.set(row.day, { kind: "reset", used: end, why: "reset-time" });
    else if (end < previous.endPercent)
      out.set(row.day, { kind: "reset", used: end, why: "went-down" });
    else
      out.set(row.day, {
        kind: "delta",
        used: end - previous.endPercent,
        previousDay: previous.day,
      });
  });
  return out;
}

/** The mean of the known values among `days`, or null with none. */
export function averageWeeklyUsed(
  used: ReadonlyMap<ReportDay, WeeklyUsed>,
  days: readonly ReportDay[],
): number | null {
  const known = days.flatMap((day) => {
    const entry = used.get(day);
    return entry && entry.kind !== "unknown" ? [entry.used] : [];
  });
  return known.length === 0
    ? null
    : known.reduce((sum, value) => sum + value, 0) / known.length;
}

// ── Lines of code ───────────────────────────────────────────────────────────

export interface LocSums {
  added: number;
  removed: number;
  agentAdded: number;
  agentRemoved: number;
  /** The user's: every line minus the agents'. */
  userAdded: number;
  userRemoved: number;
  commits: number;
  agentCommits: number;
}

export function sumLoc(rows: readonly LocDayRow[]): LocSums {
  const sums = {
    added: 0,
    removed: 0,
    agentAdded: 0,
    agentRemoved: 0,
    commits: 0,
    agentCommits: 0,
  };
  for (const row of rows) {
    sums.added += row.added;
    sums.removed += row.removed;
    sums.agentAdded += row.agentAdded;
    sums.agentRemoved += row.agentRemoved;
    sums.commits += row.commits;
    sums.agentCommits += row.agentCommits;
  }
  return {
    ...sums,
    userAdded: Math.max(0, sums.added - sums.agentAdded),
    userRemoved: Math.max(0, sums.removed - sums.agentRemoved),
  };
}

export function locByDay(
  rows: readonly LocDayRow[],
  days: readonly ReportDay[],
): { day: ReportDay; sums: LocSums }[] {
  const byDay = groupBy(rows, (row) => row.day);
  return [...days]
    .reverse()
    .map((day) => ({ day, sums: sumLoc(byDay.get(day) ?? []) }));
}

export function locByProject(
  rows: readonly LocDayRow[],
): { project: string; sums: LocSums }[] {
  return [...groupBy(rows, (row) => row.project)]
    .map(([project, entries]) => ({ project, sums: sumLoc(entries) }))
    .sort((a, b) => b.sums.added - a.sums.added);
}

// ── Formatting ──────────────────────────────────────────────────────────────

const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const whole = new Intl.NumberFormat();
const usd = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

/** 1.2M, 34K, 512. */
export const formatCompact = (value: number) => compact.format(value);
/** 1,234,567. */
export const formatWhole = (value: number) => whole.format(value);
export const formatUsd = (value: number) => usd.format(value);
const usdCompact = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});
/** $1.2K above a thousand, else to the cent: an axis's tick. */
export const formatUsdShort = (value: number) =>
  value >= 1000 ? usdCompact.format(value) : usd.format(value);

/** A day as a Date at local midnight. */
export function dayDate(day: ReportDay): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const shortDayFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

/** "Mon, Dec 7". */
export const formatDay = (day: ReportDay) => dayFormat.format(dayDate(day));
/** "Dec 7". */
export const formatShortDay = (day: ReportDay) =>
  shortDayFormat.format(dayDate(day));

// ── CSV ─────────────────────────────────────────────────────────────────────

export type CsvCell = string | number | null;

/** One cell, quoted when it holds a comma, a quote or a line break. */
function csvCell(value: CsvCell): string {
  if (value === null) return "";
  const text = String(value);
  // A leading =, +, - or @ is a formula to a spreadsheet: neutralised.
  const safe =
    /^[=+\-@]/.test(text) && typeof value === "string" ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A table as CSV text, header first, CRLF line ends (RFC 4180). */
export function toCsv(
  header: readonly string[],
  rows: readonly CsvCell[][],
): string {
  return [header, ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n")
    .concat("\r\n");
}
