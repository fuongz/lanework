import type { SqlDatabase } from "../../local-store/driver";

/**
 * The app database's schema, one step per `PRAGMA user_version`.
 *
 * A feature that needs a table appends one step here and owns its queries in
 * its own folder (`notifications/history.ts` for the first one; the
 * `settings` table's are in `settings.ts` beside this file).
 *
 * NOTE: Append only. A step that shipped is never edited: a machine that
 * already ran it will not run it again, so an edit would split the installed
 * base into two schemas that both claim the same version. Add the next one.
 */
const MIGRATIONS: readonly string[] = [
  // 1: the Inbox's history of toasts, island content and OS notifications
  // (FE-200). Times are epoch milliseconds; `read` is 0 or 1.
  `
  CREATE TABLE notifications (
    id            TEXT PRIMARY KEY,
    source        TEXT NOT NULL,
    kind          TEXT NOT NULL,
    tone          TEXT NOT NULL,
    title         TEXT NOT NULL,
    description   TEXT,
    project_slug  TEXT,
    route         TEXT,
    dedupe_key    TEXT,
    count         INTEGER NOT NULL DEFAULT 1,
    read          INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );
  CREATE INDEX notifications_project ON notifications(project_slug, updated_at);
  CREATE INDEX notifications_read ON notifications(read);
  `,
  // 2: small per-machine settings and caches, one row per concern (BE-10;
  // `settings.ts`). `value` is the whole object as JSON; `updated_at` is
  // epoch milliseconds.
  `
  CREATE TABLE settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  `,
  // 3: the project Assistant's own records (FE-206; `assistant/store.ts`).
  // `assistant_activity` is what it did on its own, one row per action;
  // `ref` is the ActivityRef as JSON, or NULL. `assistant_state` keeps per
  // project when the user last opened it and when the last brief and wrap
  // ran. `assistant_days` is each day the evening wrap closed, with the
  // handoff it wrote. Times are epoch milliseconds.
  `
  CREATE TABLE assistant_activity (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    project   TEXT NOT NULL,
    at        INTEGER NOT NULL,
    kind      TEXT NOT NULL,
    summary   TEXT NOT NULL,
    ref       TEXT
  );
  CREATE INDEX assistant_activity_project ON assistant_activity(project, at);
  CREATE TABLE assistant_state (
    project   TEXT PRIMARY KEY,
    seen_at   INTEGER,
    brief_at  INTEGER,
    wrap_at   INTEGER
  );
  CREATE TABLE assistant_days (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    project       TEXT NOT NULL,
    at            INTEGER NOT NULL,
    conversation  TEXT,
    handoff       TEXT
  );
  CREATE INDEX assistant_days_project ON assistant_days(project, at);
  `,
];

/** The schema this build writes. */
const SCHEMA_VERSION = MIGRATIONS.length;

function userVersion(db: SqlDatabase): number {
  const row = db.prepare("PRAGMA user_version").get();
  return Number(row?.user_version ?? 0);
}

/**
 * Bring `db` up to {@link SCHEMA_VERSION}, every missing step in one
 * transaction.
 *
 * @throws When the file is at a newer schema than this build knows (a
 *   downgrade), or a step fails; nothing is applied then.
 */
export function migrate(db: SqlDatabase): number {
  if (userVersion(db) === SCHEMA_VERSION) return SCHEMA_VERSION;
  db.exec("BEGIN IMMEDIATE");
  try {
    const from = userVersion(db);
    if (from > SCHEMA_VERSION)
      throw new Error(
        `app database is at schema ${from}, newer than this build (${SCHEMA_VERSION})`,
      );
    for (let version = from; version < SCHEMA_VERSION; version += 1) {
      db.exec(MIGRATIONS[version] as string);
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return SCHEMA_VERSION;
}
