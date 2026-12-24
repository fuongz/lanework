// A worker checkout's preparation (BE-63): the project's saved setup, the
// command suggested for it, and the step that copies files and runs the
// command before a worker starts.
//
// - Nothing runs that the user did not save: the suggestion is only shown.
// - Only git-ignored files are copied. Tracked and unignored ones are seeded
//   by `createWorktree` already, and an ignored file is never the worker's
//   change.
//
// Nothing here imports Electron: `index.ts` hands in the settings row.

import { spawn } from "node:child_process";
import {
  chmod,
  constants,
  copyFile,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  suggestSetupCommand,
  type WorktreeSetup,
} from "../../../shared/worktree-setup";
import { redact } from "../../hook/redact";
import type { SettingSlot } from "../app-db/settings";
import { withLoginPath } from "../git/login-path";
import {
  defaultShell,
  killGroupOnExit,
  killShellTree,
  shellEnv,
} from "../terminal/shell-env";
import { ignoredMatching, notIgnored, withoutGitOverrides } from "./git";
import { withGitGuard } from "./git-guard";
import { resolvedPath, within } from "./scopes";

// ── The saved setup ──

/** Every project's setup, by project key (its cloud id, else its slug). */
export interface WorktreeSetupStore {
  read(project: string): WorktreeSetup | null;
  /** Save one; one that does nothing is forgotten. */
  save(project: string, setup: WorktreeSetup): void;
  /**
   * The project's key changed (a local board synced to the cloud): its setup
   * goes along. One already saved under the new key wins. Safe to repeat.
   */
  move(from: string, to: string): void;
}

export function worktreeSetupStore(
  slot: SettingSlot<Record<string, WorktreeSetup>>,
): WorktreeSetupStore {
  return {
    read: (project) => slot.get()[project] ?? null,
    save: (project, setup) => {
      const next = { ...slot.get() };
      if (setup.command || setup.copy.length) next[project] = setup;
      else delete next[project];
      slot.set(next);
    },
    move: (from, to) => {
      const { [from]: setup, ...rest } = slot.get();
      if (!setup || from === to) return;
      // NOTE: The old row goes even when the new one wins: kept, the next
      // launch would bring it back after the user cleared the new one.
      slot.set({ ...rest, [to]: rest[to] ?? setup });
    },
  };
}

/** The command that fits the lockfiles at the top of `folder`; runs nothing. */
export async function suggestionFor(folder: string): Promise<string | null> {
  return suggestSetupCommand(await readdir(folder).catch(() => []));
}

// ── Preparing a checkout ──

/** Past either, the entry names a cache or an install, not a few files. */
const COPY_FILES_MAX = 2_000;
const COPY_BYTES_MAX = 256 * 1024 * 1024;

/** How much of the log an error quotes. */
const TAIL_LINES = 20;
const TAIL_BYTES = 64 * 1024;

export interface PrepareInput {
  /** The main checkout's top. */
  root: string;
  /** The worker's new checkout. */
  tree: string;
  setup: WorktreeSetup;
  /** Where the command's output goes: outside the checkout. */
  log: string;
  /** Stops a running command: the task was cancelled or paused. */
  signal?: AbortSignal;
}

export interface PreparedWorktree {
  /** What was done, for the worker's prompt. */
  summary: string;
  /** The files copied from the main checkout, project-relative. */
  copied: string[];
}

/**
 * Copy the saved files into a new checkout, then run the setup command there.
 *
 * @throws When a file is refused, or the command fails, runs too long or is
 *   stopped. The checkout is then not ready for a worker.
 */
export async function prepareWorktree(
  input: PrepareInput,
): Promise<PreparedWorktree> {
  const { setup, signal } = input;
  if (signal?.aborted) throw new Error("Setup was stopped");
  const copied = await copyIgnored(input);
  const done: string[] = [];
  if (setup.copy.length)
    done.push(
      `copied ${copied.length} git-ignored ${copied.length === 1 ? "file" : "files"} (${setup.copy.join(", ")})`,
    );
  if (!setup.command) return { summary: `${done.join(" and ")}.`, copied };
  const took = await runSetup(input, setup.command);
  done.push(
    `ran \`${setup.command}\` (${Math.max(1, Math.round(took / 1000))} s)`,
  );
  return {
    summary: `${done.join(" and ")}. The setup command finished: use what it installed. Do not reinstall dependencies or borrow another checkout's packages.`,
    copied,
  };
}

/** Copy each entry's git-ignored files; which were copied. */
async function copyIgnored({
  root,
  tree,
  setup,
  signal,
}: PrepareInput): Promise<string[]> {
  if (!setup.copy.length) return [];
  const [realRoot, realTree] = await Promise.all([
    realpath(root),
    realpath(tree),
  ]);
  const done = new Set<string>();
  let bytes = 0;
  for (const entry of setup.copy) {
    for (const rel of await ignoredMatching(realRoot, entry)) {
      if (signal?.aborted) throw new Error("Setup was stopped");
      if (done.has(rel)) continue;
      // The file it really is: a link may lead anywhere on this Mac.
      const from = await realpath(join(realRoot, rel)).catch(() => null);
      if (!from) continue; // Gone since it was listed, or a link to nothing.
      const inside = within(realRoot, from);
      if (inside === null || inside.split("/").includes(".git"))
        throw new Error(
          `"${entry}" cannot be copied: ${rel} leads outside the project's files`,
        );
      const info = await stat(from);
      if (!info.isFile()) continue;
      done.add(rel);
      bytes += info.size;
      if (done.size > COPY_FILES_MAX || bytes > COPY_BYTES_MAX)
        throw new Error(
          `"${entry}" matches too much to copy: at most ${COPY_FILES_MAX} files and ${COPY_BYTES_MAX / 1024 / 1024} MB. Name fewer files, and let the setup command install dependencies`,
        );
      const to = join(realTree, rel);
      // A folder of the checkout may be a link as well: never write past it.
      if (within(realTree, await resolvedPath(dirname(to))) === null)
        throw new Error(
          `"${entry}" cannot be copied: ${rel} goes through a link out of the worker's checkout`,
        );
      await mkdir(dirname(to), { recursive: true });
      await rm(to, { force: true });
      await copyFile(from, to, constants.COPYFILE_EXCL);
      // Often a secret: the owner's only, whatever it was.
      await chmod(to, info.mode & 0o700);
    }
  }
  // A rule the checkout lacks (a `.gitignore` that is itself ignored) would
  // put the copy in the worker's changes, or in its baseline commit.
  const exposed = await notIgnored(realTree, done);
  if (exposed.length) {
    for (const rel of exposed) await rm(join(realTree, rel), { force: true });
    throw new Error(
      `${exposed[0]} cannot be copied: git does not ignore it in the worker's checkout, so it could be merged. Ignore it in a .gitignore the project tracks`,
    );
  }
  return [...done];
}

/** How a command run by {@link runInCheckout} ended. */
export interface CommandEnd {
  /** Its exit status; null when a signal ended it. */
  status: number | null;
  /** That signal's name; null when it exited. */
  name: string | null;
  /** Why it was killed; null when it ended by itself. */
  killed: "timeout" | "stopped" | null;
  ms: number;
}

/**
 * Run `command` in a worker's checkout, in the user's login shell, its
 * output going to `log` (made anew, the owner's only). Past `timeoutMs`, or
 * once `signal` aborts, it is killed with everything it started.
 *
 * @param guarded Run it with the worker's git guard (BE-35): git refuses a
 *   commit, a tag and a push. For a command that runs the worker's code.
 * @throws When the shell cannot start.
 */
export async function runInCheckout(
  command: string,
  {
    tree,
    log,
    timeoutMs,
    signal,
    guarded = false,
  }: {
    tree: string;
    log: string;
    timeoutMs: number;
    signal?: AbortSignal;
    guarded?: boolean;
  },
): Promise<CommandEnd> {
  // The user's shell and PATH, without the app's own switches, a host Claude
  // session's variables, or a GIT_DIR that names another repository.
  const base = {
    ...shellEnv(withoutGitOverrides(process.env)),
    GIT_TERMINAL_PROMPT: "0",
  };
  const env = await withLoginPath(guarded ? withGitGuard(base) : base);
  await mkdir(dirname(log), { recursive: true });
  await rm(log, { force: true });
  const out = await open(log, "wx", 0o600);
  const began = Date.now();
  try {
    if (signal?.aborted)
      return { status: null, name: null, killed: "stopped", ms: 0 };
    return await new Promise<CommandEnd>((resolve, reject) => {
      const child = spawn(defaultShell().file, ["-lc", command], {
        cwd: tree,
        env,
        // stdin is empty: a prompt reads nothing instead of waiting forever.
        stdio: ["ignore", out.fd, out.fd],
        detached: true,
      });
      const exited = killGroupOnExit(child.pid);
      let killed: CommandEnd["killed"] = null;
      const kill = (why: "timeout" | "stopped") => {
        killed ??= why;
        if (child.pid) killShellTree(child.pid);
      };
      const abort = () => kill("stopped");
      const timer = setTimeout(() => kill("timeout"), timeoutMs);
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        exited();
      };
      signal?.addEventListener("abort", abort, { once: true });
      child.once("error", (error) => {
        settle();
        reject(error);
      });
      child.once("exit", (status, name) => {
        settle();
        resolve({ status, name, killed, ms: Date.now() - began });
      });
    });
  } finally {
    await out.close();
  }
}

/** Run the setup command in the checkout; how long it took, in ms. */
async function runSetup(
  { tree, setup, log, signal }: PrepareInput,
  command: string,
): Promise<number> {
  const minutes = setup.timeoutMinutes;
  const end = await runInCheckout(command, {
    tree,
    log,
    timeoutMs: minutes * 60_000,
    signal,
  }).catch((error: unknown) => {
    throw new Error(
      `Setup command could not start: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  if (!end.killed && end.status === 0) return end.ms;
  const failure =
    end.killed === "stopped"
      ? "Setup was stopped"
      : end.killed
        ? `Setup command timed out after ${minutes} ${minutes === 1 ? "minute" : "minutes"}`
        : `Setup command failed (exit ${end.status ?? end.name})`;
  const tail = await tailOf(log);
  throw new Error(
    [failure, tail, `Full log: ${log}`].filter(Boolean).join("\n"),
  );
}

/** The log's last lines, without anything that looks like a credential. */
export async function tailOf(log: string): Promise<string> {
  const file = await open(log, "r").catch(() => null);
  if (!file) return "";
  try {
    const { size } = await file.stat();
    const length = Math.min(size, TAIL_BYTES);
    const { buffer, bytesRead } = await file.read(
      Buffer.alloc(length),
      0,
      length,
      size - length,
    );
    // Redacted whole, then cut: a key spans lines.
    return redact(
      stripVTControlCharacters(buffer.toString("utf8", 0, bytesRead)),
    )
      .trimEnd()
      .split("\n")
      .slice(-TAIL_LINES)
      .join("\n");
  } catch {
    return "";
  } finally {
    await file.close();
  }
}
