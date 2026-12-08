// JSON-RPC 2.0 over a pair of byte streams, framed as ACP's stdio transport
// frames it: one JSON object per line, UTF-8, no embedded newlines
// (BE-25). Both sides may call: the client's requests wait on a response,
// and the agent's own requests (`session/request_permission`) reach a
// handler whose answer is written back.
//
// Nothing here knows ACP's methods or any agent, and nothing imports
// Electron.
import type { Readable, Writable } from "node:stream";

/** One JSON object, as it came off the wire. */
export type Json = Record<string, unknown>;

/** A request id: ours are numbers; the agent may send either. */
export type RpcId = number | string;

/** An error the other side answered with, or one of ours. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data: unknown = undefined,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

/** JSON-RPC's own error codes. */
export const RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

/**
 * What answers a request the other side sent: its result, or a throw that
 * goes back as an error (an {@link RpcError}'s code, else internal).
 */
export type RequestHandler = (
  method: string,
  params: Json,
  id: RpcId,
) => Promise<unknown> | unknown;

export type NotificationHandler = (method: string, params: Json) => void;

/** A request of ours the other side has not answered yet. */
interface Pending {
  method: string;
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | null;
}

/** The longest line kept while it waits for its newline. */
const LINE_MAX = 64 * 1024 * 1024;

export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};

/** One JSON-RPC 2.0 peer over newline-delimited JSON. */
export class JsonRpcConnection {
  private buffer = "";
  private next = 0;
  private pending = new Map<number, Pending>();
  private closed: Error | null = null;
  private onRequest: RequestHandler = (method) => {
    throw new RpcError(
      RPC_ERRORS.methodNotFound,
      `Unsupported method: ${method}`,
    );
  };
  private onNotification: NotificationHandler = () => {};

  constructor(
    input: Readable,
    private readonly output: Writable,
  ) {
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => this.read(chunk));
    output.on("error", () => {
      // A broken pipe shows as the process's exit.
    });
  }

  /** Answer the other side's requests with `handler`. */
  handleRequests(handler: RequestHandler): void {
    this.onRequest = handler;
  }

  /** Hear the other side's notifications. */
  handleNotifications(handler: NotificationHandler): void {
    this.onNotification = handler;
  }

  /**
   * Call `method` and wait for its result.
   *
   * @param timeoutMs How long to wait; null waits until the connection
   *   closes (a prompt runs as long as its turn).
   * @throws {RpcError} When the other side answers with an error.
   * @throws When the connection is closed or the wait times out.
   */
  request(
    method: string,
    params: Json,
    timeoutMs: number | null = 60_000,
  ): Promise<Json> {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`The agent did not answer ${method}.`));
            }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(error as Error);
      }
    });
  }

  /**
   * Send a notification: no answer comes.
   *
   * @throws When the connection is closed.
   */
  notify(method: string, params: Json): void {
    if (this.closed) throw this.closed;
    this.write({ jsonrpc: "2.0", method, params });
  }

  /** Fail every request still waiting, and refuse new ones. */
  close(error: Error): void {
    if (this.closed) return;
    this.closed = error;
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private write(message: Json): void {
    if (this.output.destroyed || !this.output.writable)
      throw new Error("The agent is not running.");
    this.output.write(`${JSON.stringify(message)}\n`);
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const at = this.buffer.indexOf("\n");
      if (at < 0) break;
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      let message: Json;
      try {
        message = record(JSON.parse(line));
      } catch {
        // Not JSON: an agent's stray log line. Never a reason to stop.
        continue;
      }
      try {
        this.dispatch(message);
      } catch {
        // One odd message never stops the stream.
      }
    }
    if (this.buffer.length > LINE_MAX) this.buffer = "";
  }

  private dispatch(message: Json): void {
    const method = typeof message.method === "string" ? message.method : null;
    const id = message.id;
    const hasId = typeof id === "number" || typeof id === "string";
    if (!method) {
      // A response to one of ours.
      if (typeof id !== "number") return;
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      if (message.error !== undefined && message.error !== null) {
        const error = record(message.error);
        pending.reject(
          new RpcError(
            typeof error.code === "number" ? error.code : RPC_ERRORS.internal,
            typeof error.message === "string" && error.message.trim()
              ? error.message
              : `The agent refused ${pending.method}.`,
            error.data,
          ),
        );
      } else pending.resolve(record(message.result));
      return;
    }
    const params = record(message.params);
    if (!hasId) {
      this.onNotification(method, params);
      return;
    }
    void this.answer(id as RpcId, method, params);
  }

  /** Answer one request of the other side's, whatever its handler does. */
  private async answer(id: RpcId, method: string, params: Json) {
    let reply: Json;
    try {
      const result = await this.onRequest(method, params, id);
      reply = { jsonrpc: "2.0", id, result: result ?? null };
    } catch (error) {
      const known = error instanceof RpcError;
      reply = {
        jsonrpc: "2.0",
        id,
        error: {
          code: known ? error.code : RPC_ERRORS.internal,
          message: known ? error.message : "The request failed.",
        },
      };
    }
    try {
      this.write(reply);
    } catch {
      // Gone already: its exit tells the caller.
    }
  }
}
