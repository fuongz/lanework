// Codex's instances (FE-195, FE-197): an instance is a `CODEX_HOME`.
//
// NOTE: As t3code's shadow home (`CodexHomeLayout.ts`, FE-197/D6), three
// kinds of entry stay per instance and are never linked: `auth.json` (the
// credential), `auth.lock` (which guards THAT file, so a shared one would
// let two accounts' sign-ins wait on, or race, each other) and the model
// catalogs `models_cache.json` / `models_cache.<originator>.json` (what one
// account may use is not what another may). Everything else links to the
// default home: `sessions/`, `config.toml`, `AGENTS.md`, skills, the logs,
// the state database and the lock folders guarding them, so a thread reads
// the same, and is written by one writer, whichever account runs it.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AccountLabels } from "../../../shared/accounts";
import { codexHome } from "../agent-home";
import { codexAccountOf } from "../harness/codex-account";
import { type AccountAdapter, linkedEntries } from "./adapter";

const PRIVATE_ENTRIES = new Set([
  "auth.json",
  "auth.lock",
  "models_cache.json",
]);

/** `models_cache.<originator>.json`: Codex partitions catalogs by originator. */
const PARTITIONED_MODELS_CACHE = /^models_cache\.[^.]+\.json$/;

/** Each folder Finder and the CLI keep for themselves, in any home. */
const LOCAL_ENTRIES = new Set(["log", "memories", "tmp", ".DS_Store"]);

/** Codex's account from the labels in `<dir>/auth.json`; never its tokens. */
export async function codexAccountIn(dir: string): Promise<AccountLabels> {
  const raw = await readFile(join(dir, "auth.json"), "utf8").catch(() => null);
  if (raw === null) return codexAccountOf(null);
  try {
    return codexAccountOf(JSON.parse(raw));
  } catch {
    return codexAccountOf(null);
  }
}

export const codexAdapter: AccountAdapter = {
  harness: "codex",
  defaultDir: (home) => codexHome(home),
  envFor: (profileDir) => ({ CODEX_HOME: profileDir }),
  privateEntry: (name) =>
    PRIVATE_ENTRIES.has(name) || PARTITIONED_MODELS_CACHE.test(name),
  localEntry: (name) => LOCAL_ENTRIES.has(name),
  // Lock folders the CLI may make in an instance before its link: they
  // guard shared state, so they must be the default home's.
  replaceableShared: [
    "mcp-oauth-locks",
    "thread-writer-locks",
    ".sqlite-maintenance.lock",
  ],
  sharedEntries: (defaultDir) => linkedEntries(defaultDir, codexAdapter),
  // The rollouts the rail reads, and the lock folders, made in the default
  // home first so an instance links them rather than growing its own.
  sharedSkeleton: [
    "sessions/",
    "archived_sessions/",
    "mcp-oauth-locks/",
    "thread-writer-locks/",
  ],
  loginCommand: (_profileDir, env) => ({
    file: "codex",
    args: ["login"],
    env,
  }),
  probe: (profileDir) => codexAccountIn(profileDir),
};
