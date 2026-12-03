// The Inbox's history (FE-200): the `notifications` table of the app
// database, and its channels.
//
// - The renderer records toasts and island content; `notify()` records OS
//   notifications here directly.
// - A repeat of an unread entry bumps it (count, time) instead of adding a
//   row: the same `dedupeKey`, or the same source, kind, title and project
//   within ten minutes.
// - Kept to the newest 500 entries and 30 days.
// - Every write that changed a row broadcasts `changed`; the renderer reads
//   again. A write that changed nothing stays quiet, so a window marking what
//   it shows read on `changed` cannot loop.
import { randomUUID } from "node:crypto";
import {
  NOTIFICATION_DESCRIPTION_MAX,
  NOTIFICATION_HISTORY_MAX,
  NOTIFICATION_SOURCES,
  NOTIFICATION_TITLE_MAX,
  NOTIFICATION_TONES,
  type NotificationEntry,
  type NotificationListQuery,
  type NotificationRecordInput,
  type NotificationScope,
  notificationHistoryChannels,
} from "../../../shared/notification-history";
import type { SqlValue } from "../../local-store/driver";
import { appDb } from "../app-db/db";
import { broadcast, handle } from "../ipc";
import * as check from "../ipc-args";

/** How long a repeat without a `dedupeKey` still bumps the entry. */
const REPEAT_WINDOW_MS = 10 * 60_000;

/**
 * How far apart the island and an OS banner may tell of the same thing and
 * still be one entry. Both fire for the same moment (an agent asking), so
 * seconds apart at most.
 */
const TWIN_WINDOW_MS = 60_000;
/** How long an entry is kept. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
/** Prune after this many inserts, besides the first use in a run. */
const PRUNE_EVERY = 50;
const LIST_DEFAULT = 100;
/** The longest `kind`. */
const KIND_MAX = 100;
/** The longest route. */
const ROUTE_MAX = 2000;
/** The most ids one `markRead` takes. */
const IDS_MAX = NOTIFICATION_HISTORY_MAX;

interface Row {
  id: string;
  source: NotificationEntry["source"];
  kind: string;
  tone: NotificationEntry["tone"];
  title: string;
  description: string | null;
  project_slug: string | null;
  route: string | null;
  dedupe_key: string | null;
  count: number;
  read: number;
  created_at: number;
  updated_at: number;
}

function toEntry(row: Row): NotificationEntry {
  const entry: NotificationEntry = {
    id: row.id,
    source: row.source,
    kind: row.kind,
    tone: row.tone,
    title: row.title,
    projectSlug: row.project_slug,
    route: row.route,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    count: Number(row.count),
    read: Number(row.read) === 1,
  };
  if (row.description !== null) entry.description = row.description;
  if (row.dedupe_key !== null) entry.dedupeKey = row.dedupe_key;
  return entry;
}

/** The `WHERE` clause and its parameters for a scope. */
function scopeWhere(scope: NotificationScope): {
  sql: string;
  params: SqlValue[];
} {
  if (scope.projectSlug === undefined) return { sql: "1 = 1", params: [] };
  if (scope.includeAppWide === false)
    return { sql: "project_slug = ?", params: [scope.projectSlug] };
  return {
    sql: "(project_slug = ? OR project_slug IS NULL)",
    params: [scope.projectSlug],
  };
}

let inserts = 0;
let prunedThisRun = false;

/** Drop entries older than 30 days, then all but the newest 500. */
function prune(): void {
  const db = appDb();
  db.prepare("DELETE FROM notifications WHERE updated_at < ?").run(
    Date.now() - KEEP_MS,
  );
  db.prepare(
    `DELETE FROM notifications WHERE id NOT IN (
       SELECT id FROM notifications ORDER BY updated_at DESC, id DESC LIMIT ?
     )`,
  ).run(NOTIFICATION_HISTORY_MAX);
}

/** The database, pruned once per run on the first use. */
function db() {
  const opened = appDb();
  if (!prunedThisRun) {
    prunedThisRun = true;
    prune();
  }
  return opened;
}

function changed(): void {
  broadcast(notificationHistoryChannels.changed, undefined);
}

/** Newest first. */
export function listNotifications(
  query: NotificationListQuery = {},
): NotificationEntry[] {
  const where = scopeWhere(query);
  const params = [...where.params];
  let sql = `SELECT * FROM notifications WHERE ${where.sql}`;
  if (query.before !== undefined) {
    sql += " AND updated_at < ?";
    params.push(query.before);
  }
  sql += " ORDER BY updated_at DESC, id DESC LIMIT ?";
  params.push(query.limit ?? LIST_DEFAULT);
  return (
    db()
      .prepare(sql)
      .all(...params) as unknown as Row[]
  ).map(toEntry);
}

/**
 * Add an entry, or bump the unread one it repeats.
 *
 * A bump keeps the entry unread, counts it, moves it to now and takes the
 * new tone, description and route: the latest says where things stand (a
 * "loading" toast followed by its "success" with the same key).
 */
export function recordNotification(
  input: NotificationRecordInput,
): NotificationEntry {
  const store = db();
  const now = Date.now();
  const title = input.title.slice(0, NOTIFICATION_TITLE_MAX);
  const description =
    input.description?.slice(0, NOTIFICATION_DESCRIPTION_MAX) ?? null;
  const twin = findTwin(input, title, now);
  if (twin) return mergeTwin(twin, input, description);
  const repeat = (input.dedupeKey !== undefined
    ? store
        .prepare(
          `SELECT * FROM notifications WHERE read = 0 AND dedupe_key = ?
             ORDER BY updated_at DESC LIMIT 1`,
        )
        .get(input.dedupeKey)
    : store
        .prepare(
          `SELECT * FROM notifications
             WHERE read = 0 AND dedupe_key IS NULL AND source = ? AND kind = ?
               AND title = ? AND project_slug IS ? AND updated_at >= ?
             ORDER BY updated_at DESC LIMIT 1`,
        )
        .get(
          input.source,
          input.kind,
          title,
          input.projectSlug,
          now - REPEAT_WINDOW_MS,
        )) as unknown as Row | undefined;

  let row: Row;
  if (repeat) {
    store
      .prepare(
        `UPDATE notifications
         SET count = count + 1, updated_at = ?, tone = ?, title = ?,
             description = ?, route = ?
         WHERE id = ?`,
      )
      .run(now, input.tone, title, description, input.route, repeat.id);
    row = {
      ...repeat,
      count: Number(repeat.count) + 1,
      updated_at: now,
      tone: input.tone,
      title,
      description,
      route: input.route,
    };
  } else {
    row = {
      id: randomUUID(),
      source: input.source,
      kind: input.kind,
      tone: input.tone,
      title,
      description,
      project_slug: input.projectSlug,
      route: input.route,
      dedupe_key: input.dedupeKey ?? null,
      count: 1,
      read: 0,
      created_at: now,
      updated_at: now,
    };
    store
      .prepare(
        `INSERT INTO notifications (id, source, kind, tone, title, description,
           project_slug, route, dedupe_key, count, read, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
      )
      .run(
        row.id,
        row.source,
        row.kind,
        row.tone,
        row.title,
        row.description,
        row.project_slug,
        row.route,
        row.dedupe_key,
        now,
        now,
      );
    inserts += 1;
    if (inserts % PRUNE_EVERY === 0) prune();
  }
  changed();
  return toEntry(row);
}

/**
 * The unread entry another source just recorded for the same thing: the
 * island and an OS banner both tell of an agent asking, with one title and
 * one route.
 */
function findTwin(
  input: NotificationRecordInput,
  title: string,
  now: number,
): Row | undefined {
  if (!input.route) return undefined;
  return db()
    .prepare(
      `SELECT * FROM notifications
         WHERE read = 0 AND source != ? AND title = ? AND route = ?
           AND project_slug IS ? AND updated_at >= ?
         ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(
      input.source,
      title,
      input.route,
      input.projectSlug,
      now - TWIN_WINDOW_MS,
    ) as unknown as Row | undefined;
}

/**
 * Fold a twin into the entry already there: one event, so no count. The
 * longer description wins (the island's names the conversation too), and
 * the entry takes the key it lacked, so dismissing the island reads it.
 */
function mergeTwin(
  twin: Row,
  input: NotificationRecordInput,
  description: string | null,
): NotificationEntry {
  const longer =
    description && description.length > (twin.description?.length ?? 0)
      ? description
      : twin.description;
  const key = twin.dedupe_key ?? input.dedupeKey ?? null;
  const result = db()
    .prepare(
      "UPDATE notifications SET description = ?, dedupe_key = ? WHERE id = ?",
    )
    .run(longer, key, twin.id);
  afterWrite(result);
  return toEntry({ ...twin, description: longer, dedupe_key: key });
}

/** Broadcast when `changes` says a row moved; answers nothing. */
function afterWrite(result: { changes: number | bigint }): void {
  if (Number(result.changes) > 0) changed();
}

export function markNotificationsRead(ids: string[]): void {
  if (!ids.length) return;
  afterWrite(
    db()
      .prepare(
        `UPDATE notifications SET read = 1
         WHERE read = 0 AND id IN (SELECT value FROM json_each(?))`,
      )
      .run(JSON.stringify(ids)),
  );
}

export function markNotificationsReadByKey(dedupeKey: string): void {
  afterWrite(
    db()
      .prepare(
        "UPDATE notifications SET read = 1 WHERE read = 0 AND dedupe_key = ?",
      )
      .run(dedupeKey),
  );
}

export function markAllNotificationsRead(scope: NotificationScope = {}): void {
  const where = scopeWhere(scope);
  afterWrite(
    db()
      .prepare(
        `UPDATE notifications SET read = 1 WHERE read = 0 AND ${where.sql}`,
      )
      .run(...where.params),
  );
}

export function clearNotifications(scope: NotificationScope = {}): void {
  const where = scopeWhere(scope);
  afterWrite(
    db()
      .prepare(`DELETE FROM notifications WHERE ${where.sql}`)
      .run(...where.params),
  );
}

export function unreadNotificationCount(scope: NotificationScope = {}): number {
  const where = scopeWhere(scope);
  const row = db()
    .prepare(
      `SELECT COUNT(*) AS n FROM notifications WHERE read = 0 AND ${where.sql}`,
    )
    .get(...where.params);
  return Number(row?.n ?? 0);
}

// ── Arguments ──────────────────────────────────────────────────────────────

/** A plain object with only `keys`, or undefined for an absent argument. */
function options(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Options must be an object.");
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record))
    if (!keys.includes(key)) throw new Error(`Unknown option: ${key}`);
  return record;
}

/** The optional single argument of a channel: zero or one of them. */
function optional(args: unknown[]): unknown {
  if (args.length > 1) throw new Error("Wrong number of arguments");
  return args[0];
}

const SCOPE_KEYS = ["projectSlug", "includeAppWide"] as const;

function checkScope(record: Record<string, unknown>): NotificationScope {
  const scope: NotificationScope = {};
  if (record.projectSlug !== undefined)
    scope.projectSlug = check.slug(record.projectSlug);
  if (record.includeAppWide !== undefined) {
    if (typeof record.includeAppWide !== "boolean")
      throw new Error("includeAppWide must be true or false.");
    scope.includeAppWide = record.includeAppWide;
  }
  return scope;
}

function checkListQuery(value: unknown): NotificationListQuery {
  const record = options(value, [...SCOPE_KEYS, "limit", "before"]);
  const query: NotificationListQuery = checkScope(record);
  if (record.limit !== undefined)
    query.limit = check.int(record.limit, 1, NOTIFICATION_HISTORY_MAX);
  if (record.before !== undefined)
    query.before = check.int(record.before, 0, Number.MAX_SAFE_INTEGER);
  return query;
}

/** A string up to `max` characters, cut rather than refused. */
function text(value: unknown, max: number, message: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(message);
  return value.slice(0, max);
}

function checkRecordInput(value: unknown): NotificationRecordInput {
  const record = options(value, [
    "source",
    "kind",
    "tone",
    "title",
    "description",
    "projectSlug",
    "route",
    "dedupeKey",
  ]);
  if (value === undefined) throw new Error("A notification is required.");
  const kind = record.kind;
  if (typeof kind !== "string" || !kind.trim() || kind.length > KIND_MAX)
    throw new Error("A notification kind is required.");
  const route = record.route ?? null;
  if (
    route !== null &&
    (typeof route !== "string" ||
      !route.startsWith("/") ||
      route.length > ROUTE_MAX)
  )
    throw new Error("A route is a path starting with /.");
  const input: NotificationRecordInput = {
    source: check.oneOf(record.source, NOTIFICATION_SOURCES),
    kind,
    tone: check.oneOf(record.tone, NOTIFICATION_TONES),
    title: text(
      record.title,
      NOTIFICATION_TITLE_MAX,
      "A notification title is required.",
    ),
    projectSlug:
      record.projectSlug === null || record.projectSlug === undefined
        ? null
        : check.slug(record.projectSlug),
    route,
  };
  if (record.description !== undefined && record.description !== null) {
    if (typeof record.description !== "string")
      throw new Error("A description is text.");
    if (record.description)
      input.description = record.description.slice(
        0,
        NOTIFICATION_DESCRIPTION_MAX,
      );
  }
  if (record.dedupeKey !== undefined && record.dedupeKey !== null)
    input.dedupeKey = check.id(record.dedupeKey, "A dedupe key is required.");
  return input;
}

function checkIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > IDS_MAX)
    throw new Error("A list of ids is required.");
  return value.map((item) => check.id(item));
}

/** Register the history's channels, beside `registerNotifications`. */
export function registerNotificationHistory(devUrl: string | undefined): void {
  const channels = notificationHistoryChannels;

  handle(channels.list, devUrl, (args) =>
    listNotifications(checkListQuery(optional(args))),
  );

  handle(channels.record, devUrl, (args) => {
    const [input] = check.arity(args, 1);
    return recordNotification(checkRecordInput(input));
  });

  handle(channels.markRead, devUrl, (args): void => {
    const [ids] = check.arity(args, 1);
    markNotificationsRead(checkIds(ids));
  });

  handle(channels.markReadByKey, devUrl, (args): void => {
    const [key] = check.arity(args, 1);
    markNotificationsReadByKey(check.id(key, "A dedupe key is required."));
  });

  handle(channels.markAllRead, devUrl, (args): void => {
    markAllNotificationsRead(checkScope(options(optional(args), SCOPE_KEYS)));
  });

  handle(channels.clear, devUrl, (args): void => {
    clearNotifications(checkScope(options(optional(args), SCOPE_KEYS)));
  });

  handle(channels.unreadCount, devUrl, (args): number =>
    unreadNotificationCount(checkScope(options(optional(args), SCOPE_KEYS))),
  );
}
