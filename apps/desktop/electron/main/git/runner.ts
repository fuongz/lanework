import { execFile, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { SYNC_CANCELLED_MESSAGE } from "../../../shared/worktree";
import { withLoginPath } from "./login-path";

/**
 * The one way the app runs `git` in a user's folder (FE-77, D1).
 *
 * A repository's own `.git` can name programs: `core.fsmonitor`, a clean
 * filter, `gpg.program` for `log.showSignature`, and hooks such as
 * `post-index-change`, which a plain `git status` fires when it refreshes the
 * index. A folder someone cloned and linked would run that code the moment
 * the app reads it. So every call goes through here, with one of two flag
 * sets:
 *
 * - {@link gitRead}, for everything the app does on its own (status, diff,
 *   log, show, ls-files, rev-parse, remote, cat-file, for-each-ref…). No
 *   hooks, no fsmonitor, no signature check, and `--no-optional-locks`, so a
 *   read never rewrites the index and never takes its lock. {@link READ_ENV}
 *   keeps it off the network.
 * - {@link gitWrite}, for what the user asked for by name: commit, push,
 *   pull, switch, stage, unstage, discard. The user's own hooks run, as they
 *   would in a terminal. Still no fsmonitor and no signature check.
 *
 * Both carry `--literal-pathspecs`: a file named `*` or `:(top)` is that
 * file, not a pattern. Without it, discarding a file named `*` restores every
 * change in the repository (SX-05). A caller that wants a pattern must not
 * exist; if one ever does, it passes `:(glob)` itself.
 *
 * - `execFile`, never `exec`: there is no shell, so a path with a space, a
 *   quote or a `;` is an argument, not syntax.
 * - The user's login-shell PATH ({@link withLoginPath}): what git starts by
 *   name (`git-lfs` from a hook or a filter, a hook's `bun`) is found as in
 *   a terminal, not only on launchd's PATH.
 *
 * NOTE: Windows release blocker (SX-02, D10 deferred). `git` is looked up by
 * name with `cwd` set to the repository. On Windows the current directory is
 * searched before PATH, so a `git.exe` committed to the repo would run in
 * place of the real one. Resolve an absolute binary before shipping Windows.
 */

/** The most output one `git` call may produce before it fails. */
export const MAX_OUTPUT = 32 * 1024 * 1024;

/** How long a call may run when the caller names no timeout. */
const DEFAULT_TIMEOUT = 15_000;

/**
 * Flags every call carries.
 *
 * - `core.quotepath=false` returns a non-ASCII filename as itself. Octal
 *   escapes would match neither the path on disk nor the path in the patch.
 * - `color.ui=never` and `--no-pager`, because only a parser reads this
 *   output.
 * - `--literal-pathspecs`: a path is a path, never a glob (SX-05).
 * - `core.fsmonitor=false`: the repository's fsmonitor command never runs.
 * - `log.showSignature=false`: `log` and `show` never start `gpg.program`.
 */
export const BASE_FLAGS: readonly string[] = [
  "-c",
  "core.quotepath=false",
  "-c",
  "color.ui=never",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "log.showSignature=false",
  "--no-pager",
  "--literal-pathspecs",
];

/**
 * What a read adds to {@link BASE_FLAGS}.
 *
 * - `--no-optional-locks`: `status` does not write the refreshed index back,
 *   so `post-index-change` has nothing to fire on, and a read never fights a
 *   terminal's `git` for `index.lock`.
 * - `core.hooksPath=/dev/null`: no hook runs, even one a read would fire.
 */
export const READ_FLAGS: readonly string[] = [
  ...BASE_FLAGS,
  "--no-optional-locks",
  "-c",
  "core.hooksPath=/dev/null",
];

/**
 * What a user-initiated write carries: {@link BASE_FLAGS} only.
 *
 * The user's hooks (pre-commit, pre-push, merge hooks) run, as in a terminal.
 */
export const WRITE_FLAGS: readonly string[] = BASE_FLAGS;

/**
 * The environment of every call the app makes on its own (BE-58): a file the
 * repository does not have is an error, never a download git starts by
 * itself. A user's own fetch, pull and push do not carry it.
 */
export const READ_ENV: Readonly<Record<string, string>> = {
  GIT_NO_LAZY_FETCH: "1",
};

/**
 * `base` with the config of {@link READ_FLAGS} in git's env, for a program
 * that runs `git` itself (`gh`, `lwk`) and takes no flags of ours.
 *
 * Appended after any `GIT_CONFIG_COUNT` entries `base` already has. Env
 * config outranks every config file, the repository's included.
 */
export function withReadConfig<T extends Record<string, string | undefined>>(
  base: T,
): T & Record<string, string> {
  const given = Number.parseInt(base.GIT_CONFIG_COUNT ?? "", 10);
  const count = Number.isInteger(given) && given >= 0 ? given : 0;
  const forced: [string, string][] = [
    ["core.fsmonitor", "false"],
    ["core.hooksPath", "/dev/null"],
    ["log.showSignature", "false"],
  ];
  const added: Record<string, string> = {
    GIT_CONFIG_COUNT: String(count + forced.length),
    GIT_OPTIONAL_LOCKS: "0",
  };
  forced.forEach(([key, value], index) => {
    added[`GIT_CONFIG_KEY_${count + index}`] = key;
    added[`GIT_CONFIG_VALUE_${count + index}`] = value;
  });
  return { ...base, ...added };
}

/** What a read says when the repository does not hold every file. */
export const PARTIAL_CLONE_MESSAGE =
  "This is a partial clone: some files are not downloaded. Fetch them in a terminal to see this.";

/** Whether git stopped because an object was never downloaded. */
export function missesObjects(stderr: string): boolean {
  return /lazy fetching disabled|from promisor remote/i.test(stderr);
}

/** `git` is not on PATH. */
export class GitMissingError extends Error {}

export interface GitResult {
  stdout: string;
  /** 0, or one of the codes the caller listed in `ok`. */
  code: number;
}

export interface GitOptions {
  /** Base64 preserves binary blobs without a UTF-8 round trip. */
  encoding?: "utf8" | "base64";
  /** Exit codes besides 0 that are an answer, not a failure. */
  ok?: number[];
  /** Milliseconds; 15 s when unset. */
  timeout?: number;
  /**
   * The whole environment; `process.env` when unset. Its PATH gets the login
   * shell's in front either way.
   */
  env?: NodeJS.ProcessEnv;
  /** Bytes of output allowed; {@link MAX_OUTPUT} when unset. */
  maxBuffer?: number;
}

/**
 * Why git failed when it said nothing.
 *
 * NOTE: An empty stderr is almost always git stopped from outside: past its
 * timeout, or killed, on a slow network, a large transfer or a hook that
 * takes long. Node's own message is only "Command failed: git <every flag>",
 * which names the command and none of that.
 */
function silentFailure(
  args: string[],
  error: { killed?: boolean; signal?: NodeJS.Signals | null; code?: unknown },
  options: { timeout?: number },
): string {
  const verb = args[0] ?? "git";
  const seconds = Math.round((options.timeout ?? DEFAULT_TIMEOUT) / 1000);
  const after =
    seconds >= 60 && seconds % 60 === 0
      ? `${seconds / 60} minute${seconds === 60 ? "" : "s"}`
      : `${seconds} seconds`;
  const remote = verb === "push" || verb === "pull" || verb === "fetch";
  if (error.killed || error.signal)
    return remote
      ? `git ${verb} did not finish in ${after} and was stopped. The network may be slow, or a hook may take long: run it once in a terminal to see where it waits.`
      : `git ${verb} did not finish in ${after} and was stopped.`;
  const code =
    typeof error.code === "number" ? ` (exit code ${error.code})` : "";
  return `git ${verb} failed without saying why${code}. Run it in a terminal to see the reason.`;
}

async function exec(
  flags: readonly string[],
  cwd: string,
  args: string[],
  options: GitOptions,
): Promise<GitResult> {
  const ok = options.ok ?? [0];
  const env = await withLoginPath(options.env ?? process.env);
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...flags, ...args],
      {
        cwd,
        timeout: options.timeout ?? DEFAULT_TIMEOUT,
        maxBuffer: options.maxBuffer ?? MAX_OUTPUT,
        windowsHide: true,
        encoding: options.encoding ?? "utf8",
        env,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, code: 0 });
        const code = typeof error.code === "number" ? error.code : null;
        if (error.code === "ENOENT")
          return reject(new GitMissingError("git is not installed."));
        if (code !== null && ok.includes(code))
          return resolve({ stdout, code });
        // git's own words, trimmed to fit a toast. "Author identity unknown"
        // or a pre-commit hook's output is the whole explanation. A generic
        // "commit failed" would send the user to a terminal to find it.
        const message =
          options.encoding === "base64"
            ? Buffer.from(stderr, "base64").toString("utf8")
            : stderr || stdout;
        if (missesObjects(message))
          return reject(new Error(PARTIAL_CLONE_MESSAGE));
        const said = message.trim() || silentFailure(args, error, options);
        reject(new Error(said.split("\n").slice(-6).join("\n").slice(0, 800)));
      },
    );
  });
}

/**
 * Run a call the app makes on its own: no hooks, no optional locks.
 *
 * @throws {GitMissingError} When `git` is not installed.
 * @throws {Error} With git's last lines when it exits with a code not in `ok`.
 */
export function gitRead(
  cwd: string,
  args: string[],
  options: GitOptions = {},
): Promise<GitResult> {
  const env = { ...(options.env ?? process.env), ...READ_ENV };
  return exec(READ_FLAGS, cwd, args, { ...options, env });
}

/** Export a blob directly to a private file, without buffering large images. */
export async function gitReadToFile(
  cwd: string,
  args: string[],
  destination: string,
): Promise<void> {
  const child = spawn("git", [...READ_FLAGS, ...args], {
    cwd,
    env: await withLoginPath({ ...process.env, ...READ_ENV }),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT),
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-8_000);
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) =>
      reject(
        error.code === "ENOENT"
          ? new GitMissingError("git is not installed.")
          : error,
      ),
    );
    child.once("close", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(
            stderr.trim().slice(-800) || "The image could not be exported.",
          ),
        );
    });
  });
  try {
    await Promise.all([
      exited,
      pipeline(
        child.stdout,
        createWriteStream(destination, { flags: "wx", mode: 0o600 }),
      ),
    ]);
  } catch (error) {
    child.kill();
    throw error;
  }
}

/**
 * Run a call the user asked for by name: commit, push, pull, switch, stage,
 * unstage, discard. The repository's hooks run.
 *
 * @throws {GitMissingError} When `git` is not installed.
 * @throws {Error} With git's last lines when it exits with a code not in `ok`.
 */
export function gitWrite(
  cwd: string,
  args: string[],
  options: GitOptions = {},
): Promise<GitResult> {
  return exec(WRITE_FLAGS, cwd, args, options);
}

/** {@link gitRead}'s stdout, for a call where only 0 is success. */
export async function gitReadOut(
  cwd: string,
  args: string[],
  options: Omit<GitOptions, "ok"> = {},
): Promise<string> {
  return (await gitRead(cwd, args, options)).stdout;
}

/** {@link gitWrite}'s stdout, for a call where only 0 is success. */
export async function gitWriteOut(
  cwd: string,
  args: string[],
  options: Omit<GitOptions, "ok"> = {},
): Promise<string> {
  return (await gitWrite(cwd, args, options)).stdout;
}

/** A `--progress` line: "Writing objects:  62% (52/84), 1.20 MiB | 850.00 KiB/s". */
const PROGRESS_LINE = /^(?:remote:\s*)?([A-Za-z][A-Za-z ]*?):\s+(\d{1,3})%/;

/** One step of a running network command, parsed from git's stderr. */
export interface GitProgress {
  phase: string;
  percent: number | null;
  rate: string | null;
}

/**
 * A progress line's step, percent and rate, or null for any other line.
 *
 * git rewrites one line with `\r` while a step counts up, and ends it with
 * `, done.`; both arrive here one segment at a time.
 */
export function parseProgress(line: string): GitProgress | null {
  const match = PROGRESS_LINE.exec(line.trim());
  if (!match) return null;
  const rate = /\|\s*([\d.]+\s*[KMG]?i?B\/s)/.exec(line)?.[1] ?? null;
  return {
    phase: match[1],
    percent: Math.min(100, Number(match[2])),
    rate,
  };
}

/** The stderr kept for an error message: its end, never the whole of it. */
const KEPT_ERROR = 16 * 1024;

/**
 * A user-initiated network write (fetch, pull, push) that reports as it goes.
 *
 * - Streamed, not buffered: `onProgress` hears each step git prints with
 *   `--progress` (the caller passes the flag), so a long push shows how far
 *   it is instead of a spinner.
 * - `signal` stops it: git gets SIGTERM, and the call rejects with
 *   {@link SYNC_CANCELLED_MESSAGE}. git leaves a half-sent push unapplied on
 *   the remote, and a fetch keeps what it already wrote.
 * - The error is git's last words, as {@link gitWrite} gives them, minus the
 *   progress lines that would otherwise fill it.
 *
 * @throws {GitMissingError} When `git` is not installed.
 */
export async function gitWriteStream(
  cwd: string,
  args: string[],
  options: {
    timeout: number;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    onProgress?: (progress: GitProgress) => void;
  },
): Promise<void> {
  const env = await withLoginPath(options.env ?? process.env);
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error(SYNC_CANCELLED_MESSAGE));
      return;
    }
    const child = spawn("git", [...WRITE_FLAGS, ...args], {
      cwd,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let said = "";
    let partial = "";
    let killed = false;
    let cancelled = false;
    const keep = (text: string) => {
      said = (said + text).slice(-KEPT_ERROR);
    };
    const stop = () => {
      killed = true;
      child.kill("SIGTERM");
    };
    const timer = setTimeout(stop, options.timeout);
    const onAbort = () => {
      cancelled = true;
      stop();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => keep(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      const parts = (partial + chunk).split(/\r|\n/);
      partial = parts.pop() ?? "";
      for (const part of parts) {
        const progress = parseProgress(part);
        if (progress) options.onProgress?.(progress);
        else if (part.trim()) keep(`${part}\n`);
      }
    });

    const finish = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish();
      reject(
        error.code === "ENOENT"
          ? new GitMissingError("git is not installed.")
          : error,
      );
    });
    child.on("close", (code, signal) => {
      finish();
      if (partial.trim() && !parseProgress(partial)) keep(partial);
      if (cancelled) return reject(new Error(SYNC_CANCELLED_MESSAGE));
      if (code === 0 && !killed) return resolve();
      // Past the timeout, that is the news, whatever git had said so far.
      const text = killed
        ? silentFailure(args, { killed, signal, code }, options)
        : said.trim() || silentFailure(args, { signal, code }, options);
      reject(new Error(text.split("\n").slice(-6).join("\n").slice(0, 800)));
    });
  });
}
