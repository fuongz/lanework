// A project's agent setup: every MCP server, skill, command, hook, permission
// and plugin Claude Code, Codex, OpenCode and Antigravity would load in its
// folder, as their config files on this machine say. Read-only, but for one
// thing: the user's answer to each CLI's trust question for the folder
// (FE-101). Antigravity's `~/.gemini` is never written, not even that
// (FE-249/D9).
//
// NOTE: Cleaned in MAIN, before it crosses. No `env`, `headers`, `args` value,
// token or URL query string ever reaches the renderer. An MCP server is its
// name, its transport, and the command's file name or the URL's host. Every
// command or rule shown has been through the checkpoint hook's `redact()`.
//
// NOTE: The renderer names a project by slug and a skill or command by the
// `id` main handed out with it, never by path (FE-40/D4).
import type { LaneworkMcpAgent } from "./auth";

/**
 * The CLIs whose setup is read; OpenCode since FE-104, Antigravity (`agy`)
 * since FE-249.
 *
 * NOTE: OpenCode and Antigravity ask no trust question Lanework can answer,
 * so {@link ProjectTrust} has neither and main refuses `setTrust` for them.
 */
export type SetupAgent = "claude" | "codex" | "opencode" | "antigravity";

/**
 * Where an entry comes from (FE-40/D3).
 *
 * The user's own config, the repo's, the user's config for this one folder, a
 * plugin, or the CLI itself: Codex's skills in `$CODEX_HOME/skills/.system`,
 * Antigravity's built-in plugins.
 */
export type SetupScope = "user" | "project" | "local" | "plugin" | "system";

export interface SetupOrigin {
  /** Stable within one read; a skill's or command's is what `open` takes. */
  id: string;
  agent: SetupAgent;
  scope: SetupScope;
  /** The file it was read from, home shortened to `~`: `~/.claude.json`. */
  source: string;
  /** The plugin that brings it, `name@marketplace`; null outside one. */
  plugin: string | null;
  /** Why it is not in effect, drawn dimmed (FE-40/D3); null when it is. */
  disabled: string | null;
}

export type SetupTransport = "stdio" | "http" | "sse" | "ws" | "unknown";

export interface SetupMcpServer extends SetupOrigin {
  name: string;
  transport: SetupTransport;
  /** The command's file name or the URL's host, and nothing else of either. */
  target: string | null;
  /**
   * The NAMES of the env variables and HTTP headers its entry sets (FE-249
   * V5). Never a value: those stay in main, unread.
   */
  envKeys: string[];
  headerKeys: string[];
  /** Where else the same server is set up; absent when nowhere (FE-249). */
  clash?: SetupMcpClash;
}

/**
 * The same MCP server set up more than once (FE-249/D1), by row id.
 *
 * Lanework's own `lanework` and `lanework-kit` are set up in every agent on
 * purpose and never flagged.
 */
export interface SetupMcpClash {
  /** Rows of another agent, or another scope, with the same name. */
  sameName: string[];
  /**
   * Rows with another name that reach the same URL host, or run the same
   * program (`npx`, `node` and other launchers left out: they say nothing).
   */
  sameTarget: string[];
  /** This agent's rows of the same name, in a wider scope, this one hides. */
  hides: string[];
  /** The row of this agent that hides this one; null when none does. */
  hiddenBy: string | null;
}

/** A skill (`SKILL.md`) or a slash command (`.md`). */
export interface SetupDoc extends SetupOrigin {
  name: string;
  description: string | null;
}

export interface SetupHook extends SetupOrigin {
  /** `Stop`, `PreToolUse`, … as the file names it. */
  event: string;
  matcher: string | null;
  /** `command`, `http`, `prompt`, … */
  type: string;
  /** What runs: the command or prompt, redacted, or a URL's host. */
  detail: string | null;
  /** Whether it is Lanework's own checkpoint hook, marked in the view (D5). */
  lanework: boolean;
}

/**
 * What a permission entry is.
 *
 * - `allow` / `ask` / `deny`: a rule — Claude's `permissions`, Codex's
 *   `prefix_rule`.
 * - `mode`: Claude's `defaultMode`.
 * - `directory`: one of Claude's `additionalDirectories`.
 * - `auto`: Claude's `autoMode` rules, as counts only — they are prose.
 * - `approval` / `sandbox` / `trust`: Codex's `approval_policy`,
 *   `sandbox_mode` and this folder's `trust_level`.
 */
export type SetupPermissionKind =
  | "allow"
  | "ask"
  | "deny"
  | "mode"
  | "directory"
  | "auto"
  | "approval"
  | "sandbox"
  | "trust";

export interface SetupPermission extends SetupOrigin {
  kind: SetupPermissionKind;
  value: string;
}

/**
 * A plugin. What it bundles is not listed here: every MCP server, skill,
 * command and hook it brings is in its own list with `plugin` set to this
 * row's `name` (and `scope: "plugin"`), so a view groups them by that.
 *
 * Its state is `disabled`: null when on, else why it is off.
 */
export interface SetupPlugin extends SetupOrigin {
  /**
   * `name@marketplace` for Claude Code and Codex; for Antigravity its folder
   * name, the key `config.json` switches it by.
   */
  name: string;
  /** The name its manifest gives it, when that differs from `name`. */
  displayName?: string;
  description?: string | null;
  version: string | null;
}

export interface AgentSetup {
  /** The folder it was read for; null, with every list empty, without one. */
  folder: string | null;
  mcp: SetupMcpServer[];
  skills: SetupDoc[];
  commands: SetupDoc[];
  hooks: SetupHook[];
  permissions: SetupPermission[];
  plugins: SetupPlugin[];
  /**
   * Config files that are there but could not be read, so an empty group is
   * not taken for "nothing configured".
   */
  unreadable: string[];
  readAt: string;
}

/** One skill or command, opened read-only (FE-40/D4). */
export interface SetupFile {
  id: string;
  name: string;
  source: string;
  /** Its frontmatter as written, without the `---` lines; null for none. */
  frontmatter: string | null;
  body: string;
  /** Whether the file is longer than one read takes; `body` is its start. */
  truncated: boolean;
}

/**
 * One CLI's trust in a project's folder (FE-101).
 *
 * - `trusted`: whether it loads the repo's own config there now.
 * - `own`: the folder's own record: true, false, or null with none.
 * - `from`: the folder above whose record trusts it when its own does not,
 *   home shortened to `~`. Untrusting the folder cannot take that away.
 */
export interface FolderTrust {
  trusted: boolean;
  own: boolean | null;
  from: string | null;
}

export interface ProjectTrust {
  /** The folder it was read for, home shortened; null without one. */
  folder: string | null;
  claude: FolderTrust;
  codex: FolderTrust;
}

export const agentSetupChannels = {
  read: "agent-setup:read",
  trust: "agent-setup:trust",
  setTrust: "agent-setup:set-trust",
  readGlobal: "agent-setup:read-global",
  open: "agent-setup:open",
  reveal: "agent-setup:reveal",
  editMcp: "agent-setup:edit-mcp",
  kitMcp: "agent-setup:kit-mcp",
  setKitMcp: "agent-setup:set-kit-mcp",
  chatManagement: "agent-setup:chat-management",
  setChatManagement: "agent-setup:set-chat-management",
} as const;

/**
 * One agent's `lanework-kit` MCP entry (FE-152): the kit's search tools over
 * stdio, beside the board's `lanework` entry and whatever mode that is in.
 */
export interface KitMcpEntry {
  /** A `lanework-kit` entry is in the config. */
  installed: boolean;
  /** It runs this app's shim (or a stale one of ours), so the switch owns it. */
  ours: boolean;
  /**
   * Not ours, but another Lanework build's shim (in a `.lanew…` home): the
   * installed app's, seen from the Preview or a dev run.
   */
  otherApp?: boolean;
  /** The user's choice in Settings; null when they never made one. */
  on: boolean | null;
  /** The config file, as main read it. */
  configPath: string;
  /** The file is there but cannot be rewritten safely. */
  unreadable: boolean;
}

export interface KitMcpStatus {
  /** `~/.lanew/bin/lanework-kit-mcp`. */
  shimPath: string;
  /** Why this copy of the app cannot write the shim; null when it can. */
  refusal: string | null;
  claude: KitMcpEntry;
  codex: KitMcpEntry;
  opencode: KitMcpEntry;
}

/** What can be done to an MCP server from Settings → MCP (FE-147). */
export type McpServerAction = "remove" | "disable" | "enable";

export function isMcpServerAction(value: unknown): value is McpServerAction {
  return value === "remove" || value === "disable" || value === "enable";
}

/** A name safe to hand a CLI and to match a TOML table header with. */
const SAFE_MCP_NAME = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Whether `action` can be done to `server`, and if not, why: shown on the
 * row before anyone tries, and checked again in main before a write.
 */
export function mcpActionRefusal(
  server: Pick<SetupMcpServer, "name" | "agent" | "scope" | "plugin">,
  action: McpServerAction,
): string | null {
  // FE-249/D9: Lanework only ever reads Antigravity's config.
  if (server.agent === "antigravity")
    return "Antigravity's config is only read here: change it in Antigravity.";
  if (server.plugin)
    return `It comes with the plugin ${server.plugin}: change the plugin instead.`;
  if (server.name === "lanework" || server.name === "lanework-kit")
    return "Lanework's own server: turn it on or off on the Harness page.";
  if (server.agent === "codex" && !SAFE_MCP_NAME.test(server.name))
    return "Its name cannot be edited safely in config.toml.";
  if (action === "remove") return null;
  // Claude Code has a switch only for a repo's `.mcp.json` servers.
  if (server.agent === "claude" && server.scope !== "project")
    return "Claude Code has no switch for this one: remove it instead.";
  return null;
}

/** An id main handed out — not a path, and never more than this long. */
export function isSetupId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024;
}

export interface DesktopAgentSetupApi {
  read: (slug: string) => Promise<AgentSetup>;
  /**
   * The entries every project gets: `user`, `plugin` and `system` alone.
   *
   * Read for no folder, so `folder` is null. Its skills and commands cannot be
   * opened, since `open` takes a project.
   */
  readGlobal: () => Promise<AgentSetup>;
  /** A skill's `SKILL.md` or a command's file, by the id `read` gave it. */
  open: (slug: string, id: string) => Promise<SetupFile>;
  /** Shows that file in Finder. */
  reveal: (slug: string, id: string) => Promise<void>;
  /** Whether Claude Code and Codex trust the project's folder (FE-101). */
  trust: (slug: string) => Promise<ProjectTrust>;
  /**
   * Trust the project's folder, or take the trust back, for one CLI.
   *
   * Only on the user's confirmed click. Open chats in the project restart on
   * their next turn, an idle one at once.
   */
  setTrust: (
    slug: string,
    agent: SetupAgent,
    on: boolean,
  ) => Promise<ProjectTrust>;
  /**
   * Remove, disable or enable an MCP server (FE-147), by the id a read gave
   * it: `slug` null for the global page, a project's for one of its own.
   * Only on the user's confirmed click.
   *
   * @returns The setup read again.
   */
  editMcp: (
    slug: string | null,
    id: string,
    action: McpServerAction,
  ) => Promise<AgentSetup>;
  /** Each agent's `lanework-kit` MCP entry (FE-152). */
  kitMcp: () => Promise<KitMcpStatus>;
  /**
   * Add (`on`) or remove one agent's `lanework-kit` entry, and remember the
   * choice. Only on the user's click.
   *
   * @returns Every entry read again.
   */
  setKitMcp: (agent: LaneworkMcpAgent, on: boolean) => Promise<KitMcpStatus>;
  /**
   * Whether Chat management is on (FE-153): `lwk chats archive|restore` and
   * the lanework-kit MCP's archive_chats / restore_chats act through the
   * app. Off by default.
   */
  chatManagement: () => Promise<boolean>;
  /**
   * Turn Chat management on or off. Only on the user's click.
   *
   * @returns The switch read again.
   */
  setChatManagement: (on: boolean) => Promise<boolean>;
}

/** Programs that start some other server: the same one says nothing. */
const LAUNCHERS = new Set([
  "npx",
  "node",
  "bunx",
  "bun",
  "deno",
  "uvx",
  "uv",
  "python",
  "python3",
  "pipx",
  "docker",
  "podman",
  "sh",
  "bash",
  "zsh",
  "env",
  "pnpm",
  "yarn",
  "npm",
]);

const NARROW: Record<SetupScope, number> = {
  local: 0,
  project: 1,
  user: 2,
  plugin: 3,
  system: 4,
};

/** What `server` reaches, as one key; null when it says nothing. */
function reachOf(server: SetupMcpServer): string | null {
  if (!server.target) return null;
  if (server.transport === "stdio")
    return LAUNCHERS.has(server.target.toLowerCase())
      ? null
      : `run:${server.target}`;
  return server.transport === "unknown" ? null : `host:${server.target}`;
}

/**
 * Mark every MCP server set up more than once (FE-249/D1): `clash` on each
 * such row, in place. Rows that clash with nothing are left without one.
 */
export function markMcpClashes(mcp: SetupMcpServer[]): void {
  const rows = mcp.filter(
    (server) => server.name !== "lanework" && server.name !== "lanework-kit",
  );
  const clashOf = (server: SetupMcpServer): SetupMcpClash => {
    server.clash ??= {
      sameName: [],
      sameTarget: [],
      hides: [],
      hiddenBy: null,
    };
    return server.clash;
  };
  const byName = new Map<string, SetupMcpServer[]>();
  const byReach = new Map<string, SetupMcpServer[]>();
  for (const server of rows) {
    byName.set(server.name, [...(byName.get(server.name) ?? []), server]);
    const reach = reachOf(server);
    if (reach) byReach.set(reach, [...(byReach.get(reach) ?? []), server]);
  }
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    for (const server of same)
      for (const other of same)
        if (other !== server) clashOf(server).sameName.push(other.id);
    // Per agent: the narrowest row in effect hides the wider ones. A plugin's
    // server is namespaced by its plugin, so it hides and is hidden by none.
    const byAgent = new Map<SetupAgent, SetupMcpServer[]>();
    for (const server of same)
      if (server.scope !== "plugin")
        byAgent.set(server.agent, [
          ...(byAgent.get(server.agent) ?? []),
          server,
        ]);
    for (const list of byAgent.values()) {
      list.sort((a, b) => NARROW[a.scope] - NARROW[b.scope]);
      const winner = list.find(
        (server) =>
          !server.disabled || server.disabled.startsWith("Replaced by"),
      );
      if (!winner) continue;
      for (const server of list)
        if (NARROW[server.scope] > NARROW[winner.scope]) {
          clashOf(server).hiddenBy = winner.id;
          clashOf(winner).hides.push(server.id);
        }
    }
  }
  for (const same of byReach.values())
    for (const server of same)
      for (const other of same)
        if (other.name !== server.name)
          clashOf(server).sameTarget.push(other.id);
}
