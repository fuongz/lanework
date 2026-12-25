// The CLI flags that point one agent process at the local board server
// (FE-121/D9). Pure, so the engines and their tests use them without main.
//
// Which conversations need them is `mcp-binding.ts`.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { SESSIONS_ENV } from "../../../shared/conductor-sessions";
import { MCP_ROLE_ENV, MCP_ROLE_WORKER } from "../../../shared/mcp-role";
import { CONTROL_ENV } from "../../../shared/orchestration";
import type { McpServer } from "../acp/schema";
import { lwkBinaryPath } from "../agent-setup/lwk-install";
import { appHomeDir } from "../paths";

/** The MCP server name of the control tools (FE-155). */
export const CONTROL_SERVER = "lanework_control";

/**
 * The variables the control shim reads. Codex and Claude start an MCP server
 * with a reduced environment, so each is forwarded by name, never by value
 * (a value would show in the process list).
 */
export const CONTROL_FORWARD = [
  SESSIONS_ENV.token,
  CONTROL_ENV.token,
  CONTROL_ENV.endpoint,
  SESSIONS_ENV.cli,
  "LANEWORK_CONTROL_AS",
] as const;

/**
 * Set to `conductor` on a conductor's (or a lead's) process, so the control
 * server lists the conductor tools there only; to `assistant` on the
 * project Assistant's (BE-21), which lists its conductors_* tools too; to
 * `routine` on a routine run's (FE-172), for its schedule_* tools. Every
 * conversation the app starts holds a sessions token (it may save a
 * conductor), so the token alone does not say whose conversation it is.
 *
 * NOTE: The role only lists tools. Main checks every call against who the
 * caller really is, so a forged role gains nothing.
 */
export const CONTROL_ROLE_ENV = "LANEWORK_CONTROL_AS";

/** What {@link CONTROL_ROLE_ENV} says of a process. */
export type ControlRole = "conductor" | "assistant" | "routine";

/**
 * {@link CONTROL_ROLE_ENV}'s value for a process: the Assistant's when a
 * conductor's process is the project Assistant's (BE-21); null for none.
 * Never both a conductor's and a routine's.
 */
export function controlRoleOf(
  conductor: boolean,
  routine: boolean,
  assistant: boolean,
): ControlRole | null {
  if (conductor) return assistant ? "assistant" : "conductor";
  return routine ? "routine" : null;
}

/**
 * The run tools that only read (BE-72): a lead looking at its run waited on
 * the user's Allow while its worker waited on the lead.
 *
 * NOTE: Each reads only the run its control token names, and changes none of
 * its state. Any Claude or Codex conversation may lead a run
 * (`/orchestrate`), so both lists below carry them; a process with no run
 * token is refused. Every other run_* tool changes the run and still asks.
 */
const RUN_READ_TOOLS = ["run_get", "run_list"] as const;

/**
 * The control tools a conductor's process calls without a permission
 * prompt, by their MCP names.
 *
 * NOTE: Each one only reaches the conductor's own sessions and memory, or
 * reads the model catalog: asking the user before every call buried the
 * work under prompts. `sessions_answer` is left out on purpose: it allows
 * a tool in a session the user cannot see, so in an asking mode the user
 * still confirms it. `conductors_create` saves a conductor, which is the
 * user's to approve.
 */
export const CONDUCTOR_ALLOWED_TOOLS = [
  "sessions_start",
  "sessions_list",
  "sessions_read",
  "sessions_send",
  "sessions_access",
  "memory_read",
  "memory_append",
  "memory_write",
  "models_list",
  "thread_read",
  "conversations_list",
  "conversation_message",
  // FE-180: a chain only starts the conductor's own sessions, as
  // sessions_start does; its check waits on the user's approval in the app,
  // and so does a step (or a sessions_start) on a specialist that asks
  // before starting (FE-223): chain_continue cannot start it.
  "chain_start",
  "chain_get",
  "chain_continue",
  "chain_stop",
  ...RUN_READ_TOOLS,
] as const;

/**
 * The control tools EVERY process with the control server calls without a
 * permission prompt: `thread_read` (BE-03) only reads back the caller's own
 * thread, which its transcript already holds.
 */
export const ANY_ALLOWED_TOOLS = [
  "thread_read",
  // PD-06: the app decides who may message whom, and asks the user on a
  // pair's first message, so the tool itself needs no prompt.
  "conversations_list",
  "conversation_message",
  ...RUN_READ_TOOLS,
] as const;

/**
 * The control tools only the project Assistant's process has (BE-21),
 * approved up front there only, so a row of its policy set to `auto` or
 * `auto_report` (stop_conductor's default) runs without a prompt.
 *
 * NOTE: Never in {@link CONDUCTOR_ALLOWED_TOOLS} or {@link ANY_ALLOWED_TOOLS}.
 * The policy's `ask` rows still ask (manage_conductor's default): Claude
 * Code's ask rules win over an allow, and Codex's are left out of the
 * approved list (`asking`).
 */
export const ASSISTANT_ALLOWED_TOOLS = [
  "conductors_stop",
  "conductors_reset",
  "conductors_update",
  // FE-234: only the read. routines_create, routines_update and
  // routines_set_enabled are the locked `manage_routine` row (always asks):
  // the user's approval there is their consent to save or switch on a routine.
  "routines_list",
] as const;

/**
 * The control tools a routine run's process (FE-172) calls without a
 * prompt, on top of the {@link ANY_ALLOWED_TOOLS}.
 *
 * NOTE: Nobody watches a run, so a prompt would hang it until its timeout;
 * and each only sets when this run's own routine runs next, which the
 * app checks against the live run.
 */
export const ROUTINE_ALLOWED_TOOLS = [
  "schedule_next",
  "schedule_stop",
] as const;

/**
 * The control tools a process runs without asking: a conductor's or any
 * other's list (plus a routine run's own, or the Assistant's), `thread_read`
 * left out when `threadRead` is false (a CLI older than Lanework's floor,
 * FE-168/D2).
 */
function allowedTools(
  conductor: boolean,
  threadRead: boolean,
  routine: boolean,
  assistant = false,
): string[] {
  const tools: readonly string[] = conductor
    ? CONDUCTOR_ALLOWED_TOOLS
    : ANY_ALLOWED_TOOLS;
  return [
    ...tools,
    ...(routine ? ROUTINE_ALLOWED_TOOLS : []),
    ...(conductor && assistant ? ASSISTANT_ALLOWED_TOOLS : []),
  ].filter((tool) => threadRead || tool !== "thread_read");
}

/**
 * Claude Code's `--allowedTools` for a process with the control server: the
 * {@link CONDUCTOR_ALLOWED_TOOLS} on a conductor's (with the
 * {@link ASSISTANT_ALLOWED_TOOLS} on the project Assistant's), the
 * {@link ANY_ALLOWED_TOOLS} on any other (with the
 * {@link ROUTINE_ALLOWED_TOOLS} on a routine run's), under the
 * server's prefix.
 *
 * NOTE: An allow rule only skips the prompt in the asking modes; a deny
 * rule (a guarded lead's `--disallowedTools`, the user's settings) still
 * wins over it, so the two flags need no merging.
 */
export function claudeControlAllowArgs(
  conductor = false,
  threadRead = true,
  routine = false,
  assistant = false,
): string[] {
  const tools = allowedTools(conductor, threadRead, routine, assistant);
  if (!tools.length) return [];
  return [
    "--allowedTools",
    tools.map((tool) => `mcp__${CONTROL_SERVER}__${tool}`).join(","),
  ];
}

/**
 * Whether `text`, the turn a process is started for, is a conductor's: the
 * app wraps every conductor message, and every report and run update it
 * sends one, in one of these hidden blocks. A plain session's never is.
 */
export function isConductorTurn(text: string): boolean {
  return /^\s*<lanework_(conductor|sessions|chains|orchestration)\b/.test(text);
}

/** The control MCP shim, which the app installs under its home. */
export function controlShimPath(): string {
  return join(appHomeDir(), "bin", "lanework-control-mcp");
}

/**
 * The control shim for a process with this env, or null: only a process that
 * carries a conductor sessions token or a run control token gets it.
 */
export function controlMcpFor(
  env: Record<string, string | undefined>,
): string | null {
  if (!env[SESSIONS_ENV.token] && !env[CONTROL_ENV.token]) return null;
  // The app writes it at launch (`ensureControlMcpShim`); a copy that may
  // not (a DMG, an AppImage) attaches nothing rather than a server that
  // cannot start.
  const shim = controlShimPath();
  return existsSync(shim) ? shim : null;
}

/** The kit's MCP server name, the same as the user-config entry it overrides. */
export const KIT_SERVER = "lanework-kit";

/** How a process reaches the kit: this build's `lwk mcp`, on this app's home. */
export interface KitMcp {
  command: string;
  home: string;
}

/**
 * This build's `lwk mcp` for an agent process, or null when this build
 * carries no lwk binary (FE-158).
 *
 * The `lanework-kit` entry in the agents' user config runs the INSTALLED
 * app's shim, so a conversation started by the Preview (or any build but the
 * one the shim points at) would search through another app's kit.sock. The
 * app overrides that entry for the processes it starts with its own lwk,
 * whose socket is this app's home.
 *
 * NOTE: Since FE-161 lwk is the only kit, so an old `backend` in
 * `<app home>/kit.json` or `LANEWORK_KIT_BACKEND` no longer turns it off.
 */
export function kitMcpFor(
  home = appHomeDir(),
  command = lwkBinaryPath(),
): KitMcp | null {
  return existsSync(command) ? { command, home } : null;
}

/** The header a worker process sends the cloud board (BE-18). */
export const WORKER_ROLE_HEADER = "X-Lanework-Role";

/**
 * The command Claude Code runs (through its shell: `sh` on macOS and Linux,
 * `cmd.exe` on Windows) for a worker's board header. Its output is the
 * header object as JSON.
 */
export function workerHeadersHelper(
  platform: NodeJS.Platform = process.platform,
): string {
  const json = JSON.stringify({ [WORKER_ROLE_HEADER]: "worker" });
  // cmd.exe's `echo` prints the rest of the line as is, quotes included.
  return platform === "win32" ? `echo ${json}` : `printf '%s' '${json}'`;
}

/**
 * The user's cloud `lanework` entry for a worker process (BE-18): the same
 * entry with a `headersHelper` that asks for the worker role, or null to
 * leave the process on the user's entry (not HTTP, or a helper of its own).
 *
 * NOTE: A helper, never `headers`: Claude Code keys a server's stored OAuth
 * token on its name, type, url and `headers`, so a header written into the
 * entry would leave the worker without the user's sign-in. The helper's
 * output is merged into each request instead, and the key stays the user's.
 */
export function claudeWorkerEntry(
  entry: Record<string, unknown> | null,
  platform: NodeJS.Platform = process.platform,
): Record<string, unknown> | null {
  if (!entry || typeof entry.url !== "string" || entry.headersHelper)
    return null;
  if (entry.type !== "http" && entry.type !== "streamable-http") return null;
  return { ...entry, headersHelper: workerHeadersHelper(platform) };
}

/**
 * Claude Code's single `--mcp-config`: `lanework` (the local board shim, or
 * a worker's cloud entry, `claudeWorkerEntry`) and/or `lanework_control`
 * (the control shim). Claude takes one flag, so both go in one object; no
 * server at all gives no flag.
 *
 * A `worker`'s local shim (BE-18) is started with the worker role in its
 * env, as its cloud entry asks for it by header.
 *
 * The control entry's env uses Claude's `${VAR:-}` expansion, which keeps the
 * tokens out of the argument list.
 */
export function claudeMcpArgs(
  shim: string | null,
  control: string | null = null,
  kit: KitMcp | null = null,
  cloud: Record<string, unknown> | null = null,
  worker = false,
): string[] {
  if (!shim && !control && !kit && !cloud) return [];
  const mcpServers: Record<string, unknown> = {};
  // A server named as the user's entry replaces it for this process: the
  // board's (`lanework`, local or a worker's cloud entry) and the kit's.
  if (shim)
    mcpServers.lanework = {
      type: "stdio",
      command: shim,
      args: [],
      ...(worker ? { env: { [MCP_ROLE_ENV]: MCP_ROLE_WORKER } } : {}),
    };
  else if (cloud) mcpServers.lanework = cloud;
  if (kit)
    mcpServers[KIT_SERVER] = {
      type: "stdio",
      command: kit.command,
      args: ["mcp"],
      env: { LANEWORK_HOME: kit.home },
    };
  if (control)
    mcpServers[CONTROL_SERVER] = {
      type: "stdio",
      command: control,
      args: [],
      env: Object.fromEntries(CONTROL_FORWARD.map((k) => [k, `\${${k}:-}`])),
    };
  return ["--mcp-config", JSON.stringify({ mcpServers })];
}

/**
 * An ACP agent's per-session `mcpServers` (BE-25/D10): the local board shim
 * (with the worker role on a `worker`'s), the kit, and the control shim, all
 * over stdio, the transport every ACP agent must take. Each goes in the
 * `session/new` (or `session/resume`) of one conversation only; the
 * agent's own config is never touched.
 *
 * The control entry carries the variables the shim reads BY VALUE: ACP's
 * stdio entry has no way to name variables to inherit. They travel on the
 * agent's stdin, never on an argument list, and only those `env` holds.
 *
 * NOTE: A cloud board has no stdio form (it is HTTP with the agent's own
 * OAuth sign-in), so `shim` null sends no board server: the agent then has
 * the board only through the user's own MCP config.
 */
export function acpMcpServers(options: {
  shim: string | null;
  worker?: boolean;
  control: string | null;
  env: Record<string, string | undefined>;
  kit: KitMcp | null;
}): McpServer[] {
  const servers: McpServer[] = [];
  if (options.shim)
    servers.push({
      name: "lanework",
      command: options.shim,
      args: [],
      env: options.worker
        ? [{ name: MCP_ROLE_ENV, value: MCP_ROLE_WORKER }]
        : [],
    });
  if (options.kit)
    servers.push({
      name: KIT_SERVER,
      command: options.kit.command,
      args: ["mcp"],
      env: [{ name: "LANEWORK_HOME", value: options.kit.home }],
    });
  if (options.control)
    servers.push({
      name: CONTROL_SERVER,
      command: options.control,
      args: [],
      env: CONTROL_FORWARD.flatMap((name) => {
        const value = options.env[name];
        return value ? [{ name, value }] : [];
      }),
    });
  return servers;
}

/**
 * The control tools an ACP agent's process may run without asking, by MCP
 * name (`mcp__lanework_control__<tool>`): the same list Claude's
 * `--allowedTools` gets (see {@link claudeControlAllowArgs}). ACP has no
 * way to approve a tool up front, so the engine answers these itself.
 */
export function acpControlAllowed(
  conductor = false,
  routine = false,
  assistant = false,
  asking: readonly string[] = [],
): string[] {
  return allowedTools(conductor, true, routine, assistant)
    .filter((tool) => !asking.includes(tool))
    .map((tool) => `mcp__${CONTROL_SERVER}__${tool}`);
}

/**
 * Codex's `-c` override for the control shim. Codex starts MCP servers with a
 * cleared environment; `env_vars` names the variables it copies from its own.
 *
 * A `conductor`'s process approves the {@link CONDUCTOR_ALLOWED_TOOLS}
 * up front, any other the {@link ANY_ALLOWED_TOOLS} (a routine run's
 * also the {@link ROUTINE_ALLOWED_TOOLS}), as Claude's
 * `--allowedTools` does: Codex takes an `approval_mode` per MCP tool
 * (`approve` skips the prompt). Every other tool keeps Codex's default, so
 * `sessions_answer` asks as the session's policy says.
 *
 * `asking` (FE-206) are the project Assistant's control tools its policy
 * asks before: never approved up front on its process. `assistant`
 * (BE-21): the process is the Assistant's, which also approves the
 * {@link ASSISTANT_ALLOWED_TOOLS} its policy does not ask before.
 */
export function codexControlArgs(
  control: string,
  conductor = false,
  threadRead = true,
  routine = false,
  asking: readonly string[] = [],
  assistant = false,
): string[] {
  const allowed = allowedTools(
    conductor,
    threadRead,
    routine,
    assistant,
  ).filter((tool) => !asking.includes(tool));
  const tools = allowed.length
    ? `,tools={${allowed.map((tool) => `${tool}={approval_mode="approve"}`).join(",")}}`
    : "";
  return [
    "-c",
    `mcp_servers.${CONTROL_SERVER}={command=${JSON.stringify(control)},args=[],env_vars=${JSON.stringify([...CONTROL_FORWARD])}${tools}}`,
  ];
}

/**
 * Codex's `-c` override for the kit (FE-158): the whole `lanework-kit` table,
 * so the user's entry is replaced for this process, not merged into.
 */
export function codexKitArgs(kit: KitMcp): string[] {
  return [
    "-c",
    `mcp_servers.${KIT_SERVER}={command=${JSON.stringify(kit.command)},args=["mcp"],env={LANEWORK_HOME=${JSON.stringify(kit.home)}}}`,
  ];
}

/**
 * Codex's `-c` overrides for the local server.
 *
 * NOTE: Codex MERGES an override into the configured table, and refuses a
 * `lanework` with both the cloud `url` and a `command`. So the cloud entry is
 * switched off for this process and the local one runs beside it as
 * `lanework_local`. Switching off an entry that is not there is refused
 * too, so that override is sent only when the config has one.
 *
 * A `worker`'s (BE-18) runs with the worker role in its env.
 */
export function codexMcpArgs(
  shim: string,
  configured: boolean,
  worker = false,
): string[] {
  const env = worker
    ? `,env={${MCP_ROLE_ENV}=${JSON.stringify(MCP_ROLE_WORKER)}}`
    : "";
  return [
    ...(configured ? ["-c", "mcp_servers.lanework.enabled=false"] : []),
    "-c",
    `mcp_servers.lanework_local={command=${JSON.stringify(shim)},args=[]${env}}`,
  ];
}

/**
 * Codex's `-c` override that asks the cloud board for the worker role
 * (BE-18). Codex merges it into the configured `lanework` table, so the url
 * and the stored OAuth token (keyed on the name and url only) are kept.
 */
export function codexWorkerArgs(): string[] {
  return [
    "-c",
    `mcp_servers.lanework.http_headers={${JSON.stringify(WORKER_ROLE_HEADER)}="worker"}`,
  ];
}

/**
 * Codex's `-c` override that tells it `hint` as developer instructions
 * (BE-01). Only for a config without `developer_instructions` of its own:
 * an override replaces the user's, it does not add to it.
 */
export function codexHintArgs(hint: string): string[] {
  return ["-c", `developer_instructions=${JSON.stringify(hint)}`];
}

/**
 * Which Lanework board this conversation's project is, told to the agent at
 * start: the app knows it, so the agent need not find it from `git remote`
 * (which a repo with no origin cannot answer) or ask.
 */
export function boardHint(board: { id: string; name: string }): string {
  return `Lanework: this conversation runs in the project ${JSON.stringify(board.name)}; its Lanework board is board_id ${JSON.stringify(board.id)}. Use that board for every Lanework board tool; do not look it up from git remote or ask which board.`;
}

/**
 * BE-51 (FE-244 D14): how to put a choice or an approval to the user, by
 * the harness's own ask tool when it has one. Not on a routine's run, which
 * nobody watches.
 */
export function askToolHint(tool: string | null): string {
  const how = tool
    ? `ask with your ${tool} tool: at most 4 questions a turn, the recommended option first and marked as recommended. Never end a reply on "see below" instead.`
    : "list every option in full in your reply, the recommended one first and marked as recommended.";
  return `Lanework: when you need the user to choose or approve something, ${how}`;
}

/** The hints a process starts with, joined; null when there are none. */
export function joinHints(...hints: (string | null)[]): string | null {
  const kept = hints.filter((hint): hint is string => !!hint);
  return kept.length ? kept.join("\n\n") : null;
}
