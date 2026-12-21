// What a paired phone asks over its socket, and what it hears back (BE-39
// slices 3 and 4): `hello`, `ping`, `projects.list`, `sessions.list`,
// `sessions.subscribe`, `sessions.unsubscribe`, `sessions.earlier` and
// `needs.list`, read only; `sessions.send`, `sessions.stop` and (slice 5)
// `permission.answer`, each signed with the device key. A socket that named
// the `needs` capability also hears `permission`, `permission_done` and
// `needs` events, which belong to no subscription (no `sub`, no `seq`).
//
// NOTE: Nothing here imports Electron or the engine. The chat is reached only
// through the `RemoteConversationBridge` that `deps.bridge` hands over, so the
// whole dispatcher runs in a test with a fake bridge and a fake socket.
//
// NOTE: Every call is checked in the same order, and a refusal says the same
// thing whether the thing exists or not:
//   1. the device is still paired (`revoked_at` is read from the store on
//      every call, as the ticket mint does);
//   2. the method is one the contract knows, the desktop supports its
//      capability, and the device holds its scope;
//   3. the params fit the contract's shape;
//   4. a method that needs a proof has a good one (`proof.ts`): any fault, a
//      missing proof included, answers `unauthorized`, closes the socket
//      with 4401 and writes one audit row;
//   5. the project is one the device was given, and the conversation is one
//      of it: otherwise `gone`, for a missing and an unshared one alike;
//   6. a conductor's, a worker's or a terminal's session refuses with
//      `managed`, `worker` or `terminal`.
//
// NOTE: A command's `clientId` is remembered 10 minutes per device: a retry
// gets the first answer and sends nothing again. A retry must be a new
// frame with its own proof: the same proof twice is a replayed `jti`.
//
// NOTE: A method whose capability this desktop does not offer answers
// `unsupported_capability` (`capabilities.ts`).
//
// NOTE: The board is read only (`board.view`, `board.card`, scope
// `board:read`). Main builds the board query itself; nothing the phone sends
// reaches a query object, and no board write exists on the wire. A card that
// is not on that board, an unknown project and an unshared one are the same
// `gone`. Every call writes one audit row of ids and counts, never a title or
// a body.
//
// NOTE: The Assistant is an ordinary conversation to a phone: `assistant.open`
// only names it, and `sessions.*` and the card events do the rest. A phone
// never creates it: one never opened on the Mac answers `gone`, and so does a
// project the device was not given.
//
// NOTE: A phone sends plain text, whatever the conversation. Text that is
// already a Lanework envelope (a planning prompt, a conductor's turn) is
// refused as `invalid` before anything is held or sent, and the audit row
// says `reason: "envelope"`: wrapping it as a user request would still let a
// phone write the rules a conductor obeys. Main wraps a conductor's turn
// itself (`conversation/index.ts`).
//
// NOTE: A phone answers a card with a decision (allow once or deny) and, for
// a question card, its answers. Main finds the card by its id and builds the
// engine's answer itself: no tool input, path, rule or mode comes from the
// phone, and the contract's strict shape refuses a field that asks for one.
import {
  type AssistantClearParams,
  type AssistantClearResult,
  type AssistantOpenParams,
  type AssistantOpenResult,
  type AssistantStartParams,
  type AssistantStartResult,
  type AssistantWrappedEvent,
  type AssistantWrapupParams,
  type AssistantWrapupResult,
  type BoardCardParams,
  type BoardView,
  type BoardViewParams,
  type CardDetailView,
  type ErrorBody,
  type ErrorCode,
  type EventFrame,
  type HelloResult,
  isHelloResult,
  isMobileEnvelope,
  MOBILE_EVENTS,
  MOBILE_LIMITS,
  MOBILE_METHODS,
  type MobileMethodName,
  mobileShapeProblems,
  type NeedsItem,
  type NeedsListResult,
  type PermissionAnswerRequest,
  type PermissionCardView,
  PROTOCOL_VERSION,
  type ProjectItem,
  type ProjectsListResult,
  paramsProblems,
  type RequestFrame,
  type ResponseFrame,
  type SequencedEvent,
  type SessionsEarlierParams,
  type SessionsEarlierResult,
  type SessionsListParams,
  type SessionsListResult,
  type SessionsSendParams,
  type SessionsSendResult,
  type SessionsStopParams,
  type SessionsSubscribeParams,
  type SessionsSubscribeResult,
  type SessionsUnsubscribeParams,
} from "@lanework/contracts";
import type { WebSocket } from "ws";
import type {
  RemoteAnswer,
  RemoteConversationBridge,
  RemoteEvent,
  RemoteOutcome,
  RemotePermission,
} from "../conversation";
import type { ManageRefusalKind } from "../conversation/conductor-manage";
import { isEnvelope } from "../conversation/phone-turn";
import type { AuditEntry } from "./audit";
import type { SendResult, StopResult } from "./audit-detail";
import {
  boardCursorOk,
  boardViewOf,
  cardDetailViewOf,
  type PhoneBoardRead,
  type PhoneCardRead,
} from "./board-view";
import { SUPPORTED_CAPABILITIES } from "./capabilities";
import type { DeviceRecord } from "./devices-store";
import {
  createHeldSends,
  type HeldInput,
  type HeldSends,
  type HeldView,
} from "./held";
import { createSeenSet, createWindowLimiter } from "./limits";
import {
  type CommandProofFault,
  paramsHashOf,
  parseCommandProof,
  verifyCommandProof,
} from "./proof";
import {
  cardViewOf,
  decodeCursor,
  earlierOf,
  encodeCursor,
  engineViewOf,
  FRAME_MARGIN,
  isoOf,
  jsonBytes,
  lineOf,
  needsItemOf,
  sequencedOf,
  sessionItemOf,
  snapshotOf,
} from "./wire";

/** One batch window per subscription: at most one flush this often. */
export const BATCH_MS = 100;
/** Bytes a socket may have queued before its deltas are dropped (plan 5.3). */
export const BACKPRESSURE_BYTES = 1024 * 1024;
/** Rows in one `sessions.list` page. */
const LIST_PAGE = 50;
/** Requests one socket may have running at once. */
const INFLIGHT_MAX = 16;
/** Calls one socket may make per minute. */
const CALLS_PER_MINUTE = 600;
/** Events a subscription holds while its first answer is being made. */
const HELD_MAX = 1_000;
// NOTE: Sends and stops a device may make per minute, on top of the socket's
// own limit. A person types a prompt in seconds, so 30 a minute is far above
// real use and far below a runaway loop.
const SENDS_PER_MINUTE = 30;
const STOPS_PER_MINUTE = 30;
// NOTE: Answers a device may make per minute. A person answers a card in
// seconds and a busy session asks a few a minute; 60 is far above that and
// far below a runaway loop (or a stolen phone clicking through every card).
const ANSWERS_PER_MINUTE = 60;
/** How long a command's answer is remembered, per the contract. */
const REMEMBER_MS = 10 * 60_000;
/** Commands remembered at once, all devices together. */
const REMEMBER_MAX = 1_000;
/** How long a proof's `jti` is remembered: the ticket's rule. */
const JTI_MS = 5 * 60_000;
const JTI_MAX = 2_000;
/** The close code that tells a phone to sign in again (`reauth`). */
const REAUTH = 4401;

/** The fixed sentence each code carries: never an engine's own error. */
const MESSAGES: Record<ErrorCode, string> = {
  unauthorized: "Not signed in.",
  forbidden_scope: "This device may not do that.",
  rate_limited: "Too many requests. Try again shortly.",
  gone: "That is not available on this device.",
  managed: "A conductor runs this session.",
  worker: "This session cannot be sent to from the phone.",
  terminal: "A terminal runs this session.",
  not_ready: "The desktop is not ready yet.",
  invalid: "That request is not valid.",
  unsupported_capability: "This desktop does not offer that yet.",
  unsupported_method: "This desktop does not know that method.",
  revoked: "This device was revoked on the Mac.",
  too_large: "That answer is too large.",
  internal: "The desktop failed to answer.",
  busy: "The assistant is busy. Try again once it is done.",
};

/** A refusal the dispatcher answers with: a code, a fixed sentence. */
export class RpcError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly retryable = false,
    readonly text: string = MESSAGES[code],
  ) {
    super(code);
  }
}

/** A send whose text is already an envelope: `invalid`, said so in the audit. */
export class EnvelopeRefused extends RpcError {
  constructor() {
    super("invalid", false, "That message cannot be sent from the phone.");
  }
}

/** A command whose proof failed: the socket ends with it. */
export class ProofError extends RpcError {
  constructor(readonly fault: CommandProofFault | "shape" | "replay") {
    super("unauthorized");
  }
}

/** What the dispatcher needs of a socket: text out, text in, close. */
export interface RpcSocket {
  send(text: string): void;
  close(code: number, reason: string): void;
  /** Bytes written and not yet sent. */
  readonly bufferedAmount: number;
  readonly open: boolean;
  /** `text` is null for a binary frame; `bytes` is the frame's size. */
  onMessage(listener: (text: string | null, bytes: number) => void): void;
  onClose(listener: () => void): void;
}

/** A `ws` socket as an {@link RpcSocket}. */
export function fromWebSocket(socket: WebSocket): RpcSocket {
  return {
    send: (text) => socket.send(text),
    close: (code, reason) => socket.close(code, reason),
    get bufferedAmount() {
      return socket.bufferedAmount;
    },
    get open() {
      return socket.readyState === socket.OPEN;
    },
    onMessage(listener) {
      socket.on("message", (data, isBinary) => {
        if (isBinary) return listener(null, 0);
        const buffer = Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data as ArrayBuffer);
        listener(buffer.toString("utf8"), buffer.length);
      });
    },
    onClose: (listener) => socket.once("close", listener),
  };
}

export interface RpcDeps {
  /** The chat's reach; throws before conversations are ready. */
  bridge: () => RemoteConversationBridge;
  /** A device's record, fresh from the store; null when it is not paired. */
  device: (id: string) => DeviceRecord | null;
  /**
   * The projects this Mac knows: `id` as a device's share record and the
   * wire name them, `key` as the chat and the rail do (`gatewayProjectsOf`).
   */
  projects: () => Promise<{ id: string; name: string; key: string }[]>;
  /**
   * The board, read only. `view` reads the lanes and the cards of `lane` (or
   * the first of each lane) of the project filed under `key`; `card` reads
   * one card, null when it is not on that board.
   */
  board: {
    view: (key: string, lane: string | null) => Promise<PhoneBoardRead>;
    card: (key: string, card: string) => Promise<PhoneCardRead | null>;
  };
  audit: (entry: AuditEntry) => void;
  /**
   * The phone revoked its own pairing (`device.revoke`): the Mac's Revoke,
   * audited as the phone's. Called once the answer is on the socket.
   */
  revoke: (deviceId: string) => void;
  /** The held prompts changed: Settings shows them (`MobileHeldSend`). */
  heldChanged?: (list: HeldView[]) => void;
  /** How long a held prompt waits for the Mac, in ms (a test shortens it). */
  heldMs?: number;
  desktop: () => { id: string; name: string; version: string };
  /** A random id made when the app starts; cursors start again with it. */
  epoch: string;
  /** A random subscription id. */
  newId: () => string;
  now?: () => number;
  batchMs?: number;
  backpressureBytes?: number;
}

export interface Rpc {
  /** Serve `socket`, which belongs to `deviceId`. */
  attach(socket: RpcSocket, deviceId: string): void;
  /** Subscriptions open across every socket (a test and Settings read it). */
  subscriptions(): number;
  /** The prompts waiting for Allow or Deny on the Mac. */
  heldSends(): HeldView[];
  /** Allow or deny a held prompt; false when it is not waiting. */
  answerHeldSend: HeldSends["answer"];
  /** Drop one device's held prompts, or all of them (null). */
  dropHeld(deviceId: string | null): void;
}

interface Sub {
  id: string;
  key: string;
  /** The project's engine key (`RpcDeps.projects` `key`), not its wire id. */
  project: string;
  conversation: string;
  conn: Conn;
  /** The `seq` the first answer already holds: nothing at or below goes out. */
  floor: number;
  /** Events heard while the first answer was made; null once it was sent. */
  held: RemoteEvent[] | null;
  /** The newest `seq` dropped while held: a `moved` stands for it. */
  lost: number | null;
  pending: RemoteEvent[];
  timer: ReturnType<typeof setTimeout> | null;
  /** The socket was backed up: deltas are dropped until it drains. */
  dropping: boolean;
}

interface Conn {
  socket: RpcSocket;
  deviceId: string;
  greeted: boolean;
  closed: boolean;
  inflight: number;
  subs: Map<string, Sub>;
  allow: (key: string) => boolean;
  /** The phone named `needs` and may read: it hears the card events. */
  needs: boolean;
  /** The last `needs` count sent: a count is sent only when it changes. */
  lastNeeds: number | null;
  /** The phone named `assistant.wrapup`: it hears `assistant_wrapped`. */
  wrapped: boolean;
}

/** Where a phone's wrap-up stands (BE-55), for a retry of its `clientId`. */
type WrapupOutcome =
  | { state: "running" }
  | { state: "done"; result: AssistantWrapupResult }
  | { state: "failed"; error: RpcError };

/**
 * A refused reset of the Assistant (BE-55) in the contract's codes: a turn
 * running or another change is `busy`, a full hour `rate_limited`, no
 * conversation `gone`, a wrap-up with no handoff `internal` (the
 * conversation is kept). Anything else is left to the caller.
 */
function manageCode(error: unknown): RpcError | null {
  if (!(error instanceof Error) || error.name !== "ManageRefusal") return null;
  const kind = (error as Error & { kind?: ManageRefusalKind }).kind;
  switch (kind) {
    case "busy":
      return new RpcError("busy", true);
    case "capped":
      return new RpcError("rate_limited", true);
    case "gone":
      return new RpcError("gone");
    case "failed":
      return new RpcError("internal");
    default:
      return null;
  }
}

/** `error` as the refusal a phone is told. */
function asRpcError(error: unknown): RpcError {
  if (error instanceof RpcError) return error;
  return manageCode(error) ?? new RpcError("internal");
}

/** The answer to a call and what to run once it has been sent. */
interface Done {
  result: Record<string, unknown>;
  afterSend?: () => void;
}

const keyOf = (project: string, conversation: string) =>
  `${project}\0${conversation}`;

export function createRpc(deps: RpcDeps): Rpc {
  const now = deps.now ?? Date.now;
  const batchMs = deps.batchMs ?? BATCH_MS;
  const backpressure = deps.backpressureBytes ?? BACKPRESSURE_BYTES;
  const index = new Map<string, Set<Sub>>();
  let untap: (() => void) | null = null;
  // NOTE: A phone that keeps asking for what it may not have must not fill
  // the audit table: 30 refusal rows a minute per device, then none until the
  // minute turns (the calls themselves are still refused).
  const auditRefusal = createWindowLimiter(30, 60_000, now);
  const sendLimit = createWindowLimiter(SENDS_PER_MINUTE, 60_000, now);
  const stopLimit = createWindowLimiter(STOPS_PER_MINUTE, 60_000, now);
  const answerLimit = createWindowLimiter(ANSWERS_PER_MINUTE, 60_000, now);
  /** Sockets that hear the card events, and the order those are sent in. */
  const needsConns = new Set<Conn>();
  let needsChain: Promise<void> = Promise.resolve();
  const jtis = new Map<string, ReturnType<typeof createSeenSet>>();
  /** Every open socket, for an event to one device's sockets. */
  const conns = new Set<Conn>();
  /**
   * Wrap-ups by device and `clientId` (`once`'s key), oldest first: what a
   * retry of `assistant.wrapup` answers once its first call said `running`.
   */
  const wrapups = new Map<string, { at: number; outcome: WrapupOutcome }>();
  /** Command answers by device, method and `clientId`, oldest first. */
  const remembered = new Map<
    string,
    { at: number; hash: string; answer: Promise<Record<string, unknown>> }
  >();

  const bridgeOf = (): RemoteConversationBridge => {
    try {
      return deps.bridge();
    } catch {
      throw new RpcError("not_ready", true);
    }
  };

  const gone = (): RpcError => new RpcError("gone");

  // ── Frames out ──────────────────────────────────────────────────────────

  function write(conn: Conn, frame: ResponseFrame | EventFrame): void {
    if (conn.closed || !conn.socket.open) return;
    if (!isMobileEnvelope(frame)) {
      console.error("[mobile] a frame did not fit the contract");
      return;
    }
    let text = JSON.stringify(frame);
    if (Buffer.byteLength(text) > MOBILE_LIMITS.frameBytes) {
      if (frame.type !== "response") return;
      text = JSON.stringify(errorFrame(frame.id, new RpcError("too_large")));
    }
    try {
      conn.socket.send(text);
    } catch {
      // The socket is going away; its close handler cleans up.
    }
  }

  function errorFrame(id: string, error: RpcError): ResponseFrame {
    const body: ErrorBody = {
      code: error.code,
      message: error.text,
      retryable: error.retryable,
    };
    return { type: "response", id, ok: false, error: body };
  }

  // ── Subscriptions ───────────────────────────────────────────────────────

  function ensureTap(): void {
    if (untap) return;
    untap = bridgeOf().addTap((event) => {
      for (const sub of index.get(keyOf(event.project, event.conversation)) ??
        [])
        offer(sub, event);
      if (needsConns.size > 0) needsEvent(event);
    });
  }

  /** Stop listening once no subscription and no needs socket is left. */
  function releaseTap(): void {
    if (index.size === 0 && needsConns.size === 0 && untap) {
      untap();
      untap = null;
    }
  }

  function drop(sub: Sub): void {
    if (sub.timer) clearTimeout(sub.timer);
    sub.timer = null;
    sub.pending = [];
    sub.held = null;
    sub.conn.subs.delete(sub.id);
    const set = index.get(sub.key);
    set?.delete(sub);
    if (set?.size === 0) index.delete(sub.key);
    releaseTap();
  }

  /** One engine event for `sub`. */
  function offer(sub: Sub, event: RemoteEvent): void {
    if (sub.conn.closed || event.seq <= sub.floor) return;
    if (sub.held) {
      if (sub.held.length < HELD_MAX) sub.held.push(event);
      else sub.lost = event.seq;
      return;
    }
    enqueue(sub, event);
  }

  function enqueue(sub: Sub, event: RemoteEvent): void {
    if (sub.dropping) {
      // Still backed up: this event is dropped, the `moved` already sent
      // stands for it. Once the socket drains, events flow again and the
      // phone's gap rule reads the conversation anew.
      if (sub.conn.socket.bufferedAmount > backpressure / 2) return;
      sub.dropping = false;
    }
    sub.pending.push(event);
    if (!sub.timer) {
      sub.timer = setTimeout(() => flush(sub), batchMs);
      sub.timer.unref?.();
    }
  }

  function sendEvent(sub: Sub, item: SequencedEvent): void {
    write(sub.conn, {
      type: "event",
      event: "transcript",
      sub: sub.id,
      seq: item.seq,
      data: item.event as unknown as Record<string, unknown>,
    });
  }

  /**
   * Send what piled up in this window, one frame per event; or the `moved`
   * of a backed-up socket.
   *
   * NOTE: Events are not folded into one frame: a frame has one `seq`, so a
   * folded frame would skip numbers and the phone's gap rule would read the
   * conversation anew on every window. The 100 ms window still caps how
   * often a subscription writes to the socket (user pick 1b, 2026-12-16).
   */
  function flush(sub: Sub): void {
    sub.timer = null;
    const events = sub.pending;
    sub.pending = [];
    const last = events.at(-1);
    if (!last || sub.conn.closed) return;
    if (sub.conn.socket.bufferedAmount > backpressure) {
      // NOTE: Backpressure (contract rule 5): the pending deltas are dropped
      // and one `moved` goes instead; the phone reads again when it can.
      sub.dropping = true;
      sendEvent(sub, { seq: last.seq, event: { kind: "moved" } });
      return;
    }
    for (const item of sequencedOf(events)) sendEvent(sub, item);
  }

  /** The first answer was sent: let the events heard since through. */
  function release(sub: Sub): void {
    const held = sub.held;
    sub.held = null;
    if (sub.conn.closed) return;
    for (const event of held ?? []) enqueue(sub, event);
    if (sub.lost !== null) {
      enqueue(sub, {
        type: "moved",
        project: sub.project,
        conversation: sub.conversation,
        seq: sub.lost,
      });
      sub.lost = null;
    }
  }

  // ── Checks ──────────────────────────────────────────────────────────────

  /** The project the device was given, or `gone`: one answer for both. */
  function shared(record: DeviceRecord, project: string): void {
    if (!record.projects.includes(project)) throw gone();
  }

  async function known(): Promise<Map<
    string,
    { name: string; key: string }
  > | null> {
    try {
      return new Map(
        (await deps.projects()).map((p) => [
          p.id,
          { name: p.name, key: p.key },
        ]),
      );
    } catch {
      // NOTE: The share record is the authority. A project list that cannot
      // be read (a cloud account that is offline) does not hide a project
      // the device was given.
      return null;
    }
  }

  /**
   * The engine key of project `id`, which the device was given: `gone` when
   * it was not, or this Mac no longer has it.
   *
   * NOTE: The phone names a project by its wire id; the chat and the rail
   * file it under `key`. They are the same today (`gatewayProjectsOf`), but
   * every bridge call goes through here, so the two may part without a
   * wire id reaching the engine.
   */
  async function engineKey(record: DeviceRecord, id: string): Promise<string> {
    shared(record, id);
    const names = await known();
    // Unreadable: nothing to look the key up in. Retry, never guess.
    if (!names) throw new RpcError("not_ready", true);
    const found = names.get(id);
    if (!found) throw gone();
    return found.key;
  }

  function refuse(
    conn: Conn,
    frame: RequestFrame,
    error: RpcError,
    project?: unknown,
    conversation?: unknown,
  ): void {
    if (!auditRefusal(conn.deviceId)) return;
    const named = (value: unknown) =>
      typeof value === "string" ? lineOf(value, 200) : undefined;
    const method = lineOf(String(frame.method), 64);
    const params = frame.params as Record<string, unknown>;
    let kind: AuditEntry["kind"] = "rpc_refused";
    let detail: Record<string, unknown> = { method, code: error.code };
    if (error instanceof ProofError) {
      kind = "proof_refused";
      detail = { method, fault: error.fault };
    } else if (frame.method === "permission.answer") {
      // NOTE: An answer has one row whatever came of it. Only ids, the
      // decision when it is one of the two words, and the result: never the
      // message, the question answers, or anything the card said.
      kind = "permission_answer";
      detail = {
        method,
        result: error.code,
        requestId: named(params.requestId) ?? null,
        decision:
          params.decision === "allow_once" || params.decision === "deny"
            ? params.decision
            : null,
        clientId: named(params.clientId) ?? null,
        replayed: false,
      };
    } else if (
      frame.method === "sessions.send" ||
      frame.method === "sessions.stop"
    ) {
      // NOTE: A send or a stop has one row whatever came of it: the result
      // is the refusal's code. Never the text.
      kind = frame.method === "sessions.send" ? "session_send" : "session_stop";
      detail = {
        method,
        result: error.code,
        clientId: named(params.clientId) ?? null,
        replayed: false,
        ...(error instanceof EnvelopeRefused ? { reason: "envelope" } : {}),
      };
    } else if (
      frame.method === "assistant.start" ||
      frame.method === "assistant.clear" ||
      frame.method === "assistant.wrapup"
    ) {
      // NOTE: A command: one row whatever came of it. Ids and the result.
      kind =
        frame.method === "assistant.start"
          ? "assistant_start"
          : frame.method === "assistant.clear"
            ? "assistant_clear"
            : "assistant_wrapup";
      detail = {
        method,
        result: error.code,
        clientId: named(params.clientId) ?? null,
        replayed: false,
      };
    } else if (frame.method === "assistant.open") {
      // NOTE: One row per call. Ids and the result only.
      kind = "assistant_open";
      detail = {
        method,
        result: error.code,
        clientId: named(params.clientId) ?? null,
      };
    } else if (frame.method === "board.view" || frame.method === "board.card") {
      // NOTE: One row per call. Ids and the result only, never card text.
      kind = frame.method === "board.view" ? "board_view" : "board_card";
      detail = {
        method,
        result: error.code,
        clientId: named(params.clientId) ?? null,
      };
    }
    deps.audit({
      kind,
      deviceId: conn.deviceId,
      project: named(project),
      conversation: named(conversation),
      detail: JSON.stringify(detail),
    });
  }

  // ── Methods ─────────────────────────────────────────────────────────────

  function hello(
    conn: Conn,
    record: DeviceRecord,
    params: Record<string, unknown>,
  ) {
    const protocol = Math.min(PROTOCOL_VERSION, Number(params.protocol));
    const desktop = deps.desktop();
    const result: HelloResult = {
      protocol,
      epoch: deps.epoch,
      serverTime: new Date(now()).toISOString(),
      desktop,
      capabilities: [...SUPPORTED_CAPABILITIES],
      device: {
        id: record.id,
        name: record.name,
        scopes: record.scopes,
        projects: record.projects,
        createdAt: isoOf(new Date(record.createdAt).toISOString()) ?? "",
        lastSeenAt:
          record.lastSeenAt === null
            ? null
            : isoOf(new Date(record.lastSeenAt).toISOString()),
      },
      limits: {
        requestBytes: MOBILE_LIMITS.requestBytes,
        frameBytes: MOBILE_LIMITS.frameBytes,
        subscriptions: MOBILE_LIMITS.subscriptions,
        snapshotTurns: MOBILE_LIMITS.snapshotTurns,
        turnTextChars: MOBILE_LIMITS.turnTextChars,
        boardCards: MOBILE_LIMITS.boardCards,
      },
    };
    if (!isHelloResult(result)) throw new RpcError("internal");
    conn.greeted = true;
    // NOTE: The card events go to a phone that named `needs` and may read.
    // The tap is asked for now when the chat is ready; when it is not, the
    // first `needs.list` asks again, so hello never waits on the chat.
    conn.wrapped =
      Array.isArray(params.capabilities) &&
      params.capabilities.includes("assistant.wrapup");
    conn.needs =
      Array.isArray(params.capabilities) &&
      params.capabilities.includes("needs") &&
      record.scopes.includes("sessions:read");
    if (conn.needs) {
      needsConns.add(conn);
      try {
        ensureTap();
      } catch {
        // Not ready yet: `needs.list` retries.
      }
    }
    return result;
  }

  async function projectsList(
    record: DeviceRecord,
  ): Promise<ProjectsListResult> {
    const names = await known();
    const ids = [...new Set(record.projects)].filter(
      (id) => !names || names.has(id),
    );
    let waiting: Awaited<ReturnType<RemoteConversationBridge["waiting"]>> = [];
    try {
      if (names)
        waiting = await bridgeOf().waiting(
          ids.flatMap((id) => names.get(id)?.key ?? []),
        );
    } catch {
      // Counts are a courtesy: the list still answers.
    }
    const projects: ProjectItem[] = ids.slice(0, 200).map((id) => ({
      id,
      name: lineOf(names?.get(id)?.name ?? id, 120) || id.slice(0, 120),
      waitingCount: waiting.filter(
        (entry) => entry.project === names?.get(id)?.key && !entry.managed,
      ).length,
    }));
    return { projects };
  }

  async function sessionsList(
    record: DeviceRecord,
    params: SessionsListParams,
  ): Promise<SessionsListResult> {
    const project = await engineKey(record, params.project);
    const after =
      params.cursor === undefined ? null : decodeCursor(params.cursor);
    if (params.cursor !== undefined && !after)
      throw new RpcError("invalid", false, "That page is not one of ours.");
    const page = await bridgeOf().list(project, after, LIST_PAGE);
    const items = page.rows.flatMap(
      (row) => sessionItemOf(params.project, row) ?? [],
    );
    const lastRow = page.rows.at(-1);
    return {
      items,
      nextCursor:
        page.more && lastRow
          ? encodeCursor(lastRow.updatedAt, lastRow.conversation)
          : null,
    };
  }

  async function subscribe(
    conn: Conn,
    record: DeviceRecord,
    params: SessionsSubscribeParams,
  ): Promise<Done> {
    const project = await engineKey(record, params.project);
    const bridge = bridgeOf();
    if (!(await bridge.has(project, params.conversation))) throw gone();
    const head = await bridge.headOf(project, params.conversation);
    const key = keyOf(project, head);
    // One subscription per conversation per socket: a phone that asks again
    // (its gap rule) replaces the older one, so no delta is sent twice.
    for (const old of [...conn.subs.values()]) if (old.key === key) drop(old);
    if (conn.subs.size >= MOBILE_LIMITS.subscriptions)
      throw new RpcError("rate_limited", true);
    ensureTap();
    const sub: Sub = {
      id: deps.newId(),
      key,
      project,
      conversation: head,
      conn,
      floor: -1,
      held: [],
      lost: null,
      pending: [],
      timer: null,
      dropping: false,
    };
    conn.subs.set(sub.id, sub);
    const set = index.get(key) ?? new Set<Sub>();
    set.add(sub);
    index.set(key, set);
    try {
      // NOTE: The subscription listens from here, before anything is read,
      // so an event numbered while the answer is made is held, not lost; the
      // ones the answer already holds are dropped by `floor`.
      const replay =
        params.after === undefined
          ? null
          : await bridge.replaySince(project, head, params.after);
      let events: SequencedEvent[] | null = replay?.events
        ? sequencedOf(replay.events as (RemoteEvent & { seq: number })[])
        : null;
      if (events && jsonBytes(events) > MOBILE_LIMITS.frameBytes - FRAME_MARGIN)
        events = null;
      let result: SessionsSubscribeResult;
      if (events && replay) {
        sub.floor = replay.seq;
        result = {
          subscription: sub.id,
          epoch: deps.epoch,
          seq: replay.seq,
          events,
          snapshot: null,
        };
      } else {
        const read = await bridge.read(project, head);
        // NOTE: The cards are read after the transcript: one that opened in
        // between has an event above `floor` that tells the phone, and one
        // that closed is not listed, so no card is stale.
        const cards = (
          await Promise.all(
            (
              await bridge.permissions(project, head)
            ).map((card) => cardView(params.project, card, true)),
          )
        ).flatMap((card) => card ?? []);
        const snapshot = snapshotOf(
          read,
          deps.epoch,
          MOBILE_LIMITS.frameBytes,
          cards,
        );
        sub.floor = snapshot.seq;
        result = {
          subscription: sub.id,
          epoch: deps.epoch,
          seq: snapshot.seq,
          events: null,
          snapshot,
        };
      }
      deps.audit({
        kind: "session_subscribed",
        deviceId: conn.deviceId,
        project: params.project,
        conversation: head,
        detail: JSON.stringify({
          mode: events ? "events" : "snapshot",
          after: params.after ?? null,
        }),
      });
      return {
        result: result as unknown as Record<string, unknown>,
        afterSend: () => release(sub),
      };
    } catch (error) {
      drop(sub);
      throw error;
    }
  }

  function unsubscribe(
    conn: Conn,
    params: SessionsUnsubscribeParams,
  ): Record<string, never> {
    const sub = conn.subs.get(params.subscription);
    if (sub) drop(sub);
    // NOTE: An unknown id is the same `{}`: nothing to learn from it.
    return {};
  }

  async function earlier(
    record: DeviceRecord,
    params: SessionsEarlierParams,
  ): Promise<SessionsEarlierResult> {
    const project = await engineKey(record, params.project);
    const bridge = bridgeOf();
    if (!(await bridge.has(project, params.conversation))) throw gone();
    const head = await bridge.headOf(project, params.conversation);
    const page = await bridge.earlier(
      project,
      head,
      params.before,
      params.limit,
    );
    if (!page)
      throw new RpcError(
        "invalid",
        false,
        "That turn is no longer there. Read the conversation again.",
      );
    return earlierOf(page.turns, page.earlier);
  }

  /** A waiting card as the phone sees it, with the Mac's `git add` preview. */
  async function cardView(
    project: string,
    card: RemotePermission,
    preview: boolean,
  ): Promise<PermissionCardView | null> {
    let adds = null;
    if (preview) {
      try {
        adds = await bridgeOf().adds(
          card.project,
          card.conversation,
          card.request.id,
        );
      } catch {
        // No preview: the card shows its command alone.
      }
    }
    return cardViewOf(project, card, adds);
  }

  /**
   * What waits on the device across the projects it was given: a card per
   * open request, and a `session_waiting` for a conversation that waits with
   * no card to show (one that did not fit the contract). A conductor's
   * session is the conductor's, so it is not listed.
   *
   * @param skip A request that just closed: the engine drops it a moment
   *   after it says so, and a count must not include it.
   */
  async function needsOf(
    record: DeviceRecord,
    preview: boolean,
    skip?: string,
  ): Promise<NeedsItem[]> {
    const names = await known();
    if (!names) throw new RpcError("not_ready", true);
    // The engine's keys in, the wire's ids out.
    const idOf = new Map<string, string>();
    for (const id of record.projects) {
      const key = names.get(id)?.key;
      if (key) idOf.set(key, id);
    }
    const bridge = bridgeOf();
    const keys = [...idOf.keys()];
    const cards = (await bridge.cards(keys)).filter(
      (card) => !card.managed && card.request.id !== skip,
    );
    const views = await Promise.all(
      cards.slice(0, 100).map(async (card) => {
        const id = idOf.get(card.project);
        return id ? await cardView(id, card, preview) : null;
      }),
    );
    const items: NeedsItem[] = [];
    const shown = new Set<string>();
    for (const [at, view] of views.entries()) {
      const card = cards[at];
      if (!view || !card) continue;
      items.push({ kind: "permission", card: view });
      shown.add(keyOf(card.project, card.conversation));
    }
    for (const entry of await bridge.waiting(keys)) {
      const id = idOf.get(entry.project);
      if (!id || shown.has(keyOf(entry.project, entry.conversation))) continue;
      // A card that was just answered is still in the ledger for a moment.
      if (skip !== undefined && entry.count <= 1) continue;
      const item = needsItemOf({ ...entry, project: id });
      if (item) items.push(item);
    }
    return items.slice(0, 200);
  }

  async function needsList(
    conn: Conn,
    record: DeviceRecord,
  ): Promise<NeedsListResult> {
    // The hello may have come before the chat was ready.
    if (needsConns.has(conn))
      try {
        ensureTap();
      } catch {
        // Not ready: the call below answers `not_ready`.
      }
    const items = await needsOf(record, true);
    conn.lastNeeds = items.length;
    return { items };
  }

  // ── Card events ─────────────────────────────────────────────────────────

  /** A card event, checked against the contract, to one socket. */
  function notify(
    conn: Conn,
    event: "permission" | "permission_done" | "needs",
    data: Record<string, unknown>,
  ): void {
    if (mobileShapeProblems(MOBILE_EVENTS[event].data, data).length > 0) {
      console.error("[mobile] an event did not fit the contract");
      return;
    }
    write(conn, { type: "event", event, data });
  }

  /**
   * One engine event that opens or closes a card, to every socket that hears
   * them. Run one after the other, so a card is never sent after its `done`.
   */
  function needsEvent(event: RemoteEvent): void {
    // A conductor's card is the conductor's: no event, like the island.
    if (
      event.type === "permission"
        ? event.managed
        : event.type !== "permission-done"
    )
      return;
    needsChain = needsChain
      .then(() => fanout(event))
      .catch(() => console.error("[mobile] a card event failed"));
  }

  async function fanout(event: RemoteEvent): Promise<void> {
    if (event.type !== "permission" && event.type !== "permission-done") return;
    // NOTE: The engine's ledger of what waits is updated a moment after the
    // event is heard, so the counts below are read one tick later.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const names = await known();
    if (!names) return;
    const bridge = bridgeOf();
    const done = event.type === "permission-done" ? event.id : undefined;
    // The card is read back from the chat, so it is exactly what `needs.list`
    // gives, `askedAt` included; none left means it was answered already, and
    // the `permission_done` that follows says so.
    let found: RemotePermission | null | undefined;
    const views = new Map<string, PermissionCardView | null>();
    for (const conn of [...needsConns]) {
      if (conn.closed) continue;
      const record = deps.device(conn.deviceId);
      if (!record || record.revokedAt !== null) continue;
      if (!record.scopes.includes("sessions:read")) continue;
      const wire = record.projects.find(
        (id) => names.get(id)?.key === event.project,
      );
      if (!wire) continue;
      if (event.type === "permission") {
        if (found === undefined)
          found =
            (await bridge.permissions(event.project, event.conversation)).find(
              (card) => card.request.id === event.request.id,
            ) ?? null;
        if (!found || found.managed) continue;
        if (!views.has(wire))
          views.set(wire, await cardView(wire, found, true));
        const card = views.get(wire);
        if (card) notify(conn, "permission", { card });
      } else {
        notify(conn, "permission_done", {
          project: wire,
          conversation: event.conversation,
          requestId: event.id,
        });
      }
      try {
        const count = (await needsOf(record, false, done)).length;
        if (count !== conn.lastNeeds) {
          conn.lastNeeds = count;
          notify(conn, "needs", { count });
        }
      } catch {
        // The count is a courtesy: the next event sends it.
      }
    }
  }

  // ── Commands: send and stop ─────────────────────────────────────────────

  const held = createHeldSends({
    deliver: async (input) => {
      // NOTE: The device is read again: it may have been revoked, lost its
      // scope or its project while the prompt waited.
      const record = deps.device(input.deviceId);
      if (
        !record ||
        record.revokedAt !== null ||
        !record.scopes.includes("sessions:write")
      )
        throw new RpcError("revoked");
      const key = await engineKey(record, input.project);
      const out = await bridgeOf().send(key, input.conversation, input.text);
      if (!out.ok) throw new RpcError(out.refused);
    },
    audit: deps.audit,
    changed: (list) => deps.heldChanged?.(list),
    preview: (text) => lineOf(text, 200),
    newId: deps.newId,
    now,
    ttlMs: deps.heldMs,
  });

  function jtisOf(deviceId: string): ReturnType<typeof createSeenSet> {
    let seen = jtis.get(deviceId);
    if (!seen) {
      if (jtis.size >= 100) jtis.clear();
      seen = createSeenSet(JTI_MS, JTI_MAX, now);
      jtis.set(deviceId, seen);
    }
    return seen;
  }

  /** Refuse a command whose proof is missing, wrong, stale or used before. */
  function checkProof(
    record: DeviceRecord,
    frame: RequestFrame,
    params: Record<string, unknown>,
  ): void {
    const parsed = parseCommandProof(frame.proof);
    if (!parsed) throw new ProofError("shape");
    const fault = verifyCommandProof(
      parsed,
      record.key,
      record.id,
      Math.floor(now() / 1000),
      { method: frame.method, params },
    );
    if (fault) throw new ProofError(fault);
    // NOTE: Remembered only once it verified: a forger cannot fill the set.
    if (!jtisOf(record.id).add(parsed.proof.payload.jti))
      throw new ProofError("replay");
  }

  /**
   * Run a command once per `clientId`: a retry gets the first answer, a
   * retry that arrives while the first still runs shares it. Only an answer
   * is kept: a refusal is forgotten, so a retry can succeed.
   */
  async function once(
    conn: Conn,
    frame: RequestFrame,
    params:
      | SessionsSendParams
      | SessionsStopParams
      | PermissionAnswerRequest
      | AssistantStartParams
      | AssistantClearParams
      | AssistantWrapupParams,
    work: () => Promise<Record<string, unknown>>,
  ): Promise<{ result: Record<string, unknown>; replayed: boolean }> {
    const at = now();
    for (const [name, entry] of remembered) {
      if (entry.at + REMEMBER_MS > at) break;
      remembered.delete(name);
    }
    const name = `${conn.deviceId}\0${frame.method}\0${params.clientId}`;
    const hash = paramsHashOf(params) ?? "";
    const seen = remembered.get(name);
    if (seen) {
      // NOTE: The same id for other params is a bug in the phone, not a retry.
      if (seen.hash !== hash) throw new RpcError("invalid");
      return { result: await seen.answer, replayed: true };
    }
    // NOTE: A start makes a conversation as a first send would: it counts
    // as one.
    const limit =
      frame.method === "sessions.send" || frame.method.startsWith("assistant.")
        ? sendLimit
        : frame.method === "permission.answer"
          ? answerLimit
          : stopLimit;
    if (!limit(conn.deviceId)) throw new RpcError("rate_limited", true);
    const answer = work();
    if (remembered.size >= REMEMBER_MAX)
      remembered.delete(remembered.keys().next().value as string);
    const entry = { at, hash, answer };
    remembered.set(name, entry);
    try {
      return { result: await answer, replayed: false };
    } catch (error) {
      if (remembered.get(name) === entry) remembered.delete(name);
      throw error;
    }
  }

  /** The engine key of the session, once the device may drive it. */
  async function driven(
    record: DeviceRecord,
    params: SessionsSendParams | SessionsStopParams,
  ): Promise<string> {
    const project = await engineKey(record, params.project);
    const bridge = bridgeOf();
    if (!(await bridge.has(project, params.conversation))) throw gone();
    const refused = await bridge.refusal(project, params.conversation);
    // NOTE: The contract names each refusal: `managed`, `worker`, `terminal`.
    if (refused) throw new RpcError(refused);
    return project;
  }

  function outcomeOf(out: RemoteOutcome): RemoteOutcome & { ok: true } {
    if (!out.ok) throw new RpcError(out.refused);
    return out;
  }

  function commandRow(
    conn: Conn,
    frame: RequestFrame,
    params: SessionsSendParams | SessionsStopParams,
    result: SendResult | StopResult,
    replayed: boolean,
  ): void {
    deps.audit({
      kind: frame.method === "sessions.send" ? "session_send" : "session_stop",
      deviceId: conn.deviceId,
      project: lineOf(params.project, 200),
      conversation: lineOf(params.conversation, 200),
      detail: JSON.stringify({
        method: frame.method,
        result,
        clientId: params.clientId,
        replayed,
      }),
    });
  }

  async function send(
    conn: Conn,
    record: DeviceRecord,
    frame: RequestFrame,
    params: SessionsSendParams,
  ): Promise<Done> {
    const { result, replayed } = await once(conn, frame, params, async () => {
      if (isEnvelope(params.text)) throw new EnvelopeRefused();
      const project = await driven(record, params);
      const bridge = bridgeOf();
      if (record.sendNeedsApproval) {
        // NOTE: Answered at once with the state as it is, and nothing is
        // sent: the prompt waits on the Mac (`held.ts`).
        if (!held.room(record.id)) throw new RpcError("rate_limited", true);
        const engine = await bridge.state(project, params.conversation);
        const names = await known();
        held.hold({
          deviceId: record.id,
          deviceName: record.name,
          project: params.project,
          projectName: names?.get(params.project)?.name ?? params.project,
          conversation: params.conversation,
          text: params.text,
          clientId: params.clientId,
        } satisfies HeldInput);
        return { engine: engineViewOf(engine), held: true };
      }
      const out = outcomeOf(
        await bridge.send(project, params.conversation, params.text),
      );
      return { engine: engineViewOf(out.engine), held: false };
    });
    const answer = result as unknown as SessionsSendResult;
    commandRow(conn, frame, params, answer.held ? "held" : "sent", replayed);
    return { result };
  }

  async function stop(
    conn: Conn,
    record: DeviceRecord,
    frame: RequestFrame,
    params: SessionsStopParams,
  ): Promise<Done> {
    const { result, replayed } = await once(conn, frame, params, async () => {
      const project = await driven(record, params);
      outcomeOf(await bridgeOf().stop(project, params.conversation));
      return {};
    });
    commandRow(conn, frame, params, "stopped", replayed);
    return { result };
  }

  /**
   * Answer a waiting card, once per `clientId`.
   *
   * NOTE: Every refusal says the same for a project that is not shared and a
   * conversation or card that is not there (`gone`); the narrowed answer is
   * built here from the decision and the question answers, so nothing else
   * of the phone's params reaches the chat.
   */
  async function answerCard(
    conn: Conn,
    record: DeviceRecord,
    frame: RequestFrame,
    params: PermissionAnswerRequest,
  ): Promise<Done> {
    const { result, replayed } = await once(conn, frame, params, async () => {
      const project = await engineKey(record, params.project);
      const bridge = bridgeOf();
      if (!(await bridge.has(project, params.conversation))) throw gone();
      const refused = await bridge.refusal(project, params.conversation);
      // NOTE: A terminal runs no engine, so it asks nothing: `gone`.
      if (refused === "terminal") throw gone();
      if (refused) throw new RpcError(refused);
      const card = (
        await bridge.permissions(project, params.conversation)
      ).find((entry) => entry.request.id === params.requestId);
      if (!card) throw gone();
      if (card.managed) throw new RpcError("managed");
      const asked = card.request.questions;
      let answer: RemoteAnswer;
      if (params.decision === "deny") {
        if (params.answers !== undefined) throw new RpcError("invalid");
        answer = { decision: "deny", message: params.message };
      } else {
        if (params.message !== undefined) throw new RpcError("invalid");
        if (asked) {
          // A question card is answered with its own questions' answers.
          const known = new Set(asked.map((q) => q.question));
          const given = Object.entries(params.answers ?? {});
          if (
            given.length === 0 ||
            given.some(([q, text]) => !known.has(q) || text.trim() === "")
          )
            throw new RpcError("invalid");
          answer = { decision: "allow_once", answers: params.answers };
        } else {
          if (params.answers !== undefined) throw new RpcError("invalid");
          answer = { decision: "allow_once" };
        }
      }
      const out = await bridge.answer(
        project,
        params.conversation,
        params.requestId,
        answer,
      );
      if (!out.ok) throw new RpcError(out.refused);
      return {};
    });
    deps.audit({
      kind: "permission_answer",
      deviceId: conn.deviceId,
      project: lineOf(params.project, 200),
      conversation: lineOf(params.conversation, 200),
      detail: JSON.stringify({
        method: frame.method,
        result: "answered",
        requestId: lineOf(params.requestId, 200),
        decision: params.decision,
        clientId: params.clientId,
        replayed,
      }),
    });
    return { result };
  }

  /**
   * The project's Assistant conversation, by the id `sessions.*` take.
   *
   * NOTE: Not a command: nothing changes, so no proof and no `once`. The
   * checks are the others' (device, scope, shape, `engineKey`); a project not
   * given and an Assistant never opened are the same `gone`.
   */
  async function assistantOpen(
    conn: Conn,
    record: DeviceRecord,
    params: AssistantOpenParams,
  ): Promise<AssistantOpenResult> {
    const project = await engineKey(record, params.project);
    const conversation = await bridgeOf().assistant(project);
    if (!conversation) throw gone();
    deps.audit({
      kind: "assistant_open",
      deviceId: conn.deviceId,
      project: lineOf(params.project, 200),
      conversation: lineOf(conversation, 200),
      detail: JSON.stringify({
        method: "assistant.open",
        result: "opened",
        clientId: params.clientId,
      }),
    });
    return { conversation };
  }

  /**
   * The project's Assistant conversation, made empty when it has none
   * (BE-54): main's own `startAssistant`, which the Mac's first send then
   * starts. A command (proof, `once`, one row); no toast on the Mac.
   */
  async function assistantStart(
    conn: Conn,
    record: DeviceRecord,
    frame: RequestFrame,
    params: AssistantStartParams,
  ): Promise<Done> {
    const { result, replayed } = await once(conn, frame, params, async () => {
      const project = await engineKey(record, params.project);
      const started = await bridgeOf().startAssistant(project);
      return {
        conversation: started.conversation,
        created: started.created,
      } satisfies AssistantStartResult;
    });
    const answer = result as unknown as AssistantStartResult;
    deps.audit({
      kind: "assistant_start",
      deviceId: conn.deviceId,
      project: lineOf(params.project, 200),
      conversation: lineOf(answer.conversation, 200),
      detail: JSON.stringify({
        method: "assistant.start",
        result: answer.created ? "created" : "existing",
        clientId: params.clientId,
        replayed,
      }),
    });
    return { result };
  }

  /**
   * Clear the project Assistant's conversation (BE-55): the Mac's reset of a
   * conductor (its lock, its hourly cap shared with the Mac, its working
   * check), then a new reserved id as `assistant.start` makes. A command
   * (proof, `once`, one row); a refusal is forgotten, so `busy` is never
   * replayed. No toast on the Mac.
   */
  async function assistantClear(
    conn: Conn,
    record: DeviceRecord,
    frame: RequestFrame,
    params: AssistantClearParams,
  ): Promise<Done> {
    const { result, replayed } = await once(conn, frame, params, async () => {
      const project = await engineKey(record, params.project);
      try {
        const cleared = await bridgeOf().clearAssistant(project);
        return {
          conversation: cleared.conversation,
          previous: cleared.previous,
        } satisfies AssistantClearResult;
      } catch (error) {
        throw manageCode(error) ?? error;
      }
    });
    const answer = result as unknown as AssistantClearResult;
    deps.audit({
      kind: "assistant_clear",
      deviceId: conn.deviceId,
      project: lineOf(params.project, 200),
      conversation: lineOf(answer.previous, 200),
      detail: JSON.stringify({
        method: "assistant.clear",
        result: "cleared",
        clientId: params.clientId,
        replayed,
      }),
    });
    return { result };
  }

  /**
   * Wrap up the project Assistant's conversation (BE-55), as the Mac's Wrap
   * up does: answered `running` once the turn is asked, a refusal before
   * that is the answer (and forgotten). The end goes to the device's
   * sockets as `assistant_wrapped` and is kept for a retry of the same
   * `clientId`, which answers `running`, `done` or the error.
   */
  async function assistantWrapup(
    conn: Conn,
    record: DeviceRecord,
    frame: RequestFrame,
    params: AssistantWrapupParams,
  ): Promise<Done> {
    const name = `${conn.deviceId}\0${frame.method}\0${params.clientId}`;
    const at = now();
    for (const [key, entry] of wrapups) {
      if (entry.at + REMEMBER_MS > at) break;
      wrapups.delete(key);
    }
    const deviceId = conn.deviceId;
    const { replayed } = await once(conn, frame, params, async () => {
      const project = await engineKey(record, params.project);
      let finished: Awaited<
        ReturnType<RemoteConversationBridge["wrapupAssistant"]>
      >["finished"];
      try {
        ({ finished } = await bridgeOf().wrapupAssistant(project));
      } catch (error) {
        throw manageCode(error) ?? error;
      }
      if (wrapups.size >= REMEMBER_MAX)
        wrapups.delete(wrapups.keys().next().value as string);
      const entry: { at: number; outcome: WrapupOutcome } = {
        at,
        outcome: { state: "running" },
      };
      wrapups.set(name, entry);
      void finished.then(
        (done) => {
          const result: AssistantWrapupResult = {
            state: "done",
            conversation: done.conversation,
            previous: done.previous,
            summary:
              done.summary.slice(0, MOBILE_LIMITS.turnTextChars).trim() ||
              "(empty handoff)",
          };
          entry.outcome = { state: "done", result };
          wrapped(deviceId, params, {
            clientId: params.clientId,
            conversation: result.conversation,
            previous: result.previous,
            summary: result.summary,
          });
        },
        (error: unknown) => {
          if (!(error instanceof RpcError) && !manageCode(error))
            console.error("[mobile] a wrap-up failed");
          const refused = asRpcError(error);
          entry.outcome = { state: "failed", error: refused };
          wrapped(deviceId, params, {
            clientId: params.clientId,
            error: {
              code: refused.code,
              message: refused.text,
              retryable: refused.retryable,
            },
          });
        },
      );
      return { state: "running" } satisfies AssistantWrapupResult;
    });
    if (!replayed) return { result: { state: "running" } };
    const outcome = wrapups.get(name)?.outcome ?? { state: "running" };
    deps.audit({
      kind: "assistant_wrapup",
      deviceId: conn.deviceId,
      project: lineOf(params.project, 200),
      detail: JSON.stringify({
        method: "assistant.wrapup",
        result: outcome.state === "failed" ? outcome.error.code : outcome.state,
        clientId: params.clientId,
        replayed: true,
      }),
    });
    if (outcome.state === "failed") throw outcome.error;
    return {
      result: outcome.state === "done" ? { ...outcome.result } : outcome,
    };
  }

  /**
   * A wrap-up's end: one row, and `assistant_wrapped` to every socket of the
   * device that named `assistant.wrapup` (none open: the retry reads it).
   */
  function wrapped(
    deviceId: string,
    params: AssistantWrapupParams,
    data: AssistantWrappedEvent,
  ): void {
    const done = "conversation" in data;
    deps.audit({
      kind: "assistant_wrapup",
      deviceId,
      project: lineOf(params.project, 200),
      conversation: done ? lineOf(data.previous, 200) : undefined,
      detail: JSON.stringify({
        method: "assistant.wrapup",
        result: done ? "wrapped" : data.error.code,
        clientId: params.clientId,
        replayed: false,
      }),
    });
    const body = data as unknown as Record<string, unknown>;
    if (
      mobileShapeProblems(MOBILE_EVENTS.assistant_wrapped.data, body).length > 0
    ) {
      console.error("[mobile] an event did not fit the contract");
      return;
    }
    for (const conn of conns)
      if (conn.deviceId === deviceId && conn.wrapped && !conn.closed)
        write(conn, { type: "event", event: "assistant_wrapped", data: body });
  }

  /**
   * One page of the board, read only.
   *
   * NOTE: The phone's `lane` and `cursor` are values, never a query: main
   * builds the board query (`boardForPhone`). A cursor that is not ours is
   * `invalid`; an unknown lane is an empty page.
   */
  async function boardView(
    conn: Conn,
    record: DeviceRecord,
    params: BoardViewParams,
  ): Promise<BoardView> {
    const key = await engineKey(record, params.project);
    if (params.cursor !== undefined && !boardCursorOk(params.cursor))
      throw new RpcError("invalid", false, "That page is not one of ours.");
    const read = await deps.board.view(key, params.lane ?? null);
    const view = boardViewOf(params.project, read, {
      lane: params.lane,
      cursor: params.cursor,
    });
    if (!view) throw new RpcError("internal");
    deps.audit({
      kind: "board_view",
      deviceId: conn.deviceId,
      project: lineOf(params.project, 200),
      detail: JSON.stringify({
        method: "board.view",
        result: "read",
        clientId: params.clientId,
        lanes: view.lanes.length,
        cards: view.cards.length,
        lane: params.lane !== undefined,
        more: view.nextCursor !== null,
      }),
    });
    return view;
  }

  /** One card's page, read only: `gone` when it is not on that board. */
  async function boardCard(
    conn: Conn,
    record: DeviceRecord,
    params: BoardCardParams,
  ): Promise<CardDetailView> {
    const key = await engineKey(record, params.project);
    const read = await deps.board.card(key, params.card);
    if (!read) throw gone();
    const view = cardDetailViewOf(read);
    if (!view) throw new RpcError("internal");
    deps.audit({
      kind: "board_card",
      deviceId: conn.deviceId,
      project: lineOf(params.project, 200),
      detail: JSON.stringify({
        method: "board.card",
        result: "read",
        clientId: params.clientId,
        card: lineOf(view.id, 200),
        checklist: view.checklist.length,
      }),
    });
    return view;
  }

  /**
   * The phone unpairs itself (BE-45/D1). The params name no device: only the
   * socket's own can go, so a phone can never revoke another one.
   *
   * NOTE: The answer goes first. `handle` writes it with `socket.send`, which
   * queues the frame on the socket before `afterSend` runs; the revoke then
   * closes the socket with 4403 and the close frame goes out behind it, so
   * the phone reads `{}` and then the close. Its held prompts are dropped
   * before the revoke, which marks the row, deletes the tickets, closes every
   * socket of the device and writes the audit row.
   */
  function selfRevoke(conn: Conn): Done {
    return {
      result: {},
      afterSend: () => {
        held.drop(conn.deviceId);
        deps.revoke(conn.deviceId);
      },
    };
  }

  // ── Dispatch ────────────────────────────────────────────────────────────

  async function run(conn: Conn, frame: RequestFrame): Promise<Done> {
    // 1. Still paired? Read fresh: a revoke must bite on the next call.
    const record = deps.device(conn.deviceId);
    if (!record || record.revokedAt !== null) throw new RpcError("revoked");
    // 2. A method the contract knows, a capability this desktop offers, a
    //    scope the device holds.
    const method = frame.method as MobileMethodName;
    if (!Object.hasOwn(MOBILE_METHODS, method))
      throw new RpcError("unsupported_method");
    const spec = MOBILE_METHODS[method];
    if (method !== "hello" && method !== "ping" && !conn.greeted)
      throw new RpcError("invalid", false, "Say hello first.");
    if (
      !(SUPPORTED_CAPABILITIES as readonly string[]).includes(spec.capability)
    )
      throw new RpcError("unsupported_capability");
    if (spec.scope && !record.scopes.includes(spec.scope))
      throw new RpcError("forbidden_scope");
    // 3. The params fit the contract.
    const bad = paramsProblems(method, frame.params);
    if (bad === null) throw new RpcError("unsupported_method");
    if (bad.length > 0) throw new RpcError("invalid");
    const params = frame.params;
    // 4. The proof, for a command that changes something.
    if (spec.proof) checkProof(record, frame, params);
    // 5. The method.
    switch (method) {
      case "hello":
        return { result: { ...hello(conn, record, params) } };
      case "ping":
        return { result: { serverTime: new Date(now()).toISOString() } };
      case "projects.list":
        return { result: { ...(await projectsList(record)) } };
      case "sessions.list":
        return {
          result: {
            ...(await sessionsList(
              record,
              params as unknown as SessionsListParams,
            )),
          },
        };
      case "sessions.subscribe":
        return subscribe(
          conn,
          record,
          params as unknown as SessionsSubscribeParams,
        );
      case "sessions.unsubscribe":
        return {
          result: unsubscribe(
            conn,
            params as unknown as SessionsUnsubscribeParams,
          ),
        };
      case "sessions.earlier":
        return {
          result: {
            ...(await earlier(
              record,
              params as unknown as SessionsEarlierParams,
            )),
          },
        };
      case "needs.list":
        return { result: { ...(await needsList(conn, record)) } };
      case "assistant.start":
        return assistantStart(
          conn,
          record,
          frame,
          params as unknown as AssistantStartParams,
        );
      case "assistant.clear":
        return assistantClear(
          conn,
          record,
          frame,
          params as unknown as AssistantClearParams,
        );
      case "assistant.wrapup":
        return assistantWrapup(
          conn,
          record,
          frame,
          params as unknown as AssistantWrapupParams,
        );
      case "assistant.open":
        return {
          result: {
            ...(await assistantOpen(
              conn,
              record,
              params as unknown as AssistantOpenParams,
            )),
          },
        };
      case "board.view":
        return {
          result: {
            ...(await boardView(
              conn,
              record,
              params as unknown as BoardViewParams,
            )),
          },
        };
      case "board.card":
        return {
          result: {
            ...(await boardCard(
              conn,
              record,
              params as unknown as BoardCardParams,
            )),
          },
        };
      case "permission.answer":
        return answerCard(
          conn,
          record,
          frame,
          params as unknown as PermissionAnswerRequest,
        );
      case "sessions.send":
        return send(
          conn,
          record,
          frame,
          params as unknown as SessionsSendParams,
        );
      case "sessions.stop":
        return stop(
          conn,
          record,
          frame,
          params as unknown as SessionsStopParams,
        );
      case "device.revoke":
        return selfRevoke(conn);
      default:
        throw new RpcError("unsupported_capability");
    }
  }

  /** Methods with one audit row whatever came of them. */
  const COMMANDS: ReadonlySet<string> = new Set([
    "sessions.send",
    "sessions.stop",
    "permission.answer",
    "assistant.start",
    "assistant.clear",
    "assistant.wrapup",
  ]);

  async function handle(conn: Conn, frame: RequestFrame): Promise<void> {
    if (conn.inflight >= INFLIGHT_MAX || !conn.allow("calls")) {
      const error = new RpcError("rate_limited", true);
      refuse(conn, frame, error);
      write(conn, errorFrame(frame.id, error));
      return;
    }
    conn.inflight += 1;
    // NOTE: Set once the method itself has answered. A drifted result fails
    // after that, when a command already wrote its row.
    let ran = false;
    try {
      const done = await run(conn, frame);
      ran = true;
      const spec = MOBILE_METHODS[frame.method as MobileMethodName];
      // A drifted result is never sent: the phone is told the desktop failed.
      if (mobileShapeProblems(spec.result, done.result).length > 0) {
        console.error("[mobile] a result did not fit the contract");
        throw new RpcError("internal");
      }
      write(conn, {
        type: "response",
        id: frame.id,
        ok: true,
        result: done.result,
      });
      done.afterSend?.();
    } catch (caught) {
      const error =
        caught instanceof RpcError
          ? caught
          : (() => {
              console.error("[mobile] a call failed");
              return new RpcError("internal");
            })();
      const named = frame.params as Record<string, unknown>;
      // NOTE: A command keeps its one row when the engine fails too
      // (`internal`, metadata only); other methods log no internal faults.
      if (error.code !== "internal" || (!ran && COMMANDS.has(frame.method)))
        refuse(conn, frame, error, named.project, named.conversation);
      write(conn, errorFrame(frame.id, error));
      // The phone forgets the pairing on `revoked`; the socket ends with it.
      if (error.code === "revoked") conn.socket.close(4403, "revoked");
      // A bad proof ends the socket: the phone mints a new ticket and signs
      // again (contract close code `reauth`).
      if (error instanceof ProofError) conn.socket.close(REAUTH, "proof");
    } finally {
      conn.inflight -= 1;
    }
  }

  return {
    subscriptions: () => [...index.values()].reduce((n, s) => n + s.size, 0),
    heldSends: () => held.list(),
    answerHeldSend: (id, decision) => held.answer(id, decision),
    dropHeld: (deviceId) => held.drop(deviceId),
    attach(socket, deviceId) {
      const conn: Conn = {
        socket,
        deviceId,
        greeted: false,
        closed: false,
        inflight: 0,
        subs: new Map(),
        allow: createWindowLimiter(CALLS_PER_MINUTE, 60_000, now),
        needs: false,
        lastNeeds: null,
        wrapped: false,
      };
      conns.add(conn);
      socket.onClose(() => {
        conn.closed = true;
        conns.delete(conn);
        needsConns.delete(conn);
        releaseTap();
        for (const sub of [...conn.subs.values()]) drop(sub);
      });
      socket.onMessage((text, bytes) => {
        if (conn.closed) return;
        // NOTE: No binary in v1, and a frame over the cap closes the socket
        // (the server's `maxPayload` does the same before this runs).
        if (text === null) return socket.close(1003, "text only");
        if (bytes > MOBILE_LIMITS.requestBytes)
          return socket.close(1009, "frame too large");
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          return socket.close(1008, "invalid frame");
        }
        if (!isMobileEnvelope(value) || value.type !== "request")
          return socket.close(1008, "invalid frame");
        void handle(conn, value);
      });
    },
  };
}
