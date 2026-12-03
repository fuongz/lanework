// Small settings of this machine, as rows of the app database's `settings`
// table (BE-10): one row per concern, its value the whole object as JSON.
//
// What belongs: small per-machine choices and caches that only the main
// process reads and writes, each under a short key (`power`,
// `notifications`, `claude-models`). A store keeps its own validator and
// hands it to `getSetting`, so a row is checked on the way in exactly as its
// file was.
//
// What does not:
// - Secrets. The credential stays in `auth/store.ts`, encrypted with
//   `safeStorage`; a row here is plain text.
// - Permission rules, and any file a person edits by hand or another tool
//   owns: those stay files, written through `config-file.ts`.
// - Anything another process reads (the MCP server, the checkpoint hook, an
//   agent's CLI): this file belongs to the app. See `db.ts`.
// - Growing logs and histories: those get a table of their own.
//
// NOTE: Each value is read once per run and then held, as each store's file
// was; a write updates the copy held first, so a failed write still answers
// this run with the new value.
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import { appDb } from "./db";

/**
 * The keys that were a file of their own in `userData` before BE-10, each
 * `<key>.json`. The first read of one with no row takes the file in once
 * ({@link importLegacySetting}).
 *
 * NOTE: Only these. A new key never had a file, so it never looks for one,
 * and an unrelated file that happens to share its name is never taken in.
 */
const LEGACY_KEYS: ReadonlySet<string> = new Set([
  "notifications",
  "updater",
  "power",
  "metrics",
  "harness",
  "claude-models",
  "usage-limits",
  "messaging",
]);

/** Each key's value as last read or written, this run. */
const held = new Map<string, unknown>();

/** One setting, read and written through main; see {@link settingSlot}. */
export interface SettingSlot<T> {
  get(): T;
  set(value: T): void;
}

/** Where a legacy key's file was. */
function legacyFile(key: string): string {
  return join(app.getPath("userData"), `${key}.json`);
}

/**
 * The value under `key`, checked by `check`.
 *
 * Read once and then held. Without a row the legacy file is taken in when
 * the key had one, and otherwise `fallback` answers; so does a row that is
 * not JSON. A database that cannot be opened answers `fallback` too, for the
 * whole run.
 *
 * @param check The store's validator: turns anything parsed into a value,
 *   defaults filling what is missing or wrong. It may throw, which reads as
 *   no value.
 */
export function getSetting<T>(
  key: string,
  check: (raw: unknown) => T,
  fallback: T,
): T {
  if (held.has(key)) return held.get(key) as T;
  let value = fallback;
  try {
    const row = appDb()
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get(key);
    if (row) value = checked(String(row.value), check, fallback);
    else if (LEGACY_KEYS.has(key))
      value = importLegacySetting(key, legacyFile(key), check, fallback);
  } catch (error) {
    console.error(`Unable to read the setting "${key}":`, error);
  }
  held.set(key, value);
  return value;
}

/**
 * Save `value` under `key` and hold it for this run.
 *
 * @throws When the database cannot be opened or written. The value is held
 *   all the same, so this run follows it; the next one reads the old row.
 */
export function setSetting(key: string, value: unknown): void {
  held.set(key, value);
  appDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), Date.now());
}

/**
 * Take a store's old file in, once: parse it, check it, insert it as the
 * key's row, then rename it `<file>.imported`. It is kept, never deleted.
 *
 * - No file: `fallback`, and nothing changes.
 * - A file that cannot be read or parsed: `fallback`, and the file is still
 *   renamed, so it is not tried again on every launch.
 * - A row that cannot be inserted: the file's value for this run, and the
 *   file stays where it is, for the next launch to try again.
 *
 * NOTE: The rename comes only after the insert has committed, so a crash
 * between the two leaves both, and the next launch finds the row. An
 * insert never replaces a row already there.
 */
export function importLegacySetting<T>(
  key: string,
  file: string,
  check: (raw: unknown) => T,
  fallback: T,
): T {
  if (!existsSync(file)) return fallback;
  let value: T;
  try {
    value = check(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    console.error(`Unable to read ${file}, so it is set aside:`, error);
    setAside(file);
    return fallback;
  }
  try {
    appDb()
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .run(key, JSON.stringify(value), Date.now());
  } catch (error) {
    console.error(`Unable to keep ${file} in the app database:`, error);
    return value;
  }
  setAside(file);
  return value;
}

/** Rename an imported file `<file>.imported`; a failure only costs a retry. */
function setAside(file: string): void {
  try {
    renameSync(file, `${file}.imported`);
  } catch (error) {
    console.error(`Unable to rename ${file}:`, error);
  }
}

/** A row's text as the store's value; `fallback` when it is not JSON. */
function checked<T>(text: string, check: (raw: unknown) => T, fallback: T): T {
  try {
    return check(JSON.parse(text));
  } catch {
    return fallback;
  }
}

/**
 * One key as a get/set pair, for a store that never imports Electron
 * (`conversation/usage-limits.ts`, `conversation/messaging/policy.ts`,
 * `conversation/claude-models.ts`): main builds it and hands it in, and a
 * test hands in a plain object instead.
 *
 * A failed write is logged and dropped: the value is still held for this
 * run.
 */
export function settingSlot<T>(
  key: string,
  check: (raw: unknown) => T,
  fallback: T,
): SettingSlot<T> {
  return {
    get: () => getSetting(key, check, fallback),
    set: (value) => {
      try {
        setSetting(key, value);
      } catch (error) {
        console.error(`Unable to save the setting "${key}":`, error);
      }
    },
  };
}
