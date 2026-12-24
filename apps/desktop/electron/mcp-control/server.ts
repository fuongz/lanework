// The lanework-control MCP server (FE-155): MCP over stdio, newline-delimited
// JSON-RPC 2.0, serving one tool per `lanework-control` action
// (`CONTROL_TOOLS` in `@lanework/contracts`, with the desktop's additions in
// `./tools.ts`), so an agent the app started can
// drive its sessions, memory and orchestration run without a shell.
//
// - Who may call what comes from this process's env, set by the app on the
//   conversation it started: `LANEWORK_SESSIONS_TOKEN` (`SESSIONS_ENV.token`)
//   serves the conductor tools and the `any` ones; `LANEWORK_CONTROL_TOKEN`
//   (`CONTROL_ENV.token`) the lead's run tools. Neither: no tools at all.
//   `LANEWORK_CONTROL_AS` narrows the sessions token: `conductor` adds the
//   conductor tools, `routine` (FE-172) the loop's schedule_* ones,
//   `assistant` (BE-21) both the conductor tools and the Assistant's own.
// - Registered for an OpenCode folder (`LANEWORK_SESSIONS_VIA=opencode`,
//   BE-31), one process serves every session there: each call sends the
//   folder's token with the session id OpenCode put in its `_meta`, and the
//   app answers only a conductor's session it bound in that folder.
// - A call is checked against the contract's shape (`checkShape`, as
//   lanework-kit does), then sent through `../control/client.ts` exactly as
//   the CLI sends it: sessions actions with the sessions token, run actions
//   with the control token. The app's parsers stay the judge.
// - Hand-rolled: no SDK or zod at run time.
// - A refused or failed call answers `isError: true` with the server's
//   message, never a JSON-RPC error; only an unknown method or tool is one.
//
// NOTE: stdout is the protocol channel. Nothing else may be written to it;
// logs go to stderr. No Electron here: it runs as `ELECTRON_RUN_AS_NODE=1`.
import { randomUUID } from "node:crypto";
import type { ControlToolContract } from "@lanework/contracts";
import {
  isSessionAction,
  OPENCODE_CONTROL,
  opencodeCallerToken,
  SESSIONS_ENV,
} from "../../shared/conductor-sessions";
import { CONTROL_ENV } from "../../shared/orchestration";
import { type ControlCall, requestControl } from "../control/client";
import { checkShape, InvalidParams } from "../mcp-local/schema";
import {
  failure,
  INVALID_PARAMS,
  McpRpcSession,
  RpcError,
  serveStdioMcp,
  text,
  toolEntry,
} from "../mcp-shared/json-rpc";
import { desktopControlTool, desktopControlToolsFor } from "./tools";

export {
  handleLine,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcResponse,
} from "../mcp-shared/json-rpc";

export const SERVER_NAME = "lanework-control";
const SERVER_VERSION = "0.1.0";

// Literals: they sit in the agent's cached prompt prefix.
const INSTRUCTIONS_CONDUCTOR =
  "lanework-control reaches the Lanework app that started this conversation: sessions_* start and follow separate sessions of your own, memory_* keep what you know of this project across conversations, conductors_create saves a conductor. Lanework tells you when a session's turn ends; do not poll.";
const INSTRUCTIONS_LEAD =
  "lanework-control reaches the Lanework app that runs this orchestration: run_list, then run_delegate workers, then end your turn. Lanework sends you a turn when a task needs you; unblock it with run_respond or run_answer, steer or message it, run_review it, and run_finish once every task is reviewed or cancelled. Never loop on run_wait.";
const INSTRUCTIONS_ASSISTANT =
  "lanework-control reaches the Lanework app that started this conversation: sessions_* start and follow separate sessions of your own, memory_* keep what you know of this project across conversations, conductors_* manage this project's conductors, routines_* define its scheduled routines, which the user approves and which stay Off until they ask. Lanework tells you when a session's turn ends; do not poll.";
const INSTRUCTIONS_BOTH =
  "lanework-control reaches the Lanework app that started this conversation: sessions_* start and follow separate sessions of your own, memory_* keep what you know of this project across conversations, conductors_create saves a conductor. As this run's lead: run_list, then run_delegate workers, then end your turn. Lanework sends you a turn when a task or session needs you; do not poll, and never loop on run_wait.";
const INSTRUCTIONS_ANY =
  "lanework-control reaches the Lanework app that started this conversation: conductors_create saves a conductor, models_list lists the models a task may name, thread_read reads back the turns a handoff left out.";
const INSTRUCTIONS_ROUTINE =
  "lanework-control reaches the Lanework app that runs this routine: near the end of the run, call schedule_next once with when it should run next (minutes, and a short reason), or schedule_stop when the work it watches is done. thread_read reads back the turns a handoff left out.";
const INSTRUCTIONS_NONE =
  "lanework-control is unavailable here: only a conversation the Lanework app started has its credentials, so this server offers no tools.";

/** The env this server reads; the app sets it on the conversation. */
export interface ControlEnv {
  endpoint: string | null;
  sessionsToken: string | null;
  controlToken: string | null;
  /**
   * The app registered this server for an OpenCode folder (BE-31): its
   * sessions token is the folder's, and each call adds the OpenCode session
   * that made it (`_meta`), or is refused.
   */
  opencode: boolean;
  /**
   * The app says this is a conductor's process (`LANEWORK_CONTROL_AS`). Every
   * conversation it starts holds a sessions token, so the token alone does
   * not.
   */
  conductor: boolean;
  /**
   * The app says this is a self-paced routine run's process
   * (`LANEWORK_CONTROL_AS=routine`, FE-172): it may set its loop's pace.
   */
  routine: boolean;
  /**
   * The app says this is the project Assistant's process
   * (`LANEWORK_CONTROL_AS=assistant`, BE-21): it also manages the project's
   * conductors.
   */
  assistant: boolean;
}

/** {@link ControlEnv} from `env`; an empty value counts as unset. */
export function controlEnvOf(env: NodeJS.ProcessEnv): ControlEnv {
  return {
    endpoint: env[CONTROL_ENV.endpoint] || null,
    sessionsToken: env[SESSIONS_ENV.token] || null,
    controlToken: env[CONTROL_ENV.token] || null,
    opencode: env[OPENCODE_CONTROL.via] === "opencode",
    conductor: env.LANEWORK_CONTROL_AS === "conductor",
    routine: env.LANEWORK_CONTROL_AS === "routine",
    assistant: env.LANEWORK_CONTROL_AS === "assistant",
  };
}

/**
 * Which tools this process gets: none without a sessions or control token;
 * the conductor's only on a conductor's process or a lead's (a lead is a
 * conductor leading a run); the `any` ones (conductors_create, models_list)
 * on every conversation the app started; the routine's (schedule_next,
 * schedule_stop) on a routine run's process only (FE-172); the Assistant's
 * (conductors_stop, conductors_reset, conductors_update, and routines_*
 * (FE-234)) on its process only (BE-21). The Assistant is also a conductor, so it gets both.
 *
 * NOTE: The role only lists the tools; the app still checks each call
 * against the live run, so a forged env gains nothing.
 */
export function controlRolesOf(env: ControlEnv): {
  conductor: boolean;
  lead: boolean;
  routine: boolean;
  assistant: boolean;
} | null {
  if (env.sessionsToken === null && env.controlToken === null) return null;
  const lead = env.controlToken !== null;
  return {
    conductor:
      env.sessionsToken !== null && (env.conductor || env.assistant || lead),
    lead,
    routine: env.sessionsToken !== null && env.routine,
    assistant: env.sessionsToken !== null && env.assistant,
  };
}

export interface ControlSessionOptions {
  /** The env to read; `process.env` when unset. */
  env?: NodeJS.ProcessEnv;
  /** How a call reaches the app; `requestControl` when unset. */
  request?: typeof requestControl;
}

/** One server session. Transport-free, so a test can drive it directly. */
export class ControlMcpSession extends McpRpcSession {
  readonly #env: ControlEnv;
  readonly #tools: ControlToolContract[];
  readonly #request: typeof requestControl;

  constructor(options: ControlSessionOptions = {}) {
    super();
    this.#env = controlEnvOf(options.env ?? process.env);
    const roles = controlRolesOf(this.#env);
    this.#tools = roles ? desktopControlToolsFor(roles) : [];
    this.#request = options.request ?? requestControl;
  }

  protected serverInfo() {
    return { name: SERVER_NAME, version: SERVER_VERSION };
  }

  // The client says nothing that changes this server's answer: the tools and
  // text come from this process's env alone.
  protected instructions(): string {
    const roles = controlRolesOf(this.#env);
    if (!roles) return INSTRUCTIONS_NONE;
    if (roles.conductor && roles.lead) return INSTRUCTIONS_BOTH;
    if (roles.lead) return INSTRUCTIONS_LEAD;
    if (roles.assistant) return INSTRUCTIONS_ASSISTANT;
    if (roles.conductor) return INSTRUCTIONS_CONDUCTOR;
    if (roles.routine) return INSTRUCTIONS_ROUTINE;
    return INSTRUCTIONS_ANY;
  }

  protected toolList(): unknown[] {
    return this.#tools.map((tool) => toolEntry(tool, false));
  }

  protected callTool(
    params: Record<string, unknown>,
  ): Promise<unknown> | unknown {
    const name = String(params.name);
    const tool = desktopControlTool(name);
    // A tool this conversation was not given is as unknown as a typo.
    if (!tool || !this.#tools.includes(tool))
      throw new RpcError(INVALID_PARAMS, `unknown tool ${name}`);
    let input: Record<string, unknown>;
    try {
      input = checkShape(tool, params.arguments);
    } catch (error) {
      if (error instanceof InvalidParams) return failure(error.message);
      throw error;
    }
    // As the CLI picks it per action: a conversation's own actions carry the
    // sessions token, a run's the control token.
    const sessions = isSessionAction(tool.action);
    let token = sessions ? this.#env.sessionsToken : this.#env.controlToken;
    // BE-31: the folder's token alone answers nothing; the app looks up the
    // session OpenCode says made the call. None said: refused here.
    if (token && sessions && this.#env.opencode) {
      const session = opencodeSessionOf(params._meta);
      if (!session)
        return failure(
          "OpenCode did not say which session made this call, so Lanework refused it.",
        );
      token = opencodeCallerToken(token, session);
    }
    if (!this.#env.endpoint)
      return failure(
        "No Lanework control connection. Only a conversation the Lanework app started can use lanework-control.",
      );
    if (!token)
      return failure(
        sessions
          ? "No Lanework sessions credential. Start the conversation from Lanework."
          : "No Lanework control credential. Only the lead of an approved orchestration run can use this.",
      );
    const call: ControlCall = {
      action: tool.action,
      input,
      requestId: randomUUID(),
    };
    return this.#request(this.#env.endpoint, token, call).then(
      (output) => {
        if (output.ok) return text(output.result ?? null);
        const message =
          typeof output.error === "string" ? output.error : "Lanework refused";
        // NOTE: `requestControl` adds `retryWith` (the CLI's flag) only when
        // the run may have applied the call. A tool call has no request id
        // to pass back, so say what to do instead.
        if (output.retryWith === undefined) return failure(message);
        return failure(message, {
          outcome: "unknown",
          hint: "The app may have applied this call. Check the current state (run_list, run_get or sessions_list) before calling it again.",
        });
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `lanework-control mcp: ${name} failed: ${message}\n`,
        );
        return failure(message);
      },
    );
  }
}

/** The calling OpenCode session's id in a call's `_meta`, or null. */
function opencodeSessionOf(meta: unknown): string | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const id = (meta as Record<string, unknown>)[OPENCODE_CONTROL.meta];
  return typeof id === "string" && id ? id : null;
}

interface RunOptions extends ControlSessionOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/** Serve lanework-control on stdio until stdin closes and every call answered. */
export function runControlMcpServer(options: RunOptions = {}): Promise<void> {
  return serveStdioMcp({
    session: new ControlMcpSession(options),
    logPrefix: "lanework-control mcp",
    input: options.input,
    output: options.output,
  });
}
