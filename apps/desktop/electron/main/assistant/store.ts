// The project Assistant's own records in the app database (FE-206,
// migration 3): what it did on its own, when the user last opened it, when
// its brief and wrap last ran, and the days its evening wrap closed.
//
// - Rows are keyed by the project's key (its id, else its slug), the key
//   the engines, the rail and the leads use.
// - Append only, but kept bounded: rows older than 90 days, and all but each
//   project's newest 2000, go once per run on the first write.
import {
  ACTIVITY_KINDS,
  ACTIVITY_LIST_MAX,
  type ActivityEntry,
  type ActivityKind,
  type ActivityRef,
  type ActivitySince,
  type AssistantDayMarker,
  type AssistantEvent,
  assistantChannels,
  DAY_MARKERS_MAX,
} from "../../../shared/assistant";
import type { SqlValue } from "../../local-store/driver";
import { appDb } from "../app-db/db";
import { broadcast } from "../ipc";

/** How long an activity row is kept. */
const KEEP_MS = 90 * 24 * 60 * 60_000;
/** The most activity rows kept per project. */
const KEEP_ROWS = 2000;
/** The longest summary kept; a longer one is cut. */
const SUMMARY_MAX = 500;
/** The longest report a `brief` entry keeps: 5 lines, line breaks kept. */
const REPORT_MAX = 1200;
/** The longest handoff a day marker keeps. */
const HANDOFF_MAX = 4000;

const REF_KEYS = [
  "conversation",
  "session",
  "chainId",
  "runId",
  "card",
  "url",
] as const;

let pruned = false;

function db() {
  const opened = appDb();
  if (!pruned) {
    pruned = true;
    opened
      .prepare("DELETE FROM assistant_activity WHERE at < ?")
      .run(Date.now() - KEEP_MS);
    opened
      .prepare(
        `DELETE FROM assistant_activity WHERE id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (
               PARTITION BY project ORDER BY at DESC, id DESC
             ) AS n FROM assistant_activity
           ) WHERE n > ?
         )`,
      )
      .run(KEEP_ROWS);
  }
  return opened;
}

function changed(project: string, what: AssistantEvent["what"]): void {
  broadcast(assistantChannels.changed, {
    project,
    what,
  } satisfies AssistantEvent);
}

function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** `text` with its line breaks, each line's spaces folded, cut to `max`. */
function cutLines(text: string, max: number): string {
  const lines = text
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return lines.length > max ? `${lines.slice(0, max - 1)}…` : lines;
}

/** A ref as stored: only its known string fields; null for none. */
function refOf(value: unknown): ActivityRef | null {
  if (typeof value !== "string") return null;
  try {
    const raw = JSON.parse(value) as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") return null;
    const out: ActivityRef = {};
    for (const key of REF_KEYS)
      if (typeof raw[key] === "string") out[key] = raw[key] as string;
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

function entryOf(row: Record<string, unknown>): ActivityEntry | null {
  const kind = row.kind as ActivityKind;
  if (!ACTIVITY_KINDS.includes(kind)) return null;
  return {
    at: Number(row.at),
    kind,
    summary: String(row.summary ?? ""),
    ref: refOf(row.ref),
  };
}

/**
 * Add one thing the Assistant did to `project`'s log, and tell the pages.
 * A database that cannot open costs the entry, never the caller.
 */
export function recordActivity(
  project: string,
  kind: ActivityKind,
  summary: string,
  ref: ActivityRef | null = null,
  at = Date.now(),
): void {
  const kept: ActivityRef = {};
  for (const key of REF_KEYS)
    if (typeof ref?.[key] === "string" && ref[key])
      kept[key] = (ref[key] as string).slice(0, 2000);
  try {
    db()
      .prepare(
        "INSERT INTO assistant_activity (project, at, kind, summary, ref) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        project,
        at,
        kind,
        kind === "brief" && summary.includes("\n")
          ? cutLines(summary, REPORT_MAX)
          : cut(summary, SUMMARY_MAX),
        Object.keys(kept).length ? JSON.stringify(kept) : null,
      );
  } catch (error) {
    console.error("Unable to record the Assistant's activity", error);
    return;
  }
  changed(project, "activity");
}

/**
 * `project`'s log, newest first: at most `limit`, and only entries before
 * `before` (epoch ms) when it is given, for the next page.
 */
export function listActivity(
  project: string,
  limit: number,
  before?: number,
): ActivityEntry[] {
  const params: SqlValue[] = [project];
  let sql =
    "SELECT at, kind, summary, ref FROM assistant_activity WHERE project = ?";
  if (before !== undefined) {
    sql += " AND at < ?";
    params.push(before);
  }
  sql += " ORDER BY at DESC, id DESC LIMIT ?";
  params.push(Math.min(Math.max(1, limit), ACTIVITY_LIST_MAX));
  return db()
    .prepare(sql)
    .all(...params)
    .flatMap((row) => {
      const entry = entryOf(row);
      return entry ? [entry] : [];
    });
}

interface State {
  seenAt: number | null;
  briefAt: number | null;
  wrapAt: number | null;
}

/** When the user last opened the Assistant, and its brief and wrap ran. */
export function stateOf(project: string): State {
  const row = db()
    .prepare(
      "SELECT seen_at, brief_at, wrap_at FROM assistant_state WHERE project = ?",
    )
    .get(project);
  const time = (value: unknown) =>
    value === null || value === undefined ? null : Number(value);
  return {
    seenAt: time(row?.seen_at),
    briefAt: time(row?.brief_at),
    wrapAt: time(row?.wrap_at),
  };
}

const STATE_COLUMNS = {
  seenAt: "seen_at",
  briefAt: "brief_at",
  wrapAt: "wrap_at",
} as const;

/** Set one of {@link stateOf}'s times. */
export function setStateTime(
  project: string,
  field: keyof State,
  at = Date.now(),
): void {
  const column = STATE_COLUMNS[field];
  db()
    .prepare(
      `INSERT INTO assistant_state (project, ${column}) VALUES (?, ?)
       ON CONFLICT(project) DO UPDATE SET ${column} = excluded.${column}`,
    )
    .run(project, at);
}

/**
 * What was done since the user last opened the Assistant: the helper its
 * page leads with. Never opened: the newest page of everything.
 */
export function activitySince(project: string): ActivitySince {
  const { seenAt } = stateOf(project);
  const params: SqlValue[] = [project];
  let sql =
    "SELECT at, kind, summary, ref FROM assistant_activity WHERE project = ?";
  if (seenAt !== null) {
    sql += " AND at > ?";
    params.push(seenAt);
  }
  sql += " ORDER BY at DESC, id DESC LIMIT ?";
  params.push(ACTIVITY_LIST_MAX + 1);
  const rows = db()
    .prepare(sql)
    .all(...params)
    .flatMap((row) => {
      const entry = entryOf(row);
      return entry ? [entry] : [];
    });
  return {
    since: seenAt,
    entries: rows.slice(0, ACTIVITY_LIST_MAX),
    more: rows.length > ACTIVITY_LIST_MAX,
  };
}

/** The user opened the Assistant now: what was done until now is seen. */
export function markSeen(project: string): void {
  setStateTime(project, "seenAt");
  changed(project, "activity");
}

/** Close a day: the evening wrap finished (FE-206). */
export function addDay(project: string, marker: AssistantDayMarker): void {
  db()
    .prepare(
      "INSERT INTO assistant_days (project, at, conversation, handoff) VALUES (?, ?, ?, ?)",
    )
    .run(
      project,
      marker.at,
      marker.conversation,
      marker.handoff ? marker.handoff.slice(0, HANDOFF_MAX) : null,
    );
  setStateTime(project, "wrapAt", marker.at);
  changed(project, "assistant");
}

/** The days the evening wrap closed, newest first. */
export function listDays(project: string): AssistantDayMarker[] {
  return db()
    .prepare(
      "SELECT at, conversation, handoff FROM assistant_days WHERE project = ? ORDER BY at DESC, id DESC LIMIT ?",
    )
    .all(project, DAY_MARKERS_MAX)
    .map((row) => ({
      at: Number(row.at),
      conversation:
        typeof row.conversation === "string" ? row.conversation : null,
      handoff: typeof row.handoff === "string" ? row.handoff : null,
    }));
}
