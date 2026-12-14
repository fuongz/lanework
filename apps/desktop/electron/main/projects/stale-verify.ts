import { stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import type {
  BoardCard,
  BoardChecklistItem,
  StaleVerifyItem,
} from "../../../shared/projects";
import { GitMissingError, gitRead } from "../git/runner";

// BE-33: which ticked verify items were proven before the code under them
// changed. Read-only: it only reads git and file times, and never moves a
// tick (V1 marks, it does not untick).
//
// NOTE: No Electron import. The folder and the card come from the caller, so
// this runs against a temp repo in a plain test.

/** The most commits one item names; the tooltip lists fewer still. */
const MAX_COMMITS = 50;

/** Commits kept per item for the mark's tooltip. */
const KEPT_COMMITS = 5;

/** What a card's latest checkpoint adds: the paths touched and the head. */
export interface StaleCheckpoint {
  files: string[];
}

/** HEAD's commit and the per-item commits it produced, per card. */
const cache = new Map<
  string,
  { head: string; signature: string; log: Map<string, Commits> }
>();

interface Commits {
  commits: { sha: string; subject: string }[];
  total: number;
}

/** A path as a repo-relative entry with no `./`; a directory keeps its `/`. */
function clean(path: string, root: string): string {
  let value = path.trim();
  if (isAbsolute(value)) value = relative(root, value);
  value = value.replace(/\\/g, "/").replace(/^\.\//, "");
  return value;
}

/** Whether `file` is `entry`, or under it when `entry` is a directory. */
function covers(entry: string, file: string): boolean {
  if (entry.endsWith("/")) return file.startsWith(entry);
  return file === entry || file.startsWith(`${entry}/`);
}

/**
 * The paths an item watches (BE-33/D3), or null for the whole repository.
 *
 * - A verify item tagged with a stream: that stream's `owns`.
 * - An untagged one (the lead's): every stream's `owns` plus the last
 *   checkpoint's files.
 * - Nothing to name: the whole repository.
 */
export function watchedPaths(
  item: BoardChecklistItem,
  card: Pick<BoardCard, "streams">,
  checkpoint: StaleCheckpoint | null,
  root: string,
): string[] | null {
  const streams = card.streams ?? [];
  const own = item.stream
    ? streams.find((stream) => stream.key === item.stream)
    : undefined;
  const raw = own
    ? own.owns
    : [
        ...streams.flatMap((stream) => stream.owns),
        ...(checkpoint?.files ?? []),
      ];
  const paths = [
    ...new Set(raw.map((path) => clean(path, root)).filter(Boolean)),
  ];
  return paths.length ? paths : null;
}

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    return (await gitRead(root, args, { maxBuffer: 4 * 1024 * 1024 })).stdout;
  } catch (error) {
    if (error instanceof GitMissingError) return null;
    return null;
  }
}

/** Commits after `since` touching `paths` (the whole repo when null). */
async function commitsSince(
  root: string,
  since: string,
  paths: string[] | null,
): Promise<Commits> {
  const out = await git(root, [
    "log",
    `--since=${since}`,
    `--max-count=${MAX_COMMITS}`,
    "--format=%h%x09%s",
    ...(paths ? ["--", ...paths] : []),
  ]);
  const lines = (out ?? "").split("\n").filter(Boolean);
  return {
    total: lines.length,
    commits: lines.slice(0, KEPT_COMMITS).map((line) => {
      const tab = line.indexOf("\t");
      return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
    }),
  };
}

/** Files `git status` lists as changed or untracked, repo-relative. */
async function changedFiles(root: string): Promise<string[]> {
  const out = await git(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]);
  if (!out) return [];
  const files: string[] = [];
  const parts = out.split("\0");
  for (let at = 0; at < parts.length; at++) {
    const entry = parts[at];
    if (entry.length < 4) continue;
    files.push(entry.slice(3));
    // A rename or copy carries its source as the next field.
    if (entry[0] === "R" || entry[0] === "C") at++;
  }
  return files;
}

/**
 * The ticked verify items of `card` whose watched code changed after they
 * were ticked (BE-33/D6): commits after `checkedAt` touching the paths, and
 * uncommitted files among them modified after `checkedAt`.
 *
 * @param folder The project's linked folder, or null.
 * @returns Nothing when there is no folder, it is no repository, or git is
 *   missing: a hint beside the card never fails it.
 */
export async function staleVerify(
  folder: string | null,
  card: Pick<BoardCard, "id" | "checklist" | "streams">,
  checkpoint: StaleCheckpoint | null,
): Promise<StaleVerifyItem[]> {
  if (!folder) return [];
  const ticked = (card.checklist ?? []).filter(
    (item) => item.section === "verify" && item.checked && item.checkedAt,
  );
  if (!ticked.length) return [];
  const top = (await git(folder, ["rev-parse", "--show-toplevel"]))?.trim();
  if (!top) return [];
  const head = (await git(top, ["rev-parse", "HEAD"]))?.trim() ?? "";

  const signature = JSON.stringify([
    ticked.map((item) => [item.key, item.stream ?? null, item.checkedAt]),
    (card.streams ?? []).map((stream) => [stream.key, stream.owns]),
    checkpoint?.files ?? [],
  ]);
  // NOTE: Cached per card and HEAD, and only the committed half. A file
  // edited in the working tree never moves HEAD, so the uncommitted half is
  // read again on every call (one `git status`).
  let entry = cache.get(card.id);
  if (!entry || entry.head !== head || entry.signature !== signature) {
    entry = { head, signature, log: new Map() };
    cache.set(card.id, entry);
  }
  const dirty = await changedFiles(top);
  const mtimes = new Map<string, number>();
  const mtime = async (file: string) => {
    if (!mtimes.has(file)) {
      mtimes.set(
        file,
        await stat(join(top, file)).then(
          (info) => info.mtimeMs,
          () => 0,
        ),
      );
    }
    return mtimes.get(file) as number;
  };

  const stale: StaleVerifyItem[] = [];
  for (const item of ticked) {
    const since = item.checkedAt as string;
    const after = Date.parse(since);
    if (Number.isNaN(after)) continue;
    const paths = watchedPaths(item, card, checkpoint, top);
    const id = `${since}\0${paths?.join("\0") ?? "*"}`;
    let found = entry.log.get(id);
    if (!found) {
      found = head
        ? await commitsSince(top, since, paths)
        : { commits: [], total: 0 };
      entry.log.set(id, found);
    }
    let uncommitted = 0;
    for (const file of dirty) {
      if (paths && !paths.some((path) => covers(path, file))) continue;
      if ((await mtime(file)) > after) uncommitted++;
    }
    if (found.total || uncommitted)
      stale.push({
        key: item.key,
        commits: found.commits,
        moreCommits: found.total - found.commits.length,
        uncommitted,
      });
  }
  return stale;
}
