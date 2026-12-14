// Git guard for run workers (BE-35). A worker leaves its changes uncommitted:
// the lead's merge reads the worktree, so a commit, a tag or a push only
// makes the work harder to take in. The prompt always said so; this makes it
// so, in three layers (the third is `auditWorkerHead` in ./git.ts):
//
// 1. Deny rules, per harness (`workerGitDeny`, `workerGitRule`).
// 2. A git backstop for every harness whose process we start: hooks that
//    refuse a ref update and a push, switched on by `GIT_CONFIG_*` env in the
//    worker's process env alone (`gitGuardEnv`, `installGitGuard`).
// 3. An audit when the worker ends.
//
// NOTE: Lanework main's own git calls (`./git.ts`, `../git/runner.ts`) build
// their env from `process.env`, never from `agentEnv`, so they never carry
// the guard: main still commits a baseline, snapshots and merges in a
// worker's worktree. `gitEnv` in ./git.ts also drops `GIT_CONFIG_*` as a
// second lock. Nothing here imports Electron.

import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bashDenyRule } from "../connectors/flags";

/**
 * The git commands a run worker may not run (D4): the ones that write
 * history or move the checkout. `add`, `status`, `diff`, `log`, `show`,
 * `restore` and the rest stay open.
 */
export const WORKER_GIT_COMMANDS = [
  "commit",
  "push",
  "tag",
  "merge",
  "rebase",
  "cherry-pick",
  "switch",
  "worktree",
] as const;

/** The worker's deny rules, in Claude Code's `Bash(...)` shape. */
export const workerGitDeny: readonly string[] = WORKER_GIT_COMMANDS.map(
  (command) => `Bash(git ${command}:*)`,
);

/** What a refused worker is told. */
export const GUARD_MESSAGE =
  "Lanework: run workers may not commit/push/tag; leave changes uncommitted";

/**
 * Git's global options that come before the command (`git -C . commit`,
 * `git -c k=v push`, `git --no-pager tag x`).
 */
const GLOBAL_OPTIONS =
  /^git(?:\s+(?:-[Cc]\s+\S+|--(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env)(?:=|\s+)\S+|--[a-z][a-z-]*|-[pP]))+\s+/;

/**
 * The deny rule a shell `command` falls under, or null. Reads past git's
 * global options, which `bashDenyRule`'s prefix match alone would miss, and
 * checks each part of a `&&`, `||`, `;` or `|` chain.
 *
 * NOTE: Best effort by design (`FOO=1 git commit`, `sh -c`, an alias): the
 * hooks and the audit are the backstops.
 */
export function workerGitRule(command: string): string | null {
  const parts = command
    .split(/&&|\|\||;|\|/)
    .map((part) =>
      part
        .trim()
        .replace(/^[({]\s*/, "")
        .replace(/\s+/g, " ")
        .replace(GLOBAL_OPTIONS, "git "),
    )
    .filter(Boolean);
  return bashDenyRule(parts.join(" ; "), workerGitDeny);
}

/** OpenCode's deny resources for bash: each command, with or without `-C`/`-c`. */
export const workerGitPatterns: readonly string[] = WORKER_GIT_COMMANDS.flatMap(
  (command) => [
    `git ${command}*`,
    `git -C * ${command}*`,
    `git -c * ${command}*`,
  ],
);

/** The hook that refuses every ref update, when it is about to happen. */
const REFERENCE_TRANSACTION = `#!/bin/sh
# Lanework run-worker guard: git calls this with the transaction's state.
if [ "$1" = "prepared" ]; then
  cat >/dev/null
  echo "${GUARD_MESSAGE}" >&2
  exit 1
fi
exit 0
`;

/** The hook that refuses every push. */
const PRE_PUSH = `#!/bin/sh
# Lanework run-worker guard.
cat >/dev/null
echo "${GUARD_MESSAGE}" >&2
exit 1
`;

let guardDir: string | null = null;

/**
 * Write the guard's hooks into `dir` (outside any repo: under the app's
 * data folder) and switch the guard on for {@link withGitGuard}. Safe to call
 * again; a file already right is left alone.
 */
export async function installGitGuard(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const hooks: [string, string][] = [
    ["reference-transaction", REFERENCE_TRANSACTION],
    ["pre-push", PRE_PUSH],
  ];
  for (const [name, text] of hooks) {
    const path = join(dir, name);
    if ((await readFile(path, "utf8").catch(() => null)) !== text)
      await writeFile(path, text, { mode: 0o755 });
    await chmod(path, 0o755);
  }
  guardDir = dir;
  return dir;
}

/** Switch the guard off (tests). */
export function clearGitGuard(): void {
  guardDir = null;
}

/**
 * `base` with `core.hooksPath=<dir>` added through git's env config.
 *
 * Appends to any `GIT_CONFIG_COUNT` entries `base` already has rather than
 * replacing them. Env config outranks every config file, `core.hooksPath` of
 * the repo (husky) included. A `git -c core.hooksPath=...` on the command
 * line still wins: the audit catches that.
 */
export function gitGuardEnv(
  base: Readonly<Record<string, string | undefined>>,
  dir: string,
): Record<string, string> {
  const given = Number.parseInt(base.GIT_CONFIG_COUNT ?? "", 10);
  const count = Number.isInteger(given) && given >= 0 ? given : 0;
  return {
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "core.hooksPath",
    [`GIT_CONFIG_VALUE_${count}`]: dir,
  };
}

/**
 * `env` as a run worker's process starts with it: guarded once
 * {@link installGitGuard} ran, unchanged before.
 */
export function withGitGuard(
  env: Record<string, string>,
): Record<string, string> {
  return guardDir ? { ...env, ...gitGuardEnv(env, guardDir) } : env;
}
