// A worker's own checkout (FE-87): a git worktree on a branch of its own,
// seeded with the lead checkout's files as they are now, and merged back file
// by file when the lead accepts it.
//
// - The worktree starts at the main checkout's HEAD, then takes every file
//   the user has changed or added there but not committed, so a worker sees
//   what the lead sees. A "baseline" commit on the worker's branch records
//   that state: everything after it is the worker's.
// - Review merges each changed file three ways: the baseline, the lead
//   checkout now, the worker's. Nothing is written until every file merges;
//   one conflict and the main checkout is left as it was.
//
// Every git call runs with the read flags (`../git/runner`): no hooks, no
// fsmonitor, no signature program. The baseline commit is the app's own
// bookkeeping on a scratch branch, never the user's history.
//
// NOTE: A worker can write its worktree's `.git` file. Git follows it, so a
// worker that pointed it at a folder of its own (with a clean filter in its
// config) would run code in this process on the next `git add` (FE-89/D8).
// So every call on a worktree names its git dir and work tree explicitly
// (`WorkerTree`): the admin dir main found under the main checkout's
// `.git/worktrees/` when it made the worktree. Before each one, the `.git`
// file must still point there, or the call throws `WorktreePointerError`.
//
// Nothing here imports Electron.

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  RogueCommit,
  RogueCommitList,
  WorkerDiff,
} from "../../../shared/orchestration";
import { isSecretFile } from "../../../shared/secret-files";
import { redactSecrets } from "../../hook/redact";
import { withLoginPath } from "../git/login-path";
import { MAX_OUTPUT, READ_ENV, READ_FLAGS } from "../git/runner";
import { mayWrite, resolvedPath, within } from "./scopes";

/** Flags for the app's own commits on a worker branch. */
const COMMIT_FLAGS = [
  "-c",
  "user.name=Lanework",
  "-c",
  "user.email=orchestration@lanework.invalid",
  "-c",
  "commit.gpgsign=false",
];

interface Run {
  stdout: Buffer;
  code: number;
}

/**
 * `env` without anything that would point git elsewhere; a copy.
 *
 * NOTE: BE-35: also without `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`, so the
 * run workers' git guard (./git-guard.ts, `core.hooksPath` through env) can
 * never reach main's own commits, resets and merges, even if it leaked into
 * `process.env`.
 */
export function withoutGitOverrides(
  from: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...from };
  for (const name of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
  ])
    delete env[name];
  for (const name of Object.keys(env))
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(name)) delete env[name];
  return env;
}

/** The env of the app's own git calls. */
const gitEnv = (): NodeJS.ProcessEnv => ({
  ...withoutGitOverrides(process.env),
  ...READ_ENV,
  GIT_TERMINAL_PROMPT: "0",
});

/**
 * `args`, with a `diff` kept to git's own output (FE-127): no
 * `diff.external` program and no textconv driver, both of which the repo's
 * own config names and would run. The patch a move applies has to be the
 * real bytes anyway.
 */
function noDiffDrivers(args: string[]): string[] {
  const at = args.findIndex((arg) => !arg.startsWith("-"));
  if (at < 0 || args[at] !== "diff") return args;
  return [
    ...args.slice(0, at + 1),
    "--no-ext-diff",
    "--no-textconv",
    ...args.slice(at + 1),
  ];
}

/**
 * Run `git` with the read flags, its output as bytes.
 *
 * @throws With git's last lines when it exits with a code not in `ok`.
 */
async function git(
  cwd: string,
  args: string[],
  ok: number[] = [0],
  timeout = 60_000,
): Promise<Run> {
  const env = await withLoginPath(gitEnv());
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...READ_FLAGS, ...noDiffDrivers(args)],
      {
        cwd,
        timeout,
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
        encoding: "buffer",
        env,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, code: 0 });
        const code = typeof error.code === "number" ? error.code : null;
        if (code !== null && ok.includes(code))
          return resolve({ stdout, code });
        const said = (stderr.toString() || error.message).trim();
        reject(new Error(said.split("\n").slice(-4).join("\n").slice(0, 600)));
      },
    );
  });
}

async function gitText(cwd: string, args: string[]): Promise<string> {
  return (await git(cwd, args)).stdout.toString("utf8");
}

/** A worker's worktree, and the git dir main computed for it. */
export interface WorkerTree {
  /** The worktree's folder, resolved. */
  path: string;
  /** Its admin dir under the main checkout's `.git/worktrees/`, resolved. */
  gitDir: string;
}

/** The worktree's `.git` file no longer points at its own admin dir. */
export class WorktreePointerError extends Error {
  override name = "WorktreePointerError";
}

/** Where a `.git` file points, resolved; null when it is not a plain one. */
async function pointerOf(tree: string): Promise<string | null> {
  const dotGit = join(tree, ".git");
  const info = await lstat(dotGit).catch(() => null);
  if (!info?.isFile() || info.size > 4096) return null;
  const match = /^gitdir: (.+?)\s*$/.exec(await readFile(dotGit, "utf8"));
  if (!match?.[1]) return null;
  return realpath(resolve(tree, match[1])).catch(() => null);
}

/**
 * The admin dir of the worktree `tree` of `root`, checked: `tree/.git`
 * points at a folder directly in `root`'s `.git/worktrees/`, and that folder
 * points back at `tree/.git`.
 *
 * Called when main made the worktree, or found one a run made before it
 * kept the git dir; afterwards {@link checkPointer} compares with it.
 *
 * @throws {WorktreePointerError} On anything else.
 */
export async function worktreeGitDir(
  root: string,
  tree: string,
): Promise<string> {
  const [realTree, common] = await Promise.all([
    realpath(tree),
    gitText(root, ["rev-parse", "--git-common-dir"]).then((dir) =>
      realpath(resolve(root, dir.trim())),
    ),
  ]);
  const target = await pointerOf(realTree);
  const back = target
    ? await readFile(join(target, "gitdir"), "utf8")
        .then((text) => realpath(resolve(target, text.trim())))
        .catch(() => null)
    : null;
  if (
    !target ||
    dirname(target) !== join(common, "worktrees") ||
    back !== join(realTree, ".git")
  )
    throw new WorktreePointerError(
      "The worker's checkout no longer points at its own git data: its .git file was changed. Nothing in it is read or merged.",
    );
  return target;
}

/**
 * Throw unless `tree.path/.git` still points at `tree.gitDir`.
 *
 * @throws {WorktreePointerError}
 */
export async function checkPointer(tree: WorkerTree): Promise<void> {
  if ((await pointerOf(tree.path)) !== tree.gitDir)
    throw new WorktreePointerError(
      "The worker's checkout no longer points at its own git data: its .git file was changed. Nothing in it is read or merged.",
    );
}

/** `git` on a worker's worktree, with the git dir and work tree named. */
async function treeGit(
  tree: WorkerTree,
  args: string[],
  ok: number[] = [0],
): Promise<Run> {
  await checkPointer(tree);
  return git(
    tree.path,
    [`--git-dir=${tree.gitDir}`, `--work-tree=${tree.path}`, ...args],
    ok,
  );
}

async function treeText(tree: WorkerTree, args: string[]): Promise<string> {
  return (await treeGit(tree, args)).stdout.toString("utf8");
}

/** NUL-separated output, empty entries dropped. */
function zList(out: string): string[] {
  return out.split("\0").filter(Boolean);
}

/**
 * The resolved top of the git checkout `folder` is, or an error naming why
 * orchestration cannot use it.
 */
export async function checkoutTop(folder: string): Promise<string> {
  let top: string;
  try {
    top = (await gitText(folder, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    throw new Error("Orchestration needs the project to be a git checkout.");
  }
  const [realTop, realFolder] = await Promise.all([
    realpath(top),
    realpath(folder),
  ]);
  if (realTop !== realFolder)
    throw new Error(
      "Orchestration needs the project's folder to be the top of its git checkout.",
    );
  try {
    await gitText(folder, ["rev-parse", "--verify", "HEAD^{commit}"]);
  } catch {
    throw new Error("Orchestration needs at least one commit in the checkout.");
  }
  return realTop;
}

/** Where a lead keeps its scratch notes (see `prompts.ts`). */
const LEAD_NOTES = ".agents/runs/";

/**
 * What the user changed in `root` since HEAD, or added, and not ignored.
 * Never a lead's own notes: they say what it expects of its workers.
 */
async function uncommitted(root: string): Promise<string[]> {
  const [changed, added] = await Promise.all([
    gitText(root, ["diff", "--name-only", "-z", "--no-renames", "HEAD"]),
    gitText(root, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ]);
  const own = zList(added).filter((path) => !path.startsWith(LEAD_NOTES));
  return [...new Set([...zList(changed), ...own])];
}

/** The options that list untracked files git ignores. */
const LIST_IGNORED = [
  "ls-files",
  "-z",
  "--others",
  "--ignored",
  "--exclude-standard",
];

/**
 * The untracked, git-ignored files of `root` that `glob` matches (BE-63).
 *
 * NOTE: The one call here that wants a pattern, so it undoes the read flags'
 * `--literal-pathspecs`, which would take `:(glob)` for a file's name.
 */
export async function ignoredMatching(
  root: string,
  glob: string,
): Promise<string[]> {
  return zList(
    await gitText(root, [
      "--no-literal-pathspecs",
      ...LIST_IGNORED,
      "--",
      `:(glob)${glob}`,
    ]),
  );
}

/**
 * Those of `files` git does not ignore in the worktree `tree`.
 *
 * NOTE: Only for a worktree main has just made, before anything ran in it:
 * it trusts the `.git` file there.
 */
export async function notIgnored(
  tree: string,
  files: ReadonlySet<string>,
): Promise<string[]> {
  if (!files.size) return [];
  return zList(
    await gitText(tree, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ).filter((path) => files.has(path));
}

/** Copy one entry of the lead checkout into the worktree, or remove it. */
async function seedOne(root: string, tree: string, rel: string): Promise<void> {
  const from = join(root, rel);
  const to = join(tree, rel);
  const info = await lstat(from).catch(() => null);
  if (!info) {
    await rm(to, { force: true, recursive: false }).catch(() => {});
    return;
  }
  if (info.isDirectory()) return; // A nested repository: not ours to copy.
  await mkdir(dirname(to), { recursive: true });
  await rm(to, { force: true }).catch(() => {});
  if (info.isSymbolicLink()) {
    await symlink(await readlink(from), to);
    return;
  }
  if (!info.isFile()) return;
  await copyFile(from, to);
  await chmod(to, info.mode & 0o777);
}

export interface WorkerCheckout extends WorkerTree {
  /** The commit the worker started from. */
  baseline: string;
}

/**
 * Where a worker branch's baseline is kept (FE-90/D10):
 * `lanework/<run>/<task>` → `refs/lanework/baseline/<run>/<task>`. Outside
 * `refs/heads/`, so no branch list shows it.
 */
const baselineRef = (branch: string) =>
  `refs/lanework/baseline/${branch.replace(/^lanework\//, "")}`;

/**
 * Where a worker's work is kept: while it moves onto new files (D4), and for
 * good when its checkout goes before the work was merged (BE-60).
 */
export const savedRef = (branch: string) =>
  `refs/lanework/saved/${branch.replace(/^lanework\//, "")}`;

/**
 * Where commits a worker made against the rules are kept (BE-35/D10):
 * `refs/lanework/rogue/<run>/<stream>`, outside `refs/heads/`. A second one
 * for the same stream goes to `<ref>-2`, `-3`, and so on.
 */
export const rogueRef = (runId: string, stream: string) =>
  `refs/lanework/rogue/${runId}/${stream}`;

/** What {@link auditWorkerHead} found and undid. */
export interface RogueCommits {
  /** The ref that keeps the worker's commits. */
  ref: string;
  /**
   * Every ref the audit made: `ref`, then its `-head` twin when HEAD had left
   * the branch and kept commits of its own.
   */
  refs: string[];
  /**
   * How many commits it made on top of its baseline, a commit both refs
   * reach counted once.
   */
  count: number;
}

/**
 * The end-of-worker audit (BE-35/D7, D10): the worker's branch HEAD must
 * still be the baseline the run gave it. When it moved, keep the commits in
 * a ref, put the branch back on the baseline with a mixed reset (the files in
 * the worktree stay as the worker left them, now uncommitted) and report it.
 *
 * Reads the branch tip and `HEAD` both: a worker that switched to another
 * branch or detached HEAD has its commits kept too, and HEAD goes back to its
 * own branch.
 *
 * @returns Null when nothing moved.
 */
export async function auditWorkerHead(
  root: string,
  tree: WorkerTree,
  branch: string,
  baseline: string,
  runId: string,
  stream: string,
): Promise<RogueCommits | null> {
  const full = `refs/heads/${branch}`;
  const tip = await commitOf(root, full);
  const head = (
    await treeText(tree, ["rev-parse", "--verify", "HEAD^{commit}"])
  ).trim();
  const onBranch =
    (await treeGit(tree, ["symbolic-ref", "-q", "HEAD"], [1])).stdout
      .toString("utf8")
      .trim() === full;
  if (tip === baseline && head === baseline && onBranch) return null;
  const kept = tip && tip !== baseline ? tip : head;
  if (kept === baseline) {
    // Only HEAD left its branch, at the baseline: nothing was committed.
    await treeText(tree, ["symbolic-ref", "HEAD", full]);
    return null;
  }
  // What each side made on top of the baseline; a worker that moved its
  // branch back behind it made none, and nothing is parked for it.
  const count = await countAhead(root, kept, [baseline]);
  const headOnly =
    head !== baseline && head !== kept
      ? await countAhead(root, head, [baseline, kept])
      : 0;
  let found: RogueCommits | null = null;
  if (count + headOnly > 0) {
    let ref = rogueRef(runId, stream);
    // Its `-head` twin counts too: an earlier audit may have made only that.
    for (
      let n = 2;
      (await commitOf(root, ref)) || (await commitOf(root, `${ref}-head`));
      n++
    )
      ref = `${rogueRef(runId, stream)}-${n}`;
    const refs = [ref];
    // A worker that left its branch kept more on HEAD: keep that one too.
    if (count > 0) await gitText(root, ["update-ref", ref, kept]);
    else refs.length = 0;
    if (headOnly > 0) {
      const twin = `${ref}-head`;
      await gitText(root, ["update-ref", twin, head]);
      refs.push(twin);
    }
    found = { ref: refs[0] ?? ref, refs, count: count + headOnly };
  }
  await treeText(tree, ["symbolic-ref", "HEAD", full]);
  await gitText(root, ["update-ref", full, baseline]);
  await treeText(tree, ["reset", "--mixed", "-q", baseline]);
  return found;
}

/** How many commits `tip` reaches that none of `not` does. */
async function countAhead(
  root: string,
  tip: string,
  not: string[],
): Promise<number> {
  const out = await gitText(root, [
    "rev-list",
    "--count",
    tip,
    "--not",
    ...not,
  ]);
  const count = Number.parseInt(out.trim(), 10);
  return Number.isFinite(count) ? count : 0;
}

/** The most commits {@link rogueCommits} lists. */
export const ROGUE_LIST_MAX = 20;

/**
 * Whether `ref` is a ref {@link auditWorkerHead} could have made for run
 * `runId`: `refs/lanework/rogue/<run>/<stream>`, with the `-2` and `-head`
 * suffixes. Anything else, another run's included, is refused.
 */
export function isRogueRef(runId: string, ref: unknown): ref is string {
  if (typeof ref !== "string" || !/^[\w.-]+$/.test(runId)) return false;
  const prefix = `refs/lanework/rogue/${runId}/`;
  return (
    ref.startsWith(prefix) &&
    /^[\w.-]+$/.test(ref.slice(prefix.length)) &&
    !ref.includes("..") &&
    !ref.endsWith(".lock")
  );
}

/**
 * The commits parked in `refs` (newest first, at most {@link ROGUE_LIST_MAX}),
 * a commit two refs reach listed once. With the `baseline` still there,
 * nothing it reaches is listed: only what the worker made. Without it, the
 * newest `count` are taken. A ref that is gone is skipped.
 *
 * @throws When a ref is not one of run `runId`'s rogue refs.
 */
export async function rogueCommits(
  root: string,
  runId: string,
  refs: readonly string[],
  baseline: string | null,
  count: number,
): Promise<RogueCommitList> {
  for (const ref of refs)
    if (!isRogueRef(runId, ref)) throw new Error("Not a parked commits ref.");
  const alive: string[] = [];
  for (const ref of refs) if (await commitOf(root, ref)) alive.push(ref);
  const gone = alive.length === 0;
  const base = baseline && (await commitOf(root, baseline));
  const limit = base ? ROGUE_LIST_MAX : Math.min(count, ROGUE_LIST_MAX);
  if (gone || limit <= 0)
    return { commits: [], total: count, gone, refs: [...refs] };
  const out = await gitText(root, [
    "log",
    `--max-count=${limit}`,
    "--format=%x01%h%x00%s",
    "--name-only",
    ...alive,
    ...(base ? ["--not", base] : []),
    "--",
  ]);
  const commits: RogueCommit[] = [];
  for (const block of out.split("\x01")) {
    if (!block.trim()) continue;
    const [head = "", ...rest] = block.split("\n");
    const [sha = "", subject = ""] = head.split("\0");
    commits.push({
      sha,
      subject,
      files: rest.filter((line) => line.trim()).length,
    });
  }
  return {
    commits,
    total: Math.max(count, commits.length),
    gone: false,
    refs: [...refs],
  };
}

/**
 * Delete the parked refs `refs`, exactly those: none is found by its name's
 * shape, as a task whose id ends in `-2` would match another's.
 *
 * @returns How many refs went; 0 when all were already gone.
 * @throws When a ref is not one of run `runId`'s rogue refs; none is deleted.
 */
export async function dropRogue(
  root: string,
  runId: string,
  refs: readonly string[],
): Promise<number> {
  for (const ref of refs)
    if (!isRogueRef(runId, ref)) throw new Error("Not a parked commits ref.");
  let dropped = 0;
  for (const name of refs) {
    if (!(await commitOf(root, name))) continue;
    await gitText(root, ["update-ref", "-d", name]);
    dropped++;
  }
  return dropped;
}

/** The commit `rev` names in `root`, or null when it names none. */
async function commitOf(root: string, rev: string): Promise<string | null> {
  const run = await git(
    root,
    ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`],
    [1, 128],
  );
  return run.code === 0 ? run.stdout.toString("utf8").trim() : null;
}

/** Whether `ancestor` is `head` or one of its ancestors. */
async function isAncestor(
  root: string,
  ancestor: string,
  head: string,
): Promise<boolean> {
  const run = await git(
    root,
    ["merge-base", "--is-ancestor", ancestor, head],
    [1, 128],
  );
  return run.code === 0;
}

/**
 * The baseline of a worker branch that already exists (FE-90/D10): the one
 * the run kept, else the branch's ref, else its oldest baseline commit (a run
 * made before the ref was kept). Each must be on the branch's history; null
 * when none is.
 *
 * NOTE: Never the branch's tip: a worker that committed would have its own
 * commits taken for the lead's files, and they would never merge.
 */
async function knownBaseline(
  root: string,
  branch: string,
  known: string | null,
): Promise<string | null> {
  const head = `refs/heads/${branch}`;
  for (const rev of [known, baselineRef(branch)]) {
    if (!rev) continue;
    const commit = await commitOf(root, rev);
    if (commit && (await isAncestor(root, commit, head))) return commit;
  }
  const marked = zList(
    (
      await git(
        root,
        [
          "rev-list",
          "--first-parent",
          "-z",
          "--grep=^lanework: worker baseline$",
          head,
        ],
        [128],
      )
    ).stdout
      .toString("utf8")
      .replace(/\n/g, "\0"),
  );
  return marked.at(-1) ?? null;
}

/** In a worktree's admin dir while it is being prepared (BE-63). */
const PREPARING = "lanework-preparing";

/**
 * Remove the worktree `path` when the app quit while preparing it (BE-63): no
 * worker ever ran in it, and its files are not in a baseline yet. A branch
 * with a baseline holds earlier work and stays.
 *
 * @returns Whether it was one, and is gone.
 */
export async function dropUnprepared(
  root: string,
  path: string,
  branch: string,
  known: string | null = null,
): Promise<boolean> {
  if (!(await lstat(join(path, ".git")).catch(() => null))) return false;
  const real = await realpath(path);
  const gitDir = await worktreeGitDir(root, real);
  if (!(await lstat(join(gitDir, PREPARING)).catch(() => null))) return false;
  const worked = await knownBaseline(root, branch, known);
  await removeWorktree(root, real, worked ? null : branch);
  return true;
}

/**
 * Make (or find again) the worktree `path` on `branch`, seeded with the lead
 * checkout's uncommitted files.
 *
 * Reusing an existing worktree, or a branch whose worktree is gone, keeps a
 * worker's work across an app restart: its baseline is found again
 * ({@link knownBaseline}), never taken from where the branch is now.
 *
 * @param known The baseline the run kept for it, when it has one.
 * @param prepare Makes a new worktree ready to work in (BE-63): copies files,
 *   installs dependencies. Not called for one found again. Answers the files
 *   it copied from the main checkout; every ignored file there once it ends
 *   is recorded ({@link recordPrepared}). A throw removes the worktree.
 */
export async function createWorktree(
  root: string,
  path: string,
  branch: string,
  known: string | null = null,
  prepare?: PrepareTree,
): Promise<WorkerCheckout> {
  await gitText(root, ["check-ref-format", "--branch", branch]);
  if (
    !(await dropUnprepared(root, path, branch, known)) &&
    (await lstat(join(path, ".git")).catch(() => null))
  ) {
    const real = await realpath(path);
    const tree = { path: real, gitDir: await worktreeGitDir(root, real) };
    const baseline =
      (await knownBaseline(root, branch, known)) ??
      (await treeText(tree, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
    await gitText(root, ["update-ref", baselineRef(branch), baseline]);
    return { ...tree, baseline };
  }
  await mkdir(dirname(path), { recursive: true });
  const exists =
    (
      await git(
        root,
        ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
        [1],
      )
    ).code === 0;
  await gitText(
    root,
    exists
      ? ["worktree", "add", "--", path, branch]
      : ["worktree", "add", "-b", branch, "--", path, "HEAD"],
  );
  const real = await realpath(path);
  try {
    const tree = { path: real, gitDir: await worktreeGitDir(root, real) };
    const marker = join(tree.gitDir, PREPARING);
    const ready = async () => {
      if (!prepare) return;
      await writeFile(marker, "");
      await recordPrepared(tree, await prepare(real));
    };
    const found = exists ? await knownBaseline(root, branch, known) : null;
    if (found) {
      await gitText(root, ["update-ref", baselineRef(branch), found]);
      // NOTE: Its baseline is already made, so an unignored file the setup
      // writes here counts as the worker's change. Accepted (BE-63): it
      // happens only when a checkout was lost and is made again.
      await ready();
      await rm(marker, { force: true });
      return { ...tree, baseline: found };
    }
    if (!exists)
      for (const rel of await uncommitted(root)) await seedOne(root, real, rel);
    // Before the baseline: whatever it writes is never the worker's change.
    await ready();
    await treeText(tree, ["add", "-A"]);
    await treeText(tree, [
      ...COMMIT_FLAGS,
      "commit",
      "--no-verify",
      "--allow-empty",
      "-q",
      "-m",
      "lanework: worker baseline",
    ]);
    const baseline = (
      await treeText(tree, ["rev-parse", "--verify", "HEAD^{commit}"])
    ).trim();
    await gitText(root, ["update-ref", baselineRef(branch), baseline]);
    await rm(marker, { force: true });
    return { ...tree, baseline };
  } catch (error) {
    await removeWorktree(root, real, exists ? null : branch).catch(() => {});
    throw error;
  }
}

export interface MovedCheckout extends WorkerCheckout {
  /** Files whose lines both sides changed: they hold conflict markers. */
  conflicts: string[];
}

/**
 * A move that failed (FE-100/O3), and where the worker's work is now.
 *
 * `restored`: the worktree is back as it was, on its saved state with its
 * old baseline. Otherwise it could not be made again, and the work is only
 * in git, at `ref` (commit `commit`), until the run is cleaned up.
 */
export class MoveFailed extends Error {
  override name = "MoveFailed";
  constructor(
    message: string,
    readonly restored: boolean,
    readonly ref: string,
    readonly commit: string,
  ) {
    super(message);
  }
}

/**
 * Move a worker's work onto the lead checkout's files as they are now
 * (FE-90/D4): after its review conflicted, a retry starts from what it
 * conflicted with.
 *
 * The worker's state is committed and kept at {@link savedRef}; the worktree
 * and branch are made again at the same path (a CLI files its transcript
 * under the folder), and its changes since `baseline` are applied three ways.
 * A file both sides changed keeps conflict markers for the worker to resolve.
 * Nothing is staged: everything after the new baseline is the worker's. The
 * git-ignored files in its write scope are carried over as they are (BE-60).
 *
 * Anything that fails once the worktree is removed, making it again
 * included, puts it back as it was: its saved state, on its old baseline
 * (FE-100/O3).
 *
 * @param prepare As {@link createWorktree}'s, for the worktree made again.
 * @throws {CopyExposedError} Before anything changed.
 * @throws {MoveFailed} After it was put back, or when it could not be: the
 *   error says which, and where the work is.
 */
export async function moveWorktree(
  root: string,
  from: WorkerTree,
  branch: string,
  baseline: string,
  scopes: readonly string[],
  prepare?: PrepareTree,
): Promise<MovedCheckout> {
  const tree = await resumedMove(root, from, branch, baseline);
  await refuseCopies(tree);
  const prepared = await readPrepared(tree);
  const ignored = await ignoredInScope(tree, scopes);
  if (ignored.tooMany) throw new Error(TOO_MANY_IGNORED);
  await treeText(tree, ["add", "-A"]);
  await treeText(tree, [
    ...COMMIT_FLAGS,
    "commit",
    "--no-verify",
    "--allow-empty",
    "-q",
    "-m",
    "lanework: worker state",
  ]);
  const saved = (
    await treeText(tree, ["rev-parse", "--verify", "HEAD^{commit}"])
  ).trim();
  const keep = savedRef(branch);
  await gitText(root, ["update-ref", keep, saved]);
  const patch = (
    await git(root, [
      "diff",
      "--binary",
      "--full-index",
      "--no-renames",
      baseline,
      saved,
    ])
  ).stdout;
  const dir = await mkdtemp(join(tmpdir(), "lanework-move-"));
  const aside = join(dir, "ignored");
  let keepAside = false;
  try {
    await copyFiles(tree.path, aside, ignored.files);
  } catch (error) {
    // Nothing was removed yet: the worktree still holds everything.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  try {
    await removeWorktree(root, tree.path, branch);
    const fresh = await createWorktree(root, tree.path, branch, null, prepare);
    const file = join(dir, "work.patch");
    await writeFile(file, patch, { mode: 0o600 });
    let conflicts: string[] = [];
    if (patch.length) {
      const run = await treeGit(
        fresh,
        ["apply", "--3way", "--whitespace=nowarn", file],
        [1],
      );
      conflicts = [
        ...new Set(
          zList(
            await treeText(fresh, [
              "diff",
              "--name-only",
              "-z",
              "--diff-filter=U",
            ]),
          ),
        ),
      ];
      if (run.code !== 0 && !conflicts.length)
        throw new Error("its changes do not apply to the current files");
      await treeText(fresh, ["reset", "-q"]);
    }
    await copyFiles(aside, fresh.path, ignored.files);
    await carryPrepared(fresh, prepared, ignored.files);
    await gitText(root, ["update-ref", "-d", keep]);
    return { ...fresh, conflicts };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    // Put it back as it was: the saved state, on the old baseline. The
    // saved ref goes only once the worktree holds that state again.
    try {
      await removeWorktree(root, tree.path, branch);
      await gitText(root, [
        "worktree",
        "add",
        "-B",
        branch,
        "--",
        tree.path,
        saved,
      ]);
      await gitText(root, ["update-ref", baselineRef(branch), baseline]);
      await copyFiles(aside, tree.path, ignored.files);
      if (prepared.size)
        await writePrepared(await worktreeGitDir(root, tree.path), prepared);
    } catch {
      keepAside = ignored.files.length > 0;
      throw new MoveFailed(
        keepAside ? `${why}; its git-ignored files are in ${aside}` : why,
        false,
        keep,
        saved,
      );
    }
    await gitText(root, ["update-ref", "-d", keep]).catch(() => "");
    throw new MoveFailed(why, true, keep, saved);
  } finally {
    if (!keepAside)
      await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * `tree`, put back on the worker's saved state when the app quit while a move
 * was preparing the new worktree (BE-63): that one holds none of its work,
 * and moving it again would replace the saved ref with nothing.
 *
 * @throws {MoveFailed} When it cannot be put back: the work is in the ref.
 */
async function resumedMove(
  root: string,
  tree: WorkerTree,
  branch: string,
  baseline: string,
): Promise<WorkerTree> {
  if (!(await lstat(join(tree.gitDir, PREPARING)).catch(() => null)))
    return tree;
  const saved = await commitOf(root, savedRef(branch));
  if (!saved) return tree;
  try {
    await removeWorktree(root, tree.path, branch);
    await gitText(root, [
      "worktree",
      "add",
      "-B",
      branch,
      "--",
      tree.path,
      saved,
    ]);
    await gitText(root, ["update-ref", baselineRef(branch), baseline]);
    return { path: tree.path, gitDir: await worktreeGitDir(root, tree.path) };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new MoveFailed(why, false, savedRef(branch), saved);
  }
}

/**
 * Keep what is known of the prepared files a move carried over changed: one
 * that was a copy stays one, even when the setup no longer makes it.
 */
async function carryPrepared(
  fresh: WorkerTree,
  before: ReadonlyMap<string, PreparedFile>,
  carried: readonly string[],
): Promise<void> {
  const known = carried.filter((path) => before.has(path));
  if (!known.length) return;
  const now = await readPrepared(fresh);
  for (const path of known) {
    const old = before.get(path) as PreparedFile;
    const made = now.get(path) ?? old;
    now.set(path, { ...made, copied: made.copied || old.copied });
  }
  await writePrepared(fresh.gitDir, now);
}

/** Copy `files` (relative) from one folder to another, links as links. */
async function copyFiles(
  from: string,
  to: string,
  files: readonly string[],
): Promise<void> {
  for (const file of files) {
    const target = join(to, file);
    await mkdir(dirname(target), { recursive: true });
    await cp(join(from, file), target, { verbatimSymlinks: true });
  }
}

/** One file a worker changed since its baseline. */
export interface WorkerChange {
  /** A added, M modified, D deleted, T type changed. */
  status: string;
  path: string;
}

/**
 * Every file the worker changed since `baseline`, committed or not, tracked
 * or new, ignored files aside.
 *
 * NOTE: A file the setup command made (BE-63) and it left alone is not one,
 * even when it took the ignore rule away.
 *
 * @throws {CopyExposedError} When this would put a copied file in git.
 */
export async function workerChanges(
  tree: WorkerTree,
  baseline: string,
): Promise<WorkerChange[]> {
  await refuseCopies(tree);
  await treeText(tree, ["add", "-A"]);
  const out = await treeText(tree, [
    "diff",
    "--cached",
    "--name-status",
    "-z",
    "--no-renames",
    baseline,
  ]);
  const parts = zList(out);
  const changes: WorkerChange[] = [];
  for (let at = 0; at + 1 < parts.length; at += 2)
    changes.push({
      status: (parts[at] as string).slice(0, 1),
      path: parts[at + 1] as string,
    });
  const prepared = await readPrepared(tree);
  if (!prepared.size) return changes;
  const own: WorkerChange[] = [];
  for (const change of changes) {
    const before = change.status === "A" ? prepared.get(change.path) : null;
    if (!before || !(await untouched(tree, change.path, before)))
      own.push(change);
  }
  return own;
}

/** The most of a worker's diff that is read, in characters (BE-64). */
export const DIFF_MAX = 120_000;
/** The most files one diff call names, and the most lines it may hold. */
const DIFF_FILES_MAX = 400;
const DIFF_LINES_MAX = 20_000;

/**
 * What a worker changed since `baseline`, as text (BE-64): for its lead, and
 * for the check against its brief.
 *
 * NOTE: Only the files {@link workerChanges} names, so nothing the setup
 * copied from the user's checkout is in it. A file named like a secret is
 * listed and its text left out; the rest is redacted.
 *
 * @throws {CopyExposedError} As {@link workerChanges}.
 */
export async function workerDiff(
  tree: WorkerTree,
  baseline: string,
  max = DIFF_MAX,
): Promise<WorkerDiff> {
  const changed = new Set(
    (await workerChanges(tree, baseline)).map((change) => change.path),
  );
  if (!changed.size) return { text: "", files: [], lines: 0, partial: false };
  const files: WorkerDiff["files"] = [];
  const shown: string[] = [];
  let lines = 0;
  let held = 0;
  let partial = false;
  const stat = await treeText(tree, [
    "diff",
    "--cached",
    "--numstat",
    "-z",
    "--no-renames",
    baseline,
  ]);
  for (const entry of zList(stat)) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
    const path = match?.[3];
    if (!match || !path || !changed.has(path)) continue;
    // "-": a binary, which has no lines to read.
    const binary = match[1] === "-";
    const added = binary ? 0 : Number(match[1]);
    const removed = binary ? 0 : Number(match[2]);
    files.push({ path, added, removed });
    lines += added + removed;
    if (
      binary ||
      isSecretFile(path) ||
      shown.length >= DIFF_FILES_MAX ||
      held + added + removed > DIFF_LINES_MAX
    ) {
      partial = true;
      continue;
    }
    held += added + removed;
    shown.push(path);
  }
  let text = "";
  if (shown.length)
    try {
      text = await treeText(tree, [
        "--literal-pathspecs",
        "diff",
        "--cached",
        "--no-renames",
        "--no-color",
        baseline,
        "--",
        ...shown,
      ]);
    } catch (error) {
      if (error instanceof WorktreePointerError) throw error;
      // Lines too long for one read: the files are still listed.
      partial = true;
    }
  text = redactSecrets(text);
  if (text.length > max) {
    text = text.slice(0, max);
    partial = true;
  }
  return { text, files, lines, partial };
}

/** One file of a worker's, before and after it worked (FE-191). */
export interface WorkerFile {
  path: string;
  /** As {@link WorkerChange}; null for a scope whose file did not change. */
  status: string | null;
  /** Something is on disk at `path`. */
  present: boolean;
  /** Its bytes at the baseline, and as git reads it now; null when none. */
  before: Buffer | null;
  now: Buffer | null;
  added: number;
  removed: number;
}

/** The most changed files whose contents are compared. */
const COMPARE_MAX = 50;

/**
 * The files a worker's facts are read from (FE-191): each of `scopes` that
 * is a file or names nothing yet, and each other changed file, with its
 * contents when it lost more lines than it gained.
 *
 * NOTE: `before` and `now` stay null where nothing needs comparing: another
 * file that grew is not read.
 *
 * @returns `unread`: how many files that lost lines were past the limit.
 * @throws {CopyExposedError} As {@link workerChanges}.
 */
export async function workerFiles(
  tree: WorkerTree,
  baseline: string,
  scopes: readonly string[],
): Promise<{ files: WorkerFile[]; unread: number }> {
  const changed = new Map(
    (await workerChanges(tree, baseline)).map((change) => [
      change.path,
      change.status,
    ]),
  );
  const counts = new Map<string, { added: number; removed: number }>();
  if (changed.size)
    for (const entry of zList(
      await treeText(tree, [
        "diff",
        "--cached",
        "--numstat",
        "-z",
        "--no-renames",
        baseline,
      ]),
    )) {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
      if (match?.[3])
        counts.set(match[3], {
          added: Number(match[1]) || 0,
          removed: Number(match[2]) || 0,
        });
    }
  const files: WorkerFile[] = [];
  let compared = 0;
  let unread = 0;
  for (const path of new Set([...scopes, ...changed.keys()])) {
    if (path === ".") continue;
    const status = changed.get(path) ?? null;
    const { added, removed } = counts.get(path) ?? { added: 0, removed: 0 };
    const declared = scopes.includes(path);
    const file: WorkerFile = {
      path,
      status,
      present:
        status !== "D" &&
        (!declared ||
          (await lstat(join(tree.path, path)).catch(() => null)) !== null),
      before: null,
      now: null,
      added,
      removed,
    };
    const lost = status === "M" && removed > added;
    if (declared ? status !== null && status !== "D" : lost) {
      if (!declared && compared >= COMPARE_MAX) unread++;
      else {
        if (!declared) compared++;
        file.before = await atBaseline(tree, baseline, path);
        // `:0:path`: the file as `workerChanges` just staged it.
        file.now = await atBaseline(tree, ":0", path);
      }
    }
    files.push(file);
  }
  return { files, unread };
}

/**
 * The files changed in a worktree since {@link workerChanges} last staged it:
 * what a check command run there (FE-191) wrote, ignored files aside.
 */
export async function changedSinceStaged(tree: WorkerTree): Promise<string[]> {
  const [changed, made] = [
    await treeText(tree, ["diff", "--name-only", "-z", "--no-renames"]),
    await treeText(tree, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ];
  return [...new Set([...zList(changed), ...zList(made)])];
}

/**
 * Folders and files that are made again by a build or an install: never
 * merged, moved or saved (BE-60), whatever the scope.
 */
const REBUILT = new Set([
  ".git",
  "node_modules",
  "bower_components",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".turbo",
  ".vite",
  ".wrangler",
  ".cache",
  ".parcel-cache",
  ".gradle",
  "deriveddata",
  "pods",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "test-results",
  "playwright-report",
  ".ds_store",
]);

const rebuilt = (path: string) =>
  path.split("/").some((part) => REBUILT.has(part.toLowerCase())) ||
  /\.(?:tsbuildinfo|pyc)$/i.test(path);

/** Past either, ignored files are a cache no list names: left where they are. */
const IGNORED_FILES_MAX = 2_000;
const IGNORED_BYTES_MAX = 64 * 1024 * 1024;

const TOO_MANY_IGNORED =
  "it holds too many git-ignored files in its write scope to carry over";

/** The git-ignored files a worker left inside its write scope (BE-60). */
export interface IgnoredFiles {
  /** Project-relative, sorted; empty when there are too many. */
  files: string[];
  /** More than the app copies: the checkout itself must be kept. */
  tooMany: boolean;
  /**
   * Those of `files` that were copied from the main checkout (BE-63) and the
   * worker changed: never written back there, and often secrets.
   */
  copied: string[];
}

/** `items` in runs short enough for one command line. */
function* chunks<T>(items: readonly T[], size = 200): Generator<T[]> {
  for (let at = 0; at < items.length; at += size)
    yield items.slice(at, at + size);
}

/**
 * The untracked files under the ignored folders and files of `scopes`, with
 * their `lstat`. What a build or an install makes again is never walked into.
 *
 * NOTE: A folder git names whole may hold a file that is not ignored.
 */
async function* walkIgnored(
  tree: WorkerTree,
  scopes: readonly string[],
  near: (path: string) => boolean,
): AsyncGenerator<[string, Stats]> {
  // `--directory` names an ignored folder once, so node_modules costs nothing.
  const top = zList(
    await treeText(tree, [...LIST_IGNORED, "--directory", "--", ...scopes]),
  );
  const queue = top.map((path) => path.replace(/\/+$/, ""));
  while (queue.length) {
    const path = queue.pop() as string;
    if (rebuilt(path) || !near(path)) continue;
    const info = await lstat(join(tree.path, path)).catch(() => null);
    if (info?.isDirectory()) {
      for (const name of await readdir(join(tree.path, path)))
        queue.push(`${path}/${name}`);
    } else if (info) yield [path, info];
  }
}

// ── What preparing a worktree left there (BE-63) ──

/** Makes a new worktree ready; answers the files it copied from the lead's. */
export type PrepareTree = (tree: string) => Promise<readonly string[]>;

/** An ignored file as it was when preparing ended; never its contents. */
interface PreparedFile {
  size: number;
  mtime: number;
  /** SHA-256 of its bytes, or of a link's target; null: too big to hash. */
  hash: string | null;
  /** Copied from the main checkout, not made by the setup command. */
  copied: boolean;
}

/**
 * The record's file, in the worktree's admin dir: outside the checkout, there
 * after an app restart, and gone with the worktree.
 */
const PREPARED = "lanework-prepared.json";

/** Past either, a file is known by its size and time alone. */
const HASH_FILE_MAX = 8 * 1024 * 1024;
const HASH_TOTAL_MAX = 64 * 1024 * 1024;

const digest = async (path: string, info: Stats): Promise<string> =>
  createHash("sha256")
    .update(info.isSymbolicLink() ? await readlink(path) : await readFile(path))
    .digest("hex");

/** Record every ignored file in `tree`, which no worker has run in yet. */
async function recordPrepared(
  tree: WorkerTree,
  copied: readonly string[],
): Promise<void> {
  const copies = new Set(copied);
  const files = new Map<string, PreparedFile>();
  let hashed = 0;
  for await (const [path, info] of walkIgnored(tree, ["."], () => true)) {
    const plain = info.isFile() || info.isSymbolicLink();
    const small =
      plain &&
      info.size <= HASH_FILE_MAX &&
      hashed + info.size <= HASH_TOTAL_MAX;
    if (small) hashed += info.size;
    files.set(path, {
      size: info.size,
      mtime: info.mtimeMs,
      hash: small ? await digest(join(tree.path, path), info) : null,
      copied: copies.has(path),
    });
  }
  if (copies.size) {
    // One git has in HEAD already is no secret kept from it; every other copy
    // is recorded, also in a folder the walk skips (`build/`).
    const tracked = new Set(
      zList(
        await treeText(tree, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]),
      ),
    );
    for (const path of copies) {
      if (tracked.has(path)) files.delete(path);
      else if (!files.has(path)) {
        const info = await lstat(join(tree.path, path)).catch(() => null);
        if (!info) continue;
        const { size, mtimeMs: mtime } = info;
        files.set(path, { size, mtime, hash: null, copied: true });
      }
    }
  }
  await writePrepared(tree.gitDir, files);
  // The setup command may have taken an ignore rule away, too.
  await refuseCopies(tree);
}

async function writePrepared(
  gitDir: string,
  files: ReadonlyMap<string, PreparedFile>,
): Promise<void> {
  await writeFile(join(gitDir, PREPARED), JSON.stringify([...files]), {
    mode: 0o600,
  });
}

/**
 * The files {@link recordPrepared} found, by path; empty for a worktree that
 * was not prepared.
 *
 * @throws When the record cannot be read: without it a copied secret would
 *   pass for the worker's own file.
 */
async function readPrepared(
  tree: WorkerTree,
): Promise<Map<string, PreparedFile>> {
  const text = await readFile(join(tree.gitDir, PREPARED), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "[]";
      throw error;
    },
  );
  return new Map(JSON.parse(text) as [string, PreparedFile][]);
}

/**
 * Files copied into the checkout (BE-63) that the next `git add -A` would put
 * in git, or that are staged already.
 */
export class CopyExposedError extends Error {
  override name = "CopyExposedError";
  /** @param why Set when the check itself failed: `files` may be exposed. */
  constructor(
    readonly files: string[],
    why?: string,
  ) {
    const names = files.slice(0, 20).join(", ");
    super(
      why
        ? `Lanework could not check that the files copied into the checkout stay out of git${names ? ` (${names})` : ""}: ${why}. Nothing was saved or merged.`
        : `Files copied into the checkout, which may hold secrets, are no longer kept out of git: ${names}. Put their ignore rule back in .gitignore, and unstage any that were added (git rm --cached -- <file>). Nothing was saved or merged.`,
    );
  }
}

/**
 * Refuse to go on when a copied file would enter git (BE-63), changed or not:
 * the worker took its ignore rule away, or ran `git add -f`. Called before
 * every `git add -A` on a prepared worktree.
 *
 * NOTE: Names are compared without case: on a Mac `.ENV` is the same file.
 *
 * @throws {CopyExposedError} Also when the check fails.
 * @throws {WorktreePointerError}
 */
async function refuseCopies(tree: WorkerTree): Promise<void> {
  let copies: string[] = [];
  let exposed: string[];
  try {
    copies = [...(await readPrepared(tree))]
      .filter(([, file]) => file.copied)
      .map(([path]) => path);
    if (!copies.length) return;
    // What the index holds, and what is untracked and not ignored.
    const open = new Set(
      zList(
        await treeText(tree, [
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
        ]),
      ).map((path) => path.toLowerCase()),
    );
    exposed = copies.filter((path) => open.has(path.toLowerCase()));
  } catch (error) {
    if (error instanceof WorktreePointerError) throw error;
    throw new CopyExposedError(
      copies,
      error instanceof Error ? error.message : String(error),
    );
  }
  if (exposed.length) throw new CopyExposedError(exposed);
}

/** Whether the file at `path` is still as `before` recorded it. */
async function untouched(
  tree: WorkerTree,
  path: string,
  before: PreparedFile,
): Promise<boolean> {
  const at = join(tree.path, path);
  const info = await lstat(at).catch(() => null);
  if (!info || info.size !== before.size) return false;
  if (before.hash === null) return info.mtimeMs === before.mtime;
  return (
    (info.isFile() || info.isSymbolicLink()) &&
    (await digest(at, info)) === before.hash
  );
}

/**
 * The untracked, git-ignored files inside `scopes` (BE-60), which
 * {@link workerChanges} does not see. What a build or an install makes again
 * is left out, and never walked into.
 *
 * NOTE: A file that was there when preparing ended (BE-63), copied or made by
 * the setup command, and has not changed since is left out and counts toward
 * no limit, whatever the main checkout holds now. This is what keeps a copied
 * `.env` out of a merge, a move and the refs that save unmerged work.
 */
export async function ignoredInScope(
  tree: WorkerTree,
  scopes: readonly string[],
): Promise<IgnoredFiles> {
  const tooMany = { files: [], tooMany: true, copied: [] };
  if (!scopes.length) return { files: [], tooMany: false, copied: [] };
  const prepared = await readPrepared(tree);
  const near = (path: string) =>
    scopes.some((scope) => {
      const rel = scope.replace(/\/+$/, "");
      return rel === "." || rel.startsWith(`${path}/`);
    }) || mayWrite(scopes, path);
  const found = new Set<string>();
  for await (const [path] of walkIgnored(tree, scopes, near)) {
    if (!mayWrite(scopes, path)) continue;
    const before = prepared.get(path);
    if (before && (await untouched(tree, path, before))) continue;
    found.add(path);
    if (found.size > IGNORED_FILES_MAX) return tooMany;
  }
  // A folder git named whole may hold a file that is not ignored: ask again.
  const files: string[] = [];
  let bytes = 0;
  for (const some of chunks([...found]))
    for (const path of zList(
      await treeText(tree, [...LIST_IGNORED, "--", ...some]),
    )) {
      if (!found.has(path)) continue;
      files.push(path);
      bytes +=
        (await lstat(join(tree.path, path)).catch(() => null))?.size ?? 0;
    }
  if (bytes > IGNORED_BYTES_MAX) return tooMany;
  files.sort();
  return {
    files,
    tooMany: false,
    copied: files.filter((path) => prepared.get(path)?.copied),
  };
}

/**
 * Those of `changes` the main checkout does not already hold as the worker
 * left them.
 */
export async function notInCheckout(
  root: string,
  tree: WorkerTree,
  changes: readonly WorkerChange[],
): Promise<WorkerChange[]> {
  const missing: WorkerChange[] = [];
  for (const change of changes) {
    const [ours, theirs] = await Promise.all([
      readRegular(join(root, change.path)),
      change.status === "D" ? null : readRegular(join(tree.path, change.path)),
    ]);
    if (
      ours === "special" ||
      theirs === "special" ||
      !same(ours?.bytes ?? null, theirs?.bytes ?? null)
    )
      missing.push(change);
  }
  return missing;
}

/** A ref for `branch`'s saved work that nothing uses yet. */
async function freeSavedRef(root: string, branch: string): Promise<string> {
  const first = savedRef(branch);
  let ref = first;
  for (let n = 2; await commitOf(root, ref); n++) ref = `${first}-${n}`;
  return ref;
}

/**
 * Keep a worker's files in a ref before its worktree goes (BE-60): one commit
 * on its baseline, which no branch shows and nothing pushes.
 *
 * @param ignored Git-ignored files to keep too.
 * @param only Keep `ignored` alone: the rest was merged.
 * @returns The ref.
 * @throws {CopyExposedError} When it would hold a copied file; no ref is made.
 */
export async function saveWork(
  root: string,
  tree: WorkerTree,
  branch: string,
  baseline: string,
  ignored: readonly string[],
  only = false,
): Promise<string> {
  await refuseCopies(tree);
  const prepared = await readPrepared(tree);
  const copies = ignored.filter((path) => prepared.get(path)?.copied);
  if (copies.length) throw new CopyExposedError(copies);
  await treeText(tree, only ? ["read-tree", baseline] : ["add", "-A"]);
  for (const some of chunks(ignored))
    await treeText(tree, ["add", "-f", "--", ...some]);
  const files = (await treeText(tree, ["write-tree"])).trim();
  const commit = (
    await treeText(tree, [
      ...COMMIT_FLAGS,
      "commit-tree",
      files,
      "-p",
      baseline,
      "-m",
      "lanework: unmerged work of a removed checkout",
    ])
  ).trim();
  const ref = await freeSavedRef(root, branch);
  await gitText(root, ["update-ref", ref, commit]);
  return ref;
}

/**
 * Keep what a worker branch holds past its baseline, when its worktree folder
 * is already gone (BE-60).
 *
 * @returns The ref; null when the branch holds nothing more.
 */
export async function saveBranch(
  root: string,
  branch: string,
  baseline: string,
): Promise<string | null> {
  const tip = await commitOf(root, `refs/heads/${branch}`);
  if (!tip || tip === baseline || (await isAncestor(root, tip, baseline)))
    return null;
  const ref = await freeSavedRef(root, branch);
  await gitText(root, ["update-ref", ref, tip]);
  return ref;
}

/** A file's bytes at `baseline`, or null when it did not exist there. */
async function atBaseline(
  tree: WorkerTree,
  baseline: string,
  path: string,
): Promise<Buffer | null> {
  const run = await treeGit(
    tree,
    ["cat-file", "blob", `${baseline}:${path}`],
    [128],
  );
  return run.code === 0 ? run.stdout : null;
}

/** A regular file's bytes and mode, null when missing. */
async function readRegular(
  path: string,
): Promise<{ bytes: Buffer; mode: number } | null | "special"> {
  const info = await lstat(path).catch(() => null);
  if (!info) return null;
  if (!info.isFile()) return "special";
  return { bytes: await readFile(path), mode: info.mode & 0o777 };
}

const binary = (bytes: Buffer | null) =>
  bytes?.subarray(0, 8000).includes(0) === true;

/** A three-way text merge, or null on a conflict. */
async function mergeText(
  ours: Buffer,
  base: Buffer,
  theirs: Buffer,
): Promise<Buffer | null> {
  const dir = await mkdtemp(join(tmpdir(), "lanework-merge-"));
  try {
    const files = ["ours", "base", "theirs"].map((name) => join(dir, name));
    await Promise.all([
      writeFile(files[0] as string, ours, { mode: 0o600 }),
      writeFile(files[1] as string, base, { mode: 0o600 }),
      writeFile(files[2] as string, theirs, { mode: 0o600 }),
    ]);
    // Exit code: the number of conflicts (capped at 127).
    const run = await git(
      dir,
      ["merge-file", "-p", ...files],
      Array.from({ length: 127 }, (_, index) => index + 1),
    );
    return run.code === 0 ? run.stdout : null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** A regular file of the main checkout as the merge read it; null: absent. */
type Found = { bytes: Buffer; mode: number } | null;

/**
 * What review would do to one file of the main checkout. `ours` is what the
 * merge was worked out against: the file must still hold it when written.
 */
type Step =
  | { path: string; ours: Found; write: Buffer; mode: number }
  | { path: string; ours: Found; remove: true }
  | { path: string; keep: true };

export interface MergeResult {
  /** The files written or removed in the main checkout. */
  applied: string[];
  /** Why each file could not merge; nothing was written when any is here. */
  conflicts: { path: string; reason: string }[];
}

const same = (a: Buffer | null, b: Buffer | null) =>
  a === null ? b === null : b !== null && a.equals(b);

/** Whether `root`'s file system tells names apart by case alone (L2). */
async function foldsCase(root: string): Promise<boolean> {
  const [lower, upper] = await Promise.all([
    lstat(join(root, ".git")).catch(() => null),
    lstat(join(root, ".GIT")).catch(() => null),
  ]);
  return (
    !!lower && !!upper && lower.ino === upper.ino && lower.dev === upper.dev
  );
}

/** A file the merge changed in the main checkout, changed again. */
class MovedUnder extends Error {
  constructor(readonly path: string) {
    super("it changed in the checkout while merging");
  }
}

/** Write `bytes` to `target` through a temp file beside it. */
async function writeThrough(
  target: string,
  bytes: Buffer,
  mode: number,
  check?: () => Promise<void>,
): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.lanework-${randomUUID().slice(0, 8)}`;
  try {
    await writeFile(temp, bytes, { mode });
    await chmod(temp, mode);
    await check?.();
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Merge the worker's `changes` into the main checkout, three ways per file.
 *
 * All or nothing: every file is worked out first, and the main checkout is
 * only written when none conflicts. Each file is compared again with what
 * the merge read right before it is replaced, so an edit (an autosave) made
 * meanwhile is never overwritten; that, or any failure while writing, puts
 * back every file already written (FE-90/D6).
 *
 * On a file system that ignores case, a worker's case-only rename is taken
 * as one: the old name is removed before the new one is written (D10).
 */
export async function mergeWorker(
  root: string,
  tree: WorkerTree,
  baseline: string,
  changes: readonly WorkerChange[],
): Promise<MergeResult> {
  const realRoot = await realpath(root);
  const folded = await foldsCase(realRoot);
  const removed = new Set(
    changes
      .filter((change) => change.status === "D")
      .map((change) => change.path),
  );
  const steps: Step[] = [];
  const conflicts: MergeResult["conflicts"] = [];
  for (const change of changes) {
    const { path } = change;
    const target = join(realRoot, path);
    // The target must be a plain path in the checkout: no link on the way.
    // Where case does not count, the name on disk may differ in case alone.
    const resolved = await resolvedPath(target).catch(() => null);
    const rel = resolved ? within(realRoot, resolved) : null;
    if (
      rel === null ||
      (rel !== path && (!folded || rel.toLowerCase() !== path.toLowerCase()))
    ) {
      conflicts.push({
        path,
        reason: "its path in the checkout goes through a symlink",
      });
      continue;
    }
    // The file on disk under another case is a different file in git: only
    // one the worker removes (a case-only rename) may give way to this one.
    const renamed = rel !== path && change.status !== "D";
    if (renamed && !removed.has(rel)) {
      conflicts.push({
        path,
        reason: `the checkout has ${rel}, which differs from it only by case`,
      });
      continue;
    }
    const [base, ours, theirs] = await Promise.all([
      atBaseline(tree, baseline, path),
      // Under another case on disk: no file has this name any more.
      rel !== path ? null : readRegular(target),
      // Gone in git; read under a name that ignores case, the file found
      // would be the one it was renamed to.
      change.status === "D" ? null : readRegular(join(tree.path, path)),
    ]);
    if (ours === "special" || theirs === "special") {
      conflicts.push({ path, reason: "it is a symlink or not a regular file" });
      continue;
    }
    const oursBytes = ours?.bytes ?? null;
    const theirsBytes = theirs?.bytes ?? null;
    if (same(oursBytes, theirsBytes)) {
      if (theirs && ours && theirs.mode !== ours.mode)
        steps.push({ path, ours, write: theirs.bytes, mode: theirs.mode });
      else steps.push({ path, keep: true });
      continue;
    }
    if (same(oursBytes, base)) {
      // The lead checkout did not touch it: the worker's version wins.
      steps.push(
        theirs
          ? { path, ours, write: theirs.bytes, mode: theirs.mode }
          : { path, ours, remove: true },
      );
      continue;
    }
    if (same(theirsBytes, base)) {
      steps.push({ path, keep: true });
      continue;
    }
    if (!oursBytes || !theirsBytes || !base) {
      conflicts.push({
        path,
        reason: "it was removed on one side and changed on the other",
      });
      continue;
    }
    if (binary(oursBytes) || binary(theirsBytes) || binary(base)) {
      conflicts.push({ path, reason: "both sides changed a binary file" });
      continue;
    }
    const merged = await mergeText(oursBytes, base, theirsBytes);
    if (!merged) {
      conflicts.push({ path, reason: "both sides changed the same lines" });
      continue;
    }
    steps.push({ path, ours, write: merged, mode: theirs?.mode ?? 0o644 });
  }
  if (conflicts.length) return { applied: [], conflicts };
  // Removals first: a case-only rename frees the name it is written under.
  const ordered = [
    ...steps.filter((step) => "remove" in step),
    ...steps.filter((step) => "write" in step),
  ];
  const applied: string[] = [];
  /** What each written file held before, to put back on a failure. */
  const undo: { target: string; before: Found }[] = [];
  let at = "";
  try {
    for (const step of ordered) {
      if ("keep" in step) continue;
      at = step.path;
      const target = join(realRoot, step.path);
      const expected = step.ours?.bytes ?? null;
      let before: Found = null;
      const unchanged = async () => {
        const now = await readRegular(target);
        if (now === "special" || !same(now?.bytes ?? null, expected))
          throw new MovedUnder(step.path);
        before = now;
      };
      if ("remove" in step) {
        await unchanged();
        await rm(target, { force: true });
      } else {
        await writeThrough(target, step.write, step.mode, unchanged);
      }
      undo.push({ target, before });
      applied.push(step.path);
    }
  } catch (error) {
    for (const entry of undo.reverse()) {
      const { target, before } = entry;
      await (before
        ? writeThrough(target, before.bytes, before.mode)
        : rm(target, { force: true })
      ).catch(() => {});
    }
    return {
      applied: [],
      conflicts: [
        {
          path: at,
          reason:
            error instanceof MovedUnder
              ? error.message
              : `writing it failed (${error instanceof Error ? error.message : String(error)}); every file was put back`,
        },
      ],
    };
  }
  return { applied, conflicts: [] };
}

/**
 * Merge a worker's git-ignored `files` into the main checkout (BE-60/D1).
 *
 * Unlike {@link mergeWorker}'s, one that cannot merge never holds up the
 * others or the review: git has no baseline for it to compare with.
 *
 * @param copied Those of `files` the worker was given as copies (BE-63). They
 *   are never written: one the user deleted meanwhile must not come back.
 * @returns What was written, and the files the checkout has otherwise.
 */
export async function mergeIgnored(
  root: string,
  tree: WorkerTree,
  baseline: string,
  files: readonly string[],
  copied: readonly string[] = [],
): Promise<{ applied: string[]; aside: string[] }> {
  const copies = new Set(copied);
  const added = (path: string) => ({ status: "A", path });
  const aside = (
    await notInCheckout(
      root,
      tree,
      files.filter((path) => copies.has(path)).map(added),
    )
  ).map((change) => change.path);
  let rest = files.filter((path) => !copies.has(path));
  while (rest.length) {
    const merged = await mergeWorker(root, tree, baseline, rest.map(added));
    if (!merged.conflicts.length) return { applied: merged.applied, aside };
    const refused = new Set(merged.conflicts.map((conflict) => conflict.path));
    const left = rest.filter((path) => !refused.has(path));
    // A conflict on no file of ours would never end the loop.
    if (left.length === rest.length)
      return { applied: [], aside: [...aside, ...rest] };
    aside.push(...refused);
    rest = left;
  }
  return { applied: [], aside };
}

/** Whether the worker changed anything since its baseline. */
export async function hasChanges(
  tree: WorkerTree,
  baseline: string,
): Promise<boolean> {
  return (await workerChanges(tree, baseline)).length > 0;
}

/**
 * Remove a worker's worktree, and its branch when `branch` is given.
 *
 * Never throws for a worktree or branch that is already gone.
 */
export async function removeWorktree(
  root: string,
  tree: string,
  branch: string | null,
): Promise<void> {
  await git(root, ["worktree", "remove", "--force", "--", tree], [128]).catch(
    () => null,
  );
  await rm(tree, { recursive: true, force: true }).catch(() => {});
  await git(root, ["worktree", "prune"]).catch(() => null);
  if (!branch) return;
  await git(root, ["branch", "-D", branch], [1]).catch(() => null);
  await git(root, ["update-ref", "-d", baselineRef(branch)], [1]).catch(
    () => null,
  );
}

/** A worktree's setup log is beside it, `<worktree>.setup.log` (BE-63). */
export const SETUP_LOG = ".setup.log";

/** What a run left in `root`'s git (FE-100/O2). */
export interface GitLeftovers {
  /** Worktree folders, as git or the run's folder names them. */
  worktrees: string[];
  /** Branch names, `lanework/<run>/<task>`. */
  branches: string[];
  /** Full ref names under `refs/lanework/baseline/` and `.../saved/`. */
  refs: string[];
  /** When each saved ref's commit was made, epoch ms, by ref name (BE-60). */
  savedAt?: Record<string, number>;
}

/** The refs under each `prefix` (whole path segments), by full name. */
async function refsUnder(
  root: string,
  prefixes: readonly string[],
): Promise<string[]> {
  if (!prefixes.length) return [];
  const out = await gitText(root, [
    "for-each-ref",
    "--format=%(refname)",
    ...prefixes,
  ]);
  return out.split("\n").filter(Boolean);
}

/**
 * Everything run `runId` left in `root`'s git: the worktrees on its branches
 * or under `worktrees` (the run's own folder of worktrees), its branches,
 * and its baseline, saved and rogue refs.
 */
export async function runLeftovers(
  root: string,
  runId: string,
  worktrees: string,
): Promise<GitLeftovers> {
  const heads = `refs/heads/lanework/${runId}`;
  const bases = [worktrees, await realpath(worktrees).catch(() => null)].filter(
    (base): base is string => base !== null,
  );
  const inside = (path: string) =>
    bases.some((base) => {
      const rel = within(base, path);
      return rel !== null && rel !== ".";
    });
  // Only folders inside the run's own folder: removing one is `rm -rf`, so a
  // checkout that merely has a run's branch out (the main one, say) is never
  // a leftover. Its branch stays, as git refuses to delete it.
  const found = new Set<string>();
  for (const line of (
    await gitText(root, ["worktree", "list", "--porcelain"])
  ).split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const path = line.slice("worktree ".length);
    if (inside(path)) found.add(path);
  }
  // Folders git no longer knows of, left in the run's own folder.
  for (const name of await readdir(worktrees).catch(() => [] as string[])) {
    // A setup command's log (BE-63), not a checkout.
    if (name.endsWith(SETUP_LOG)) continue;
    const at = join(worktrees, name);
    const real = await realpath(at).catch(() => at);
    if (!found.has(at) && !found.has(real)) found.add(at);
  }
  const branches = (await refsUnder(root, [heads])).map((ref) =>
    ref.slice("refs/heads/".length),
  );
  const refs = await refsUnder(root, [
    `refs/lanework/baseline/${runId}`,
    `refs/lanework/saved/${runId}`,
    `refs/lanework/rogue/${runId}`,
  ]);
  const savedAt: Record<string, number> = {};
  for (const line of (
    await gitText(root, [
      "for-each-ref",
      "--format=%(refname) %(committerdate:unix)",
      `refs/lanework/saved/${runId}`,
    ])
  ).split("\n")) {
    const [ref, seconds] = line.split(" ");
    if (ref && Number(seconds)) savedAt[ref] = Number(seconds) * 1000;
  }
  return { worktrees: [...found].sort(), branches, refs, savedAt };
}

/**
 * Remove what {@link runLeftovers} found: each worktree (forced), each
 * branch, each ref.
 *
 * @returns What is still there afterwards, by name; empty when all of it
 *   went.
 */
export async function removeLeftovers(
  root: string,
  left: GitLeftovers,
): Promise<string[]> {
  for (const tree of left.worktrees) await removeWorktree(root, tree, null);
  for (const branch of left.branches)
    await git(root, ["branch", "-D", "--", branch], [1]).catch(() => null);
  for (const ref of left.refs)
    await git(root, ["update-ref", "-d", ref], [1]).catch(() => null);
  const failed: string[] = [];
  for (const tree of left.worktrees)
    if (await lstat(tree).catch(() => null)) failed.push(tree);
  const still = new Set(
    await refsUnder(root, [
      ...left.branches.map((branch) => `refs/heads/${branch}`),
      ...left.refs,
    ]).catch(() => [] as string[]),
  );
  for (const branch of left.branches)
    if (still.has(`refs/heads/${branch}`)) failed.push(branch);
  for (const ref of left.refs) if (still.has(ref)) failed.push(ref);
  return failed;
}
