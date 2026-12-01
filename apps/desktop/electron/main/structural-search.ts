// Structural search in a project's linked folder (FE-151): the renderer's
// `fsSearch:structural` handler. The page names a project and a folder
// index; main resolves the path, as `repo-search.ts` does, so a search never
// reaches a folder the project does not link.
//
// The search itself is lwk's `search_structural` (FE-160), the engine
// agents search with, through `./lwk-search.ts`.
import { STRUCTURAL_LANGS } from "@lanework/contracts";
import { ipcMain } from "electron";
import {
  type FileMatch,
  fsSearchChannels,
  type SearchStructuralOptions,
} from "../../shared/fs-search";
import { assertTrustedSender } from "./ipc";
import { arity, int, oneOf, slug } from "./ipc-args";
import {
  isCancelled,
  latestPerWindow,
  matchesIn,
  searchError,
} from "./lwk-search";
import { folderAt } from "./repo-search";

/** The longest pattern taken, in characters. */
const PATTERN_MAX = 1_000;
/** The most files a search returns (lwk's `limit` at its max). */
const FILES_MAX = 200;
/** The most matching lines a search returns, over all files. */
const LINES_MAX = 2_000;

/** Each window's search in flight. */
const lane = latestPerWindow();

/**
 * The options from the renderer, checked.
 *
 * @throws When they are not an object with at most a known `lang`.
 */
function optionsOf(value: unknown): SearchStructuralOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Those are not search options.");
  const { lang } = value as Record<string, unknown>;
  if (lang === undefined || lang === null) return {};
  return {
    lang: oneOf(lang, STRUCTURAL_LANGS, "That is not a pattern language."),
  };
}

/**
 * The pattern from the renderer, checked.
 *
 * @throws When it is not a string of at most {@link PATTERN_MAX} characters.
 */
function patternOf(value: unknown): string {
  if (typeof value !== "string" || value.length > PATTERN_MAX)
    throw new Error("That pattern is too long.");
  return value;
}

/**
 * Register `fsSearch:structural`: `(slug, folder, pattern, opts)`, where
 * `folder` is the index of the project's linked folder (null for the
 * primary one), answered with `FileMatch[]` from lwk's `search_structural`.
 *
 * One search per window, as `fsSearch:text` does: a new pattern aborts the
 * one before it, which resolves as an empty list.
 *
 * NOTE: `ipcMain.handle` with {@link assertTrustedSender}, not `handle()`:
 * the per-window abort needs the event's sender.
 */
export function registerStructuralSearch(devUrl: string | undefined): void {
  ipcMain.handle(
    fsSearchChannels.structural,
    async (event, ...args: unknown[]): Promise<FileMatch[] | undefined> => {
      if (!assertTrustedSender(event, devUrl)) return undefined;
      const [rawSlug, rawFolder, rawPattern, rawOpts] = arity(args, 4);
      const key = slug(rawSlug, "A project is required.");
      const index =
        rawFolder === null
          ? 0
          : int(
              rawFolder,
              0,
              255,
              "That is not one of this project's folders.",
            );
      const pattern = patternOf(rawPattern);
      const opts = optionsOf(rawOpts);
      const controller = lane.begin(event.sender);
      try {
        if (!pattern.trim()) return [];
        const root = await folderAt(key, index);
        if (controller.signal.aborted) return [];
        return await matchesIn(
          "search_structural",
          root,
          {
            pattern,
            ...(opts.lang ? { lang: opts.lang } : {}),
            limit: FILES_MAX,
            max_lines: LINES_MAX,
          },
          controller.signal,
        );
      } catch (error) {
        if (isCancelled(error, controller.signal)) return [];
        throw searchError(
          error,
          "The search took too long. Try a pattern with a name in it.",
        );
      } finally {
        lane.end(event.sender, controller);
      }
    },
  );
}
