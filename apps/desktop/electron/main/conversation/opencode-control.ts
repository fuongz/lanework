// lanework-control for an OpenCode conductor (BE-31).
//
// OpenCode's service runs one MCP process per folder for every session in
// it, and takes no per-session env. So:
//
// - While a conductor or the Assistant has an OpenCode conversation open in
//   a folder, that folder has the shim registered as `lanework_control`
//   (`PUT /api/experimental/mcp/{server}`, `codemode: false` so its tools
//   are listed by name). The last one to close removes it (`DELETE`), as
//   app quit does.
// - The registration carries a folder token that answers nothing alone
//   (`ConductorSessions.callerOf`): every call adds the OpenCode session id
//   OpenCode put in its `_meta`, and main answers only a session it bound to
//   a conductor's conversation in that folder. A plain chat, a worker, a
//   sub-agent's child session or the user's own OpenCode session in the
//   folder is refused, never answered as a wider role.
// - Each registration mints a new token and revokes the one before, so a
//   process OpenCode left behind (a restart, an evicted folder) holds a dead
//   token. OpenCode keeps registrations in memory only: each turn checks the
//   server is still there and connected, and registers it again if not.
// - The conductor's tool policy (FE-179) and the Assistant's asks (FE-206)
//   become the session's permission rules ({@link opencodePolicyRules}); a
//   session that is not a conductor's denies the control tools outright, so
//   it does not even list them.
//
// Nothing here imports Electron.
import {
  ASSISTANT_ACTION_RULES,
  type AssistantAskPlan,
} from "../../../shared/assistant";
import {
  OPENCODE_CONTROL,
  SESSIONS_ENV,
} from "../../../shared/conductor-sessions";
import { CONTROL_ENV } from "../../../shared/orchestration";
import { CONTROL_ROLE_ENV } from "./mcp-args";
import { type OpenCodeClient, segment } from "./opencode-client";

/** One OpenCode permission rule (v2's `{ action, resource, effect }`). */
export interface OpenCodeRule {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
}

/** Claude Code's built-in tools, as OpenCode names the same tool. */
const OPENCODE_TOOL: Record<string, string> = {
  Read: "read",
  Grep: "grep",
  Glob: "glob",
  LS: "list",
  Edit: "edit",
  Write: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  WebFetch: "webfetch",
  WebSearch: "websearch",
  Task: "task",
  TodoWrite: "todowrite",
};

/**
 * A Claude Code permission rule (`Bash(git push:*)`, `mcp__server__tool`,
 * `WebFetch`) as an OpenCode rule's action and resource; null for one
 * OpenCode has no counterpart of.
 */
export function opencodeRuleOf(
  rule: string,
): { action: string; resource: string } | null {
  const bash = /^Bash\((.+)\)$/.exec(rule.trim());
  if (bash) {
    // `git push:*` is Claude's prefix form; OpenCode matches a wildcard.
    const command = (bash[1] as string).replace(/:\*$/, "*").trim();
    return command ? { action: "bash", resource: command } : null;
  }
  const mcp = /^mcp__([^_]+(?:_[^_]+)*?)(?:__(.+))?$/.exec(rule.trim());
  if (mcp) {
    const server = mcp[1] as string;
    const tool = mcp[2];
    return {
      action: !tool || tool === "*" ? `${server}_*` : `${server}_${tool}`,
      resource: "*",
    };
  }
  const tool = OPENCODE_TOOL[rule.trim()];
  return tool ? { action: tool, resource: "*" } : null;
}

/** The control tools only the Assistant is given (BE-21, FE-234). */
const ASSISTANT_ONLY = [
  "conductors_stop",
  "conductors_reset",
  "conductors_update",
  "routines_*",
] as const;

/**
 * What a session adds to its mode's rules (`opencodeRules`), last so it
 * wins: OpenCode applies the last rule that matches.
 *
 * - `none`: any session that is not a conductor's: the control tools are
 *   denied, so a worker or plain chat does not list them.
 * - `conductor`: the Assistant-only tools are denied (the folder's server
 *   lists every tool), then its tool policy's denies.
 * - `assistant`: its policy's denies, then its asks (FE-206), which ask even
 *   in full access.
 *
 * @param allowed The control tools it runs without asking, as
 *   `acpControlAllowed` lists them: first, so an ask or a deny still wins.
 */
export function opencodePolicyRules(
  role: "none" | "conductor" | "assistant",
  denied: readonly string[] = [],
  asks: AssistantAskPlan | null = null,
  allowed: readonly string[] = [],
): OpenCodeRule[] {
  const server = OPENCODE_CONTROL.server;
  if (role === "none")
    return [{ action: `${server}_*`, resource: "*", effect: "deny" }];
  const rules: OpenCodeRule[] = [];
  const add = (rule: string, effect: OpenCodeRule["effect"]) => {
    const mapped = opencodeRuleOf(rule);
    if (mapped) rules.push({ ...mapped, effect });
  };
  for (const rule of allowed) add(rule, "allow");
  for (const rule of asks?.ask ?? []) add(rule, "ask");
  if (role === "conductor")
    for (const tool of ASSISTANT_ONLY)
      rules.push({
        action: `${server}_${tool}`,
        resource: "*",
        effect: "deny",
      });
  for (const rule of denied) add(rule, "deny");
  return rules;
}

/** Every rule the Assistant's policy may name, as Claude writes it. */
const POLICY_RULES = new Set(Object.values(ASSISTANT_ACTION_RULES).flat());

/**
 * An OpenCode permission request's tool as Claude Code names it, so the
 * Assistant's gate (`assistantGate`) can read it; null for one no policy
 * row names.
 */
export function claudeToolOf(action: string): string | null {
  if (action === "bash") return "Bash";
  for (const [claude, opencode] of Object.entries(OPENCODE_TOOL))
    if (opencode === action && POLICY_RULES.has(claude)) return claude;
  const control = `${OPENCODE_CONTROL.server}_`;
  if (action.startsWith(control))
    return `mcp__lanework_control__${action.slice(control.length)}`;
  // The board server, under the name the user's OpenCode config gives it.
  if (action.startsWith("lanework_"))
    return `mcp__lanework__${action.slice("lanework_".length)}`;
  return null;
}

/** What {@link OpenCodeControl} needs from main. */
export interface OpenCodeControlDeps {
  /**
   * A new folder token and the control endpoint; null when the control
   * server is not up or the folder is a run worker's.
   */
  mint: (folder: string) => { endpoint: string; token: string } | null;
  /** The token answers nothing from now on. */
  revoke: (token: string) => void;
  /** The control shim's path, or null when this build has none. */
  shim: () => string | null;
  /** The control CLI's path, as `SESSIONS_ENV.cli` names it. */
  cli: () => string | null;
}

interface Registration {
  /** Engines that hold it. */
  holders: Set<object>;
  token: string | null;
  client: OpenCodeClient;
}

const SERVER = OPENCODE_CONTROL.server;

/** The folder's registrations, held by the engines that need them. */
export class OpenCodeControl {
  private folders = new Map<string, Registration>();
  /**
   * Calls to OpenCode per folder, one at a time, across registrations: a
   * removal still under way is never overtaken by the next registration.
   */
  private chains = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: OpenCodeControlDeps) {}

  private serial<T>(folder: string, work: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(folder) ?? Promise.resolve()).then(work);
    const settled = run.catch(() => {});
    this.chains.set(folder, settled);
    void settled.then(() => {
      if (this.chains.get(folder) === settled) this.chains.delete(folder);
    });
    return run;
  }

  /**
   * Make sure `folder` has the shim registered for `holder`, and that it is
   * still there and connected; register it again when not.
   *
   * @returns Whether the server is registered now.
   */
  ensure(
    holder: object,
    client: OpenCodeClient,
    folder: string,
  ): Promise<boolean> {
    let entry = this.folders.get(folder);
    if (!entry) {
      entry = { holders: new Set(), token: null, client };
      this.folders.set(folder, entry);
    }
    entry.holders.add(holder);
    entry.client = client;
    const current = entry;
    return this.serial(folder, () => this.check(current, folder));
  }

  /** `holder` lets go; the last one removes the registration. */
  release(holder: object, folder: string): Promise<void> {
    const entry = this.folders.get(folder);
    if (!entry?.holders.delete(holder) || entry.holders.size)
      return Promise.resolve();
    this.folders.delete(folder);
    return this.serial(folder, () => this.remove(entry, folder)).catch(
      () => {},
    );
  }

  /** App quit: every registration removed, whoever holds it. */
  async releaseAll(): Promise<void> {
    const entries = [...this.folders];
    this.folders.clear();
    await Promise.all(
      entries.map(([folder, entry]) =>
        this.serial(folder, () => this.remove(entry, folder)).catch(() => {}),
      ),
    );
  }

  private path(folder: string): string {
    return `/api/experimental/mcp/${segment(SERVER)}?location%5Bdirectory%5D=${encodeURIComponent(folder)}`;
  }

  private async check(entry: Registration, folder: string): Promise<boolean> {
    // Released while it waited its turn: nothing to register for.
    if (this.folders.get(folder) !== entry) return false;
    if (entry.token && (await this.connected(entry.client, folder)))
      return true;
    return this.register(entry, folder);
  }

  /** Whether OpenCode lists the server in `folder` as connected. */
  private async connected(
    client: OpenCodeClient,
    folder: string,
  ): Promise<boolean> {
    try {
      const listed = await client.request(
        "GET",
        `/api/mcp?location%5Bdirectory%5D=${encodeURIComponent(folder)}`,
      );
      const servers = Array.isArray(listed) ? listed : [];
      return servers.some((server) => {
        const entry = server as { name?: unknown; status?: unknown };
        const status = (entry.status as { status?: unknown } | null)?.status;
        return entry.name === SERVER && status === "connected";
      });
    } catch {
      return false;
    }
  }

  private async register(
    entry: Registration,
    folder: string,
  ): Promise<boolean> {
    const shim = this.deps.shim();
    const minted = shim ? this.deps.mint(folder) : null;
    const before = entry.token;
    entry.token = null;
    if (before) this.deps.revoke(before);
    if (!shim || !minted) return false;
    entry.token = minted.token;
    const cli = this.deps.cli();
    const environment: Record<string, string> = {
      [CONTROL_ENV.endpoint]: minted.endpoint,
      [SESSIONS_ENV.token]: minted.token,
      [OPENCODE_CONTROL.via]: "opencode",
      // Every tool is listed; each session's rules hide what is not its own,
      // and the app checks each call against the caller.
      [CONTROL_ROLE_ENV]: "assistant",
      ...(cli ? { [SESSIONS_ENV.cli]: cli } : {}),
    };
    try {
      // Replacing it ends the process OpenCode ran for the one before.
      await entry.client.request("PUT", this.path(folder), {
        config: {
          type: "local",
          command: [shim],
          environment,
          codemode: false,
        },
      });
      return true;
    } catch (error) {
      entry.token = null;
      this.deps.revoke(minted.token);
      console.error("Could not register lanework-control with OpenCode", error);
      return false;
    }
  }

  private async remove(entry: Registration, folder: string): Promise<void> {
    const token = entry.token;
    entry.token = null;
    if (token) this.deps.revoke(token);
    // Ends the process OpenCode ran for it.
    await entry.client.request("DELETE", this.path(folder)).catch(() => {});
  }
}
