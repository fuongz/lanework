// Finding Antigravity (`agy`) and installing it (BE-25/D9).
//
// The install order, and who may start each step:
//
// 1. `agy` on PATH: found, never installed by Lanework.
// 2. Google's script, `curl -fsSL <AGY_INSTALL_SCRIPT_URL> | bash`: only from
//    {@link installViaScript}, which only the Install button reaches.
//
// NOTE: A binary is "usable" only when `--version` reads 1.5.1 or newer but
// below 2.0 and `acp --help` exits 0. One that is not falls through to the
// next tier, and is reported (not hidden) when no tier serves.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import {
  type AgyInstallStatus,
  type AgyServe,
  type AgyState,
  agyHasQuota,
  agyServeMessage,
  agyServeOf,
  antigravityChannels,
} from "../../../shared/antigravity-setup";
import { afterMarker, runInLoginShell } from "../harness/shell";
import { broadcast } from "../ipc";
import { shellEnv } from "../terminal/shell-env";
import { isTestRun } from "../test-seams";
import { AGY_INSTALL_SCRIPT_URL, type AgyBinary, agyBinaries } from "./paths";

const execFileAsync = promisify(execFile);

/** One binary, probed. */
export interface AgyProbe {
  binary: AgyBinary;
  version: string | null;
  serve: AgyServe;
}

const VERSION = /\d+\.\d+\.\d+/;

/** agy's environment for a probe: no self-update, nothing of the user's agy. */
function probeEnv(): NodeJS.ProcessEnv {
  return { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
}

/**
 * Ask one binary for its version and whether it serves `acp`.
 *
 * Never throws: a binary that does not answer reads as `unreadable`.
 */
export async function probeBinary(binary: AgyBinary): Promise<AgyProbe> {
  let version: string | null = null;
  try {
    const { stdout } = await execFileAsync(binary.path, ["--version"], {
      timeout: 15_000,
      env: probeEnv(),
    });
    version = VERSION.exec(stdout)?.[0] ?? null;
  } catch {
    return { binary, version: null, serve: "unreadable" };
  }
  const serve = agyServeOf(version);
  if (serve !== "ok") return { binary, version, serve };
  try {
    await execFileAsync(binary.path, ["acp", "--help"], {
      timeout: 15_000,
      env: probeEnv(),
    });
  } catch {
    return { binary, version, serve: "no-acp" };
  }
  return { binary, version, serve: "ok" };
}

let loginPath: Promise<string | null> | null = null;

/**
 * The login shell's PATH: a GUI-launched app has a short one, and `agy`
 * lives on the profile's.
 */
function shellPath(): Promise<string | null> {
  const marker = "__lanework_agy_path__";
  loginPath ??= runInLoginShell(
    `printf '\\n%s\\n' '${marker}'; printf '%s' "$PATH"`,
    {
      timeoutMs: 15_000,
    },
  ).then(({ stdout }) => afterMarker(stdout, marker)?.trim() || null);
  return loginPath;
}

/** Forget the login PATH read, after an install that may have changed it. */
export function forgetShellPath(): void {
  loginPath = null;
}

/** Every `agy` file there is, in the install order. */
async function candidates(): Promise<AgyBinary[]> {
  const path = process.platform === "win32" ? null : await shellPath();
  const env = path ? { ...process.env, PATH: path } : process.env;
  return agyBinaries({ env });
}

export interface AgyDetection {
  /** The first binary that serves; else null. */
  usable: AgyProbe | null;
  /** Every binary found and what it said, in the install order. */
  probes: AgyProbe[];
}

/** Probe every tier's binary; the first that serves is the one to use. */
export async function detectAgy(): Promise<AgyDetection> {
  const probes: AgyProbe[] = [];
  for (const binary of await candidates())
    probes.push(await probeBinary(binary));
  return { usable: probes.find((p) => p.serve === "ok") ?? null, probes };
}

// ── State ──────────────────────────────────────────────────────────────────

let install: AgyInstallStatus = { state: "idle" };
let controller: AbortController | null = null;
let detection: AgyDetection | null = null;

const listeners = new Set<(state: AgyState) => void>();

/** Hear every change of the install state (the harness list re-probes on one). */
export function onAgyChanged(listener: (state: AgyState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function build(): AgyState {
  const shown = detection?.usable ?? detection?.probes[0] ?? null;
  const serve: AgyState["serve"] = shown ? shown.serve : "not-installed";
  return {
    path: detection?.usable?.binary.path ?? null,
    tier: detection?.usable?.binary.source ?? null,
    version: shown?.version ?? null,
    serve,
    quota: !!detection?.usable && agyHasQuota(detection.usable.version),
    message: shown ? agyServeMessage(shown.serve, shown.version) : null,
    install: { ...install },
  };
}

function publish(): AgyState {
  const state = build();
  broadcast(antigravityChannels.changed, state);
  for (const listener of listeners) {
    try {
      listener(state);
    } catch (error) {
      console.error("Unable to tell of an Antigravity change", error);
    }
  }
  return state;
}

/** The state as last detected; detects first when nothing has yet. */
export async function agyState(refresh = false): Promise<AgyState> {
  if (!detection || refresh) detection = await detectAgy();
  return build();
}

/**
 * The binary to run a conversation or a sign-in with, or null.
 *
 * The one detection every caller shares; one gone since (uninstalled) is
 * detected again.
 */
export async function usableAgy(): Promise<AgyProbe | null> {
  if (!detection?.usable || !existsSync(detection.usable.binary.path))
    detection = await detectAgy();
  return detection.usable;
}

/**
 * The agy to report: the one {@link usableAgy} picks, else the first found
 * (too old, too new or without `acp`), so Settings can say why; null with none.
 */
export async function reportedAgy(): Promise<AgyProbe | null> {
  return (await usableAgy()) ?? detection?.probes[0] ?? null;
}

/** The agy a chat, a model probe or a sign-in runs, and its environment. */
export interface AgyCli {
  file: string;
  env: Record<string, string>;
}

/**
 * The one way Lanework finds the agy to run (BE-25/D9): {@link usableAgy}'s
 * binary, the first tier whose version Lanework serves, with the login
 * shell's PATH so the tools agy runs find what a terminal would.
 *
 * NOTE: `LANEWORK_AGY_BIN` pins the binary in a test run (`isTestRun`), so a
 * spec never reaches the user's agy or its tiers.
 *
 * @throws When no agy Lanework serves is found.
 */
export async function agyCli(): Promise<AgyCli> {
  const pinned = isTestRun() ? process.env.LANEWORK_AGY_BIN : undefined;
  const env = shellEnv(process.env);
  if (pinned) return { file: pinned, env };
  const agy = await usableAgy();
  if (!agy)
    throw new Error(
      "Antigravity (agy) is not installed on this Mac. Install it in Settings → Agents.",
    );
  const path = process.platform === "win32" ? null : await shellPath();
  return { file: agy.binary.path, env: path ? { ...env, PATH: path } : env };
}

function busy(): boolean {
  return install.state === "script-running";
}

/** The script's URL; a test run may point it at a stand-in. */
function scriptUrl(): string {
  const test = process.env.LANEWORK_AGY_INSTALL_SCRIPT_URL;
  return isTestRun() && test ? test : AGY_INSTALL_SCRIPT_URL;
}

function failure(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Run Google's install script (tier 2).
 *
 * The script is the one the user asked for by clicking Install: the URL is
 * a constant, and the command is built here from nothing the renderer sent.
 * It runs in the login shell so `curl` and `bash` resolve as the user's do.
 *
 * @throws When another install is running, or on Windows (no script there).
 */
export async function installViaScript(): Promise<AgyState> {
  if (busy()) return build();
  if (process.platform === "win32")
    throw new Error(
      "Google's install script is for macOS and Linux. Install agy yourself and put it on your PATH.",
    );
  controller = new AbortController();
  const { signal } = controller;
  install = { state: "script-running" };
  publish();
  try {
    const result = await runInLoginShell(
      `set -o pipefail; curl -fsSL '${scriptUrl()}' | bash`,
      { timeoutMs: 10 * 60_000, signal },
    );
    if (signal.aborted) {
      install = { state: "idle" };
    } else if (result.code !== 0) {
      const tail = (result.stderr || result.stdout)
        .trim()
        .split(/\r?\n/)
        .slice(-3)
        .join("\n")
        .slice(-400);
      install = {
        state: "failed",
        message: `Google's install script failed${result.code === null ? " (it did not finish in time)" : ` with status ${result.code}`}.${tail ? `\n${tail}` : ""}`,
      };
    } else {
      forgetShellPath();
      detection = await detectAgy();
      install = detection.usable
        ? { state: "done", version: detection.usable.version }
        : {
            state: "failed",
            message:
              "The script finished, but the agy it installed is not one Lanework serves.",
          };
    }
  } catch (error) {
    install = {
      state: "failed",
      message: failure(error, "The install failed."),
    };
  } finally {
    controller = null;
  }
  return publish();
}

/** Cancel the install script in flight. */
export function cancelInstall(): AgyState {
  controller?.abort();
  return build();
}
