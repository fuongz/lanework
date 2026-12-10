// The JSON-RPC 2.0 / MCP plumbing the offline servers share: the message
// frame, the `initialize`/`ping`/`tools` method skeleton, line handling and
// the stdio loop. `mcp-local` (the board) and `mcp-control` (the app control)
// each keep only their own tools and role rules here.
//
// NOTE: Every server bundling this runs under `ELECTRON_RUN_AS_NODE=1`: no
// Electron import, and nothing may be written to stdout outside the protocol
// lines — logs go to stderr.
import { type ToolContract, toolInputSchema } from "@lanework/contracts";

export type JsonRpcId = string | number | null;

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: unknown;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
}

/** A session `handleLine` can drive: any object answering one message. */
export interface JsonRpcHandler {
  handle(message: unknown): JsonRpcResponse | Promise<JsonRpcResponse> | null;
}

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;

/** A method or tool the server refuses at the protocol level. */
export class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** What we answer when a client asks for a version we do not know. */
export const LATEST_PROTOCOL_VERSION = "2025-06-18";
export const KNOWN_PROTOCOL_VERSIONS = [
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
];

/** One MCP text content block; `isError` marks a refused or failed call. */
export function text(value: unknown, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    ...(isError ? { isError: true } : {}),
  };
}

/** A failed call as an `isError: true` answer, never a JSON-RPC error. */
export function failure(message: string, extra: Record<string, unknown> = {}) {
  return text({ error: message, ...extra }, true);
}

/** One `tools/list` entry: the contract's shape and name, plus annotations. */
export function toolEntry(tool: ToolContract, destructiveHint: boolean) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: toolInputSchema(tool),
    annotations: {
      readOnlyHint: tool.readOnly,
      destructiveHint,
      openWorldHint: false,
    },
  };
}

/**
 * One server session's JSON-RPC frame: `handle` parses the message, and
 * {@link McpRpcSession.dispatch} answers the methods every MCP client calls
 * before any tool. A server supplies its tools and its own `initialize` text.
 */
export abstract class McpRpcSession {
  /** The answer to one message, or null for a notification. */
  handle(message: unknown): JsonRpcResponse | Promise<JsonRpcResponse> | null {
    if (
      typeof message !== "object" ||
      message === null ||
      Array.isArray(message)
    )
      return this.#error(null, INVALID_REQUEST, "not a JSON-RPC request");
    const { id, method, params } = message as JsonRpcMessage;
    const isNotification = id === undefined;
    if (typeof method !== "string")
      return isNotification
        ? null
        : this.#error(id ?? null, INVALID_REQUEST, "missing method");
    // NOTE: Notifications (initialized, cancelled, …) are ignored: a line
    // already sent to the app cannot be taken back, and the call answers
    // when the app does.
    if (isNotification) return null;
    try {
      const result = this.#dispatch(method, params);
      if (result instanceof Promise)
        return result.then((value) => ({ jsonrpc: "2.0", id, result: value }));
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      if (error instanceof RpcError)
        return this.#error(id, error.code, error.message);
      throw error;
    }
  }

  #error(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
    return { jsonrpc: "2.0", id, error: { code, message } };
  }

  /** The `{ name, version }` of the `initialize` answer. */
  protected abstract serverInfo(): { name: string; version: string };

  /**
   * The `initialize` instructions, given what the client said about itself
   * (`clientInfo`, unset on a bare client). Override to remember the client
   * while answering, as the board server does with its agent slug.
   */
  protected abstract instructions(clientInfo: unknown): string;

  /** The `tools/list` answer for this session's role. */
  protected abstract toolList(): unknown[];

  /** The `tools/call` answer: a value, a promise, or an `isError` text. */
  protected abstract callTool(args: Record<string, unknown>): unknown;

  #dispatch(method: string, params: unknown): unknown {
    const args = (params ?? {}) as Record<string, unknown>;
    switch (method) {
      case "initialize": {
        const asked =
          typeof args.protocolVersion === "string" ? args.protocolVersion : "";
        return {
          protocolVersion: KNOWN_PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : LATEST_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: this.serverInfo(),
          instructions: this.instructions(args.clientInfo),
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: this.toolList() };
      case "tools/call":
        return this.callTool(args);
      case "resources/list":
        return { resources: [] };
      case "prompts/list":
        return { prompts: [] };
      default:
        throw new RpcError(METHOD_NOT_FOUND, `unknown method ${method}`);
    }
  }
}

/**
 * The lines to write back for one line of input; none for a notification.
 * A promise when one of its messages is answered later.
 */
export function handleLine(
  session: JsonRpcHandler,
  line: string,
): string[] | Promise<string[]> {
  if (!line.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: PARSE_ERROR, message: "parse error" },
      }),
    ];
  }
  // A JSON-RPC batch (2024-11-05 clients may send one).
  if (Array.isArray(parsed)) {
    const pending = parsed.map((message) => session.handle(message));
    const lines = (all: (JsonRpcResponse | null)[]) => {
      const answers = all.filter(
        (answer): answer is JsonRpcResponse => answer !== null,
      );
      return answers.length > 0 ? [JSON.stringify(answers)] : [];
    };
    return pending.some((answer) => answer instanceof Promise)
      ? Promise.all(pending).then(lines)
      : lines(pending as (JsonRpcResponse | null)[]);
  }
  const answer = session.handle(parsed);
  if (answer instanceof Promise)
    return answer.then((value) => [JSON.stringify(value)]);
  return answer ? [JSON.stringify(answer)] : [];
}

export interface StdioServerOptions {
  session: JsonRpcHandler;
  /** Prefix for stderr lines, e.g. `lanework mcp`. */
  logPrefix: string;
  /** Runs once every in-flight answer is written, before the promise resolves. */
  onSettled?: () => void;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/**
 * Serve `session` on stdio (newline-delimited JSON-RPC) until the input
 * closes and every call is answered. Opens nothing itself: the caller has
 * already built its session.
 */
export function serveStdioMcp(options: StdioServerOptions): Promise<void> {
  const input: NodeJS.ReadableStream = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  return new Promise((resolve) => {
    let buffer = "";
    const flush = (final: boolean) => {
      let index = buffer.indexOf("\n");
      while (index !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        respond(line);
        index = buffer.indexOf("\n");
      }
      if (final && buffer.trim()) {
        respond(buffer);
        buffer = "";
      }
    };
    // Answers still being worked out; stdin closing waits for them.
    const inFlight = new Set<Promise<void>>();
    const report = (error: unknown) => {
      process.stderr.write(
        `${options.logPrefix}: ${error instanceof Error ? error.stack : String(error)}\n`,
      );
    };
    const write = (lines: string[]) => {
      for (const out of lines) output.write(`${out}\n`);
    };
    const respond = (line: string) => {
      try {
        const lines = handleLine(options.session, line);
        if (!(lines instanceof Promise)) return write(lines);
        const later = lines.then(write, report).finally(() => {
          inFlight.delete(later);
        });
        inFlight.add(later);
      } catch (error) {
        report(error);
      }
    };
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      flush(true);
      void Promise.allSettled([...inFlight]).then(() => {
        options.onSettled?.();
        resolve();
      });
    };
    input.setEncoding?.("utf8");
    input.on("data", (chunk: string | Buffer) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      flush(false);
    });
    input.once("end", finish);
    input.once("close", finish);
  });
}
