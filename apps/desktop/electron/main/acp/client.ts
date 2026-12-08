// A reusable Agent Client Protocol (ACP) client over stdio (BE-25): one
// agent process, spoken to as JSON-RPC 2.0, one JSON object per line.
//
// - `initialize` advertises what this client does: no terminal, no file
//   writes, and file reads only when the caller serves them. The agent's
//   `protocolVersion` is informational: Lanework speaks v1 whatever number
//   comes back (an agent may report a newer one with the v1 reply shape).
// - `authenticate`, then `session/new`, `session/resume` or `session/load`,
//   `session/prompt` (answered when the turn ends), `session/cancel` (a
//   notification) and `session/set_config_option`.
// - The agent's `session/update` notifications are read leniently
//   (`schema.ts`) and handed on; an unknown kind is kept as unknown.
// - The agent's `session/request_permission` goes to the caller, whose
//   answer is sent back. Any other request of the agent's is refused.
//
// Nothing here knows a particular agent, and nothing imports Electron.
import { type ChildProcess, spawn as spawnChild } from "node:child_process";
import {
  type Json,
  JsonRpcConnection,
  RPC_ERRORS,
  RpcError,
  record,
} from "./json-rpc";
import {
  ACP_PROTOCOL_VERSION,
  type ClientCapabilities,
  type ContentBlock,
  type InitializeResult,
  type McpServer,
  type PermissionOutcome,
  type PermissionRequestParams,
  type PromptResult,
  readInitialize,
  readPermissionRequest,
  readPromptResult,
  readSessionSetup,
  readSessionUpdate,
  type SessionSetup,
  type SessionUpdate,
} from "./schema";

/** How to start the agent. The caller builds the whole environment. */
export interface AcpLaunch {
  command: string;
  args: string[];
  cwd: string;
  /** The child's whole environment: nothing of this process's is added. */
  env: Record<string, string>;
  /** A test seam. */
  spawn?: typeof spawnChild;
}

/** What the client hands its caller. */
export interface AcpHandlers {
  /** A `session/update` of `sessionId`. */
  update?: (sessionId: string, update: SessionUpdate) => void;
  /**
   * The agent asks before acting. Resolve with the option picked, or
   * `cancelled`; a throw answers `cancelled` too.
   */
  permission?: (
    request: PermissionRequestParams,
    id: number | string,
  ) => Promise<PermissionOutcome>;
  /**
   * `fs/read_text_file`, only when advertised; absent, the request is
   * refused.
   */
  readTextFile?: (params: Json) => Promise<{ content: string }>;
  /** A line the agent wrote on stderr. */
  stderr?: (line: string) => void;
  /** The process ended, however it ended. */
  exit?: (why: string) => void;
}

/** One request's wait: how long `session/new` and the like may take. */
const SETUP_TIMEOUT_MS = 120_000;

/** One ACP agent process and the connection to it. */
export class AcpClient {
  readonly child: ChildProcess;
  private readonly rpc: JsonRpcConnection;
  private stderrTail = "";
  /** Resolves once the process has exited. */
  readonly exited: Promise<string>;
  private gone: string | null = null;

  constructor(
    launch: AcpLaunch,
    private readonly handlers: AcpHandlers = {},
  ) {
    const spawn = launch.spawn ?? spawnChild;
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    if (!child.stdout || !child.stdin)
      throw new Error("The agent could not be started.");
    this.rpc = new JsonRpcConnection(child.stdout, child.stdin);
    this.rpc.handleNotifications((method, params) =>
      this.onNotification(method, params),
    );
    this.rpc.handleRequests((method, params, id) =>
      this.onRequest(method, params, id),
    );
    child.stderr?.setEncoding("utf8");
    let pending = "";
    child.stderr?.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4096);
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      if (pending.length > 64 * 1024) pending = "";
      for (const line of lines) if (line.trim()) this.handlers.stderr?.(line);
    });
    this.exited = new Promise((resolve) => {
      const done = (code: number | null, signal: string | null) => {
        if (this.gone !== null) return;
        this.gone =
          this.lastError() ??
          `The agent stopped (${signal ?? `exit ${code ?? "?"}`}).`;
        this.rpc.close(new Error(this.gone));
        this.handlers.exit?.(this.gone);
        resolve(this.gone);
      };
      child.once("exit", done);
      child.once("error", (error) => {
        this.stderrTail += `\n${error.message}`;
        done(null, null);
      });
    });
  }

  /** The process's id while it runs. */
  get pid(): number | null {
    return this.gone === null ? (this.child.pid ?? null) : null;
  }

  /** Whether the process still runs. */
  alive(): boolean {
    return this.gone === null;
  }

  /** The last line the agent wrote on stderr that reads as an error. */
  lastError(): string | null {
    return (
      this.stderrTail
        .trim()
        .split("\n")
        .filter(
          (line) => line.trim() && !/\b(WARN|INFO|DEBUG|TRACE)\b/i.test(line),
        )
        .at(-1)
        ?.trim()
        .slice(0, 300) || null
    );
  }

  /** Introduce the client. Lanework speaks v1 whatever the agent reports. */
  async initialize(
    clientInfo: { name: string; title: string; version: string },
    capabilities: ClientCapabilities,
  ): Promise<InitializeResult> {
    return readInitialize(
      await this.rpc.request(
        "initialize",
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: capabilities,
          clientInfo,
        },
        SETUP_TIMEOUT_MS,
      ),
    );
  }

  /** Sign in with one of the agent's methods. */
  async authenticate(methodId: string, timeoutMs = 60_000): Promise<void> {
    await this.rpc.request("authenticate", { methodId }, timeoutMs);
  }

  /** Open a new session in `cwd`. */
  async newSession(params: {
    cwd: string;
    mcpServers: McpServer[];
    meta?: Json;
  }): Promise<SessionSetup & { sessionId: string }> {
    const setup = readSessionSetup(
      await this.rpc.request(
        "session/new",
        {
          cwd: params.cwd,
          mcpServers: params.mcpServers,
          ...(params.meta ? { _meta: params.meta } : {}),
        },
        SETUP_TIMEOUT_MS,
      ),
    );
    if (!setup.sessionId)
      throw new Error("The agent did not name the session.");
    return { ...setup, sessionId: setup.sessionId };
  }

  /**
   * Open an earlier session again: `session/resume` (no replay) when
   * `replay` is false, else `session/load`, which replays it as updates.
   */
  async openSession(params: {
    sessionId: string;
    cwd: string;
    mcpServers: McpServer[];
    replay: boolean;
    meta?: Json;
  }): Promise<SessionSetup> {
    const setup = readSessionSetup(
      await this.rpc.request(
        params.replay ? "session/load" : "session/resume",
        {
          sessionId: params.sessionId,
          cwd: params.cwd,
          mcpServers: params.mcpServers,
          ...(params.meta ? { _meta: params.meta } : {}),
        },
        SETUP_TIMEOUT_MS,
      ),
    );
    return { ...setup, sessionId: params.sessionId };
  }

  /** Set one of the session's config options (`model`, a mode). */
  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<SessionSetup> {
    return readSessionSetup(
      await this.rpc.request(
        "session/set_config_option",
        { sessionId, configId, value },
        SETUP_TIMEOUT_MS,
      ),
    );
  }

  /**
   * Send a prompt; answers when the agent ends the turn (or, for an agent
   * that steers with a second prompt, when it hands the turn to it).
   */
  async prompt(
    sessionId: string,
    prompt: ContentBlock[],
    meta?: Json,
  ): Promise<PromptResult> {
    return readPromptResult(
      await this.rpc.request(
        "session/prompt",
        { sessionId, prompt, ...(meta ? { _meta: meta } : {}) },
        null,
      ),
    );
  }

  /**
   * Ask the agent to end the session's running turn. A notification: the
   * turn's `session/prompt` answers `cancelled` once it has.
   *
   * @throws When the process is gone.
   */
  cancel(sessionId: string): void {
    this.rpc.notify("session/cancel", { sessionId });
  }

  /** Call a method this client has no helper for. */
  request(method: string, params: Json, timeoutMs: number | null = 60_000) {
    return this.rpc.request(method, params, timeoutMs);
  }

  /** End the process: SIGTERM, then SIGKILL after `graceMs`, and wait. */
  async close(graceMs = 3_000): Promise<void> {
    if (this.gone !== null) return;
    this.child.stdin?.end();
    this.child.kill("SIGTERM");
    const killer = setTimeout(() => this.child.kill("SIGKILL"), graceMs);
    await this.exited;
    clearTimeout(killer);
  }

  /** Signal the process to end, without waiting. */
  kill(): void {
    if (this.gone === null) this.child.kill("SIGTERM");
  }

  private onNotification(method: string, params: Json): void {
    if (method !== "session/update") return;
    const sessionId =
      typeof params.sessionId === "string" ? params.sessionId : null;
    if (!sessionId) return;
    this.handlers.update?.(sessionId, readSessionUpdate(params.update));
  }

  private async onRequest(
    method: string,
    params: Json,
    id: number | string,
  ): Promise<unknown> {
    if (method === "session/request_permission") {
      const request = readPermissionRequest(params);
      if (!request || !this.handlers.permission)
        return { outcome: { outcome: "cancelled" } };
      const outcome = await this.handlers
        .permission(request, id)
        .catch((): PermissionOutcome => ({ outcome: "cancelled" }));
      return { outcome };
    }
    if (method === "fs/read_text_file" && this.handlers.readTextFile)
      return this.handlers.readTextFile(record(params));
    throw new RpcError(
      RPC_ERRORS.methodNotFound,
      `Unsupported method: ${method}`,
    );
  }
}
