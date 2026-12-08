// Reports (PD-13): tokens, quota and lines of code per day, from data the
// app already has.
//
// - Main keeps a daily rollup in app.sqlite (`report_day`,
//   `report_quota_day`, `report_loc_day`), current in the background; the
//   page reads it for a window of days and a scope (one project, or all).
// - No LLM is ever called to make a report: every number is read from the
//   CLIs' transcripts, the usage history and git.
//
// NOTE: Pure data and arithmetic only, shared by main and the renderer:
// nothing here may import Node or Electron.

import type { ForecastWindow } from "./usage-forecast";

/** The harnesses whose tokens are counted. */
export const REPORT_AGENTS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const;
export type ReportAgent = (typeof REPORT_AGENTS)[number];

/** How long rollup rows are kept, in days (PD-13/D16). */
export const REPORT_RETENTION_DAYS = 400;

/**
 * A day, `YYYY-MM-DD`, in the machine's local time: a row belongs to the
 * day the user lived it, not the UTC one.
 */
export type ReportDay = string;

/**
 * Tokens one model used on one day, in one project (PD-13/D25).
 *
 * - `project` null: a conversation the app cannot place in a project
 *   (started outside Lanework, in a folder no project has). Shown as
 *   "Outside Lanework" and counted in the totals.
 * - `model` null: the transcript named none. Shown as "Unknown model".
 * - `instance` null: the harness's default account.
 */
export interface TokenDayRow {
  day: ReportDay;
  /** The project's slug, or null for Outside Lanework. */
  project: string | null;
  agent: ReportAgent;
  /** The model id as the transcript names it, or null when unknown. */
  model: string | null;
  /** A harness instance id (accounts), or null for the default one. */
  instance: string | null;
  /** Input tokens not served from the cache (Codex's input minus cached). */
  input: number;
  output: number;
  /** Input tokens read from the prompt cache. */
  cached: number;
  /** What the transcript says it cost, when it says; else null. */
  costUsd: number | null;
}

/**
 * One rate-limit window's use on one day (PD-13/D13): the highest percent
 * seen that day and the last one. Recorded from install on; it cannot be
 * backfilled.
 */
export interface QuotaDayRow {
  day: ReportDay;
  /** The harnesses that report windows: Claude and Codex. */
  agent: ReportAgent;
  instance: string | null;
  window: ForecastWindow;
  /** 0-100. The day's highest reading. */
  peakPercent: number;
  /** 0-100. The day's last reading. */
  endPercent: number;
  /** How many readings the day had. */
  samples: number;
}

/**
 * Lines committed on one day in one project's repository (PD-13/D10):
 * `added`/`removed` are every commit's, `agentAdded`/`agentRemoved` the
 * part from commits with a Claude or Codex Co-Authored-By trailer. The
 * user's are the difference. Uncommitted work is not counted.
 */
export interface LocDayRow {
  day: ReportDay;
  project: string;
  added: number;
  removed: number;
  agentAdded: number;
  agentRemoved: number;
  commits: number;
  /** Of `commits`, those with an agent trailer. */
  agentCommits: number;
}

/** The trailer emails that make a commit's lines an agent's. */
export const AGENT_TRAILER_EMAILS: Readonly<Record<string, ReportAgent>> = {
  "noreply@anthropic.com": "claude",
  "noreply@openai.com": "codex",
};

// ── Window and scope ────────────────────────────────────────────────────────

/** The page's window presets (PD-13/D1); `week` is the default. */
export const REPORT_PRESETS = ["day", "week", "month", "custom"] as const;
export type ReportPreset = (typeof REPORT_PRESETS)[number];
export const DEFAULT_REPORT_PRESET: ReportPreset = "week";

/** Days each fixed preset covers, today included. */
export const REPORT_PRESET_DAYS: Record<
  Exclude<ReportPreset, "custom">,
  number
> = { day: 1, week: 7, month: 30 };

/** What the page asks for. Both days inclusive; `from` <= `to`. */
export interface ReportsRequest {
  /** A project's slug, or null for every project (PD-13/D7). */
  project: string | null;
  from: ReportDay;
  to: ReportDay;
}

/** Where the rollup stands, so the page can say what is still missing. */
export interface ReportsStatus {
  /** The first scan has not finished: older days may still grow. */
  backfilling: boolean;
  /** Epoch ms of the last finished scan, or null before the first. */
  scannedAt: number | null;
  /** The first day with a quota snapshot, or null before any. */
  quotaSince: ReportDay | null;
}

/** The window's rows, each list sorted by day. */
export interface ReportsResponse {
  request: ReportsRequest;
  tokens: TokenDayRow[];
  quota: QuotaDayRow[];
  loc: LocDayRow[];
  status: ReportsStatus;
}

/** What changed, pushed to every window: the rollup took in new data. */
export interface ReportsChange {
  /** The days that changed, or null when it cannot say (a backfill). */
  days: ReportDay[] | null;
}

export const reportsChannels = {
  get: "reports:get",
  /** Rescan now instead of waiting for the background tick. */
  refresh: "reports:refresh",
  /** Main → renderer: the rollup changed. */
  changed: "reports:changed",
} as const;

export interface DesktopReportsApi {
  /** @throws When the request does not check (see {@link checkReportsRequest}). */
  get: (request: ReportsRequest) => Promise<ReportsResponse>;
  /** Resolves once the scan it started (or the one running) ends. */
  refresh: () => Promise<ReportsStatus>;
  onChanged: (listener: (change: ReportsChange) => void) => () => void;
}

// ── Days ────────────────────────────────────────────────────────────────────

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n: number) => String(n).padStart(2, "0");

/** The local day `at` (epoch ms, or a Date) falls on. */
export function reportDay(at: number | Date): ReportDay {
  const date = typeof at === "number" ? new Date(at) : at;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Whether `value` is a real `YYYY-MM-DD` day. */
export function isReportDay(value: unknown): value is ReportDay {
  if (typeof value !== "string") return false;
  const match = DAY_PATTERN.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number) as [number, number, number, number];
  const date = new Date(y, m - 1, d);
  return (
    date.getFullYear() === y &&
    date.getMonth() === m - 1 &&
    date.getDate() === d
  );
}

/** `day` moved by `by` days (negative goes back). */
export function shiftDay(day: ReportDay, by: number): ReportDay {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return reportDay(new Date(y, m - 1, d + by));
}

/** Every day from `from` to `to`, both included; [] when `from` > `to`. */
export function daysBetween(from: ReportDay, to: ReportDay): ReportDay[] {
  const days: ReportDay[] = [];
  for (let day = from; day <= to; day = shiftDay(day, 1)) days.push(day);
  return days;
}

/** A fixed preset's window, ending `today`. */
export function presetRange(
  preset: Exclude<ReportPreset, "custom">,
  today: ReportDay,
): { from: ReportDay; to: ReportDay } {
  return { from: shiftDay(today, 1 - REPORT_PRESET_DAYS[preset]), to: today };
}

/**
 * `value` as a request, or null when it does not check: real days,
 * `from` <= `to`, at most {@link REPORT_RETENTION_DAYS} days, a slug or null.
 */
export function checkReportsRequest(value: unknown): ReportsRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!isReportDay(v.from) || !isReportDay(v.to) || v.from > v.to) return null;
  if (v.project !== null && (typeof v.project !== "string" || !v.project))
    return null;
  if (shiftDay(v.from, REPORT_RETENTION_DAYS) <= v.to) return null;
  return { project: v.project, from: v.from, to: v.to };
}

/** A row's total tokens, as the page sums them. */
export function tokenTotal(
  row: Pick<TokenDayRow, "input" | "output" | "cached">,
): number {
  return row.input + row.output + row.cached;
}
