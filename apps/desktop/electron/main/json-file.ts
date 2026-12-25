// A JSON file this app owns, read and written so that a bad read never turns
// into a lost write (BE-62):
//
// - Only a missing file (ENOENT), or one holding nothing but blanks, reads as
//   empty. Any other failure (bad JSON, a permission, an I/O error) throws
//   {@link UnreadableFileError}: the caller refuses its write, so the file
//   keeps what it has, and the error says which file and why.
// - A file that is broken is copied to `<name>.broken-<YYYY-MM-DD>` before
//   anything replaces it ({@link keepBrokenCopy}).
// - A write lands whole: a temporary file, synced, renamed over the old one.
//
// Nothing here imports Electron: a spec drives it against a temp folder.

import { constants } from "node:fs";
import {
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  unlink,
} from "node:fs/promises";
import { dirname } from "node:path";

/** A file that exists but did not read as the JSON object it should hold. */
export class UnreadableFileError extends Error {
  constructor(
    readonly file: string,
    /** True: its content is not a JSON object; false: it could not be read. */
    readonly broken: boolean,
    message: string,
  ) {
    super(message);
    this.name = "UnreadableFileError";
  }
}

const codeOf = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | null)?.code;

const detailOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Today as `YYYY-MM-DD` in local time. */
export function localDate(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The JSON object in `file`; undefined when there is no file or it is blank.
 *
 * @throws {UnreadableFileError} On any other failure; the file is untouched.
 */
export async function readJsonFile(
  file: string,
): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw new UnreadableFileError(
      file,
      false,
      `${file} cannot be read (${detailOf(error)}). Nothing was changed: the file is kept as it is.`,
    );
  }
  if (!text.trim()) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw brokenError(file, `it is not valid JSON (${detailOf(error)})`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw brokenError(file, "it does not hold a JSON object");
  return value as Record<string, unknown>;
}

function brokenError(file: string, why: string): UnreadableFileError {
  return new UnreadableFileError(
    file,
    true,
    `${file} is broken: ${why}. Nothing was changed: the file is kept as it is. Fix or remove it by hand; when Lanework replaces it, it first copies it to ${file}.broken-${localDate()}.`,
  );
}

/**
 * Copy a broken `file` to `<file>.broken-<YYYY-MM-DD>` (`-2`, `-3`… when that
 * name is taken: an earlier copy is never overwritten).
 *
 * @returns Where the copy is, or null when the file is gone.
 */
export async function keepBrokenCopy(
  file: string,
  now: Date = new Date(),
): Promise<string | null> {
  const stem = `${file}.broken-${localDate(now)}`;
  for (let n = 1; ; n += 1) {
    const target = n === 1 ? stem : `${stem}-${n}`;
    try {
      await copyFile(file, target, constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if (codeOf(error) === "EEXIST") continue;
      if (codeOf(error) === "ENOENT") return null;
      throw error;
    }
  }
}

let tempCounter = 0;

/** Write `value` to `file` whole and owner-only: temp file, sync, rename. */
export async function writeJsonFile(
  file: string,
  value: unknown,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  tempCounter += 1;
  const temp = `${file}.${process.pid}.${tempCounter}.tmp`;
  try {
    const handle = await open(temp, "w", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}
