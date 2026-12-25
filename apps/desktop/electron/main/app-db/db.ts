// The desktop app's own database: `<userData>/app.sqlite` (FE-200).
//
// What belongs here: state of the desktop app on this machine, which only
// the main process reads and writes, such as the Inbox's notification
// history and small settings (`settings.ts`, BE-10). One file for all of
// it, so the next feature adds a table by appending a step to
// `migrations.ts` instead of inventing another file.
//
// What does not: local boards. They live in `~/.lanew/data.sqlite`
// (`local-store/`), shared with the MCP server and the checkpoint hook, and
// follow `LANEWORK_HOME`. Never create or open that file from here, and never
// put a table here that another process needs.
//
// NOTE: The file sits in Electron's `userData`, so `LANEWORK_TEST_USER_DATA`
// (a spec) and `LANEWORK_DEV_USER_DATA` (`run-desktop`) move it with every
// other `userData` file; `main/index.ts` applies both before anything opens.
//
// NOTE: Opened lazily, on the first query, so a run that never records
// anything never creates the file.
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { app } from "electron";
import { explainOpenError } from "../../local-store/backup";
import { openDatabase, type SqlDatabase } from "../../local-store/driver";
import { reportDatabaseError } from "../database-error";
import { migrate } from "./migrations";

/** The file's path, in this run's `userData`. */
export function appDbPath(): string {
  return join(app.getPath("userData"), "app.sqlite");
}

let opened: SqlDatabase | null = null;

/**
 * The app database, opened and migrated on the first call.
 *
 * A new file is created 0600, like the local board, since notification text
 * can name private repositories and conversations.
 *
 * @throws When the file cannot be opened or migrated (a downgrade included).
 *   The next call tries again.
 */
export function appDb(): SqlDatabase {
  if (opened) return opened;
  const path = appDbPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
  const db = openDatabase(path);
  try {
    // busy_timeout first: switching to WAL itself needs a lock another
    // instance (a second dev run on the same userData) may hold.
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    migrate(db);
  } catch (error) {
    db.close();
    const explained = explainOpenError(path, error);
    reportDatabaseError(explained);
    throw explained;
  }
  opened = db;
  return db;
}

/** Close the connection, on app quit. A later {@link appDb} reopens it. */
export function closeAppDb(): void {
  opened?.close();
  opened = null;
}
