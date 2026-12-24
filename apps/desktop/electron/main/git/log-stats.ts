// Lines committed per day in one folder, from `git log --numstat` (PD-13/D10).
// Live from git, no stored table: the log is the source of truth and a
// rewritten history corrects itself.
//
// NOTE: `parseLogStats` is pure so a script can run it without Electron.

import {
  AGENT_TRAILER_EMAILS,
  type LocDayRow,
  type ReportDay,
  reportDay,
} from "../../../shared/reports";
import { gitRead } from "./runner";
import { readsAllowed } from "./trust-gate";

const RECORD = "\x01";
const FIELD = "\x02";
const TRAILER_SEP = "\x03";

// Dates by author time: a commit belongs to the day it was written, which a
// rebase or amend does not move.
const LOG_FORMAT = `--format=${RECORD}%H${FIELD}%at${FIELD}%(trailers:key=Co-authored-by,valueonly,separator=%x03)`;

export interface DayStats {
  added: number;
  removed: number;
  agentAdded: number;
  agentRemoved: number;
  commits: number;
  agentCommits: number;
}

/** Whether a `Co-Authored-By` value (`Name <email>`) names Claude or Codex. */
function isAgentTrailer(value: string): boolean {
  const email = /<([^>]*)>/.exec(value)?.[1]?.trim().toLowerCase();
  return email !== undefined && email in AGENT_TRAILER_EMAILS;
}

/**
 * Sum `git log --numstat` output (in {@link LOG_FORMAT}) by local day.
 * Days outside `from`..`to` are dropped; binary files ("-\t-") count 0.
 */
export function parseLogStats(
  output: string,
  from: ReportDay,
  to: ReportDay,
): Map<ReportDay, DayStats> {
  const days = new Map<ReportDay, DayStats>();
  for (const record of output.split(RECORD)) {
    if (!record) continue;
    const [head = "", ...rest] = record.split("\n");
    const [, epoch, trailers = ""] = head.split(FIELD);
    const seconds = Number(epoch);
    if (!Number.isFinite(seconds) || epoch === "") continue;
    const day = reportDay(seconds * 1000);
    if (day < from || day > to) continue;
    const agent = trailers.split(TRAILER_SEP).some(isAgentTrailer);
    let added = 0;
    let removed = 0;
    for (const line of rest) {
      const [a, r] = line.split("\t");
      if (a === undefined || r === undefined) continue;
      // Binary files print "-"; Number("-") is NaN, so they add nothing.
      if (/^\d+$/.test(a)) added += Number(a);
      if (/^\d+$/.test(r)) removed += Number(r);
    }
    const stats = days.get(day) ?? {
      added: 0,
      removed: 0,
      agentAdded: 0,
      agentRemoved: 0,
      commits: 0,
      agentCommits: 0,
    };
    stats.added += added;
    stats.removed += removed;
    stats.commits += 1;
    if (agent) {
      stats.agentAdded += added;
      stats.agentRemoved += removed;
      stats.agentCommits += 1;
    }
    days.set(day, stats);
  }
  return days;
}

const CACHE_MAX = 64;
const cache = new Map<string, Map<ReportDay, DayStats>>();

function remember(key: string, value: Map<ReportDay, DayStats>): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

/**
 * One folder's lines per day for `from`..`to` (inclusive, local days).
 *
 * @returns Days with at least one commit; empty when the folder is not a git
 *   repository, has no commits, or is one the user has not trusted (BE-58).
 */
export async function folderDayStats(
  folder: string,
  from: ReportDay,
  to: ReportDay,
): Promise<Map<ReportDay, DayStats>> {
  if (!(await readsAllowed(folder))) return new Map();
  let head: string;
  try {
    head = (
      await gitRead(folder, ["rev-parse", "--verify", "HEAD"])
    ).stdout.trim();
  } catch {
    return new Map();
  }
  const key = `${folder}\0${head}\0${from}\0${to}`;
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    // `--since` filters on commit time, which is never before author time,
    // so every commit written in the window is read; the parser trims the
    // end by author day.
    const { stdout } = await gitRead(
      folder,
      ["log", "--numstat", "--no-merges", `--since=${from} 00:00`, LOG_FORMAT],
      { timeout: 60_000 },
    );
    const stats = parseLogStats(stdout, from, to);
    remember(key, stats);
    return stats;
  } catch {
    return new Map();
  }
}

/** A project's rows: its folders' days added together, sorted by day. */
export async function locDays(
  project: string,
  folders: string[],
  from: ReportDay,
  to: ReportDay,
): Promise<LocDayRow[]> {
  const total = new Map<ReportDay, DayStats>();
  for (const folder of folders) {
    for (const [day, s] of await folderDayStats(folder, from, to)) {
      const t = total.get(day);
      if (!t) {
        total.set(day, { ...s });
        continue;
      }
      t.added += s.added;
      t.removed += s.removed;
      t.agentAdded += s.agentAdded;
      t.agentRemoved += s.agentRemoved;
      t.commits += s.commits;
      t.agentCommits += s.agentCommits;
    }
  }
  return [...total.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, s]) => ({ day, project, ...s }));
}
