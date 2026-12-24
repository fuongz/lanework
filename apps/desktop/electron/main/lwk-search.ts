// The app's own searches on lwk (FE-159, FE-160): ⌘P, `@` suggestions,
// ⌘⇧F's text and structural search all go through the app's lwk client
// (`./lwk-serve.ts`), the engine agents search with.
//
// - One search per window and lane: a new keystroke's call aborts the one
//   before it, and lwk-serve sends lwk `cancel {id}` for it.
// - A cancelled call answers an empty list; the page only reads the latest
//   query's answer, so the superseded one's is never shown.
// - lwk's answers are checked for shape before the page gets them.
//
// NOTE: Nothing here imports Electron: `conversation/suggest.ts` uses it.
import type { WebContents } from "electron";
import type { FileHit, FileMatch, MatchLine } from "../../shared/fs-search";
import { readsAllowed } from "./git/trust-gate";
import { callLwk, LwkServeError, type LwkToolMethod } from "./lwk-serve";

/** ⌘P's and `@`'s file finding, `find_files` with git signals. */
export interface FindFilesRun {
  limit: number;
  signal?: AbortSignal;
}

/** Whether `error` is a call cancelled or aborted by its caller. */
export function isCancelled(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    error instanceof LwkServeError &&
    (error.code === "cancelled" || error.code === "aborted")
  );
}

/**
 * `error` as the page's message: lwk's own words for a pattern it refused,
 * `timeout` for a search past lwk's time limit, and one plain line when lwk
 * is not there (binary missing, serve crashed or restarting).
 */
export function searchError(error: unknown, timeout: string): Error {
  if (!(error instanceof LwkServeError))
    return error instanceof Error ? error : new Error(String(error));
  switch (error.code) {
    case "timeout":
      return new Error(timeout);
    case "unavailable":
    case "busy":
      return new Error("Search is not available right now. Try again soon.");
    case "invalid":
      return new Error(error.message);
    default:
      return new Error(`The search failed: ${error.message}`);
  }
}

/**
 * The list in lwk's `result`: the bare array `lwk serve` answers, or the
 * object a tool's JSON wraps it in (`{files}`, `{matches}`).
 */
function listOf(result: unknown, key: string): unknown[] {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object") {
    const inner = (result as Record<string, unknown>)[key];
    if (Array.isArray(inner)) return inner;
  }
  return [];
}

const isRange = (value: unknown): value is [number, number] =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "number" &&
  typeof value[1] === "number";

function fileHitOf(value: unknown): FileHit | null {
  if (!value || typeof value !== "object") return null;
  const { path, score, ranges } = value as Record<string, unknown>;
  if (typeof path !== "string" || !path) return null;
  const hit: FileHit = {
    path: path.replaceAll("\\", "/"),
    score: typeof score === "number" ? score : 0,
  };
  if (Array.isArray(ranges)) hit.ranges = ranges.filter(isRange);
  return hit;
}

function matchLineOf(value: unknown): MatchLine | null {
  if (!value || typeof value !== "object") return null;
  const { line, text, ranges } = value as Record<string, unknown>;
  if (typeof line !== "number" || typeof text !== "string") return null;
  return {
    line,
    text,
    ranges: Array.isArray(ranges) ? ranges.filter(isRange) : [],
  };
}

function fileMatchOf(value: unknown): FileMatch | null {
  if (!value || typeof value !== "object") return null;
  const { path, lines, truncated } = value as Record<string, unknown>;
  if (typeof path !== "string" || !path || !Array.isArray(lines)) return null;
  return {
    path: path.replaceAll("\\", "/"),
    lines: lines
      .map(matchLineOf)
      .filter((line): line is MatchLine => line !== null),
    truncated: truncated === true,
  };
}

/** Run one kit tool in `root`, scoped to it. */
function callIn(
  method: LwkToolMethod,
  root: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
) {
  return callLwk(method, { ...params, cwd: root, roots: [root] }, signal);
}

/**
 * The files of `root` whose paths fuzzily match `query`, best first, ranked
 * with git signals (uncommitted and recently committed files first). A folder
 * not trusted for automatic reads is ranked by name alone: lwk's `git status`
 * would run its clean filters.
 *
 * @returns null when lwk could not answer (the caller falls back); an empty
 *   list when the call was cancelled.
 */
export async function findFilesIn(
  root: string,
  query: string,
  run: FindFilesRun,
): Promise<FileHit[] | null> {
  if (!query) return null;
  try {
    const { result } = await callIn(
      "find_files",
      root,
      { query, git: await readsAllowed(root), limit: run.limit },
      run.signal,
    );
    return listOf(result, "files")
      .map(fileHitOf)
      .filter((hit): hit is FileHit => hit !== null);
  } catch (error) {
    if (isCancelled(error, run.signal)) return [];
    return null;
  }
}

/**
 * Every file under `root`, `.gitignore` respected, hidden files kept as
 * git's own list keeps tracked ones.
 *
 * @returns An empty list when lwk could not answer.
 */
export async function listFilesIn(
  root: string,
  limit: number,
): Promise<string[]> {
  try {
    const { result } = await callIn("list_files", root, { limit });
    return listOf(result, "files").filter(
      (path): path is string => typeof path === "string" && path !== "",
    );
  } catch {
    return [];
  }
}

/**
 * Run `search_text` or `search_structural` in `root`, its matches checked.
 *
 * @throws {LwkServeError} lwk's error, cancellation included.
 */
export async function matchesIn(
  method: "search_text" | "search_structural",
  root: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<FileMatch[]> {
  const { result } = await callIn(method, root, params, signal);
  return listOf(result, "matches")
    .map(fileMatchOf)
    .filter((match): match is FileMatch => match !== null);
}

/**
 * One search in flight per window: {@link Latest.begin} aborts the window's
 * call before it, and a window's call aborts when the window goes away.
 */
export interface Latest {
  begin: (sender: WebContents) => AbortController;
  /** Forget `controller` once its call settled, unless a newer one runs. */
  end: (sender: WebContents, controller: AbortController) => void;
}

/** A lane of {@link Latest}: its calls supersede one another only. */
export function latestPerWindow(): Latest {
  const running = new Map<number, AbortController>();
  const watched = new WeakSet<WebContents>();
  return {
    begin: (sender) => {
      const id = sender.id;
      running.get(id)?.abort();
      if (!watched.has(sender)) {
        watched.add(sender);
        sender.once("destroyed", () => {
          running.get(id)?.abort();
          running.delete(id);
        });
      }
      const controller = new AbortController();
      running.set(id, controller);
      return controller;
    },
    end: (sender, controller) => {
      // NOTE: The id, not `sender`: a destroyed WebContents still has it.
      if (running.get(sender.id) === controller) running.delete(sender.id);
    },
  };
}
