import { guardMigration } from "../local-store/backup";
import type { SqlDatabase } from "../local-store/driver";
import { userVersion } from "../local-store/schema";

/**
 * Lanework's session store schema, one migration per `PRAGMA user_version`.
 *
 * NOTE: Append only, as the local board's (`local-store/schema.ts`). A
 * migration that shipped is never edited; add the next one.
 *
 * NOTE: `key` is `agent:id`, the key the rail and the marks have always used,
 * so a conversation is one row however many projects list its folder.
 */
const MIGRATIONS: readonly string[] = [
  // 1: agent_session + agent_subagent (FE-112).
  `
  CREATE TABLE agent_session (
    key                TEXT PRIMARY KEY,
    agent              TEXT NOT NULL,
    cli_id             TEXT NOT NULL,
    project            TEXT,
    folder             TEXT,
    cli_title          TEXT NOT NULL DEFAULT '',
    name               TEXT,
    origin             TEXT NOT NULL CHECK (origin IN ('lanework', 'pulled')),
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    pinned_at          INTEGER,
    conductor_id       TEXT,
    conductor_project  TEXT,
    archived_at        TEXT,
    working            INTEGER NOT NULL DEFAULT 0,
    card_board         TEXT,
    card_id            TEXT,
    bg_running         INTEGER NOT NULL DEFAULT 0,
    bg_total           INTEGER NOT NULL DEFAULT 0,
    source_path        TEXT,
    source_size        INTEGER,
    source_mtime       INTEGER,
    source_offset      INTEGER,
    ingest_state       TEXT
  );
  CREATE INDEX agent_session_rail ON agent_session(
    project, archived_at, pinned_at, updated_at DESC,
    conductor_id, key, agent, cli_id, cli_title, name,
    working, card_board, card_id, bg_running, bg_total
  );
  CREATE UNIQUE INDEX agent_session_conductor
    ON agent_session(conductor_id, conductor_project)
    WHERE conductor_id IS NOT NULL;

  CREATE TABLE agent_subagent (
    session_key  TEXT NOT NULL REFERENCES agent_session(key) ON DELETE CASCADE,
    sub_id       TEXT NOT NULL,
    title        TEXT NOT NULL DEFAULT '',
    type         TEXT,
    updated_at   TEXT NOT NULL,
    working      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_key, sub_id)
  );
  `,
  // 2: who started a conversation with `sessions.start` (FE-128). The rail
  // index is rebuilt with both columns so it still covers what the rail reads.
  `
  ALTER TABLE agent_session ADD COLUMN launched_by_conductor TEXT;
  ALTER TABLE agent_session ADD COLUMN launched_by_project TEXT;
  DROP INDEX agent_session_rail;
  CREATE INDEX agent_session_rail ON agent_session(
    project, archived_at, pinned_at, updated_at DESC,
    conductor_id, key, agent, cli_id, cli_title, name,
    working, card_board, card_id, bg_running, bg_total,
    launched_by_conductor, launched_by_project
  );
  `,
  // 3: whether the user may work in a session a conductor started: off
  // until it lets the user in (`sessions.access`). The rail index is
  // rebuilt with it, as in 2. (4 gives the rows from before it access.)
  `
  ALTER TABLE agent_session
    ADD COLUMN launched_user_access INTEGER NOT NULL DEFAULT 0;
  DROP INDEX agent_session_rail;
  CREATE INDEX agent_session_rail ON agent_session(
    project, archived_at, pinned_at, updated_at DESC,
    conductor_id, key, agent, cli_id, cli_title, name,
    working, card_board, card_id, bg_running, bg_total,
    launched_by_conductor, launched_by_project, launched_user_access
  );
  `,
  // 4: the sessions conductors started before 3 keep the user's access:
  // they were the user's to work in when they ran, and nothing told their
  // conductor it could lock them. Only those started from here on start
  // read-only (`userAccess` on `sessions.start`).
  `
  UPDATE agent_session SET launched_user_access = 1
    WHERE launched_by_conductor IS NOT NULL;
  `,
  // 5: automations and their runs (FE-99). Settings and schedule are JSON:
  // only main reads them, always whole. Runs go with their automation.
  `
  CREATE TABLE automation (
    id               TEXT PRIMARY KEY,
    project          TEXT NOT NULL,
    name             TEXT NOT NULL,
    prompt           TEXT NOT NULL,
    agent            TEXT NOT NULL CHECK (agent IN ('claude', 'codex')),
    settings         TEXT NOT NULL,
    workspace        TEXT NOT NULL CHECK (workspace IN ('current', 'worktree')),
    schedule         TEXT NOT NULL,
    timezone         TEXT NOT NULL,
    grace_minutes    INTEGER NOT NULL,
    timeout_minutes  INTEGER NOT NULL,
    enabled          INTEGER NOT NULL DEFAULT 1,
    next_run_at      TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );
  CREATE INDEX automation_project ON automation(project, name);

  CREATE TABLE automation_run (
    id             TEXT PRIMARY KEY,
    automation_id  TEXT NOT NULL REFERENCES automation(id) ON DELETE CASCADE,
    trigger        TEXT NOT NULL CHECK (trigger IN ('schedule', 'catch_up', 'manual')),
    scheduled_for  TEXT NOT NULL,
    started_at     TEXT,
    ended_at       TEXT,
    status         TEXT NOT NULL CHECK (status IN (
      'queued', 'running', 'succeeded', 'failed', 'timed_out', 'skipped',
      'nothing_to_report'
    )),
    agent          TEXT NOT NULL,
    conversation   TEXT,
    worktree       TEXT,
    error          TEXT,
    created_at     TEXT NOT NULL
  );
  CREATE INDEX automation_run_history
    ON automation_run(automation_id, created_at DESC);
  CREATE INDEX automation_run_active
    ON automation_run(status) WHERE status IN ('queued', 'running');
  `,
  // 6: what a self-paced run said of its pace (FE-172).
  `
  ALTER TABLE automation_run ADD COLUMN note TEXT;
  `,
  // 7: what a run used and cost (FE-177).
  `
  ALTER TABLE automation_run ADD COLUMN input_tokens INTEGER;
  ALTER TABLE automation_run ADD COLUMN output_tokens INTEGER;
  ALTER TABLE automation_run ADD COLUMN cached_tokens INTEGER;
  ALTER TABLE automation_run ADD COLUMN cost_usd REAL;
  `,
  // 8: automations are called routines.
  `
  ALTER TABLE automation RENAME TO routine;
  ALTER TABLE automation_run RENAME TO routine_run;
  ALTER TABLE routine_run RENAME COLUMN automation_id TO routine_id;
  DROP INDEX automation_project;
  CREATE INDEX routine_project ON routine(project, name);
  DROP INDEX automation_run_history;
  CREATE INDEX routine_run_history ON routine_run(routine_id, created_at DESC);
  DROP INDEX automation_run_active;
  CREATE INDEX routine_run_active
    ON routine_run(status) WHERE status IN ('queued', 'running');
  `,
  // 9: the conductor a conversation was the own conversation of, once it
  // let it go (FE-210): /clear, Reset or Wrap up. Many per conductor, so no
  // unique index; the rail index is rebuilt with it, as in 2.
  `
  ALTER TABLE agent_session ADD COLUMN former_conductor_id TEXT;
  ALTER TABLE agent_session ADD COLUMN former_conductor_project TEXT;
  DROP INDEX agent_session_rail;
  CREATE INDEX agent_session_rail ON agent_session(
    project, archived_at, pinned_at, updated_at DESC,
    conductor_id, key, agent, cli_id, cli_title, name,
    working, card_board, card_id, bg_running, bg_total,
    launched_by_conductor, launched_by_project, launched_user_access,
    former_conductor_id
  );
  `,
  // 10: the conductor a routine belongs to (FE-211); null for a project's.
  `
  ALTER TABLE routine ADD COLUMN conductor TEXT;
  `,
  // 11: the Assistant's morning brief and evening wrap are off by default
  // (DEFAULT_ASSISTANT_RHYTHM), so the ones stored on before that turn off,
  // once per install: the version is the marker, and one turned back on
  // later stays on. Only the two built-ins (`assistant-<kind>:<slug>`, no
  // conductor); the user's routines, a conductor's and loops are left alone.
  // NOTE: The store cannot tell a brief on by the old default from one the
  // user kept on deliberately, so that one goes off too; the user picked
  // that trade-off over leaving every old project's routines running.
  `
  UPDATE routine SET enabled = 0, next_run_at = NULL
   WHERE conductor IS NULL
     AND (id GLOB 'assistant-brief:?*' OR id GLOB 'assistant-wrap:?*');
  `,
  // 12: routine guardrails (FE-234). Additive: a routine is read-only until
  // allow_writes; a skipped run says why (the old ones were all missed
  // slots, or a run still going, so they read `missed`); an approval that
  // waits has an expiry; Pause all is one app-wide flag in routine_meta.
  // Every routine keeps its own `enabled`.
  `
  ALTER TABLE routine ADD COLUMN allow_writes INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE routine_run ADD COLUMN skip_reason TEXT;
  ALTER TABLE routine_run ADD COLUMN approval_expires_at TEXT;
  UPDATE routine_run SET skip_reason = 'missed' WHERE status = 'skipped';
  CREATE TABLE routine_meta (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );
  CREATE INDEX routine_run_started ON routine_run(started_at)
    WHERE started_at IS NOT NULL;
  `,
  // 13: a routine's allowed Bash commands (BE-53/D3), a JSON list of rules;
  // NULL is none.
  `
  ALTER TABLE routine ADD COLUMN allow_commands TEXT;
  `,
  // 14: a routine may run on Antigravity (BE-56). SQLite cannot change a
  // CHECK in place, so `routine` is rebuilt with every column and index.
  // NOTE: The store opens with foreign_keys on, which a migration inside its
  // transaction cannot turn off, and dropping `routine` would then cascade
  // every run away. So the runs are held in a plain copy first, `routine_run`
  // goes before `routine`, and it is made again (same columns, checks and
  // indexes) once the new `routine` is in place. A run whose routine is
  // gone (only possible with foreign keys once off) is left out: it would
  // fail the new reference and stop the store from opening.
  `
  CREATE TABLE routine_v14 (
    id               TEXT PRIMARY KEY,
    project          TEXT NOT NULL,
    name             TEXT NOT NULL,
    prompt           TEXT NOT NULL,
    agent            TEXT NOT NULL
                     CHECK (agent IN ('claude', 'codex', 'antigravity')),
    settings         TEXT NOT NULL,
    workspace        TEXT NOT NULL CHECK (workspace IN ('current', 'worktree')),
    schedule         TEXT NOT NULL,
    timezone         TEXT NOT NULL,
    grace_minutes    INTEGER NOT NULL,
    timeout_minutes  INTEGER NOT NULL,
    enabled          INTEGER NOT NULL DEFAULT 1,
    next_run_at      TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    conductor        TEXT,
    allow_writes     INTEGER NOT NULL DEFAULT 0,
    allow_commands   TEXT
  );
  INSERT INTO routine_v14 (id, project, name, prompt, agent, settings,
      workspace, schedule, timezone, grace_minutes, timeout_minutes, enabled,
      next_run_at, created_at, updated_at, conductor, allow_writes,
      allow_commands)
    SELECT id, project, name, prompt, agent, settings, workspace, schedule,
      timezone, grace_minutes, timeout_minutes, enabled, next_run_at,
      created_at, updated_at, conductor, allow_writes, allow_commands
    FROM routine;
  CREATE TABLE routine_run_hold AS SELECT * FROM routine_run;
  DROP TABLE routine_run;
  DROP TABLE routine;
  ALTER TABLE routine_v14 RENAME TO routine;
  CREATE INDEX routine_project ON routine(project, name);

  CREATE TABLE routine_run (
    id                   TEXT PRIMARY KEY,
    routine_id           TEXT NOT NULL REFERENCES routine(id) ON DELETE CASCADE,
    trigger              TEXT NOT NULL
                         CHECK (trigger IN ('schedule', 'catch_up', 'manual')),
    scheduled_for        TEXT NOT NULL,
    started_at           TEXT,
    ended_at             TEXT,
    status               TEXT NOT NULL CHECK (status IN (
      'queued', 'running', 'succeeded', 'failed', 'timed_out', 'skipped',
      'nothing_to_report'
    )),
    agent                TEXT NOT NULL,
    conversation         TEXT,
    worktree             TEXT,
    error                TEXT,
    created_at           TEXT NOT NULL,
    note                 TEXT,
    input_tokens         INTEGER,
    output_tokens        INTEGER,
    cached_tokens        INTEGER,
    cost_usd             REAL,
    skip_reason          TEXT,
    approval_expires_at  TEXT
  );
  INSERT INTO routine_run (id, routine_id, trigger, scheduled_for, started_at,
      ended_at, status, agent, conversation, worktree, error, created_at, note,
      input_tokens, output_tokens, cached_tokens, cost_usd, skip_reason,
      approval_expires_at)
    SELECT id, routine_id, trigger, scheduled_for, started_at, ended_at,
      status, agent, conversation, worktree, error, created_at, note,
      input_tokens, output_tokens, cached_tokens, cost_usd, skip_reason,
      approval_expires_at
    FROM routine_run_hold
    WHERE routine_id IN (SELECT id FROM routine);
  DROP TABLE routine_run_hold;
  CREATE INDEX routine_run_history ON routine_run(routine_id, created_at DESC);
  CREATE INDEX routine_run_active
    ON routine_run(status) WHERE status IN ('queued', 'running');
  CREATE INDEX routine_run_started ON routine_run(started_at)
    WHERE started_at IS NOT NULL;
  `,
  // 15: a routine's failures in a row, whether its first skip outside the
  // run window was told, and where a one-off picked up after the window
  // closed was moved to (BE-68). Additive: every routine starts at 0, not
  // told and not moved.
  `
  ALTER TABLE routine ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE routine ADD COLUMN skip_notified INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE routine ADD COLUMN moved_to TEXT;
  `,
  // 16: unread mark per conversation (FE-260/D1), epoch ms when marked
  // unread or NULL when read. Additive: existing sessions start read. Rebuild
  // the rail index so `RAIL_COLUMNS` stays covered.
  `
  ALTER TABLE agent_session ADD COLUMN unread_at INTEGER;
  DROP INDEX agent_session_rail;
  CREATE INDEX agent_session_rail ON agent_session(
    project, archived_at, pinned_at, updated_at DESC,
    conductor_id, key, agent, cli_id, cli_title, name,
    working, card_board, card_id, bg_running, bg_total,
    launched_by_conductor, launched_by_project, launched_user_access,
    former_conductor_id, unread_at
  );
  `,
];

/** The version a fully migrated database reports. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * Bring the file up to {@link SCHEMA_VERSION}.
 *
 * NOTE: Under `BEGIN IMMEDIATE`, the version re-read inside the lock, as the
 * local board migrates: two windows opening a fresh file at once must not
 * both run `CREATE TABLE`.
 *
 * @returns The version the file is at now.
 * @throws When the file is newer than this build.
 */
export function migrate(db: SqlDatabase): number {
  if (userVersion(db) === SCHEMA_VERSION) return SCHEMA_VERSION;
  // BE-62: a check and a copy beside the file, only when a step will run.
  const before = userVersion(db);
  if (before > 0 && before < SCHEMA_VERSION) guardMigration(db, before);
  db.exec("BEGIN IMMEDIATE");
  try {
    const from = userVersion(db);
    if (from > SCHEMA_VERSION)
      throw new Error(
        `session store is at schema ${from}, newer than this build (${SCHEMA_VERSION})`,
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
