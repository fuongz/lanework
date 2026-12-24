// Which agent CLIs this machine has (FE-19): what the terminal's + menu offers
// beside a plain shell. Runs in the pty host, next to the shells it predicts.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { TERMINAL_AGENTS, type TerminalAgent } from "../../../shared/terminal";
import { runInLoginShell } from "../harness/shell";
import {
  defaultShell,
  exportWords,
  killGroupOnExit,
  killShellTree,
  type ShellChoice,
  shellEnv,
} from "./shell-env";

/** How a probe asks the user's shell. */
interface AgentProbeOptions {
  /** Pin the shell (tests); otherwise {@link defaultShell}. */
  shell?: ShellChoice;
  /** The environment the shell starts from; `process.env` by default. */
  env?: NodeJS.ProcessEnv;
  /** How long a shell that never answers is waited for. */
  timeoutMs?: number;
  /** How long an answer is reused before the shell is asked again. */
  ttlMs?: number;
}

/** Printed by the probe for each CLI it finds; nothing else counts. */
const found = (agent: TerminalAgent) => `__lanework_found_${agent}__`;
/** Printed last: without it the shell never got through the check. */
const CHECKED = "__lanework_found_end__";

/**
 * Make a probe that asks the user's own shell which agent CLIs it can run.
 *
 * NOTE: The SHELL is asked, not this process's PATH. An app opened from the
 * Dock has launchd's four-directory PATH, while the tab runs a login shell
 * with the user's whole profile, and Claude's own installer puts `claude`
 * there as an ALIAS in `.zshrc`, which no PATH lookup finds. So the tab's
 * shell, login AND interactive, runs `command -v`: whatever it finds, a tab
 * can run.
 *
 * A marker per CLI is used rather than the exit status or "any output": the
 * profile runs first, and a profile is free to print, or to fail on, lines of
 * its own. Its stdin is `/dev/null`, so a prompt in it reads nothing and
 * moves on instead of holding the probe until it times out.
 *
 * The answer is cached, and asked again only after `ttlMs`: an interactive
 * profile can take a second to load, and the menu is opened far more often
 * than a CLI is installed. A probe already running is shared, not started
 * twice.
 *
 * NOTE: A check that did not finish (killed at `timeoutMs`, or a profile that
 * ended the shell) rejects, and is not cached: an empty list would read as
 * "no agent CLI installed". What it did print is dropped too, since a partial
 * list says the same of the rest. A shell that cannot start answers `[]`.
 */
export function createAgentProbe(options: AgentProbeOptions = {}) {
  const ttlMs = options.ttlMs ?? 30_000;
  let cached: { at: number; agents: TerminalAgent[] } | null = null;
  let running: Promise<TerminalAgent[]> | null = null;

  function probe(): Promise<TerminalAgent[]> {
    // Out of scope for now (FE-19): a Windows shell has no `command -v`.
    if (process.platform === "win32") return Promise.resolve([]);
    const env = options.env ?? process.env;
    const shell = options.shell ?? defaultShell(env);
    const checks = TERMINAL_AGENTS.map(
      (agent) =>
        `command -v ${agent} >/dev/null 2>&1 && printf '%s\\n' '${found(agent)}'`,
    );
    const script = [...checks, `printf '%s\\n' '${CHECKED}'`].join("; ");
    return runInLoginShell(script, {
      shell,
      env,
      timeoutMs: options.timeoutMs ?? 8_000,
    }).then(({ stdout, started }) => {
      if (started && !stdout.includes(CHECKED))
        throw new Error("The shell did not finish the agent check.");
      return TERMINAL_AGENTS.filter((agent) => stdout.includes(found(agent)));
    });
  }

  return function agents(): Promise<TerminalAgent[]> {
    if (cached && Date.now() - cached.at < ttlMs)
      return Promise.resolve(cached.agents);
    running ??= probe()
      .then((agents) => {
        cached = { at: Date.now(), agents };
        return agents;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
}

/** What `claude auth status --json` says, cut to public labels. */
interface ClaudeAuth {
  /** The subscription, lowercased, from a fixed list. */
  plan: string | null;
  /** How the CLI signs in, from a fixed list. */
  authMode: string | null;
  loggedIn: boolean;
  /**
   * A hash of the account's ids, to notice a switch between two accounts on
   * the same plan.
   */
  identity: string | null;
  /**
   * The signed-in email, for Settings › Harness only (`harness/accounts.ts`).
   *
   * NOTE: Never put in `ClaudeUsage`, which the footer reads: the usage path
   * copies `plan` and `authMode` by name.
   */
  email: string | null;
  /** The signed-in organization; the same rule as `email`. */
  org: string | null;
}
/**
 * The public account labels of the CLI's JSON.
 *
 * Only these escape it; credential fields are never read.
 */
export function claudeAuthOf(value: unknown): ClaudeAuth {
  const empty = {
    plan: null,
    authMode: null,
    loggedIn: false,
    identity: null,
    email: null,
    org: null,
  };
  if (!value || typeof value !== "object") return empty;
  const v = value as Record<string, unknown>;
  const plans = ["pro", "max", "team", "enterprise", "free"];
  const modes = [
    "claude.ai",
    "api_key",
    "api",
    "api_key_helper",
    "third_party",
    "none",
    "bedrock",
    "vertex",
    "foundry",
    "oauth_token",
  ];
  const plan =
    typeof v.subscriptionType === "string" &&
    plans.includes(v.subscriptionType.toLowerCase())
      ? v.subscriptionType.toLowerCase()
      : null;
  const authMode =
    typeof v.authMethod === "string" && modes.includes(v.authMethod)
      ? v.authMethod
      : null;
  // An in-memory fingerprint detects same-plan account switches; it is never
  // sent over IPC or stored. Credential fields are never inspected.
  const identifiers = [v.accountUuid, v.orgUuid, v.email].filter(
    (value) => typeof value === "string",
  );
  const identity = identifiers.length
    ? createHash("sha256").update(JSON.stringify(identifiers)).digest("hex")
    : null;
  const text = (field: unknown) =>
    typeof field === "string" && field.trim()
      ? field.trim().slice(0, 200)
      : null;
  return {
    plan,
    authMode,
    loggedIn: v.loggedIn === true,
    identity,
    email: text(v.email),
    org: text(v.orgName),
  };
}

/**
 * Make a probe that runs `claude auth status --json` in the user's shell.
 *
 * Cached for `ttlMs` (a minute by default); a probe already running is
 * shared. The output is cut at 64 KB, and a shell that never answers is
 * killed with its whole process group.
 *
 * The probe takes extra environment, laid over the shell's: an account
 * profile's `CLAUDE_CONFIG_DIR` (FE-195). Each environment has its own cache,
 * so two profiles never read each other's answer.
 */
export function createClaudeAuthProbe(options: AgentProbeOptions = {}) {
  const slots = new Map<
    string,
    {
      cached: { at: number; auth: ClaudeAuth } | null;
      running: Promise<ClaudeAuth> | null;
    }
  >();
  return (extra: Record<string, string> = {}): Promise<ClaudeAuth> => {
    const key = JSON.stringify(
      Object.entries(extra).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    let slot = slots.get(key);
    if (!slot) {
      slot = { cached: null, running: null };
      slots.set(key, slot);
    }
    const own = slot;
    if (own.cached && Date.now() - own.cached.at < (options.ttlMs ?? 60_000))
      return Promise.resolve(own.cached.auth);
    own.running ??= new Promise<ClaudeAuth>((resolve) => {
      const env = { ...(options.env ?? process.env), ...extra };
      const shell = options.shell ?? defaultShell(env);
      let out = "";
      let settled = false;
      const marker = "__lanework_claude_auth__";
      const child = spawn(
        shell.file,
        [
          ...shell.args,
          "-i",
          "-c",
          // The profile's variables again after the user's profile ran,
          // which may export its own (FE-195); nothing for the Default.
          `${exportWords(extra)}printf '%s\\n' '${marker}'; claude auth status --json`,
        ],
        {
          cwd: homedir(),
          env: shellEnv(env),
          stdio: ["ignore", "pipe", "ignore"],
          detached: process.platform !== "win32",
        },
      );
      // BE-23: the CLI too, which an interactive bash puts in its own group.
      const kill = () => {
        if (process.platform !== "win32" && child.pid) {
          killShellTree(child.pid);
          return;
        }
        try {
          child.kill("SIGKILL");
        } catch {
          // Already exited.
        }
      };
      const exited = killGroupOnExit(child.pid);
      const settle = () => {
        if (settled) return;
        settled = true;
        exited();
        clearTimeout(timer);
        try {
          resolve(
            claudeAuthOf(
              JSON.parse(
                out.slice(out.lastIndexOf(marker) + marker.length).trim(),
              ),
            ),
          );
        } catch {
          resolve(claudeAuthOf(null));
        }
        out = "";
      };
      const timer = setTimeout(() => {
        kill();
        settle();
      }, options.timeoutMs ?? 5000);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        out += chunk;
        if (out.length > 64 * 1024) {
          out = "";
          kill();
          settle();
        }
      });
      child.once("error", settle);
      child.once("close", settle);
    })
      .then((auth) => {
        own.cached = { at: Date.now(), auth };
        return auth;
      })
      .finally(() => {
        own.running = null;
      });
    return own.running;
  };
}

/**
 * The one `claude auth status` probe of this process: the usage footer and
 * Settings › Harness share its cache rather than each starting a shell.
 */
export const claudeAuth = createClaudeAuthProbe();
