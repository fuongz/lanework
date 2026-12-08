// Harness updates: which version of Claude Code and Codex this machine runs,
// whether a newer one is out, and updating it from the app.
//
// NOTE: The renderer names an agent, never a command. `rules.ts` chooses every
// command run here from where the binary really lives, so no window can make
// this process run a command line of its own.
import { homedir } from "node:os";
import { app } from "electron";
import {
  CLI_MINIMUMS,
  HARNESS_AGENTS,
  type HarnessAgent,
  type HarnessInfo,
  harnessChannels,
  type InstallMethod,
  isNewerVersion,
} from "../../../shared/harness";
import { agyAccountLabel } from "../antigravity/login";
import { getSetting, setSetting } from "../app-db/settings";
import { broadcast, handle } from "../ipc";
import { opencodeUsageNow } from "../terminal/usage";
import { agentHomeDir } from "../test-seams";
import { harnessAccounts } from "./accounts";
import { registerAntigravity } from "./antigravity-ipc";
import {
  isHarnessEnabled,
  isHarnessTurnedOff,
  noteInstalled,
  onHarnessesChanged,
  registerHarnessEnabled,
} from "./enabled";
import { latestVersion } from "./latest";
import { noteVersion, outOfRange } from "./minimums";
import { probeAgent } from "./probe";
import {
  cleanVersion,
  commandOf,
  failureMessage,
  installMethodOf,
  shQuote,
  updateCommandOf,
} from "./rules";
import { runInLoginShell } from "./shell";
import { runInTerminal } from "./terminal";

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** `brew upgrade` refreshes its taps first, which alone can take minutes. */
const UPDATE_TIMEOUT_MS = 10 * 60 * 1000;
const UPDATE_MARKER = "__lanework_harness_update__";

/**
 * Whether this is a test run, where the test switches below apply.
 *
 * Only a spec sets `LANEWORK_TEST_USER_DATA`, as for the terminal host. The
 * switches:
 *
 * - `LANEWORK_<AGENT>_BIN`: the CLI, a stand-in that answers `--version` and
 *   `update`. Without one the agent reads as not installed.
 * - `LANEWORK_HARNESS_METHOD_<AGENT>`: how it was "installed" (default
 *   `native`).
 * - `LANEWORK_HARNESS_LATEST_<AGENT>`: the latest version.
 *
 * Nothing goes to the network or to brew in a test run, and Terminal is never
 * opened.
 */
const testing = () =>
  !app.isPackaged && Boolean(process.env.LANEWORK_TEST_USER_DATA);
const testEnv = (agent: HarnessAgent, name: "BIN" | "METHOD" | "LATEST") =>
  process.env[
    name === "BIN"
      ? `LANEWORK_${agent.toUpperCase()}_BIN`
      : `LANEWORK_HARNESS_${name}_${agent.toUpperCase()}`
  ] || undefined;
const METHODS: readonly InstallMethod[] = [
  "native",
  "brew-cask",
  "brew-formula",
  "npm",
  "unknown",
];

type Entry = Omit<HarnessInfo, "minimum" | "belowMinimum">;

const entries = new Map<HarnessAgent, Entry>(
  HARNESS_AGENTS.map((agent) => [
    agent,
    {
      agent,
      path: null,
      version: null,
      latest: null,
      installMethod: "unknown",
      updateCommand: null,
      dismissed: null,
      update: { state: "idle" },
      checkedAt: null,
    },
  ]),
);

/**
 * Every harness as last checked.
 *
 * NOTE: A disabled harness (FE-202) answers no latest version and no
 * minimum warning, so the island offers it nothing; its path and version
 * stay, for Settings.
 */
function list(): HarnessInfo[] {
  return HARNESS_AGENTS.map((agent) => {
    const entry = entries.get(agent) as Entry;
    const enabled = isHarnessEnabled(agent);
    return {
      ...entry,
      latest: enabled ? entry.latest : null,
      update: { ...entry.update },
      minimum: CLI_MINIMUMS[agent].version,
      belowMinimum: enabled && outOfRange(agent, entry.version),
    };
  });
}

function changed(): HarnessInfo[] {
  const current = list();
  broadcast(harnessChannels.changed, current);
  return current;
}

// ── Dismissed versions ────────────────────────────────────────────────────

/**
 * Each agent's dismissed version, as kept in the `harness` row of the app
 * database's settings (BE-10: once `harness.json`, the same object).
 *
 * One exact version per agent (FE-61/D9): closing the island on 2.1.302 hides
 * 2.1.302 only, and 2.1.303 brings it back.
 */
interface Dismissed {
  v: 1;
  dismissed: Partial<Record<HarnessAgent, string>>;
}

function checkDismissed(raw: unknown): Dismissed {
  const saved = (raw as { dismissed?: Record<string, unknown> } | null)
    ?.dismissed;
  const dismissed: Dismissed["dismissed"] = {};
  for (const agent of HARNESS_AGENTS) {
    const version = cleanVersion(saved?.[agent]);
    if (version) dismissed[agent] = version;
  }
  return { v: 1, dismissed };
}

function loadDismissed(): void {
  const { dismissed } = getSetting("harness", checkDismissed, {
    v: 1,
    dismissed: {},
  });
  for (const [agent, entry] of entries)
    entry.dismissed = dismissed[agent] ?? null;
}

/** @throws When the setting cannot be saved; this run keeps the dismissal. */
function saveDismissed(): void {
  const dismissed: Dismissed["dismissed"] = {};
  for (const [agent, entry] of entries)
    if (entry.dismissed) dismissed[agent] = entry.dismissed;
  setSetting("harness", { v: 1, dismissed } satisfies Dismissed);
}

// ── Checking ──────────────────────────────────────────────────────────────

/** The shell word that runs this CLI, or null when a test says it has none. */
function commandFor(agent: HarnessAgent): string | null {
  if (!testing()) return commandOf(agent);
  const bin = testEnv(agent, "BIN");
  return bin ? shQuote(bin) : null;
}

async function probeOne(agent: HarnessAgent): Promise<void> {
  const entry = entries.get(agent) as Entry;
  const command = commandFor(agent);
  const found = command
    ? await probeAgent(agent, testing() ? { command } : {})
    : { path: null, version: null, answered: true };
  // A shell that timed out has not said the CLI is gone. What the last probe
  // found stands until one answers.
  if (!found.answered && entry.path !== null) return;
  if (found.answered) noteInstalled(agent, found.path !== null);
  entry.path = found.path;
  // FE-168/V3: a dev build may pretend an older CLI, to show the warning.
  const pretend = app.isPackaged
    ? undefined
    : process.env[`LANEWORK_HARNESS_VERSION_${agent.toUpperCase()}`];
  entry.version = (pretend && cleanVersion(pretend)) || found.version;
  noteVersion(agent, entry.version);
  if (testing()) {
    const method = testEnv(agent, "METHOD") as InstallMethod;
    entry.installMethod =
      found.path === null
        ? "unknown"
        : METHODS.includes(method)
          ? method
          : "native";
    entry.updateCommand =
      entry.installMethod === "unknown" || !command
        ? null
        : `${command} update`;
    return;
  }
  entry.installMethod = installMethodOf(agent, found.path, homedir());
  entry.updateCommand = updateCommandOf(agent, entry.installMethod, found.path);
}

/** The newest version the source names for what is installed; null if unknown. */
async function lookupLatest(agent: HarnessAgent): Promise<string | null> {
  const entry = entries.get(agent) as Entry;
  if (entry.version === null) return null;
  return testing()
    ? cleanVersion(testEnv(agent, "LATEST"))
    : latestVersion(agent, entry.installMethod, entry.path, entry.version);
}

async function checkOne(agent: HarnessAgent): Promise<void> {
  const entry = entries.get(agent) as Entry;
  await probeOne(agent);
  // A finished update's note lasts until the next check.
  if (entry.update.state === "done") entry.update = { state: "idle" };
  entry.latest = await lookupLatest(agent);
  entry.checkedAt = new Date().toISOString();
}

let checking: Promise<HarnessInfo[]> | null = null;

/**
 * Probe every CLI and look up its latest version.
 *
 * A check already running is shared. A harness the user turned off
 * (FE-202) is skipped, not failed: it keeps what was last found. One off
 * only by default, not installed, is still probed, so installing it later
 * turns it on.
 */
function check(): Promise<HarnessInfo[]> {
  checking ??= Promise.all(
    HARNESS_AGENTS.filter((agent) => !isHarnessTurnedOff(agent)).map(checkOne),
  )
    .then(changed)
    .finally(() => {
      checking = null;
    });
  return checking;
}

// ── Updating ──────────────────────────────────────────────────────────────

/**
 * Run the update command hidden in the user's login shell.
 *
 * NOTE: One at a time per agent. A second click while it runs is a no-op, not
 * a second `brew upgrade` racing the first over the same Caskroom.
 *
 * @throws When the app cannot tell how to update this CLI.
 */
function update(agent: HarnessAgent): HarnessInfo[] {
  const entry = entries.get(agent) as Entry;
  if (entry.update.state === "updating") return list();
  const command = entry.updateCommand;
  if (!command) throw new Error("The app cannot tell how to update this CLI.");
  entry.update = { state: "updating" };
  const previous = entry.version;
  void (async () => {
    // A marker on stderr too: what the profile printed there before it is
    // not the update's failure.
    const result = await runInLoginShell(
      `printf '\\n%s\\n' '${UPDATE_MARKER}' >&2; ${command}`,
      { timeoutMs: UPDATE_TIMEOUT_MS },
    );
    if (result.code === 0) {
      await probeOne(agent).catch(() => {});
      // The CLI said "already latest" but the source still names a newer
      // version (a stale manifest, a registry behind its CDN): trust the CLI
      // until the next scheduled check, so the head, the card and the island
      // agree.
      if (previous !== null && entry.version === previous) {
        const again = await lookupLatest(agent).catch(() => null);
        entry.latest =
          again !== null &&
          entry.version &&
          isNewerVersion(again, entry.version)
            ? entry.version
            : again;
      }
      entry.update = {
        state: "done",
        version: entry.version ?? "",
        previous,
        at: Date.now(),
      };
    } else {
      const at = result.stderr.lastIndexOf(UPDATE_MARKER);
      const stderr =
        at < 0 ? "" : result.stderr.slice(at + UPDATE_MARKER.length);
      entry.update = {
        state: "failed",
        message: failureMessage(stderr, result.stdout, result.code),
      };
    }
    changed();
  })();
  return changed();
}

/**
 * Run the update command in Terminal, where its output can be read.
 *
 * A `.command` file that Terminal opens. Not the app's own terminal tabs:
 * those belong to a project, and the app never types a command into one.
 * Not AppleScript either, which would ask for Automation permission.
 *
 * NOTE: The file holds only the command `rules.ts` chose, and only this user
 * can read or run it.
 *
 * @throws When the app cannot tell how to update this CLI, or Terminal does
 *   not open.
 */
async function openInTerminal(agent: HarnessAgent): Promise<void> {
  const command = (entries.get(agent) as Entry).updateCommand;
  if (!command) throw new Error("The app cannot tell how to update this CLI.");
  await runInTerminal(`update-${agent}`, command, "update");
}

/**
 * Run `claude auth login` in Terminal (FE-139).
 *
 * In Terminal, not a hidden shell: the CLI opens the browser, and when its
 * callback cannot land it asks for the code to be pasted, which needs a TTY
 * the person can type in. The credential stays the CLI's; the app never
 * reads or writes it.
 *
 * It signs in the default instance (FE-197): another instance signs in
 * through `instances:start-login`.
 */
async function signInInTerminal(): Promise<void> {
  await runInTerminal("sign-in-claude", "claude auth login", "sign-in");
}

// ── IPC ───────────────────────────────────────────────────────────────────

function agentArg(value: unknown): HarnessAgent {
  if (!(HARNESS_AGENTS as readonly unknown[]).includes(value))
    throw new Error("Unknown agent");
  return value as HarnessAgent;
}

export function registerHarness(devUrl?: string): void {
  loadDismissed();
  registerHarnessEnabled(devUrl);
  registerAntigravity(devUrl, () => void check().catch(() => {}));
  // A switch changed what the island may offer: tell it, and check again,
  // for a harness just turned on that a turned-off one never was. A probe's
  // own change lands inside the running check, which is shared.
  onHarnessesChanged(() => {
    changed();
    void check().catch(() => {});
  });
  handle(harnessChannels.accounts, devUrl, (args) => {
    if (args.length) throw new Error("accounts takes no arguments");
    // FE-197: each harness's default instance; another instance's account
    // is `instances:probe`'s.
    return harnessAccounts(
      agentHomeDir(),
      async () => Boolean((await opencodeUsageNow())?.windows.length),
      undefined,
      agyAccountLabel,
    );
  });
  handle(harnessChannels.list, devUrl, async (args) => {
    if (args.length) throw new Error("list takes no arguments");
    return list();
  });
  handle(harnessChannels.check, devUrl, async (args) => {
    if (args.length) throw new Error("check takes no arguments");
    return check();
  });
  handle(harnessChannels.update, devUrl, async (args) => {
    if (args.length !== 1) throw new Error("update takes one agent");
    return update(agentArg(args[0]));
  });
  handle(harnessChannels.dismiss, devUrl, async (args) => {
    if (args.length !== 2)
      throw new Error("dismiss takes an agent and a version");
    const agent = agentArg(args[0]);
    const version = cleanVersion(args[1]);
    if (version === null || version !== args[1])
      throw new Error("dismiss takes a version");
    (entries.get(agent) as Entry).dismissed = version;
    saveDismissed();
    return changed();
  });
  handle(harnessChannels.openInTerminal, devUrl, async (args) => {
    if (args.length !== 1) throw new Error("openInTerminal takes one agent");
    return openInTerminal(agentArg(args[0]));
  });
  handle(harnessChannels.signIn, devUrl, async (args) => {
    if (args.length !== 1 || args[0] !== "claude")
      throw new Error('signIn takes "claude"');
    return signInInTerminal();
  });
  // On launch, then every 6 hours. The island's own check is on demand.
  void check().catch(() => {});
  setInterval(() => void check().catch(() => {}), CHECK_EVERY_MS).unref();
}
