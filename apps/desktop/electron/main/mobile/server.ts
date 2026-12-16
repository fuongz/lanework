// The gateway's HTTPS server (BE-39, BE-40).
//
// - One `https` listener on one address, the first free port of a short range.
// - `GET /v1/hello` answers a `PublicHello`; `POST /v1/pair` and
//   `POST /v1/ticket` hand the request to the {@link Gateway}; everything else
//   is a fixed 404.
// - `/v1/socket` upgrades need a ticket in the `Sec-WebSocket-Protocol`
//   header (`lw.v1, ticket.<t>`), never in the URL. The {@link Gateway} burns
//   it; this file only moves bytes and keeps the sockets by device.
//
// NOTE: Nothing here imports Electron. Like the control server, it is a plain
// Node server that `index.ts` starts and stops.
//
// NOTE: No CORS header is ever sent, so a browser page cannot read a response,
// and a request that carries an `Origin` header (a browser's) is refused on
// every route that does something.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { Duplex } from "node:stream";
import {
  isPublicHello,
  MOBILE_CLOSE_CODES,
  MOBILE_LIMITS,
  MOBILE_SUBPROTOCOL,
  PROTOCOL_VERSION,
  type PublicHello,
} from "@lanework/contracts";
import { type WebSocket, WebSocketServer } from "ws";
import { assertBindable } from "./bind";
import { SUPPORTED_CAPABILITIES } from "./capabilities";
import { createWindowLimiter } from "./limits";
import type { Reply } from "./reply";
import type { Redeem } from "./tickets";

/** How many ports are tried: the saved one and the next ten. */
export const PORT_ATTEMPTS = 11;
/** Unauthenticated connections at once, as the control server's cap. */
const CONNECTIONS_MAX = 24;
/** An absolute deadline for a request's headers and body, as the control server's. */
const READ_TIMEOUT_MS = 5_000;
const HEADER_BYTES_MAX = 8 * 1024;
/** `GET /v1/hello` per source address per minute. */
const HELLO_PER_MINUTE = 30;
const SOCKET_PATH = "/v1/socket";
const HELLO_PATH = "/v1/hello";
const PAIR_PATH = "/v1/pair";
const TICKET_PATH = "/v1/ticket";

/** The reply to anything that is not a route: fixed, small, no echo. */
const NOT_FOUND = JSON.stringify({ error: "not_found" });
const TOO_LARGE = JSON.stringify({ error: "too_large" });
const BUSY = JSON.stringify({ error: "unavailable" });
const LIMITED = JSON.stringify({ error: "rate_limited" });
const FORBIDDEN = JSON.stringify({ error: "forbidden" });
const INVALID = JSON.stringify({ error: "invalid" });
const MISDIRECTED = JSON.stringify({ error: "wrong_host" });

/** What the gateway keeps for the sockets that are open, by device. */
export interface SocketRegistry {
  readonly size: number;
  /** Keep `socket` as `deviceId`'s; an older socket of the device is replaced. */
  add(socket: WebSocket, deviceId: string): void;
  /** Whether `deviceId` has a socket open. */
  has(deviceId: string): boolean;
  /** Close one device's socket; `reason` is a fixed string, at most 123 bytes. */
  closeDevice(deviceId: string, code: number, reason: string): void;
  /** Close every socket with `code`; `reason` is a fixed string, at most 123 bytes. */
  closeAll(code: number, reason: string): void;
}

/** Close one socket with `code`, whatever the registry holds. */
export function closeNow(
  socket: WebSocket,
  code: number,
  reason: string,
): void {
  try {
    socket.close(code, reason);
  } catch {
    socket.terminate();
  }
  // NOTE: A peer that never answers the close frame is cut after a second, so
  // neither a kill switch nor a revoke can be held open by a phone.
  setTimeout(() => socket.terminate(), 1_000).unref();
}

export function createSocketRegistry(): SocketRegistry {
  const sockets = new Map<string, WebSocket>();
  return {
    get size() {
      return sockets.size;
    },
    add(socket, deviceId) {
      const older = sockets.get(deviceId);
      sockets.set(deviceId, socket);
      socket.once("close", () => {
        if (sockets.get(deviceId) === socket) sockets.delete(deviceId);
      });
      if (older) closeNow(older, MOBILE_CLOSE_CODES.replaced, "replaced");
    },
    has: (deviceId) => sockets.has(deviceId),
    closeDevice(deviceId, code, reason) {
      const socket = sockets.get(deviceId);
      if (!socket) return;
      sockets.delete(deviceId);
      closeNow(socket, code, reason);
    },
    closeAll(code, reason) {
      const open = [...sockets.values()];
      sockets.clear();
      for (const socket of open) closeNow(socket, code, reason);
    },
  };
}

/**
 * What the HTTP server asks of the gateway. `server.ts` parses nothing about
 * pairing or tickets itself; `index.ts` wires this to `pairing.ts` and
 * `tickets.ts`.
 */
export interface Gateway {
  /** Whether a pairing code is open now. */
  pairingOpen(): boolean;
  /** A fresh hello nonce. */
  nonce(): string;
  /** `POST /v1/pair`'s body, parsed. `gone` aborts when the phone hangs up. */
  pair(body: unknown, source: string, gone: AbortSignal): Promise<Reply>;
  /** `POST /v1/ticket`, from its `Authorization` header. */
  ticket(authorization: string | undefined, source: string): Reply;
  /** Check and burn the ticket of an upgrade. */
  redeem(protocols: string | undefined, source: string): Redeem;
  /** A request was refused for its `Host` header: `route` says which. */
  hostRefused(route: "hello" | "pair" | "ticket" | "socket"): void;
  /** A device's socket is open (audit, device list). */
  opened(deviceId: string, socket: WebSocket, source: string): void;
}

export interface ListenerOptions {
  host: string;
  /** Tried in order; the first free one wins. */
  ports: readonly number[];
  tls: { key: string; cert: string };
  desktopId: string;
  registry: SocketRegistry;
  gateway: Gateway;
  /** Names the certificate's SAN carries: a `Host` may be one of them (plus the port). */
  names: readonly string[];
}

export interface Listener {
  readonly host: string;
  readonly port: number;
  /** Refuse every request from now on, synchronously, before anything closes. */
  disable(): void;
  /** Hand an upgrade whose ticket was burned to the registry, as `deviceId`'s socket. */
  accept(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    deviceId: string,
  ): void;
  /** Stop accepting, drop open connections, resolve once the port is free. */
  close(): Promise<void>;
}

/** A random 128-bit id, base64url, 22 characters. */
export function randomId(): string {
  return randomBytes(16).toString("base64url");
}

/** The body of `GET /v1/hello`. */
export function buildHello(
  desktopId: string,
  pairingOpen: boolean,
  nonce: string,
): PublicHello {
  return {
    protocol: PROTOCOL_VERSION,
    capabilities: [...SUPPORTED_CAPABILITIES],
    desktopId,
    pairingOpen,
    nonce,
  };
}

function send(
  res: ServerResponse,
  status: number,
  body: string,
  close = false,
): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("content-length", Buffer.byteLength(body));
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  if (close) res.setHeader("connection", "close");
  res.end(body);
}

/** Read a request body of at most `max` bytes; null when it is longer. */
function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        chunks.length = 0;
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", () => resolve(null));
    req.on("close", () => resolve(null));
  });
}

function listenOnce(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (error: Error): void => reject(error);
    server.once("error", failed);
    server.listen({ host, port, exclusive: true }, () => {
      server.off("error", failed);
      resolve();
    });
  });
}

/**
 * Bind `host` on the first free port of `ports` and serve.
 *
 * @throws When `host` is not an address the gateway may bind (a wildcard
 *   included), when every port is taken (`code: "EADDRINUSE"`), or with the
 *   OS's own error for anything else.
 */
export async function startListener(
  options: ListenerOptions,
): Promise<Listener> {
  assertBindable(options.host);
  const { host, registry, desktopId, gateway } = options;
  const allowHello = createWindowLimiter(HELLO_PER_MINUTE);
  let disabled = false;
  // NOTE: Set once the port is known. A request's `Host` must be the bound
  // address or one of the certificate's names, each with the port, so a
  // DNS-rebinding page (whose `Host` is its own name) is refused.
  let allowedHosts = new Set<string>();
  const hostOk = (host: string | undefined): boolean =>
    host !== undefined && allowedHosts.has(host.toLowerCase());

  const server = createServer(
    {
      key: options.tls.key,
      cert: options.tls.cert,
      minVersion: "TLSv1.3",
      maxHeaderSize: HEADER_BYTES_MAX,
      requestTimeout: READ_TIMEOUT_MS,
      headersTimeout: READ_TIMEOUT_MS,
      keepAliveTimeout: 1_000,
    },
    (req, res) => {
      if (disabled) return send(res, 503, BUSY, true);
      const length = Number(req.headers["content-length"] ?? 0);
      if (length > MOBILE_LIMITS.requestBytes)
        return send(res, 413, TOO_LARGE, true);
      const path = (req.url ?? "").split("?")[0];
      const source = req.socket.remoteAddress ?? "";
      const route =
        path === HELLO_PATH
          ? "hello"
          : path === PAIR_PATH
            ? "pair"
            : path === TICKET_PATH
              ? "ticket"
              : null;
      if (route && !hostOk(req.headers.host)) {
        gateway.hostRefused(route);
        return send(res, 421, MISDIRECTED, true);
      }
      if (req.method === "GET" && path === HELLO_PATH) {
        // NOTE: A GET has no body; one that arrives anyway is cut at the cap.
        let received = 0;
        req.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > MOBILE_LIMITS.requestBytes) req.destroy();
        });
        if (!allowHello(source)) return send(res, 429, LIMITED, true);
        const hello = buildHello(
          desktopId,
          gateway.pairingOpen(),
          gateway.nonce(),
        );
        // The same checker the phone's tests use: a drifted shape fails here
        // and not on a phone.
        if (!isPublicHello(hello)) return send(res, 500, BUSY, true);
        return send(res, 200, JSON.stringify(hello));
      }
      if (
        req.method === "POST" &&
        (path === PAIR_PATH || path === TICKET_PATH)
      ) {
        // NOTE: A browser always sends `Origin` on a cross-origin POST; the
        // phone's native client never does.
        if (req.headers.origin !== undefined)
          return send(res, 403, FORBIDDEN, true);
        void post(req, res, path, source);
        return;
      }
      send(res, 404, NOT_FOUND, true);
    },
  );

  /** `POST /v1/pair` and `POST /v1/ticket`: read the body, hand it over, answer. */
  async function post(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    source: string,
  ): Promise<void> {
    try {
      const body = await readBody(req, MOBILE_LIMITS.requestBytes);
      if (body === null) return send(res, 413, TOO_LARGE, true);
      let reply: Reply;
      if (path === TICKET_PATH) {
        // NOTE: The ticket request has an empty body; its proof is the header.
        if (body.length > 0) return send(res, 400, INVALID, true);
        const header = req.headers.authorization;
        reply = gateway.ticket(
          typeof header === "string" ? header : undefined,
          source,
        );
      } else {
        // NOTE: Only `application/json` is accepted, so no "simple" cross-site
        // form post can reach the handler.
        const type = (req.headers["content-type"] ?? "")
          .split(";")[0]
          ?.trim()
          .toLowerCase();
        if (type !== "application/json") return send(res, 400, INVALID, true);
        let parsed: unknown;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {
          return send(res, 400, INVALID, true);
        }
        // NOTE: `/v1/pair` may wait for a person, so the phone hanging up
        // must end the wait.
        const gone = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) gone.abort();
        });
        reply = await gateway.pair(parsed, source, gone.signal);
      }
      if (res.destroyed || res.writableEnded) return;
      send(res, reply.status, JSON.stringify(reply.body), reply.status >= 400);
    } catch {
      if (!res.destroyed && !res.writableEnded) send(res, 500, BUSY, true);
    }
  }
  server.maxConnections = CONNECTIONS_MAX;
  server.on("tlsClientError", () => {});
  server.on("clientError", (_error, socket) => socket.destroy());

  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MOBILE_LIMITS.requestBytes,
    // NOTE: Only `lw.v1` is ever echoed. The `ticket.<t>` subprotocol the
    // phone also offered must not come back in the response.
    handleProtocols: (offered) =>
      offered.has(MOBILE_SUBPROTOCOL) ? MOBILE_SUBPROTOCOL : false,
  });
  const refuse = (socket: Duplex, status: string): void => {
    socket.end(
      `HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`,
    );
  };
  const accept = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    deviceId: string,
  ): void => {
    if (disabled) {
      refuse(socket, "503 Service Unavailable");
      return;
    }
    const source = request.socket.remoteAddress ?? "";
    sockets.handleUpgrade(request, socket, head, (ws) => {
      registry.add(ws, deviceId);
      gateway.opened(deviceId, ws, source);
    });
  };
  server.on("upgrade", (req, socket, head) => {
    if (disabled) return refuse(socket, "503 Service Unavailable");
    const path = (req.url ?? "").split("?")[0];
    if (path !== SOCKET_PATH) return refuse(socket, "404 Not Found");
    if (!hostOk(req.headers.host)) {
      gateway.hostRefused("socket");
      return refuse(socket, "421 Misdirected Request");
    }
    if (req.headers.origin !== undefined)
      return refuse(socket, "403 Forbidden");
    const protocols = req.headers["sec-websocket-protocol"];
    const checked = gateway.redeem(
      typeof protocols === "string" ? protocols : undefined,
      req.socket.remoteAddress ?? "",
    );
    if (!checked.ok)
      return refuse(
        socket,
        checked.status === 429 ? "429 Too Many Requests" : "401 Unauthorized",
      );
    accept(req, socket, head, checked.deviceId);
  });

  let bound: number | null = null;
  let lastError: unknown = null;
  for (const port of options.ports) {
    try {
      await listenOnce(server, host, port);
      bound = port;
      break;
    } catch (error) {
      lastError = error;
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") break;
    }
  }
  if (bound === null) {
    server.close();
    sockets.close();
    throw lastError instanceof Error ? lastError : new Error("Listen failed");
  }

  const boundPort: number = bound;
  const bracketed = host.includes(":") ? `[${host}]` : host;
  allowedHosts = new Set(
    [bracketed, ...options.names].map(
      (name) => `${name.toLowerCase()}:${boundPort}`,
    ),
  );

  return {
    host,
    port: bound,
    disable() {
      disabled = true;
    },
    accept,
    close() {
      disabled = true;
      sockets.close();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
