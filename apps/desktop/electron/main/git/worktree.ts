import { constants } from "node:fs";
import { mkdtemp, open, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import {
  type BranchList,
  type BranchState,
  CO_AUTHOR_HISTORY,
  CO_AUTHOR_LIMIT,
  type CoAuthorCandidate,
  type CommitChange,
  type CommitHistory,
  type CommitMode,
  type CommitSummary,
  type FileListing,
  type FileSide,
  type FileView,
  type GitIdentity,
  HISTORY_PAGE,
  IMAGE_TYPES,
  isFolderEntry,
  MAX_TEXT_FILE_BYTES,
  patchStats,
  READS_REFUSED_MESSAGE,
  READS_UNCHECKED_MESSAGE,
  type ReadsRefusal,
  type StagedState,
  type SyncAction,
  type WorktreeFile,
  type WorktreeFileStatus,
  type WorktreePatch,
  type WorktreeState,
} from "../../../shared/worktree";
import { inPool } from "../in-pool";
import {
  GitMissingError,
  type GitProgress,
  gitReadToFile,
  gitWriteStream,
  gitReadOut as out,
  gitRead as read,
  gitWrite as write,
  gitWriteOut as writeOut,
} from "./runner";
import { readsVerdict } from "./trust-gate";
import { textSnapshot } from "./worktree-content";

export { GitMissingError };

/**
 * The project's local repository, driven through the `git` CLI.
 *
 * NOTE: This is the one module in the app that writes to a user's folder.
 * Everything else that reads a project folder (`remote.ts`, `local-folder.ts`)
 * is read-only by rule. Staging, committing and discarding a change were
 * approved on FE-22 (D1), and they live here so the rule has one exception in
 * one place. A write anywhere else is a bug.
 *
 * - Every call goes through `runner.ts` (FE-77, D1): reads with
 *   {@link read}, which runs no hook and no fsmonitor, and the writes the user
 *   asked for with {@link write}. Both pass `--literal-pathspecs`, so a file
 *   named `*` is that file, never every file. Every path comes after `--`, so
 *   one that starts with a dash is a file, not a flag.
 * - The IPC layer asks {@link assertReadable} before any read the app makes
 *   on its own.
 * - Paths are checked against a fresh status before anything acts on them
 *   (`changed`). The renderer can only name a file git just called changed.
 *   That keeps `restore`, the one call that deletes, from deleting anything
 *   else in the folder.
 */

/** The empty tree, for diffing a repository that has no commit yet. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** A commit id as the renderer may name one: hex and nothing else. */
const SHA = /^[0-9a-f]{7,64}$/i;

/**
 * How many untracked files are read to count and show their lines.
 *
 * Past this they are only listed.
 */
const MAX_UNTRACKED_READS = 200;

/**
 * How many untracked files the Changes list names one by one.
 *
 * An untracked folder git lists as one entry (`src/feature/`) is opened into
 * its files while the total stays under this, smallest folders first. Past
 * it a folder stays one row with its count: an `npm install` or a `cargo
 * build` nothing ignores is tens of thousands of files, and listing, sizing
 * and drawing each one froze the app.
 */
const MAX_UNTRACKED_LISTED = 1000;

/** How many untracked files are read, or `diff --no-index`ed, at once. */
const UNTRACKED_DIFFS_AT_ONCE = 8;

/** The largest file read in full for the viewer. A diff needs no more. */
const MAX_FILE_BYTES = MAX_TEXT_FILE_BYTES;

/**
 * An automatic read of this folder was held back (FE-77, D6).
 *
 * The folder's git config or hooks name programs, and the user answered
 * "Don't run" (`refused`), or the check could not run (`unchecked`). The IPC
 * layer answers it as a {@link HeldRead} rather than a throw (FE-102), and the
 * renderer shows the message as the screen's error, with Ask again.
 */
export class ReadsRefusedError extends Error {
  constructor(readonly reason: ReadsRefusal = "refused") {
    super(
      reason === "refused" ? READS_REFUSED_MESSAGE : READS_UNCHECKED_MESSAGE,
    );
    this.name = "ReadsRefusedError";
  }
}

/**
 * Ask before the app reads `folder` with git on its own.
 *
 * Everything the app runs without a click goes through here first: status on
 * open and focus, the rail's badges, history, diffs, file lists. A write the
 * user asked for by name is not gated; it keeps the user's hooks.
 *
 * @throws {ReadsRefusedError} When the reads are not allowed.
 */
export async function assertReadable(folder: string): Promise<void> {
  const verdict = await readsVerdict(folder);
  if (verdict !== "run") throw new ReadsRefusedError(verdict);
}

/**
 * Where the repository is, or why there is none.
 *
 * NOTE: This answers the top level, not the linked folder. A project linked to
 * a subfolder still has the whole repository's index. A status read from the
 * subfolder would print paths that no `git add` from the top could find.
 */
export async function locate(
  folder: string | null,
): Promise<
  | { kind: "none" }
  | { kind: "missing"; path: string }
  | { kind: "not-repo"; path: string }
  | { kind: "no-git" }
  | { kind: "ready"; top: string }
> {
  if (!folder) return { kind: "none" };
  const found = await stat(folder).catch(() => null);
  if (!found?.isDirectory()) return { kind: "missing", path: folder };
  try {
    const top = (await out(folder, ["rev-parse", "--show-toplevel"])).trim();
    return top ? { kind: "ready", top } : { kind: "not-repo", path: folder };
  } catch (error) {
    if (error instanceof GitMissingError) return { kind: "no-git" };
    return { kind: "not-repo", path: folder };
  }
}

/** Folders a `git init` is running in now, so a second click waits its turn. */
const initializing = new Set<string>();

/**
 * Make the linked folder a new, empty git repository: Files' Init Git.
 *
 * NOTE: Only `git init`, as a terminal would run it. No `-b` (git's or the
 * user's `init.defaultBranch` names the branch), nothing staged or committed,
 * no remote, no `.gitignore`, no config written. Everything the folder looked
 * like is checked again right here, not trusted from the screen that offered
 * the button:
 *
 * - the project is linked to a folder, and the folder is a directory;
 * - no `.git` is in it, and git does not find it inside another repository
 *   or worktree (`rev-parse --show-toplevel` succeeds): a repository nested
 *   in another one is never what somebody meant.
 *
 * @throws With a sentence for each refusal, and {@link GitMissingError} when
 *   git is not installed.
 */
export async function initRepo(folder: string | null): Promise<void> {
  if (!folder)
    throw new Error(
      "This project is not linked to a folder. Link one in Settings.",
    );
  const found = await stat(folder).catch(() => null);
  if (!found) throw new Error(`${folder} was moved or deleted.`);
  if (!found.isDirectory()) throw new Error(`${folder} is not a folder.`);
  const key = await realpath(folder).catch(() => folder);
  if (initializing.has(key))
    throw new Error("A git repository is already being created there.");
  initializing.add(key);
  try {
    if (await stat(join(folder, ".git")).catch(() => null))
      throw new Error(`${folder} already has a .git in it.`);
    // A `.git` above it too: git may decline to say so itself (a parent it
    // calls of dubious ownership answers like no repository at all).
    for (let dir = dirname(key); dir !== dirname(dir); dir = dirname(dir))
      if (await stat(join(dir, ".git")).catch(() => null))
        throw new Error(
          `${folder} is already inside the git repository at ${dir}.`,
        );
    const { stdout, code } = await read(
      folder,
      ["rev-parse", "--show-toplevel"],
      { ok: [128] },
    );
    if (code === 0)
      throw new Error(
        `${folder} is already inside the git repository at ${stdout.trim()}.`,
      );
    await write(folder, ["init"], { timeout: 30_000 });
  } finally {
    initializing.delete(key);
  }
}

async function hasHead(top: string): Promise<boolean> {
  const { code } = await read(top, ["rev-parse", "--verify", "-q", "HEAD"], {
    ok: [1],
  });
  return code === 0;
}

interface RawEntry {
  path: string;
  previousPath: string | null;
  status: WorktreeFileStatus;
  staged: StagedState;
  /** An untracked folder's file count ({@link WorktreeFile.contents}). */
  contents?: number;
}

function stagedOf(x: string, y: string): StagedState {
  if (x === ".") return "none";
  return y === "." ? "full" : "partial";
}

function statusOf(x: string, y: string): WorktreeFileStatus {
  if (x === "A") return "added";
  if (x === "D" || y === "D") return "deleted";
  return "modified";
}

/**
 * Parse `git status --porcelain=v2 -z`.
 *
 * v2 and `-z` are the forms git promises not to change, and NUL is the one
 * byte a path cannot contain. Splitting v1 output on spaces breaks on the
 * first filename with a space.
 */
function parseStatus(raw: string): {
  branch: BranchState;
  entries: RawEntry[];
} {
  const branch: BranchState = { name: null, ahead: null, behind: null };
  const entries: RawEntry[] = [];
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const line = tokens[i];
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
      const name = line.slice(14);
      branch.name = name === "(detached)" ? null : name;
    } else if (line.startsWith("# branch.ab ")) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line);
      if (match) {
        branch.ahead = Number(match[1]);
        branch.behind = Number(match[2]);
      }
    } else if (line.startsWith("1 ")) {
      const parts = line.split(" ");
      const xy = parts[1] ?? "..";
      entries.push({
        path: parts.slice(8).join(" "),
        previousPath: null,
        status: statusOf(xy[0], xy[1]),
        staged: stagedOf(xy[0], xy[1]),
      });
    } else if (line.startsWith("2 ")) {
      const parts = line.split(" ");
      const xy = parts[1] ?? "..";
      // NOTE: The original path is the next NUL-separated token, not part of
      // this one. That is why this loop indexes instead of mapping.
      const previous = tokens[++i] ?? null;
      entries.push({
        path: parts.slice(9).join(" "),
        previousPath: previous,
        status: "renamed",
        staged: stagedOf(xy[0], xy[1]),
      });
    } else if (line.startsWith("u ")) {
      entries.push({
        path: line.split(" ").slice(10).join(" "),
        previousPath: null,
        status: "conflicted",
        staged: "none",
      });
    } else if (line.startsWith("? ")) {
      entries.push({
        path: line.slice(2),
        previousPath: null,
        status: "untracked",
        staged: "none",
      });
    }
  }
  return { branch, entries };
}

/**
 * Parse `--numstat -z` into counts by path.
 *
 * Each record is `add\tdel\tpath\0`, or `add\tdel\t\0old\0new\0` on a rename.
 */
function parseNumstat(
  raw: string,
): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const map = new Map<
    string,
    { additions: number; deletions: number; binary: boolean }
  >();
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const [add, del, path] = token.split("\t");
    let name = path ?? "";
    if (name === "") {
      i++; // the old name
      name = tokens[++i] ?? "";
    }
    const binary = add === "-" && del === "-";
    map.set(name, {
      additions: binary ? 0 : Number(add) || 0,
      deletions: binary ? 0 : Number(del) || 0,
      binary,
    });
  }
  return map;
}

/**
 * A path the repository names, resolved on disk and proven to be inside it.
 *
 * NOTE: `realpath` runs on the parent. That catches a symlinked directory that
 * points out of the repository, and does not follow the file itself: deleting
 * an untracked symlink must delete the link, never what it points at.
 */
async function inside(top: string, path: string): Promise<string> {
  if (!path || isAbsolute(path) || path.split(/[\\/]/).includes(".."))
    throw new Error("That file is not in this repository.");
  const root = await realpath(top);
  const full = join(root, path);
  const parent = await realpath(join(full, "..")).catch(() => null);
  if (!parent) throw new Error("That file is not in this repository.");
  const rel = relative(root, parent);
  if (rel.startsWith("..") || isAbsolute(rel))
    throw new Error("That file is not in this repository.");
  return join(parent, full.slice(full.lastIndexOf(sep) + 1));
}

/**
 * Open a file to read without waiting on it.
 *
 * `O_NONBLOCK`: opening a FIFO for reading would otherwise wait for a writer
 * forever. The caller's `stat` on the handle then refuses anything that is
 * not a regular file.
 */
function openToRead(full: string) {
  return open(full, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
}

/**
 * A file's text, or null when it is binary, too big, not there, or not a
 * regular file (a FIFO, a device, a directory).
 */
async function readText(full: string): Promise<string | null> {
  const handle = await openToRead(full).catch(() => null);
  if (!handle) return null;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    const buffer = Buffer.alloc(info.size);
    await handle.read(buffer, 0, info.size, 0);
    // The same test git uses: a NUL in the content means binary.
    if (buffer.includes(0)) return null;
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

function lineCount(text: string): number {
  if (!text) return 0;
  const lines = text.split("\n").length;
  return text.endsWith("\n") ? lines - 1 : lines;
}

/**
 * Git's status, with each small untracked folder opened into its files.
 *
 * NOTE: `--untracked-files=normal`, git's default, not `all`. It names a
 * wholly untracked folder once (`node_modules/`) instead of every file in
 * it, and does not walk it. {@link openFolders} then lists the folders'
 * files and opens the ones that fit under {@link MAX_UNTRACKED_LISTED}, so a
 * new folder of a few files reads exactly as `all` would list it.
 */
async function readEntries(top: string) {
  const [statusRaw, head] = await Promise.all([
    out(top, [
      "status",
      "--porcelain=v2",
      "-z",
      "--branch",
      "--untracked-files=normal",
    ]),
    hasHead(top),
  ]);
  const { branch, entries } = parseStatus(statusRaw);
  return { branch, entries: await openFolders(top, entries), head };
}

/**
 * Replace each untracked folder entry with its files while they fit, and
 * count the files of the ones that stay folded.
 *
 * Smallest folders first: the agent's new `src/feature/` is opened before a
 * `target/`. One `ls-files` for all of them, which honours the same ignore
 * rules as `status`. When that read fails (too much output, a timeout), every
 * folder stays one row, uncounted, rather than the status failing.
 */
async function openFolders(
  top: string,
  entries: RawEntry[],
): Promise<RawEntry[]> {
  const folders = entries.filter(
    (entry) => entry.status === "untracked" && isFolderEntry(entry),
  );
  if (!folders.length) return entries;
  let listed: string[];
  try {
    listed = (
      await out(top, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        ...folders.map((folder) => folder.path),
      ])
    ).split("\0");
  } catch {
    return entries;
  }
  const inside = new Map<string, string[]>(
    folders.map((folder) => [folder.path, []]),
  );
  for (const path of listed) {
    if (!path) continue;
    // NOTE: The folders git names never nest, so the first one that is a
    // prefix is the one. A repository inside one is listed as itself
    // (`sub/`), which is its folder's whole content.
    for (
      let cut = path.indexOf("/");
      cut !== -1;
      cut = path.indexOf("/", cut + 1)
    ) {
      const files = inside.get(path.slice(0, cut + 1));
      if (files) {
        files.push(path);
        break;
      }
    }
  }
  let room =
    MAX_UNTRACKED_LISTED -
    entries.filter(
      (entry) => entry.status === "untracked" && !isFolderEntry(entry),
    ).length;
  const opened = new Map<string, string[]>();
  for (const [folder, files] of [...inside].sort(
    (a, b) => a[1].length - b[1].length,
  )) {
    if (!files.length || files.length > room) continue;
    room -= files.length;
    opened.set(folder, files);
  }
  return entries.flatMap((entry): RawEntry[] => {
    const files = inside.get(entry.path);
    if (!files) return [entry];
    if (!opened.has(entry.path)) return [{ ...entry, contents: files.length }];
    return files.map((path) => ({
      path,
      previousPath: null,
      status: "untracked",
      staged: "none",
    }));
  });
}

function toCommit(record: string): CommitSummary | null {
  const [sha, shortSha, authorName, authorEmail, authoredAt, subject, body] =
    record.split("\x1f");
  if (!sha || !shortSha) return null;
  return {
    sha,
    shortSha,
    authorName: authorName ?? "",
    authorEmail: authorEmail ?? "",
    authoredAt: authoredAt ?? "",
    subject: subject ?? "",
    body: (body ?? "").trim(),
  };
}

const LOG_FORMAT = "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1e";

async function headCommit(top: string, head: boolean) {
  if (!head) return null;
  const raw = await out(top, ["log", "-1", LOG_FORMAT]);
  return toCommit(raw.split("\x1e")[0]?.replace(/^\n/, "") ?? "");
}

export async function status(top: string): Promise<WorktreeState> {
  const { branch, entries, head } = await readEntries(top);
  const [numstat, last, names] = await Promise.all([
    entries.some((entry) => entry.status !== "untracked")
      ? out(top, [
          "diff",
          head ? "HEAD" : EMPTY_TREE,
          "--numstat",
          "-z",
          "-M",
          "--no-ext-diff",
        ]).then(parseNumstat)
      : Promise.resolve(new Map()),
    headCommit(top, head),
    remotes(top),
  ]);
  const ahead = head ? await unpushedCount(top, names) : 0;

  // The first untracked files are read for their line counts, a few at a
  // time; the rest keep numstat's answer.
  let reads = 0;
  const counted = entries.map(
    (entry) =>
      entry.status === "untracked" &&
      !isFolderEntry(entry) &&
      reads++ < MAX_UNTRACKED_READS,
  );
  const files = await inPool(
    entries.map((entry, at) => ({ entry, read: counted[at] })),
    UNTRACKED_DIFFS_AT_ONCE,
    async ({ entry, read }): Promise<WorktreeFile> => {
      let counts = numstat.get(entry.path) ?? {
        additions: 0,
        deletions: 0,
        binary: false,
      };
      if (read) {
        const text = await readText(join(top, entry.path));
        counts =
          text === null
            ? { additions: 0, deletions: 0, binary: true }
            : { additions: lineCount(text), deletions: 0, binary: false };
      }
      return { ...entry, ...counts };
    },
  );
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    kind: "ready",
    folder: top,
    branch,
    files,
    head: last,
    remotes: names,
    unpushed: ahead,
  };
}

/**
 * Every change as one patch: tracked against HEAD, then each untracked file
 * against nothing.
 *
 * Against HEAD, so staged and unstaged read as one change. The list beside it
 * shows one row per file too. The checkbox, not the diff, shows the split
 * between index and working tree.
 */
export async function patch(top: string): Promise<WorktreePatch> {
  const { entries, head } = await readEntries(top);
  const parts: string[] = [];
  if (entries.some((entry) => entry.status !== "untracked"))
    parts.push(
      await out(top, [
        "diff",
        head ? "HEAD" : EMPTY_TREE,
        "-M",
        "--no-ext-diff",
        "--no-textconv",
      ]),
    );
  // A folder listed as one row has no patch of its own; the list counts it.
  const untracked = entries.filter(
    (entry) => entry.status === "untracked" && !isFolderEntry(entry),
  );
  const shown = untracked.slice(0, MAX_UNTRACKED_READS);
  // A few at a time, not one after another: each is a process, and two
  // hundred in a row kept the diff waiting for seconds.
  const diffs = await inPool(shown, UNTRACKED_DIFFS_AT_ONCE, async (entry) => {
    // NOTE: Exit 1 is the answer here, not a failure. `--no-index` reports
    // "these differ" the way `diff(1)` does.
    const { stdout } = await read(
      top,
      ["diff", "--no-index", "--no-ext-diff", "--", "/dev/null", entry.path],
      { ok: [1] },
    );
    return stdout;
  });
  parts.push(...diffs);
  return {
    patch: parts.filter(Boolean).join(""),
    skipped: Math.max(0, untracked.length - MAX_UNTRACKED_READS),
  };
}

/**
 * The files the renderer named, checked against what git says changed now.
 *
 * NOTE: This answers git's entries, not the paths. The caller acts on git's
 * own record (its status, its rename source), never on what the renderer sent.
 *
 * @throws When a named path has no change.
 */
async function changed(top: string, paths: string[]) {
  const { entries, head } = await readEntries(top);
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const picked: RawEntry[] = [];
  for (const path of new Set(paths)) {
    const entry = byPath.get(path);
    if (!entry)
      throw new Error(
        `${path} has no change to act on. Refresh and try again.`,
      );
    picked.push(entry);
  }
  return { picked, head };
}

function withSources(entries: RawEntry[]): string[] {
  return entries.flatMap((entry) =>
    entry.previousPath ? [entry.path, entry.previousPath] : [entry.path],
  );
}

export async function stage(top: string, paths: string[]): Promise<void> {
  const { picked } = await changed(top, paths);
  if (!picked.length) return;
  // `-A` stages a deleted file as a deletion instead of refusing it.
  await writeOut(top, ["add", "-A", "--", ...withSources(picked)]);
}

export async function unstage(top: string, paths: string[]): Promise<void> {
  const { picked, head } = await changed(top, paths);
  if (!picked.length) return;
  const targets = withSources(picked);
  // A repository with no commit has nothing to restore the index from, so
  // `restore --staged` fails. The file leaves the index instead.
  if (head) await writeOut(top, ["restore", "--staged", "--", ...targets]);
  else await writeOut(top, ["rm", "--cached", "-r", "-q", "--", ...targets]);
}

/**
 * Throw changes away, in the index and on disk.
 *
 * NOTE: Each kind of file has its own undo.
 *
 * - A file HEAD knows is put back as HEAD has it.
 * - A file HEAD does not know (new in the index, or untracked) has no earlier
 *   version, so undoing it deletes it. The renderer's confirmation says so
 *   (FE-22/D8).
 */
export async function restore(top: string, paths: string[]): Promise<void> {
  const { picked, head } = await changed(top, paths);
  const fromHead: string[] = [];
  const dropFromIndex: string[] = [];
  const remove: string[] = [];
  // NOTE: Never a folder listed as one row. Discard deletes one file at a
  // time, and `node_modules/` is thousands; the list offers no Discard on it.
  if (picked.some(isFolderEntry))
    throw new Error(
      "A whole untracked folder is not discarded from here. Delete it in Finder or a terminal.",
    );
  for (const entry of picked) {
    if (entry.status === "untracked") remove.push(entry.path);
    else if (!head || entry.status === "added") {
      dropFromIndex.push(entry.path);
      remove.push(entry.path);
    } else if (entry.status === "renamed" && entry.previousPath) {
      fromHead.push(entry.previousPath);
      dropFromIndex.push(entry.path);
      remove.push(entry.path);
    } else fromHead.push(entry.path);
  }
  if (fromHead.length)
    await writeOut(top, [
      "restore",
      "--source=HEAD",
      "--staged",
      "--worktree",
      "--",
      ...fromHead,
    ]);
  if (dropFromIndex.length)
    await writeOut(top, ["rm", "--cached", "-f", "-q", "--", ...dropFromIndex]);
  for (const path of remove)
    await rm(await inside(top, path), { force: true, recursive: false });
}

export async function commit(
  top: string,
  message: string,
  mode: CommitMode,
): Promise<void> {
  // `-m` as one argument, not a temp file or stdin: execFile hands it to git
  // untouched, newlines included, and nothing is left on disk.
  //
  // NOTE: A long timeout. A pre-commit hook (a formatter, a type check) runs
  // inside this call. Killing it at fifteen seconds would leave a commit
  // half-made by a hook that did not finish.
  await write(
    top,
    ["commit", ...(mode === "tracked" ? ["-a"] : []), "-m", message],
    { timeout: 180_000 },
  );
}

/**
 * The environment every call that talks to a remote runs in.
 *
 * NOTE: Never a prompt. No terminal is behind this process, so git asking for
 * a password, or ssh asking to trust a host, would wait until the timeout.
 * Failing says what is wrong instead. `GIT_EDITOR` is set for the same reason:
 * a pull that merges must not open an editor nobody sees.
 */
function networkEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_EDITOR: "true",
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
  };
}

async function remotes(top: string): Promise<string[]> {
  return (await out(top, ["remote"]))
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean);
}

/**
 * Fetch, pull or push, for the Changes screen's sync button.
 *
 * - NOTE: A remote the renderer names is checked against a fresh
 *   `git remote`. It can only be one of this repository's remotes, never a
 *   URL, a path, or a string that starts with a dash.
 * - A branch with no upstream is pushed with `-u` to the named remote (or
 *   `origin`, or the only one there is). Its first push also sets where later
 *   pulls and pushes go. With an upstream, a plain push follows the user's own
 *   `push.default`.
 * - Pull passes `--no-rebase` or `--rebase` explicitly. The menu names which
 *   one it is, and `pull.rebase` must not turn it into the other.
 *
 * @throws When there is no remote, the remote is unknown, a push has no
 *   branch checked out, or git fails.
 */
export async function sync(
  top: string,
  action: SyncAction,
  remote: string | null,
  watch: {
    signal?: AbortSignal;
    onProgress?: (progress: GitProgress) => void;
  } = {},
): Promise<void> {
  const names = await remotes(top);
  if (!names.length) throw new Error("This repository has no remote.");
  if (remote !== null && !names.includes(remote))
    throw new Error(`${remote} is not a remote of this repository.`);
  const env = networkEnv();

  if (action === "fetch") {
    await gitWriteStream(
      top,
      ["fetch", "--prune", "--progress", ...(remote ? [remote] : [])],
      { timeout: 90_000, env, ...watch },
    );
    return;
  }

  // NOTE: A long timeout for the rest. A pull runs merge hooks, a push runs
  // the pre-push hook, and killing either halfway leaves the branch between
  // states.
  if (action === "pull" || action === "pull-rebase") {
    await gitWriteStream(
      top,
      [
        "pull",
        "--progress",
        action === "pull-rebase" ? "--rebase" : "--no-rebase",
      ],
      { timeout: 180_000, env, ...watch },
    );
    return;
  }

  const branch = await read(
    top,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    {
      ok: [1],
    },
  );
  if (branch.code !== 0) throw new Error("Check out a branch to push it.");
  const upstream = await read(
    top,
    ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    { ok: [128] },
  );
  const force = action === "force-push" ? ["--force-with-lease"] : [];
  const args =
    upstream.code === 0 && remote === null
      ? ["push", "--progress", ...force]
      : [
          "push",
          "--progress",
          ...force,
          ...(upstream.code === 0 ? [] : ["--set-upstream"]),
          remote ?? (names.includes("origin") ? "origin" : names[0]),
          "HEAD",
        ];
  await gitWriteStream(top, args, { timeout: 180_000, env, ...watch });
}

/** The most unpushed commits {@link log} marks. Past it, rows go unmarked. */
const MAX_UNPUSHED = 5_000;

/**
 * Commits on HEAD that no remote-tracking branch has.
 *
 * - `--not --remotes`, not `@{u}..HEAD`: a branch pushed without `-u` has no
 *   upstream, and every one of its commits would read as unpushed.
 * - Not the branch's `ahead` count either: with a merge in the way, the
 *   unpushed commits are not the first N rows of the log.
 * - Empty when the repository has no remote. With nowhere to push, "not
 *   pushed" would mark every commit and say nothing.
 */
async function unpushed(top: string): Promise<Set<string>> {
  if (!(await remotes(top)).length) return new Set();
  const raw = await out(top, [
    "rev-list",
    `--max-count=${MAX_UNPUSHED}`,
    "HEAD",
    "--not",
    "--remotes",
  ]);
  return new Set(raw.split("\n").filter(Boolean));
}

/**
 * How many commits {@link unpushed} would mark, for the rail's History badge.
 *
 * It uses the same rule, so the badge and the ↑ marks never disagree.
 */
async function unpushedCount(top: string, names: string[]): Promise<number> {
  if (!names.length) return 0;
  const raw = await out(top, [
    "rev-list",
    "--count",
    "HEAD",
    "--not",
    "--remotes",
  ]);
  return Number.parseInt(raw.trim(), 10) || 0;
}

export async function log(top: string, skip: number): Promise<CommitHistory> {
  if (!(await hasHead(top))) return { commits: [], more: false };
  const [raw, ahead] = await Promise.all([
    out(top, [
      "log",
      `--max-count=${HISTORY_PAGE + 1}`,
      `--skip=${skip}`,
      LOG_FORMAT,
    ]),
    unpushed(top),
  ]);
  const commits = raw
    .split("\x1e")
    .map((record) => toCommit(record.replace(/^\n/, "")))
    .filter((entry): entry is CommitSummary => entry !== null)
    .map((commit) =>
      ahead.has(commit.sha) ? { ...commit, unpushed: true } : commit,
    );
  return {
    commits: commits.slice(0, HISTORY_PAGE),
    more: commits.length > HISTORY_PAGE,
  };
}

/** One config value as git resolves it, or null when it is unset or empty. */
async function configValue(top: string, key: string): Promise<string | null> {
  // Exit 1 means "not set": an answer, not a failure.
  const { stdout, code } = await read(top, ["config", "--get", key], {
    ok: [1],
  });
  return code === 0 ? stdout.trim() || null : null;
}

/**
 * The name and email a commit here would carry.
 *
 * `git config` resolves local over global itself, so this only asks.
 */
export async function identity(top: string): Promise<GitIdentity> {
  const [name, email] = await Promise.all([
    configValue(top, "user.name"),
    configValue(top, "user.email"),
  ]);
  return { name, email };
}

/**
 * Recent authors on HEAD to offer as co-authors.
 *
 * Distinct by lowercase email, most commits first, capped, without the
 * current identity's email and without an author who has none. A repository
 * with no commit yet has no one to offer.
 */
export async function coAuthors(top: string): Promise<CoAuthorCandidate[]> {
  if (!(await hasHead(top))) return [];
  const [raw, me] = await Promise.all([
    out(top, [
      "log",
      `--max-count=${CO_AUTHOR_HISTORY}`,
      "--format=%aN%x00%aE",
    ]),
    identity(top),
  ]);
  const mine = me.email?.toLowerCase() ?? null;
  const seen = new Map<string, CoAuthorCandidate>();
  for (const line of raw.split("\n")) {
    const [name = "", email = ""] = line.split("\0");
    const address = email.trim();
    const key = address.toLowerCase();
    if (!key || key === mine) continue;
    const known = seen.get(key);
    if (known) known.commits++;
    else
      seen.set(key, {
        name: name.trim() || address,
        email: address,
        commits: 1,
      });
  }
  // `sort` is stable, so equal counts keep the newest author first.
  return [...seen.values()]
    .sort((a, b) => b.commits - a.commits)
    .slice(0, CO_AUTHOR_LIMIT);
}

export async function show(top: string, sha: string): Promise<CommitChange> {
  if (!SHA.test(sha)) throw new Error("That is not a valid commit.");
  const raw = await out(top, ["log", "-1", LOG_FORMAT, sha]);
  const summary = toCommit(raw.split("\x1e")[0]?.replace(/^\n/, "") ?? "");
  if (!summary) throw new Error("That commit is not in this repository.");
  // Against the first parent. A merge against all its parents is a combined
  // diff, which the viewer cannot draw. Against its first parent it is "what
  // this merge brought in", which is the question.
  const text = await out(top, [
    "show",
    "--format=",
    "-M",
    "--no-ext-diff",
    "--no-textconv",
    "--diff-merges=first-parent",
    summary.sha,
  ]);
  const stats = patchStats(text);
  const files = [...stats].map(([path, counts]) => ({
    path,
    previousPath: null,
    ...counts,
  }));
  return { commit: summary, patch: text, files };
}

/**
 * One side of one file, for expanding the lines a diff leaves out.
 *
 * NOTE: A revision is `HEAD`, a sha, or a sha's first parent (`<sha>^`). Those
 * are the shapes the viewer needs, and none of them can read as an option to
 * `git show`.
 *
 * @returns Null when the file is not on that side, is binary, or is too big.
 * @throws When the revision or the path is not valid.
 */
export async function fileText(
  top: string,
  path: string,
  side: FileSide,
): Promise<string | null> {
  // NOTE: Resolved all the way through, the final link included (SX-06). A
  // committed symlink to `~/.ssh/id_ed25519` must not become a way to read it.
  if (side.kind === "worktree") {
    const full = await resolved(top, path);
    return full ? readText(full) : null;
  }
  const rev = side.rev;
  const base = rev.endsWith("^") ? rev.slice(0, -1) : rev;
  if (base !== "HEAD" && !SHA.test(base))
    throw new Error("That is not a valid commit.");
  if (!path || isAbsolute(path) || path.split("/").includes(".."))
    throw new Error("That file is not in this repository.");
  const { stdout, code } = await read(top, ["show", `${rev}:${path}`], {
    ok: [128],
  });
  if (code !== 0) return null;
  if (stdout.length > MAX_FILE_BYTES || stdout.includes("\0")) return null;
  return stdout;
}

/** The most paths one Files read hands the tree. Past it the listing stops. */
const MAX_LISTED = 50_000;

/** The largest image the Files screen is sent — the chat's lightbox limit. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** Read an image without decoding git's binary bytes as UTF-8. */
export async function fileImage(
  top: string,
  path: string,
  side: FileSide,
): Promise<FileView> {
  if (side.kind === "worktree") return viewFile(top, path);
  const blob = await revisionImage(top, path, side.rev);
  if (!blob) return { kind: "missing" };
  const { oid, size, type } = blob;
  if (size > MAX_IMAGE_BYTES) return { kind: "too-large", size };
  const { stdout } = await read(top, ["cat-file", "blob", oid], {
    encoding: "base64",
    maxBuffer: MAX_IMAGE_BYTES + 1,
  });
  return { kind: "image", url: `data:${type};base64,${stdout}`, size };
}

async function revisionImage(top: string, path: string, rev: string) {
  const base = rev.endsWith("^") ? rev.slice(0, -1) : rev;
  if (base !== "HEAD" && !SHA.test(base))
    throw new Error("That is not a valid commit.");
  if (!path || isAbsolute(path) || path.split("/").includes(".."))
    throw new Error("That file is not in this repository.");
  const type = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!type) throw new Error("That file is not a supported image.");
  const tree = await read(top, ["ls-tree", "-z", rev, "--", path], {
    ok: [128],
  });
  // Refuse symlinks and submodules. Read the object itself, never its target.
  const oid = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(tree.stdout)?.[1];
  if (!oid) return null;
  const size = Number(await out(top, ["cat-file", "-s", oid]));
  if (!Number.isSafeInteger(size) || size < 0)
    throw new Error("That image has an invalid size.");
  return { oid, size, type };
}

/** A native viewer gets the disk file, or a private export of the exact blob. */
export async function imagePreviewFile(
  top: string,
  path: string,
  side: FileSide,
): Promise<{ path: string; temporaryDirectory?: string }> {
  if (side.kind === "worktree") {
    const full = await locateFile(top, path);
    if (!full) throw new Error("That image is not there any more.");
    const info = await stat(full);
    if (
      !IMAGE_TYPES[extname(full).toLowerCase()] ||
      !info.isFile() ||
      (info.mode & 0o111) !== 0
    )
      throw new Error("That file is not a supported image.");
    return { path: full };
  }
  const blob = await revisionImage(top, path, side.rev);
  if (!blob) throw new Error("That image is not in this revision.");
  const directory = await mkdtemp(join(tmpdir(), "lanework-image-preview-"));
  const destination = join(directory, basename(path));
  try {
    await gitReadToFile(top, ["cat-file", "blob", blob.oid], destination);
    return { path: destination, temporaryDirectory: directory };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

/** The most entries one directory read hands the tree. More are cut off. */
const MAX_DIR_ENTRIES = 5_000;

function splitZ(stdout: string): string[] {
  return stdout.split("\0").filter(Boolean);
}

/**
 * A path of the working tree, resolved all the way through.
 *
 * NOTE: Stricter than {@link inside}, which resolves only the parent. The
 * Files screen opens whatever the folder holds, symlinks included. A link that
 * points out of the repository must not become a way to read or list what it
 * points at.
 *
 * @returns Null when the path is not there.
 * @throws When the path resolves outside the repository.
 */
async function resolved(top: string, path: string): Promise<string | null> {
  if (!path || isAbsolute(path) || path.split(/[\\/]/).includes(".."))
    throw new Error("That file is not in this repository.");
  const root = await realpath(top);
  const full = await realpath(join(root, path)).catch(() => null);
  if (!full) return null;
  const rel = relative(root, full);
  if (rel.startsWith("..") || isAbsolute(rel))
    throw new Error("That file is not in this repository.");
  return full;
}

/**
 * The working tree for Repository › Files.
 *
 * Tracked and untracked files, plus what git ignores, with ignored folders
 * left unread. It is git's list, not a walk: `ls-files` already knows
 * `.gitignore`, never lists `.git`, and answers a big repository in one call.
 * The ignored part comes back as its topmost folders (`--directory`), so
 * `node_modules/` is one row until the user opens it ({@link listDir}).
 */
export async function listFiles(top: string): Promise<FileListing> {
  const [kept, deleted, ignoredRaw] = await Promise.all([
    out(top, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
    out(top, ["ls-files", "-z", "--deleted"]),
    out(top, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ]),
  ]);
  // A tracked file deleted from the folder is still in the index. It is a
  // change (Changes shows it), not a file to open.
  const gone = new Set(splitZ(deleted));
  const ignored = splitZ(ignoredRaw);
  const seen = new Set<string>();
  const paths: string[] = [];
  // Ignored first: they are a handful of rows, and the cap below must not
  // decide whether `node_modules/` appears at all.
  for (const path of [...ignored, ...splitZ(kept)]) {
    // `--cached` prints a conflicted file once per stage.
    if (seen.has(path) || gone.has(path)) continue;
    seen.add(path);
    paths.push(path);
  }
  const truncated = paths.length > MAX_LISTED;
  return {
    root: top,
    paths: truncated ? paths.slice(0, MAX_LISTED) : paths,
    lazy: ignored.filter((path) => path.endsWith("/")),
    ignored,
    truncated,
  };
}

/** One directory's own entries; every subdirectory comes back unread. */
export async function listDir(top: string, dir: string): Promise<FileListing> {
  const base = dir.replace(/\/+$/, "");
  const full = await resolved(top, base);
  if (!full)
    return { root: top, paths: [], lazy: [], ignored: [], truncated: false };
  const entries = await readdir(full, { withFileTypes: true });
  const shown = entries.slice(0, MAX_DIR_ENTRIES);
  // A symlink is drawn as what it points at. bun's `node_modules` is mostly
  // links into its store, and a package drawn as a file could not be opened.
  const folders = await Promise.all(
    shown.map(async (entry) =>
      entry.isSymbolicLink()
        ? ((
            await stat(join(full, entry.name)).catch(() => null)
          )?.isDirectory() ?? false)
        : entry.isDirectory(),
    ),
  );
  const paths: string[] = [];
  const lazy: string[] = [];
  shown.forEach((entry, index) => {
    const path = `${base}/${entry.name}${folders[index] ? "/" : ""}`;
    paths.push(path);
    if (folders[index]) lazy.push(path);
  });
  return {
    root: top,
    paths,
    lazy,
    ignored: [],
    truncated: entries.length > shown.length,
  };
}

/** One file of the working tree, or why the Files screen cannot show it. */
export async function viewFile(top: string, path: string): Promise<FileView> {
  const full = await resolved(top, path);
  if (!full) return { kind: "missing" };
  const handle = await openToRead(full).catch(() => null);
  if (!handle) return { kind: "missing" };
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { kind: "missing" };
    // By the name it resolves to, not the one asked for: a link called
    // `x.png` that points at a text file is read as text.
    const type = IMAGE_TYPES[extname(full).toLowerCase()];
    if (type) {
      if (info.size > MAX_IMAGE_BYTES)
        return { kind: "too-large", size: info.size };
      const bytes = Buffer.alloc(info.size);
      await handle.read(bytes, 0, info.size, 0);
      return {
        kind: "image",
        url: `data:${type};base64,${bytes.toString("base64")}`,
        size: info.size,
      };
    }
    const snapshot = await textSnapshot(handle);
    if (snapshot.kind === "error")
      return {
        kind: snapshot.reason === "too-large" ? "too-large" : "binary",
        size: info.size,
      };
    const { mode: _mode, ...view } = snapshot;
    return view;
  } finally {
    await handle.close();
  }
}

/**
 * The repository path of the one file `path` means.
 *
 * `path` is written the way the chat names files: relative to the project's
 * folder (which may be a subfolder of the repository), relative to the
 * repository, absolute, or a bare name. A bare name or a partial path is
 * looked up in git's list, and only one match counts: two `index.ts` are a
 * question, not an answer.
 *
 * @returns Null when no file, or more than one, matches.
 */
export async function locateInRepo(
  top: string,
  folder: string,
  path: string,
): Promise<string | null> {
  const asked = path.trim().replace(/^\.\//, "");
  if (!asked || asked.includes("\0")) return null;
  const root = await realpath(top);
  const fileAt = async (full: string): Promise<string | null> => {
    const real = await realpath(full).catch(() => null);
    if (!real) return null;
    const rel = relative(root, real);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    const info = await stat(real).catch(() => null);
    const posix = rel.split(sep).join("/");
    if (info?.isFile()) return posix;
    // A folder (an `.app` bundle, a build output) ends in "/".
    return info?.isDirectory() ? `${posix}/` : null;
  };
  if (isAbsolute(asked)) return fileAt(asked);
  if (asked.split(/[\\/]/).includes("..")) return null;
  const base = await realpath(folder).catch(() => root);
  const direct =
    (await fileAt(join(base, asked))) ?? (await fileAt(join(root, asked)));
  if (direct) return direct;
  const tail = `/${asked}`;
  const { paths } = await listFiles(top);
  const found = paths.filter(
    (candidate) => !candidate.endsWith("/") && `/${candidate}`.endsWith(tail),
  );
  return found.length === 1 ? found[0] : null;
}

/** A repository {@link findInRepos} searches. */
export interface SearchRoot<K> {
  key: K;
  /** The repository's top level. */
  top: string;
  /** The folder a relative path is read from first: the linked one. */
  folder: string;
  /** Whether git's list may be read (the git gate allows it). */
  listable: boolean;
}

/** One file {@link findInRepos} found. */
export interface FoundFile<K> {
  key: K;
  /** Its path in that repository, POSIX; a folder ends in "/". */
  path: string;
  /** Its real path on this machine. */
  full: string;
}

/** The most matches {@link findInRepos} answers: a list to pick from. */
const MAX_MATCHES = 50;

/** How many trailing folders `a` and `b` share, their file names left out. */
function sharedTail(a: string[], b: string[]): number {
  let count = 0;
  for (
    let i = a.length - 2, j = b.length - 2;
    i >= 0 && j >= 0 && a[i] === b[j];
    i--, j--
  )
    count++;
  return count;
}

/**
 * Every file a chat's path may mean, best first (FE-257): what
 * {@link locateInRepo} finds, widened.
 *
 * Stops at the first step that finds something:
 *
 * 1. The exact path, with `~` expanded and `..` resolved, against each
 *    root's folder in order, then each root's top level.
 * 2. A suffix match in git's list of every listable root.
 * 3. The file name alone, ordered by how many trailing folders each shares
 *    with the path asked for (`byName`).
 *
 * In steps 2 and 3, matches in root `own` (the conversation's worktree)
 * stand alone when there are any: its own copy, not the linked folder's.
 *
 * NOTE: Every answer is resolved with `realpath` and kept only when it lies
 * inside its root's top level: a `..`, an absolute path or a link that
 * leaves every repository finds nothing, and a path that names a real file
 * out there is not looked up by its name.
 */
export async function findInRepos<K>(
  roots: SearchRoot<K>[],
  path: string,
  home: string,
  own?: K,
): Promise<{ matches: FoundFile<K>[]; byName: boolean }> {
  const none = { matches: [], byName: false };
  let asked = path.trim().replace(/^\.\//, "");
  if (!asked || asked.includes("\0") || !roots.length) return none;
  if (asked === "~" || asked.startsWith("~/"))
    asked = join(home, asked.slice(1));
  const tops = await Promise.all(
    roots.map((root) => realpath(root.top).catch(() => null)),
  );
  const fileAt = async (
    index: number,
    full: string,
  ): Promise<FoundFile<K> | null> => {
    const root = tops[index];
    const entry = roots[index];
    if (!root || !entry) return null;
    const real = await realpath(full).catch(() => null);
    if (!real) return null;
    const rel = relative(root, real);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    const info = await stat(real).catch(() => null);
    const posix = rel.split(sep).join("/");
    if (info?.isFile()) return { key: entry.key, path: posix, full: real };
    return info?.isDirectory()
      ? { key: entry.key, path: `${posix}/`, full: real }
      : null;
  };
  // 1. The path as written.
  const absolute = isAbsolute(asked);
  let outside = false;
  for (const pass of ["folder", "top"] as const)
    for (const [index, root] of roots.entries()) {
      if (absolute && pass === "top") break;
      const base =
        pass === "folder"
          ? await realpath(root.folder).catch(() => tops[index])
          : tops[index];
      if (!base) continue;
      const full = absolute ? asked : resolve(base, asked);
      const found = await fileAt(index, full);
      if (found) return { matches: [found], byName: false };
      outside ||= await stat(full).then(
        () => true,
        () => false,
      );
    }
  // It names a real file no root holds (`~/.claude/CLAUDE.md`): refused, never
  // swapped for a file of the same name in here.
  if (outside) return none;
  // 2 and 3 read git's lists, once per repository.
  const parts = asked
    .split(/[\\/]/)
    .filter((part) => part && part !== "." && part !== ".." && part !== "~");
  const name = parts.at(-1);
  if (!name) return none;
  const seen = new Set<string>();
  const listed: { index: number; paths: string[] }[] = [];
  for (const [index, root] of roots.entries()) {
    const top = tops[index];
    if (!root.listable || !top || seen.has(top)) continue;
    seen.add(top);
    const listing = await listFiles(root.top).catch(() => null);
    if (listing) listed.push({ index, paths: listing.paths });
  }
  const collect = async (
    keep: (candidate: string) => boolean,
    order: (a: string, b: string) => number,
  ): Promise<FoundFile<K>[]> => {
    const hits: { index: number; path: string }[] = [];
    for (const { index, paths } of listed)
      for (const candidate of paths)
        if (!candidate.endsWith("/") && keep(candidate))
          hits.push({ index, path: candidate });
    hits.sort((a, b) => order(a.path, b.path));
    const found: FoundFile<K>[] = [];
    for (const hit of hits) {
      if (found.length >= MAX_MATCHES) break;
      const top = tops[hit.index];
      if (!top) continue;
      // Through `fileAt`: a listed link that points out is dropped.
      const file = await fileAt(hit.index, join(top, hit.path));
      if (file) found.push(file);
    }
    const mine = found.filter((file) => own !== undefined && file.key === own);
    return mine.length ? mine : found;
  };
  const byLength = (a: string, b: string) =>
    a.length - b.length || a.localeCompare(b);
  if (!absolute && parts.length > 1) {
    const tail = `/${parts.join("/")}`;
    const suffixed = await collect(
      (candidate) => `/${candidate}`.endsWith(tail),
      byLength,
    );
    if (suffixed.length) return { matches: suffixed, byName: false };
  }
  const wanted = asked.split(/[\\/]/).filter(Boolean);
  const score = (candidate: string) => sharedTail(candidate.split("/"), wanted);
  const named = await collect(
    (candidate) => candidate.slice(candidate.lastIndexOf("/") + 1) === name,
    (a, b) => score(b) - score(a) || byLength(a, b),
  );
  return { matches: named, byName: named.length > 0 };
}

/** The full path of one working-tree file, for Finder. Null when it is gone. */
export async function locateFile(
  top: string,
  path: string,
): Promise<string | null> {
  return resolved(top, path);
}

/**
 * Local and remote branches, newest commit first.
 *
 * `for-each-ref`, not `branch -a`: its output is a format this code chose, not
 * one meant for a person, so there is no `* ` marker or `->` arrow to strip.
 */
export async function branches(top: string): Promise<BranchList> {
  const [refs, head] = await Promise.all([
    out(top, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname)",
      "refs/heads",
      "refs/remotes",
    ]),
    read(top, ["symbolic-ref", "--quiet", "--short", "HEAD"], { ok: [1] }),
  ]);
  const local: string[] = [];
  const remote: string[] = [];
  for (const ref of refs.split("\n")) {
    if (ref.startsWith("refs/heads/")) local.push(ref.slice(11));
    else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD"))
      remote.push(ref.slice(13));
  }
  const mine = new Set(local);
  return {
    current: head.code === 0 ? head.stdout.trim() || null : null,
    local,
    remote: remote.filter(
      (name) => !mine.has(name.slice(name.indexOf("/") + 1)),
    ),
  };
}

/**
 * Switch to a branch that {@link branches} just named.
 *
 * - NOTE: The name is checked against a fresh list, so the renderer can only
 *   name a branch that exists, never a sha, a path, or a string that starts
 *   with a dash.
 * - A remote branch is switched to with `--track`, which creates the local
 *   branch that follows it. The remote-tracking ref is never checked out
 *   detached.
 * - No `--force`, no `--discard-changes`. Uncommitted work that the other
 *   branch would overwrite makes git refuse, and that is the right outcome.
 *
 * @throws When the name is not a branch, or git refuses the switch.
 */
export async function switchBranch(top: string, name: string): Promise<void> {
  const list = await branches(top);
  if (list.local.includes(name)) {
    await write(top, ["switch", name], { timeout: 60_000 });
    return;
  }
  if (list.remote.includes(name)) {
    await write(top, ["switch", "--track", name], { timeout: 60_000 });
    return;
  }
  throw new Error(`${name} is not a branch in this repository.`);
}

/**
 * When HEAD was committed, and the repository's other worktrees.
 *
 * The agent marks on Changes are reckoned against these (FE-39/D3). `headAt`
 * is epoch ms, or null with no commit yet. It is the committer's time, not the
 * author's: an amend or a rebase rewrites HEAD now, and what it took in is
 * committed now.
 *
 * @throws {ReadsRefusedError} When the folder's automatic reads are refused.
 */
export async function repoFacts(
  top: string,
): Promise<{ headAt: number | null; worktrees: string[] }> {
  await assertReadable(top);
  const [head, list] = await Promise.all([
    read(top, ["log", "-1", "--format=%ct", "HEAD"], { ok: [128] }),
    read(top, ["worktree", "list", "--porcelain", "-z"], { ok: [128, 129] }),
  ]);
  const seconds = Number(head.code === 0 ? head.stdout.trim() : NaN);
  return {
    headAt: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
    worktrees: list.stdout
      .split("\0")
      .filter((field) => field.startsWith("worktree "))
      .map((field) => field.slice(9))
      .filter((path) => path && path !== top),
  };
}
