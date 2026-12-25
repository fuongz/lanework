// The offline Lanework MCP server: MCP over stdio, newline-delimited JSON-RPC
// 2.0, serving the board tools against the local SQLite board.
//
// - Hand-rolled: `@modelcontextprotocol/sdk` and zod are not dependencies of
//   the desktop app, and this entry runs under the app's own Node
//   (`ELECTRON_RUN_AS_NODE=1`) and the plugin's `lanework mcp`, where nothing
//   can be installed. A tools-only server needs little: `initialize`,
//   `notifications/initialized`, `ping`, `tools/list`, `tools/call`.
// - A tool that fails answers `isError: true` with the reason, never a crash
//   and never a JSON-RPC error: an agent reads the text and corrects its call.
//   Only a malformed request (unknown method, unknown tool) is a protocol
//   error.
//
// NOTE: stdout is the protocol channel. Nothing else may be written to it;
// logs go to stderr.
import { hostname } from "node:os";
import {
  BOARD_INSTRUCTIONS,
  ROLE_WORKER_INSTRUCTIONS,
  ROLE_WORKER_TOOLS,
} from "@lanework/contracts";
import { MCP_ROLE_ENV, MCP_ROLE_WORKER } from "../../shared/mcp-role";
import {
  type LocalStore,
  LocalStoreError,
  type OpenOptions,
  openLocalStore,
} from "../local-store/index";
import {
  INVALID_PARAMS,
  McpRpcSession,
  RpcError,
  serveStdioMcp,
  text,
  toolEntry,
} from "../mcp-shared/json-rpc";
import { checkShape, InvalidParams } from "./schema";
import { notesOf, TOOLS, type ToolContext } from "./tools";

export {
  handleLine,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcResponse,
} from "../mcp-shared/json-rpc";

export const SERVER_NAME = "lanework";
const SERVER_VERSION = "0.1.0";

/**
 * The board rules, word for word as the cloud server sends them: one text in
 * @lanework/contracts, so the two servers cannot drift. The parity check
 * holds this server to it.
 */
const INSTRUCTIONS = BOARD_INSTRUCTIONS;

/**
 * Which toolset a session serves: `worker` (a session a conductor or the
 * Assistant started, a run worker) gets the contract's worker tools and
 * text, as the cloud's worker role does; anything else, unset included, the
 * full board.
 */
export type McpRole = "full" | "worker";

/** The role `value` (the {@link MCP_ROLE_ENV} value) names. */
export function mcpRoleOf(value: string | undefined): McpRole {
  return value === MCP_ROLE_WORKER ? "worker" : "full";
}

/** The worker role's tools, in the contract's order. */
const WORKER_TOOLS = ROLE_WORKER_TOOLS.flatMap((name) =>
  TOOLS.filter((tool) => tool.name === name),
);

/** `claude-code`, `codex`, … — the slug a checkpoint is signed with. */
function agentSlug(clientName: unknown): string {
  const name = typeof clientName === "string" ? clientName.toLowerCase() : "";
  if (name.includes("codex")) return "codex";
  if (name.includes("claude")) return "claude-code";
  const slug = name.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.slice(0, 40) || "agent";
}

/** The tools `role` serves. */
function toolsFor(role: McpRole) {
  return role === "worker" ? WORKER_TOOLS : TOOLS;
}

/**
 * One server session: the store connection it writes through, and what the
 * client said about itself. Transport-free, so a test can drive it directly.
 */
export class LocalMcpSession extends McpRpcSession {
  readonly store: LocalStore;
  readonly role: McpRole;
  #agent = "agent";
  readonly #host = hostname();

  constructor(store: LocalStore, role: McpRole = "full") {
    super();
    this.store = store;
    this.role = role;
  }

  protected serverInfo() {
    return { name: SERVER_NAME, version: SERVER_VERSION };
  }

  /**
   * The board rules for this role; and the slug this checkpoint will be
   * signed with, kept from what the client said about itself.
   */
  protected instructions(clientInfo: unknown): string {
    const client = clientInfo as { name?: unknown } | undefined;
    this.#agent = agentSlug(client?.name);
    return this.role === "worker" ? ROLE_WORKER_INSTRUCTIONS : INSTRUCTIONS;
  }

  protected toolList(): unknown[] {
    return toolsFor(this.role).map((tool) =>
      toolEntry(tool, tool.name === "delete_review"),
    );
  }

  /**
   * The board tools answer at once. A tool whose `run` returns a promise
   * answers later; such a reply may overtake an earlier one, which JSON-RPC
   * allows (ids pair them). None does since `search_sessions` moved to
   * lanework-kit (FE-152); the path stays for one that reads the disk.
   */
  protected callTool(params: Record<string, unknown>) {
    // A tool outside the role is unknown, as on the cloud's worker role.
    const tool = toolsFor(this.role).find(
      (entry) => entry.name === params.name,
    );
    if (!tool)
      throw new RpcError(INVALID_PARAMS, `unknown tool ${String(params.name)}`);
    const ctx: ToolContext = {
      store: this.store,
      agent: this.#agent,
      host: this.#host,
    };
    const failed = (error: unknown) => {
      if (error instanceof LocalStoreError)
        return text({ error: error.code, message: error.message }, true);
      if (error instanceof InvalidParams)
        return text({ error: "invalid", message: error.message }, true);
      // A SQLite error (busy past the timeout, disk full): still an answer.
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`lanework mcp: ${tool.name} failed: ${message}\n`);
      return text({ error: "internal", message }, true);
    };
    try {
      const result: unknown = tool.run(checkShape(tool, params.arguments), ctx);
      if (result instanceof Promise)
        return result.then((value) => answer(value), failed);
      return answer(result);
    } catch (error) {
      return failed(error);
    }
  }
}

/** A tool's JSON answer, then any text blocks it asks to carry after it. */
function answer(value: unknown) {
  const reply = text(value);
  const notes = notesOf(value);
  if (notes.length === 0) return reply;
  return {
    ...reply,
    content: [
      ...reply.content,
      ...notes.map((note) => ({ type: "text", text: note })),
    ],
  };
}

interface RunOptions extends OpenOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  /** The toolset served; default {@link MCP_ROLE_ENV}'s (BE-18). */
  role?: McpRole;
}

/**
 * Serve MCP on stdio until stdin closes. Opens the local board at `path`
 * (default `~/.lanew/data.sqlite`, following `LANEWORK_HOME`), with the
 * toolset `role` names.
 */
export async function runLocalMcpServer(
  options: RunOptions = {},
): Promise<void> {
  // `async` on purpose: a store that cannot be opened rejects the promise
  // instead of throwing, so the entry's `.catch` prints the message.
  const store = openLocalStore({
    path: options.path,
    busyTimeoutMs: options.busyTimeoutMs,
  });
  return serveStdioMcp({
    session: new LocalMcpSession(
      store,
      options.role ?? mcpRoleOf(process.env[MCP_ROLE_ENV]),
    ),
    logPrefix: "lanework mcp",
    onSettled: () => store.close(),
    input: options.input,
    output: options.output,
  });
}
