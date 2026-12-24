// What happens to a database file before a migration changes it (BE-62):
//
// 1. `PRAGMA quick_check`. A file that fails it is not migrated and not
//    replaced: {@link DatabaseDamagedError} names the file and the newest
//    backup beside it, and the app shows it. Nothing ever starts on an empty
//    database in its place.
// 2. `VACUUM INTO` a copy beside it, `<file>.backup-<date>-v<schema>`. The two
//    newest copies stay, older ones go. A copy that cannot be made refuses the
//    migration: an old file is better than a half-migrated one nobody can
//    undo.
//
// Only a migration that will actually run does this (the file's schema is
// below the build's): not every open.
//
// NOTE: There is no crash signal to check on open: nothing records a clean
// quit, and a `-wal` file beside the database is as often another process
// writing as a crash. So an open checks the file only before a migration; a
// file that cannot be opened at all (not a database, malformed) is reported
// with the same error by {@link explainOpenError}.
//
// Nothing here imports Electron: the app, the MCP server and the hook all
// migrate the same files.

import { chmodSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SqlDatabase } from "./driver";

/** How many backups of one database stay beside it. */
export const BACKUPS_KEPT = 2;

/** A database file that is damaged; it was left as it is. */
export class DatabaseDamagedError extends Error {
  constructor(
    readonly file: string,
    readonly detail: string,
    /** The newest backup beside it, or null when there is none. */
    readonly backup: string | null,
  ) {
    super(
      `${file} is damaged (${detail}). Lanework left it as it is and did not start on an empty database in its place. ${
        backup
          ? `The newest backup is ${backup}: quit Lanework, move the damaged file away, along with its ${file}-wal and ${file}-shm if they are there, and copy the backup in its place.`
          : "There is no backup of it."
      }`,
    );
    this.name = "DatabaseDamagedError";
  }
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** `YYYY-MM-DD-HHmmss-SSS`, local time: sorts as it reads. */
function stamp(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
}

/** The file `db` is open on; null for an in-memory or temporary database. */
function fileOf(db: SqlDatabase): string | null {
  const rows = db.prepare("PRAGMA database_list").all();
  const main = rows.find((row) => row.name === "main");
  const file = typeof main?.file === "string" ? main.file : "";
  return file || null;
}

/** The backups of `file`, newest first. */
export function backupsOf(file: string): string[] {
  const dir = dirname(file);
  const prefix = `${basename(file)}.backup-`;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.startsWith(prefix))
    .sort()
    .reverse()
    .map((name) => join(dir, name));
}

/** The first lines `PRAGMA quick_check` complains of; none when it is fine. */
function problems(db: SqlDatabase): string[] {
  const rows = db.prepare("PRAGMA quick_check").all();
  const lines = rows
    .map((row) => String(Object.values(row)[0] ?? ""))
    .filter((line) => line && line !== "ok");
  return lines.slice(0, 3);
}

/**
 * Check `db` and copy it aside, before a migration from schema `from`.
 *
 * @param from The schema the file is at now; 0 is a new file: nothing to keep.
 * @throws {DatabaseDamagedError} When the check fails.
 * @throws When the copy cannot be made; nothing was changed then.
 */
export function guardMigration(
  db: SqlDatabase,
  from: number,
  now: Date = new Date(),
): void {
  if (from <= 0) return;
  const file = fileOf(db);
  if (!file) return;
  let found: string[];
  try {
    found = problems(db);
  } catch (error) {
    found = [error instanceof Error ? error.message : String(error)];
  }
  if (found.length)
    throw new DatabaseDamagedError(
      file,
      `quick_check: ${found.join("; ")}`,
      backupsOf(file)[0] ?? null,
    );
  let target = `${file}.backup-${stamp(now)}-v${from}`;
  for (let n = 2; existsSync(target); n += 1)
    target = `${file}.backup-${stamp(now)}-v${from}-${n}`;
  try {
    db.prepare("VACUUM INTO ?").run(target);
    // Owner-only, as the database itself is created.
    chmodSync(target, 0o600);
  } catch (error) {
    throw new Error(
      `Could not back up ${file} before updating it (${error instanceof Error ? error.message : String(error)}). Nothing was changed.`,
    );
  }
  for (const old of backupsOf(file).slice(BACKUPS_KEPT)) {
    try {
      unlinkSync(old);
    } catch {
      // A copy that stays is only disk space.
    }
  }
}

/**
 * `error` from opening `file`, as a {@link DatabaseDamagedError} when it says
 * the file is not a usable database; anything else as it is.
 */
export function explainOpenError(file: string, error: unknown): unknown {
  if (error instanceof DatabaseDamagedError || file === ":memory:")
    return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/not a database|malformed|corrupt|disk image/i.test(message))
    return new DatabaseDamagedError(file, message, backupsOf(file)[0] ?? null);
  return error;
}
