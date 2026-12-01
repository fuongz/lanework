// ⌘⇧F: content search in one of a project's linked folders (FE-149), and
// ⌘P: a file in it by name (FE-151). Both run on lwk (FE-159, FE-160)
// through `./lwk-search.ts`. The page names a project and a folder index;
// main resolves the path, so a search never reaches a folder the project
// does not link.
import { stat } from "node:fs/promises";
import { ipcMain } from "electron";
import {
  type FileHit,
  type FileMatch,
  fsSearchChannels,
  type SearchTextOptions,
} from "../../shared/fs-search";
import { projectFiles, rankFiles } from "./conversation/suggest";
import { assertTrustedSender } from "./ipc";
import { arity, int, slug } from "./ipc-args";
import {
  findFilesIn,
  isCancelled,
  latestPerWindow,
  matchesIn,
  searchError,
} from "./lwk-search";
import { knownProject } from "./projects/session";
import { readFolders } from "./projects/store";

/** The longest query taken, in characters. */
const QUERY_MAX = 1_000;
/** The most globs one search takes. */
const GLOBS_MAX = 50;
/** The longest glob taken, in characters. */
const GLOB_MAX = 500;
/** The most files a text search returns (lwk's `limit` at its max). */
const TEXT_FILES_MAX = 200;
/** The most matching lines a text search returns, over all files. */
const TEXT_LINES_MAX = 2_000;
/** The files ⌘P returns when the page names no limit. */
const FILES_LIMIT_DEFAULT = 50;
/** The most files ⌘P returns: `find_files`' own cap. */
const FILES_LIMIT_MAX = 200;

/** ⌘⇧F's text search in flight, per window. */
const textLane = latestPerWindow();
/** ⌘P's query in flight, per window. */
const filesLane = latestPerWindow();

/**
 * Folder `index` of the project `key`, as this machine linked it.
 *
 * NOTE: Resolved as `worktree-ipc.ts` resolves its folders, through
 * {@link knownProject}, which knows local boards too.
 *
 * @throws When the project is unknown, links no such folder, or the folder
 *   is gone.
 */
export async function folderAt(key: string, index: number): Promise<string> {
  const { record, project } = await knownProject(key);
  const path = (await readFolders(record))[project.slug]?.[index];
  if (!path) throw new Error("That is not one of this project's folders.");
  const found = await stat(path).catch(() => null);
  if (!found?.isDirectory())
    throw new Error("That folder is not on this machine.");
  return path;
}

/**
 * The search options from the renderer, checked.
 *
 * @throws When they are not an object of the expected fields.
 */
function optionsOf(value: unknown): SearchTextOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Those are not search options.");
  const { regex, caseSensitive, globs } = value as Record<string, unknown>;
  const flag = (field: unknown) => {
    if (field !== undefined && typeof field !== "boolean")
      throw new Error("Those are not search options.");
    return field === true;
  };
  if (globs !== undefined) {
    if (!Array.isArray(globs) || globs.length > GLOBS_MAX)
      throw new Error("Too many file filters.");
    for (const glob of globs)
      if (typeof glob !== "string" || !glob || glob.length > GLOB_MAX)
        throw new Error("That is not a file filter.");
  }
  return {
    regex: flag(regex),
    caseSensitive: flag(caseSensitive),
    globs: globs as string[] | undefined,
  };
}

/**
 * The query from the renderer, checked.
 *
 * @throws When it is not a string of at most {@link QUERY_MAX} characters.
 */
function queryOf(value: unknown): string {
  if (typeof value !== "string" || value.length > QUERY_MAX)
    throw new Error("That search is too long.");
  return value;
}

/** A folder index from the page: null is the primary folder. */
function folderIndexOf(value: unknown): number {
  return value === null
    ? 0
    : int(value, 0, 255, "That is not one of this project's folders.");
}

/**
 * Register `fsSearch:text`: `(slug, folder, query, opts)`, where `folder`
 * is the index of the project's linked folder (null for the primary one),
 * as `worktree.files` takes it. lwk's `search_text` answers.
 *
 * One search per window: a new query aborts the one before it, which
 * resolves as an empty list. The page only shows the latest query's answer,
 * so the superseded one's is never read; resolving rather than throwing
 * keeps Electron from logging every keystroke's cancel as a handler error.
 *
 * NOTE: `ipcMain.handle` with {@link assertTrustedSender}, not `handle()`:
 * the per-window abort needs the event's sender.
 */
export function registerRepoSearch(devUrl: string | undefined): void {
  ipcMain.handle(
    fsSearchChannels.text,
    async (event, ...args: unknown[]): Promise<FileMatch[] | undefined> => {
      if (!assertTrustedSender(event, devUrl)) return undefined;
      const [rawSlug, rawFolder, rawQuery, rawOpts] = arity(args, 4);
      const key = slug(rawSlug, "A project is required.");
      const index = folderIndexOf(rawFolder);
      const query = queryOf(rawQuery);
      const opts = optionsOf(rawOpts);
      const controller = textLane.begin(event.sender);
      try {
        if (!query) return [];
        const root = await folderAt(key, index);
        if (controller.signal.aborted) return [];
        return await matchesIn(
          "search_text",
          root,
          {
            query,
            regex: opts.regex === true,
            case_sensitive: opts.caseSensitive === true,
            ...(opts.globs?.length ? { globs: opts.globs } : {}),
            limit: TEXT_FILES_MAX,
            max_lines: TEXT_LINES_MAX,
          },
          controller.signal,
        );
      } catch (error) {
        if (isCancelled(error, controller.signal)) return [];
        throw searchError(
          error,
          "The search took too long. Try a longer query or a file filter.",
        );
      } finally {
        textLane.end(event.sender, controller);
      }
    },
  );
}

/**
 * Register `fsSearch:files` (⌘P): `(slug, folder, query, limit)`, answered
 * with `FileHit[]`, best first. `folder` is as in `fsSearch:text`, and
 * `limit` null for {@link FILES_LIMIT_DEFAULT}.
 *
 * lwk's `find_files` answers, with git signals on (FE-159). Each keystroke
 * aborts the window's query before it, which resolves as an empty list.
 * When lwk cannot answer, the folder's own file list is ranked here.
 */
export function registerFileSearch(devUrl: string | undefined): void {
  ipcMain.handle(
    fsSearchChannels.files,
    async (event, ...args: unknown[]): Promise<FileHit[] | undefined> => {
      if (!assertTrustedSender(event, devUrl)) return undefined;
      const [rawSlug, rawFolder, rawQuery, rawLimit] = arity(args, 4);
      const key = slug(rawSlug, "A project is required.");
      const index = folderIndexOf(rawFolder);
      const query = queryOf(rawQuery);
      const limit =
        rawLimit === null
          ? FILES_LIMIT_DEFAULT
          : int(rawLimit, 1, FILES_LIMIT_MAX, "That is not a number of files.");
      const controller = filesLane.begin(event.sender);
      try {
        const root = await folderAt(key, index);
        if (controller.signal.aborted) return [];
        const found = await findFilesIn(root, query, {
          limit,
          signal: controller.signal,
        });
        if (found) return found;
        if (controller.signal.aborted) return [];
        return rankFiles(await projectFiles(root), query, limit);
      } finally {
        filesLane.end(event.sender, controller);
      }
    },
  );
}
