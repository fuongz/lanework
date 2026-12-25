// What the user chose in Settings → Agents for the `lanework` MCP entries
// (FE-119/D1) and the `lanework-kit` ones (FE-152), and the Chat management
// switch (FE-153): `<app home>/agent-setup.json`.
//
// NOTE: Only explicit choices are stored. An agent with none follows
// `TOOLSET_DEFAULTS`, so changing a default reaches every install that never
// chose.
//
// BE-62: only a missing file is "no choices". A file that cannot be read
// (bad JSON, a permission) keeps what it has: reads fall back to the defaults
// with a warning, but every change is refused with an error naming the file,
// so a bad read never saves the defaults over the user's choices. Writes land
// whole (temp file, rename) and one at a time.
//
// Electron-free, so a spec can drive it against a temp `LANEWORK_HOME`.
import { join } from "node:path";
import type {
  LaneworkMcpAgent,
  LaneworkMcpToolset,
} from "../../../shared/auth";
import { readJsonFile, UnreadableFileError, writeJsonFile } from "../json-file";
import { appHomeDir } from "../paths";

/**
 * The toolset each agent gets until the user picks one.
 *
 * - Claude Code defers loading tool schemas, so the full set costs it little.
 * - Codex loads every tool into every session: the worker set (BE-24) is
 *   about a quarter of the bytes.
 * - OpenCode is always `full`; see {@link WORKER_AGENTS}.
 */
export const TOOLSET_DEFAULTS: Record<LaneworkMcpAgent, LaneworkMcpToolset> = {
  "claude-code": "full",
  codex: "worker",
  opencode: "full",
};

/**
 * The agents whose CLI signs in to `/v1?toolset=worker`.
 *
 * NOTE: Not OpenCode (2.2). Its OAuth provider uses the server URL itself as
 * the RFC 8707 `resource` whenever the metadata names the same origin and
 * path, so it sends `https://mcp.lanework.dev/v1?toolset=worker`, and the
 * authorization server answers `invalid_target` ("requested resource … is not
 * configured"). Codex and Claude Code take the resource from the server's
 * metadata (the bare `/v1`) and sign in.
 */
export const WORKER_AGENTS: readonly LaneworkMcpAgent[] = [
  "claude-code",
  "codex",
];

type Prefs = {
  mcpToolset?: Partial<Record<LaneworkMcpAgent, LaneworkMcpToolset>>;
  /** Whether each agent gets the `lanework-kit` entry (FE-152). */
  kitMcp?: Partial<Record<LaneworkMcpAgent, boolean>>;
  /**
   * Whether `lwk` and the lanework-kit MCP may archive and restore chats
   * through the app (FE-153/D1): off unless the user turned it on.
   */
  chatManagement?: boolean;
  /**
   * Which Lanework servers an Antigravity session is handed. agy keeps no
   * config entry of its own: its servers ride on each ACP `session/new`, so
   * the engine reads this at launch. Absent means on.
   */
  antigravityMcp?: Partial<AntigravityMcpPrefs>;
};

/** The servers an agy session may get; the control server is never a choice. */
export type AntigravityMcpPrefs = { board: boolean; kit: boolean };

const prefsPath = () => join(appHomeDir(), "agent-setup.json");

const isToolset = (value: unknown): value is LaneworkMcpToolset =>
  value === "full" || value === "worker";

/**
 * The file's choices; a missing file is no choices. For a change: it throws
 * {@link UnreadableFileError} on a file that cannot be read.
 */
async function readPrefsForWrite(): Promise<Prefs> {
  return parsePrefs((await readJsonFile(prefsPath())) ?? {});
}

/** The file's choices for a read: a file that cannot be read is no choices. */
async function readPrefs(): Promise<Prefs> {
  try {
    return await readPrefsForWrite();
  } catch (error) {
    if (!(error instanceof UnreadableFileError)) throw error;
    console.warn(`Using the default agent setup: ${error.message}`);
    return {};
  }
}

function parsePrefs(raw: unknown): Prefs {
  if (!raw || typeof raw !== "object") return {};
  const stored = (raw as { mcpToolset?: unknown }).mcpToolset;
  const mcpToolset: Prefs["mcpToolset"] = {};
  if (stored && typeof stored === "object")
    for (const [agent, value] of Object.entries(stored))
      if (agent in TOOLSET_DEFAULTS && isToolset(value))
        mcpToolset[agent as LaneworkMcpAgent] = value;
  const storedKit = (raw as { kitMcp?: unknown }).kitMcp;
  const kitMcp: Prefs["kitMcp"] = {};
  if (storedKit && typeof storedKit === "object")
    for (const [agent, value] of Object.entries(storedKit))
      if (agent in TOOLSET_DEFAULTS && typeof value === "boolean")
        kitMcp[agent as LaneworkMcpAgent] = value;
  const chatManagement = (raw as { chatManagement?: unknown }).chatManagement;
  const storedAgy = (raw as { antigravityMcp?: unknown }).antigravityMcp;
  const antigravityMcp: Partial<AntigravityMcpPrefs> = {};
  if (storedAgy && typeof storedAgy === "object")
    for (const key of ["board", "kit"] as const) {
      const value = (storedAgy as Record<string, unknown>)[key];
      if (typeof value === "boolean") antigravityMcp[key] = value;
    }
  return {
    mcpToolset,
    kitMcp,
    antigravityMcp,
    ...(typeof chatManagement === "boolean" ? { chatManagement } : {}),
  };
}

let changes: Promise<unknown> = Promise.resolve();

/**
 * Change the file's choices: read them, let `change` return the new ones,
 * write them whole. One change at a time, so two never lose each other.
 *
 * @throws {UnreadableFileError} When the file cannot be read; it is not
 *   written then.
 */
function updatePrefs(change: (prefs: Prefs) => Prefs): Promise<void> {
  const next = changes
    .catch(() => {})
    .then(async () => {
      await writeJsonFile(prefsPath(), change(await readPrefsForWrite()));
    });
  changes = next;
  return next;
}

/** The toolset `agent`'s cloud entry is written with. */
export async function toolsetFor(
  agent: LaneworkMcpAgent,
): Promise<LaneworkMcpToolset> {
  if (!WORKER_AGENTS.includes(agent)) return "full";
  return (await readPrefs()).mcpToolset?.[agent] ?? TOOLSET_DEFAULTS[agent];
}

/** Every agent's toolset, as {@link toolsetFor} answers. */
export async function toolsets(): Promise<
  Record<LaneworkMcpAgent, LaneworkMcpToolset>
> {
  const [claude, codex, opencode] = await Promise.all([
    toolsetFor("claude-code"),
    toolsetFor("codex"),
    toolsetFor("opencode"),
  ]);
  return { "claude-code": claude, codex, opencode };
}

/**
 * Remember `toolset` for `agent`.
 *
 * @throws For `worker` on an agent outside {@link WORKER_AGENTS}.
 */
export async function setToolsetPref(
  agent: LaneworkMcpAgent,
  toolset: LaneworkMcpToolset,
): Promise<void> {
  if (toolset === "worker" && !WORKER_AGENTS.includes(agent))
    throw new Error(
      "OpenCode cannot sign in to the worker toolset yet. It keeps every tool.",
    );
  await updatePrefs((prefs) => ({
    ...prefs,
    mcpToolset: { ...prefs.mcpToolset, [agent]: toolset },
  }));
}

/**
 * Whether the user turned `agent`'s `lanework-kit` entry on (true) or off
 * (false), or null when they never chose: then the app neither adds nor
 * removes it.
 */
export async function kitMcpPref(
  agent: LaneworkMcpAgent,
): Promise<boolean | null> {
  return (await readPrefs()).kitMcp?.[agent] ?? null;
}

/** Remember `on` for `agent`'s `lanework-kit` entry. */
export async function setKitMcpPref(
  agent: LaneworkMcpAgent,
  on: boolean,
): Promise<void> {
  await updatePrefs((prefs) => ({
    ...prefs,
    kitMcp: { ...prefs.kitMcp, [agent]: on },
  }));
}

/**
 * Whether Chat management is on (FE-153): agents may archive and restore
 * chats through `kit.sock`. Off by default.
 *
 * NOTE: Read from the file on every call, as `chats_status` asks it on each
 * `tools/list` of `lwk mcp`: a small file, and never a stale answer.
 */
export async function chatManagementPref(): Promise<boolean> {
  return (await readPrefs()).chatManagement === true;
}

/** Remember the Chat management switch (FE-153). */
export async function setChatManagementPref(on: boolean): Promise<void> {
  await updatePrefs((prefs) => ({ ...prefs, chatManagement: on }));
}

/** Which Lanework servers an Antigravity session gets; both on by default. */
export async function antigravityMcpPref(): Promise<AntigravityMcpPrefs> {
  const stored = (await readPrefs()).antigravityMcp;
  return { board: stored?.board ?? true, kit: stored?.kit ?? true };
}

/** Remember one of Antigravity's Lanework servers on or off. */
export async function setAntigravityMcpPref(
  key: keyof AntigravityMcpPrefs,
  on: boolean,
): Promise<void> {
  await updatePrefs((prefs) => ({
    ...prefs,
    antigravityMcp: { ...prefs.antigravityMcp, [key]: on },
  }));
}
