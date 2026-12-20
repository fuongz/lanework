// FE-247: Broadcast mode (hide/mask personal & sensitive info while
// screen-sharing or recording).
//
// Main holds the persisted toggle (`app-db/settings` under `"broadcast"`),
// the View menu checkbox / shortcut (⇧⌘B), and the machine's identity
// context (home dir, username, account email, git user.email, hostname, and
// private GitHub repos where `isPrivate === true`).
import { homedir, hostname, userInfo } from "node:os";
import { Menu } from "electron";
import {
  type BroadcastMachineContext,
  type BroadcastState,
  broadcastChannels,
} from "../../../shared/broadcast";
import { getSetting, setSetting } from "../app-db/settings";
import { readStoredRecord } from "../auth/store";
import { knownPrivateRepos, onPrivateReposChange } from "../git";
import { gitReadOut } from "../git/runner";
import { broadcast, handle } from "../ipc";
import { appHomeDir } from "../paths";

interface BroadcastSetting {
  enabled: boolean;
}

function readSaved(): BroadcastSetting {
  return getSetting(
    "broadcast",
    (raw): BroadcastSetting => ({
      enabled: (raw as { enabled?: unknown } | null)?.enabled === true,
    }),
    { enabled: false },
  );
}

/**
 * Current Broadcast mode state in memory.
 *
 * `LANEWORK_BROADCAST=1` (used by `dev:demo` and `demo-record.mjs`) starts
 * with Broadcast mode enabled by default while still allowing the user to
 * toggle it off during the run (D12).
 */
let enabled: boolean | null = null;
let cachedGitEmail: string | null | undefined;

function ensureInitialized(): boolean {
  if (enabled === null) {
    enabled =
      process.env.LANEWORK_BROADCAST === "1" ? true : readSaved().enabled;
  }
  return enabled;
}

export function isBroadcastEnabled(): boolean {
  return ensureInitialized();
}

export function setBroadcastEnabled(next: boolean): boolean {
  ensureInitialized();
  enabled = next;
  setSetting("broadcast", { enabled: next });
  const item = Menu.getApplicationMenu()?.getMenuItemById("broadcast-mode");
  if (item) item.checked = next;
  broadcast(broadcastChannels.changed, next);
  return next;
}

export function toggleBroadcast(): boolean {
  return setBroadcastEnabled(!isBroadcastEnabled());
}

async function readGitUserEmail(): Promise<string | null> {
  if (cachedGitEmail !== undefined) return cachedGitEmail;
  const raw = await gitReadOut(appHomeDir(), [
    "config",
    "--global",
    "user.email",
  ]).catch(() => "");
  const trimmed = raw.trim();
  cachedGitEmail = trimmed || null;
  return cachedGitEmail;
}

async function readMachineContext(): Promise<BroadcastMachineContext> {
  const [stored, gitEmail] = await Promise.all([
    readStoredRecord().catch(() => null),
    readGitUserEmail(),
  ]);
  let username = "";
  try {
    username = userInfo().username;
  } catch {
    username = process.env.USER ?? "";
  }
  return {
    homeDir: homedir(),
    username,
    accountEmail: stored?.record.owner?.email ?? null,
    gitEmail,
    hostname: hostname() || null,
    privateRepos: knownPrivateRepos(),
  };
}

export function registerBroadcast(devUrl?: string): void {
  ensureInitialized();

  handle(
    broadcastChannels.getState,
    devUrl,
    async (args): Promise<BroadcastState> => {
      if (args.length) throw new Error("This operation takes no arguments");
      return {
        enabled: isBroadcastEnabled(),
        context: await readMachineContext(),
      };
    },
  );

  handle(broadcastChannels.setEnabled, devUrl, (args): boolean => {
    if (args.length !== 1 || typeof args[0] !== "boolean") {
      throw new Error("Broadcast mode expects a boolean.");
    }
    return setBroadcastEnabled(args[0]);
  });

  onPrivateReposChange(() => {
    void readMachineContext().then((context) => {
      broadcast(broadcastChannels.contextChanged, context);
    });
  });
}
