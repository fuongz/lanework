#!/usr/bin/env bun
/**
 * The mobile gateway parity gate (BE-43, slice 8). Boots the gateway from
 * source on this Mac's LAN address, pairs a scripted phone against a fake engine bridge and
 * checks every frame it hears with the contract's own checkers in
 * `@lanework/contracts`, the ones the desktop runs on the way out
 * (`electron/main/mobile/rpc.ts`, `server.ts`):
 *
 * - `GET /v1/hello` fits `isPublicHello`, and names `SUPPORTED_CAPABILITIES`
 *   (`electron/main/mobile/capabilities.ts`) and nothing else;
 * - the pairing runs end to end: a code is opened, the phone proves it holds
 *   the key, its SAS equals the Mac's, the Mac answers Allow through the
 *   pairing API the IPC uses, and the `/v1/pair` answer fits `isPairResult`;
 * - a ticket is minted with a signed proof and spent on the socket upgrade;
 * - `hello` over the socket fits `isHelloResult` and names
 *   `SUPPORTED_CAPABILITIES`;
 * - every method in `MOBILE_METHODS` is called at least once with valid
 *   params (signed when its spec says `proof: true`), and each answer is `ok`
 *   and fits `mobileShapeProblems(spec.result, result)`; every method whose
 *   capability the desktop offers answers, never `unsupported_*`;
 * - every frame, responses and events alike, fits `isMobileEnvelope`, and an
 *   event's data fits its `MOBILE_EVENTS` shape; the fake engine raises a new
 *   turn, a new card and an answered one, and the phone hears all three;
 * - an unknown method answers `unsupported_method`;
 * - a POST to `/v1/ticket` that carries an `Origin` header is refused (403);
 * - `device.revoke` answers `{}` and then the socket closes with 4403, and a
 *   ticket asked for afterwards is refused with 401 `revoked` (the audit row
 *   says `by: "phone"`);
 * - every row of the phone names it in its detail, and send and stop rows
 *   carry a result from the documented lists;
 * - the audit rows hold no pairing secret, ticket or proof.
 *
 * Run from source with Bun (it imports the TypeScript of the gateway and the
 * contract, and needs no Electron and no build): from `apps/desktop`,
 * `bun scripts/mobile-parity.mjs`.
 *
 * NOTE: Not a test, and it never touches the user's app data. The identity is
 * made in memory (`generateIdentity`, no `safeStorage`); devices, tickets and
 * audit rows are in-memory stand-ins for `devices-store.ts` and `audit.ts`
 * (which need the app database); the conversations are a fake bridge. The
 * listener binds a LAN address picked by the app's own policy
 * (`bind.ts` `listInterfaces`: private IPv4 or Tailscale, never loopback or a
 * wildcard), so the bind rule runs as it does in the app; it is up only for
 * the seconds the run takes, and its one pairing code is this script's. A temp folder is made for it and removed on
 * the way out.
 *
 * NOTE: Nothing it imports loads `electron`. `rpc.ts` reaches the chat only
 * through the bridge it is handed, and its imports from `../conversation` are
 * types; `rpc.test.ts` imports it under plain Bun the same way.
 */
import {
  createHash,
  randomBytes,
  randomUUID,
  webcrypto,
  X509Certificate,
} from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import https from "node:https";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import {
  CAPABILITIES,
  ERROR_CODES,
  isHelloResult,
  isMobileEnvelope,
  isPairResult,
  isPublicHello,
  isTicketResult,
  MOBILE_CLOSE_CODES,
  MOBILE_EVENTS,
  MOBILE_LIMITS,
  MOBILE_METHODS,
  MOBILE_SUBPROTOCOL,
  mobileShapeProblems,
  PAIR_PROOF_LAYOUT,
  PROTOCOL_VERSION,
  parsePairingUrl,
  SAS_LAYOUT,
  SCOPES,
  sasFromDigest,
  TICKET_SUBPROTOCOL_PREFIX,
} from "@lanework/contracts";
import WebSocket from "ws";
import {
  HELD_RESULTS,
  readDetail,
  SEND_RESULTS,
  STOP_RESULTS,
  safeDetail,
  withDeviceName,
} from "../electron/main/mobile/audit-detail.ts";
import { listInterfaces } from "../electron/main/mobile/bind.ts";
import { SUPPORTED_CAPABILITIES } from "../electron/main/mobile/capabilities.ts";
import { createPairing } from "../electron/main/mobile/pairing.ts";
import { thumbprintOf } from "../electron/main/mobile/proof.ts";
import { createRpc, fromWebSocket } from "../electron/main/mobile/rpc.ts";
import {
  createSocketRegistry,
  PORT_ATTEMPTS,
  randomId,
  startListener,
} from "../electron/main/mobile/server.ts";
import { createTickets } from "../electron/main/mobile/tickets.ts";
import { generateIdentity } from "../electron/main/mobile/tls.ts";

const FIRST_PORT = 47_690;
const CALL_TIMEOUT_MS = 10_000;
const WHOLE_RUN_MS = 90_000;
const PROJECT = "proj-parity";
const CONVERSATION = "conv-a";
const ASSISTANT = "conv-assistant";
const REQUEST_ID = "req-parity-1";
/** The card the fake engine raises while the phone listens (check 38). */
const LIVE_REQUEST_ID = "req-parity-live";
const CARD_ID = "card-parity-1";
const subtle = webcrypto.subtle;

// ── The checks ──────────────────────────────────────────────────────────────

let number = 0;
let failed = 0;
/** Record one numbered check: PASS or FAIL, with the detail only on a fail. */
function check(label, ok, detail = "") {
  number += 1;
  if (!ok) failed += 1;
  const line = `${ok ? "PASS" : "FAIL"} ${String(number).padStart(2, "0")} ${label}`;
  console.log(!ok && detail ? `${line}\n     ${detail}` : line);
  return ok;
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const raw = (text) => Buffer.from(text, "base64url");
const sha = async (bytes) =>
  new Uint8Array(await subtle.digest("SHA-256", bytes));
const cat = (...parts) => Buffer.concat(parts.map((part) => Buffer.from(part)));
const sign = async (key, bytes) =>
  b64(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, bytes));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** RFC 8785 for the plain values a command carries: sorted keys, no spaces. */
const canon = (value) =>
  value === null || typeof value !== "object"
    ? JSON.stringify(value)
    : Array.isArray(value)
      ? `[${value.map(canon).join(",")}]`
      : `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canon(value[key])}`)
          .join(",")}}`;

// ── The Mac's side: in-memory stand-ins for the app's stores ────────────────

const audit = [];
/** DeviceRecord by id: what `devices-store.ts` keeps in `mobile_devices`. */
const devices = new Map();

/**
 * One audit row, as `recordAudit` writes it: the device's name copied into
 * the detail, then the metadata-only guard (BE-46).
 */
const record = (entry) => {
  const name =
    entry.deviceId === undefined
      ? null
      : (devices.get(entry.deviceId)?.name ?? null);
  const detail = safeDetail(withDeviceName(entry.detail, name));
  audit.push({ ...entry, ...(detail === undefined ? {} : { detail }) });
};
/** Live tickets by hash: what `devices-store.ts` keeps in memory. */
const liveTickets = new Map();
const issuedTickets = [];
const hashOf = (ticket) =>
  createHash("sha256").update(ticket).digest("base64url");

const activeDevices = () =>
  [...devices.values()].filter((device) => device.revokedAt === null);

const store = {
  hasRoom: () => activeDevices().length < MOBILE_LIMITS.devices,
  insert(device) {
    const record = {
      id: device.id,
      name: device.name,
      key: device.key,
      scopes: [...device.scopes],
      projects: [...device.projects],
      createdAt: device.now,
      lastSeenAt: null,
      lastIp: device.ip,
      revokedAt: null,
      sendNeedsApproval: false,
    };
    devices.set(record.id, record);
    return record;
  },
  repair(id, device) {
    const old = devices.get(id);
    if (!old || old.revokedAt !== null) return null;
    const next = {
      ...old,
      key: device.key,
      scopes: [...device.scopes],
      projects: [...device.projects],
      lastIp: device.ip,
    };
    devices.set(id, next);
    return next;
  },
  byThumbprint: (thumbprint) =>
    activeDevices().find((device) => thumbprintOf(device.key) === thumbprint) ??
    null,
  get: (id) => devices.get(id) ?? null,
  touch(id, ip, now) {
    const device = devices.get(id);
    if (device) devices.set(id, { ...device, lastSeenAt: now, lastIp: ip });
  },
  mint(deviceId, now = Date.now()) {
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = now + 60_000;
    liveTickets.set(hashOf(ticket), { deviceId, expiresAt });
    issuedTickets.push(ticket);
    return { ticket, expiresAt };
  },
  burn(ticket, now = Date.now()) {
    const found = liveTickets.get(hashOf(ticket));
    liveTickets.delete(hashOf(ticket));
    return found && found.expiresAt > now ? found.deviceId : null;
  },
  revoke(registry, id, now = Date.now()) {
    const device = devices.get(id);
    if (!device || device.revokedAt !== null) return false;
    devices.set(id, { ...device, revokedAt: now });
    for (const [key, value] of liveTickets)
      if (value.deviceId === id) liveTickets.delete(key);
    registry.closeDevice(id, MOBILE_CLOSE_CODES.revoked, "revoked");
    record({
      kind: "device_revoked",
      deviceId: id,
      detail: JSON.stringify({ by: "phone" }),
    });
    return true;
  },
};

/** The DNS names in a certificate's SAN, for the `Host` check (as `index.ts`). */
function certNames(cert) {
  const san = new X509Certificate(cert).subjectAltName ?? "";
  return san
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("DNS:"))
    .map((part) => part.slice(4));
}

// ── The fake engine ─────────────────────────────────────────────────────────

const AT = "2026-12-16T09:00:00.000Z";

const turns = [
  { role: "user", id: "u1", text: "hello", attachments: [], at: AT },
  {
    role: "assistant",
    id: "a1",
    blocks: [
      { type: "text", text: "hi" },
      {
        type: "tools",
        calls: [
          {
            id: "t1",
            tool: "Bash",
            kind: "command",
            summary: "ls -la",
            input: '{"command":"ls -la"}',
            output: "total 0",
            error: false,
            filePath: null,
            subagent: null,
            startedAt: null,
            durationMs: null,
          },
        ],
      },
    ],
    model: null,
    usage: null,
    at: AT,
    endedAt: null,
    open: false,
  },
  { role: "user", id: "u2", text: "and now?", attachments: [], at: AT },
  {
    role: "assistant",
    id: "a2",
    blocks: [{ type: "text", text: "done" }],
    model: null,
    usage: null,
    at: AT,
    endedAt: null,
    open: false,
  },
];

const row = (conversation) => ({
  conversation,
  agent: "claude",
  title: `Session ${conversation}`,
  model: "claude-sonnet-5-5",
  updatedAt: AT,
  managed: false,
  status: "idle",
  waitingCount: conversation === CONVERSATION ? 1 : 0,
});

/** The one card that waits on the user until `permission.answer` takes it. */
const pending = [
  {
    project: PROJECT,
    conversation: CONVERSATION,
    request: {
      id: REQUEST_ID,
      tool: "Bash",
      summary: "List the folder",
      input: '{"command":"ls"}',
      suggestMode: null,
      questions: null,
    },
    managed: false,
    askedAt: AT,
  },
];

const sent = { sends: [], stops: [], answers: [] };

/** The gateway's taps on the fake engine: `emit` reaches each. */
const taps = new Set();
let liveSeq = 10;
const emit = (event) => {
  liveSeq += 1;
  for (const tap of [...taps]) tap({ ...event, seq: liveSeq });
};

/** A new turn, as the engine reports one that just landed. */
const liveTurn = {
  role: "assistant",
  id: "a3",
  blocks: [{ type: "text", text: "a live turn" }],
  model: null,
  usage: null,
  at: AT,
  endedAt: null,
  open: false,
};

/** A new card, as the engine raises one while the phone listens. */
const liveCard = {
  project: PROJECT,
  conversation: CONVERSATION,
  request: {
    id: LIVE_REQUEST_ID,
    tool: "Read",
    summary: "Read the notes",
    input: '{"file_path":"notes.md"}',
    suggestMode: null,
    questions: null,
  },
  managed: false,
  askedAt: AT,
};

const bridge = {
  has: async (project, conversation) =>
    project === PROJECT && conversation === CONVERSATION,
  headOf: async (_project, conversation) => conversation,
  list: async (project) => ({
    rows: project === PROJECT ? [row(CONVERSATION)] : [],
    more: false,
  }),
  read: async (_project, conversation) => ({
    conversation,
    turns,
    earlier: 0,
    seq: 10,
    engine: { state: "idle" },
    managed: false,
  }),
  earlier: async (_project, _conversation, before) =>
    before === "gone" ? null : { turns: turns.slice(0, 1), earlier: 0 },
  // NOTE: Null events: the cursor is no use, the phone takes a snapshot.
  replaySince: async () => ({ seq: 10, events: null }),
  addTap: (tap) => {
    taps.add(tap);
    return () => taps.delete(tap);
  },
  assistant: async (project) => (project === PROJECT ? ASSISTANT : null),
  waiting: async () =>
    pending.length
      ? [
          {
            project: PROJECT,
            conversation: CONVERSATION,
            title: `Session ${CONVERSATION}`,
            since: AT,
            managed: false,
            count: pending.length,
          },
        ]
      : [],
  state: async () => ({ state: "idle" }),
  refusal: async () => null,
  send: async (project, conversation, text) => {
    sent.sends.push({ project, conversation, text });
    return { ok: true, engine: { state: "idle" } };
  },
  stop: async (project, conversation) => {
    sent.stops.push({ project, conversation });
    return { ok: true, engine: { state: "idle" } };
  },
  permissions: async (project, conversation) =>
    pending.filter(
      (card) => card.project === project && card.conversation === conversation,
    ),
  cards: async (projects) =>
    pending.filter((card) => projects.includes(card.project)),
  adds: async () => null,
  answer: async (project, conversation, requestId, answer) => {
    const at = pending.findIndex(
      (card) =>
        card.project === project &&
        card.conversation === conversation &&
        card.request.id === requestId,
    );
    if (at < 0) return { ok: false, refused: "gone" };
    pending.splice(at, 1);
    sent.answers.push({ requestId, answer });
    emit({ type: "permission-done", project, conversation, id: requestId });
    return { ok: true };
  },
};

const boardCard = {
  id: CARD_ID,
  revision: 1,
  taskId: "PAR-1",
  title: "Check the parity",
  body: "The body of the card.",
  columnKey: "todo",
  categoryKey: "backend",
  priority: "medium",
  tags: [],
  rank: "m",
  createdAt: AT,
  updatedAt: AT,
  type: "issue",
  parentId: null,
  estimate: null,
  dueAt: null,
  checklist: [
    {
      key: "V1",
      section: "verify",
      text: "Every frame fits",
      checked: false,
      checkedAt: null,
      note: null,
      group: null,
    },
  ],
  checklistProgress: { done: 0, total: 1 },
  stale: null,
  changesRequested: null,
  assignees: null,
  subscribers: null,
  subscribed: null,
  favorite: null,
  commentCount: null,
  attachments: null,
};

const board = {
  view: async () => ({
    columns: [
      {
        key: "todo",
        name: "To do",
        role: null,
        icon: "",
        tone: "",
        position: 0,
      },
      {
        key: "done",
        name: "Done",
        role: null,
        icon: "",
        tone: "",
        position: 1,
      },
    ],
    cards: [boardCard],
    counts: null,
    complete: true,
  }),
  card: async (_key, card) =>
    card === CARD_ID ? { card: boardCard, checkpoint: null } : null,
};

// ── The scripted phone ──────────────────────────────────────────────────────

/** A request to the gateway that checks the pin and nothing else. */
function request(host, port, pin, method, path, options = {}) {
  const { headers = {}, body } = options;
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = https.request(
      {
        host,
        port,
        method,
        path,
        headers: {
          ...headers,
          ...(data
            ? {
                "content-type": "application/json",
                "content-length": data.length,
              }
            : {}),
        },
        rejectUnauthorized: false,
        minVersion: "TLSv1.3",
        checkServerIdentity: (_name, cert) =>
          pinOf(cert.raw) === pin ? undefined : new Error("pin mismatch"),
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString();
          let json = text;
          try {
            json = JSON.parse(text);
          } catch {
            // Not JSON: keep the text.
          }
          resolve({ status: res.statusCode, body: json });
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(CALL_TIMEOUT_MS, () => req.destroy(new Error("timed out")));
    req.end(data);
  });
}

function pinOf(certDer) {
  const spki = new X509Certificate(certDer).publicKey.export({
    type: "spki",
    format: "der",
  });
  return createHash("sha256").update(spki).digest("base64url");
}

const compactOf = async (key, header, payload) => {
  const enc = (value) => b64(Buffer.from(JSON.stringify(value)));
  const input = `${enc(header)}.${enc(payload)}`;
  return `${input}.${await sign(key, Buffer.from(input))}`;
};

/** A phone: one key, and the proofs it signs with it. */
async function makePhone() {
  const pair = await subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await subtle.exportKey("jwk", pair.publicKey);
  const key = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
  const jkt = b64(
    await sha(
      Buffer.from(`{"crv":"P-256","kty":"EC","x":"${key.x}","y":"${key.y}"}`),
    ),
  );
  const jti = () => b64(webcrypto.getRandomValues(new Uint8Array(16)));
  const iat = () => Math.floor(Date.now() / 1000);
  return {
    key,
    privateKey: pair.privateKey,
    jkt,
    /** `Authorization` for `POST /v1/ticket`. */
    ticketProof: async (deviceId) =>
      `Lanework-Proof ${await compactOf(
        pair.privateKey,
        { alg: "ES256", typ: "lw-ticket+jwt", kid: deviceId },
        {
          htm: "POST",
          htu: "/v1/ticket",
          iat: iat(),
          jti: jti(),
          did: deviceId,
          jkt,
        },
      )}`,
    /** The proof frame of a command over the socket. */
    commandProof: async (deviceId, method, params) =>
      compactOf(
        pair.privateKey,
        { alg: "ES256", typ: "lw-command+jwt", kid: deviceId },
        {
          htm: "WS",
          htu: "/v1/socket",
          iat: iat(),
          jti: jti(),
          did: deviceId,
          jkt,
          method,
          cid: params.clientId,
          ph: b64(await sha(Buffer.from(canon(params)))),
        },
      ),
  };
}

/** Open the socket with a ticket and keep every frame it hears. */
function openSocket(endpoint, ticket) {
  const frames = [];
  const waiting = new Map();
  /** What happened, in the order it was heard: `frame:<id>` and `close:<code>`. */
  const order = [];
  const ws = new WebSocket(
    `wss://${endpoint.host}:${endpoint.port}/v1/socket`,
    [MOBILE_SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${ticket}`],
    {
      rejectUnauthorized: false,
      minVersion: "TLSv1.3",
      checkServerIdentity: (_name, cert) =>
        pinOf(cert.raw) === endpoint.pin
          ? undefined
          : new Error("pin mismatch"),
    },
  );
  let closeInfo = null;
  let onClose = () => {};
  const closed = new Promise((resolve) => {
    onClose = resolve;
  });
  ws.on("message", (data) => {
    const text = Buffer.from(data).toString("utf8");
    let frame;
    try {
      frame = JSON.parse(text);
    } catch {
      frame = { type: "unparsable", text: text.slice(0, 80) };
    }
    frames.push(frame);
    if (frame.type === "response") {
      order.push(`frame:${frame.id}`);
      waiting.get(frame.id)?.(frame);
      waiting.delete(frame.id);
    }
  });
  ws.on("close", (code, reason) => {
    closeInfo = { code, reason: reason.toString() };
    order.push(`close:${code}`);
    onClose(closeInfo);
    for (const resolve of waiting.values()) resolve(null);
    waiting.clear();
  });
  ws.on("error", () => {});
  const opened = new Promise((resolve) => {
    ws.on("open", () => resolve({ ok: true, protocol: ws.protocol }));
    ws.on("unexpected-response", (_req, res) =>
      resolve({ ok: false, status: res.statusCode }),
    );
    ws.on("error", (error) => resolve({ ok: false, error: error.message }));
  });
  return {
    ws,
    frames,
    order,
    opened,
    closed,
    closeInfo: () => closeInfo,
    /** Send a request frame and resolve with its response (null on close). */
    send(frame) {
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(frame.id);
          resolve(undefined);
        }, CALL_TIMEOUT_MS);
        waiting.set(frame.id, (response) => {
          clearTimeout(timer);
          resolve(response);
        });
        ws.send(JSON.stringify(frame));
      });
    },
  };
}

// ── The run ─────────────────────────────────────────────────────────────────

const home = mkdtempSync(join(tmpdir(), "lanework-mobile-parity-"));
process.env.LANEWORK_HOME = home;
let listener = null;
let socket = null;
let pairing = null;
const watchdog = setTimeout(() => {
  console.error(`FAIL: the run took longer than ${WHOLE_RUN_MS / 1000} s`);
  finish(1);
}, WHOLE_RUN_MS);

function finish(code) {
  clearTimeout(watchdog);
  const done = () => {
    rmSync(home, { recursive: true, force: true });
    process.exit(code);
  };
  try {
    socket?.ws.terminate();
    pairing?.close("disabled");
  } catch {
    // Already gone.
  }
  if (!listener) return done();
  listener.close().then(done, done);
}

async function main() {
  // The gateway, wired as `index.ts` does it, with the stand-in stores.
  const identity = await generateIdentity("localhost");
  const registry = createSocketRegistry();
  const desktopId = randomId();
  let hostAudited = false;
  const rpc = createRpc({
    bridge: () => bridge,
    device: store.get,
    projects: async () => [{ id: PROJECT, name: "Parity", key: PROJECT }],
    board,
    audit: (entry) => record(entry),
    revoke: (id) => {
      store.revoke(registry, id);
    },
    desktop: () => ({ id: desktopId, name: "Parity Mac", version: "0.0.0" }),
    epoch: randomId(),
    newId: randomId,
  });
  pairing = createPairing({
    audit: (entry) => record(entry),
    hasRoom: store.hasRoom,
    saveDevice: store.insert,
    sameKey: store.byThumbprint,
    repairDevice: store.repair,
    repaired: (id) => {
      registry.closeDevice(id, MOBILE_CLOSE_CODES.replaced, "replaced");
      rpc.dropHeld(id);
    },
    desktop: () => ({ id: desktopId, name: "Parity Mac", version: "0.0.0" }),
    newId: randomId,
  });
  const tickets = createTickets({
    audit: (entry) => record(entry),
    getDevice: store.get,
    mint: store.mint,
    burn: store.burn,
    touch: store.touch,
  });
  const gateway = {
    pairingOpen: () => pairing.isOpen(),
    nonce: () => pairing.issueNonce(),
    pair: (body, source, gone) => pairing.handle(body, source, gone),
    ticket: (authorization, source) => tickets.mint(authorization, source),
    redeem: (protocols, source) => tickets.redeem(protocols, source),
    hostRefused() {
      if (hostAudited) return;
      hostAudited = true;
      record({ kind: "pair_refused", detail: '{"reason":"host"}' });
    },
    opened(deviceId, ws, source) {
      rpc.attach(fromWebSocket(ws), deviceId);
      record({
        kind: "socket_opened",
        deviceId,
        detail: JSON.stringify({ from: source || null }),
      });
      ws.once("close", (code) =>
        record({
          kind: "socket_closed",
          deviceId,
          detail: JSON.stringify({ code }),
        }),
      );
    },
  };
  // NOTE: The gateway refuses loopback by design (`assertBindable`), so the
  // run binds the first eligible interface, as automatic mode would.
  const lan = listInterfaces(networkInterfaces()).find(
    (choice) => choice.kind === "lan",
  );
  if (!lan) {
    console.error(
      "No private LAN address on this machine: the gateway binds nothing else, so the parity run cannot start.",
    );
    process.exit(1);
  }
  listener = await startListener({
    host: lan.address,
    ports: Array.from({ length: PORT_ATTEMPTS }, (_, i) => FIRST_PORT + i),
    tls: { key: identity.key, cert: identity.cert },
    desktopId,
    registry,
    gateway,
    names: certNames(identity.cert),
  });
  const endpoint = {
    host: listener.host,
    port: listener.port,
    pin: identity.pin,
  };
  check(
    "the listener binds the LAN address on a free port from 47690",
    listener.host === lan.address && listener.port >= FIRST_PORT,
    `bound ${listener.host}:${listener.port}`,
  );

  // 1. GET /v1/hello
  const pub = await request(
    endpoint.host,
    endpoint.port,
    endpoint.pin,
    "GET",
    "/v1/hello",
  );
  check(
    "GET /v1/hello answers 200 and fits isPublicHello",
    pub.status === 200 && isPublicHello(pub.body),
    `status ${pub.status}`,
  );
  check(
    "GET /v1/hello names SUPPORTED_CAPABILITIES and the protocol version",
    same(pub.body?.capabilities, SUPPORTED_CAPABILITIES) &&
      pub.body?.protocol === PROTOCOL_VERSION &&
      pub.body?.desktopId === desktopId,
    `got ${JSON.stringify(pub.body?.capabilities)}`,
  );
  check(
    "GET /v1/hello says no pairing is open before a code is",
    pub.body?.pairingOpen === false,
  );

  // 2. Origin
  const origin = await request(
    endpoint.host,
    endpoint.port,
    endpoint.pin,
    "POST",
    "/v1/ticket",
    {
      headers: {
        origin: "https://evil.example",
        authorization: "Lanework-Proof x.y.z",
      },
    },
  );
  check(
    "POST /v1/ticket with an Origin header is refused with 403",
    origin.status === 403,
    `status ${origin.status}`,
  );

  // 3. Pairing
  const phone = await makePhone();
  const opened = pairing.open({
    host: endpoint.host,
    port: endpoint.port,
    pin: endpoint.pin,
    desktopId,
    confirmSas: true,
  });
  const link = opened.ok ? parsePairingUrl(opened.url) : null;
  if (
    !check(
      "a pairing code opens and its URL parses",
      opened.ok && link !== null,
      JSON.stringify(opened.ok ? "unparsable url" : opened),
    )
  )
    return;
  const open = await request(
    endpoint.host,
    endpoint.port,
    endpoint.pin,
    "GET",
    "/v1/hello",
  );
  check("GET /v1/hello says a code is open", open.body?.pairingOpen === true);
  const nonce = raw(open.body.nonce);
  const message = cat(
    PAIR_PROOF_LAYOUT,
    link.secret,
    nonce,
    raw(phone.key.x),
    raw(phone.key.y),
  );
  const digest = await sha(
    cat(
      SAS_LAYOUT,
      link.secret,
      raw(phone.key.x),
      raw(phone.key.y),
      raw(link.pin),
    ),
  );
  const phoneSas = sasFromDigest(digest);
  const pairBody = {
    clientId: randomUUID(),
    codeId: link.codeId,
    secret: link.secret,
    deviceName: "Parity phone",
    devicePublicKey: phone.key,
    nonce: open.body.nonce,
    signature: await sign(phone.privateKey, message),
  };
  // The Mac holds the request until Allow: start it, answer it, await it.
  const pairRequest = request(
    endpoint.host,
    endpoint.port,
    endpoint.pin,
    "POST",
    "/v1/pair",
    { body: pairBody },
  );
  let held = null;
  for (let i = 0; i < 100 && !held; i += 1) {
    held = pairing.state().request;
    if (!held) await wait(50);
  }
  check(
    "the Mac holds the pair request and shows the phone's SAS",
    held !== null && held.sas.replace(/\s/g, "") === String(phoneSas),
    `mac ${held?.sas}, phone ${phoneSas}`,
  );
  check(
    "Allow is taken through the pairing API",
    pairing.answer("allow", [PROJECT]) === true,
  );
  const paired = await pairRequest;
  check(
    "the /v1/pair answer is 200 and fits isPairResult",
    paired.status === 200 && isPairResult(paired.body),
    `status ${paired.status} ${JSON.stringify(paired.body).slice(0, 120)}`,
  );
  const deviceId = paired.body?.device?.id;
  if (!deviceId) return;
  check(
    "the pair answer names SCOPES and the shared project",
    same(paired.body.device.scopes, SCOPES) &&
      same(paired.body.device.projects, [PROJECT]),
    JSON.stringify(paired.body.device),
  );

  // 4. Ticket and socket
  const minted = await request(
    endpoint.host,
    endpoint.port,
    endpoint.pin,
    "POST",
    "/v1/ticket",
    { headers: { authorization: await phone.ticketProof(deviceId) } },
  );
  check(
    "POST /v1/ticket with a signed proof answers 200 and fits isTicketResult",
    minted.status === 200 && isTicketResult(minted.body),
    `status ${minted.status} ${JSON.stringify(minted.body).slice(0, 100)}`,
  );
  if (!minted.body?.ticket) return;
  socket = openSocket(endpoint, minted.body.ticket);
  const upgrade = await socket.opened;
  check(
    "the socket upgrade with the ticket opens on lw.v1 only",
    upgrade.ok && upgrade.protocol === MOBILE_SUBPROTOCOL,
    JSON.stringify(upgrade),
  );
  if (!upgrade.ok) return;

  // 5. Every method
  const answers = new Map();
  /** One call: a fresh id and clientId, signed when the spec says so. */
  const call = async (method, extra = {}, options = {}) => {
    const params = { clientId: randomUUID(), ...extra };
    const spec = MOBILE_METHODS[method];
    const proof = spec?.proof
      ? await phone.commandProof(deviceId, method, params)
      : undefined;
    const response = await socket.send({
      type: "request",
      id: randomUUID(),
      method,
      params,
      ...(proof ? { proof } : {}),
    });
    if (!options.again) answers.set(method, response);
    return response;
  };

  const hello = await call("hello", {
    client: { app: "mobile-parity", build: "1", platform: "ios" },
    protocol: PROTOCOL_VERSION,
    capabilities: [...CAPABILITIES],
  });
  check(
    "hello answers ok and fits isHelloResult",
    hello?.ok === true && isHelloResult(hello.result),
    JSON.stringify(hello?.error ?? hello?.result).slice(0, 160),
  );
  check(
    "hello names SUPPORTED_CAPABILITIES",
    same(hello?.result?.capabilities, SUPPORTED_CAPABILITIES),
    `got ${JSON.stringify(hello?.result?.capabilities)}`,
  );
  check(
    "hello names this device and this desktop",
    hello?.result?.device?.id === deviceId &&
      hello?.result?.desktop?.id === desktopId,
  );

  await call("ping");
  await call("projects.list");
  const list = await call("sessions.list", { project: PROJECT });
  check(
    "sessions.list names the fake conversation",
    list?.result?.items?.some((item) => item.conversation === CONVERSATION) ===
      true,
    JSON.stringify(list?.result ?? list?.error).slice(0, 160),
  );
  const subscribed = await call("sessions.subscribe", {
    project: PROJECT,
    conversation: CONVERSATION,
  });
  await call("sessions.earlier", {
    project: PROJECT,
    conversation: CONVERSATION,
    before: "a1",
    limit: 5,
  });
  const needs = await call("needs.list");
  check(
    "needs.list holds the waiting card before it is answered",
    needs?.result?.items?.some(
      (item) =>
        item.kind === "permission" && item.card?.requestId === REQUEST_ID,
    ) === true,
    JSON.stringify(needs?.result ?? needs?.error).slice(0, 160),
  );
  // The engine moves on while the phone listens: a turn lands and a new card
  // is raised. Both must reach the phone as events (check 38).
  emit({
    type: "turn",
    project: PROJECT,
    conversation: CONVERSATION,
    turn: liveTurn,
  });
  pending.push(liveCard);
  emit({
    type: "permission",
    project: PROJECT,
    conversation: CONVERSATION,
    request: liveCard.request,
    managed: false,
  });
  await wait(500);
  const assistant = await call("assistant.open", { project: PROJECT });
  check(
    "assistant.open names the Assistant's conversation",
    assistant?.result?.conversation === ASSISTANT,
  );
  await call("board.view", { project: PROJECT });
  await call("board.card", { project: PROJECT, card: CARD_ID });
  await call("sessions.send", {
    project: PROJECT,
    conversation: CONVERSATION,
    text: "parity check",
  });
  await call("sessions.stop", {
    project: PROJECT,
    conversation: CONVERSATION,
  });
  await call("permission.answer", {
    project: PROJECT,
    conversation: CONVERSATION,
    requestId: REQUEST_ID,
    decision: "allow_once",
  });
  await call("sessions.unsubscribe", {
    subscription: subscribed?.result?.subscription ?? "missing",
  });
  check(
    "the fake bridge saw the send, the stop and the Allow",
    sent.sends.length === 1 &&
      sent.stops.length === 1 &&
      sent.answers.length === 1 &&
      sent.answers[0].answer.decision === "allow_once",
    JSON.stringify(sent),
  );

  // An unknown method (not a call of the contract: it does not count).
  const unknown = await call("sessions.fly", {}, { again: true });
  check(
    "an unknown method answers unsupported_method",
    unknown?.ok === false && unknown.error?.code === "unsupported_method",
    JSON.stringify(unknown),
  );

  // device.revoke goes last: it ends the socket.
  await call("device.revoke");

  // Every method of the contract, answered, in shape.
  const supported = new Set(SUPPORTED_CAPABILITIES);
  for (const [method, spec] of Object.entries(MOBILE_METHODS)) {
    const response = answers.get(method);
    const named = `${method}${spec.proof ? " (signed)" : ""}`;
    if (!response) {
      check(`${named} was answered`, false, "no response");
      continue;
    }
    const okAnswer = response.ok === true;
    const problems = okAnswer
      ? mobileShapeProblems(spec.result, response.result)
      : [];
    const offered = supported.has(spec.capability);
    check(
      `${named} answers ok and its result fits the contract`,
      okAnswer && problems.length === 0,
      okAnswer
        ? problems.slice(0, 3).join("; ")
        : `${response.error?.code}: ${response.error?.message}`,
    );
    if (offered && !okAnswer)
      check(
        `${method} is not unsupported though its capability is offered`,
        !String(response.error?.code).startsWith("unsupported_"),
        response.error?.code,
      );
  }

  // Every frame heard, whatever it was.
  const unfit = socket.frames.filter((frame) => !isMobileEnvelope(frame));
  check(
    `every frame the gateway sent fits isMobileEnvelope (${socket.frames.length} heard)`,
    unfit.length === 0,
    String(JSON.stringify(unfit[0]) ?? "").slice(0, 160),
  );
  const events = socket.frames.filter((frame) => frame.type === "event");
  const heardTurn = events.some(
    (frame) =>
      frame.event === "transcript" &&
      frame.data?.kind === "turn" &&
      frame.data.turn?.id === liveTurn.id,
  );
  const heardCard = events.some(
    (frame) =>
      frame.event === "permission" &&
      frame.data?.card?.requestId === LIVE_REQUEST_ID,
  );
  const heardDone = events.some(
    (frame) =>
      frame.event === "permission_done" && frame.data?.requestId === REQUEST_ID,
  );
  check(
    "the phone heard the new turn, the new card and the answered one as events",
    heardTurn && heardCard && heardDone,
    `turn ${heardTurn}, permission ${heardCard}, permission_done ${heardDone}; ${events.map((frame) => frame.event).join(", ")}`,
  );
  const badEvents = events.filter((frame) => {
    const spec = MOBILE_EVENTS[frame.event];
    return !spec || mobileShapeProblems(spec.data, frame.data).length > 0;
  });
  check(
    `every event's data fits its MOBILE_EVENTS shape (${events.length} heard)`,
    badEvents.length === 0,
    String(JSON.stringify(badEvents[0]) ?? "").slice(0, 160),
  );

  // 6. The revoke ends the socket after its answer.
  const revokeAnswer = answers.get("device.revoke");
  check(
    "device.revoke answers {}",
    revokeAnswer?.ok === true && same(revokeAnswer.result, {}),
    JSON.stringify(revokeAnswer),
  );
  const closed = await Promise.race([
    socket.closed,
    wait(5_000).then(() => null),
  ]);
  check(
    "the socket then closes with 4403 (revoked)",
    closed?.code === 4403 && closed.code === MOBILE_CLOSE_CODES.revoked,
    JSON.stringify(closed),
  );
  const at = (what) => socket.order.indexOf(what);
  const answered = socket.order.findLastIndex((entry) =>
    entry.startsWith("frame:"),
  );
  check(
    "the answer was heard before the close",
    answered >= 0 && answered < at("close:4403"),
    socket.order.slice(-3).join(", "),
  );
  const after = await request(
    endpoint.host,
    endpoint.port,
    endpoint.pin,
    "POST",
    "/v1/ticket",
    { headers: { authorization: await phone.ticketProof(deviceId) } },
  );
  check(
    "a ticket asked for after the revoke is refused with 401 revoked",
    after.status === 401 && after.body?.error === "revoked",
    `status ${after.status} ${JSON.stringify(after.body)}`,
  );

  // 7. The trail
  const revoked = audit.find((entry) => entry.kind === "device_revoked");
  const revokedDetail = readDetail(revoked?.detail ?? null);
  check(
    "the revoke is audited as the phone's, under its name",
    revoked?.deviceId === deviceId &&
      revokedDetail?.by === "phone" &&
      revokedDetail.device === "Parity phone",
    JSON.stringify(revoked),
  );
  const unnamed = audit.filter(
    (entry) =>
      entry.deviceId === deviceId &&
      readDetail(entry.detail ?? null)?.device !== "Parity phone",
  );
  check(
    "every row of the phone names it in its detail",
    unnamed.length === 0,
    JSON.stringify(unnamed[0]),
  );
  const RESULTS = {
    session_send: [...SEND_RESULTS, ...ERROR_CODES],
    session_stop: [...STOP_RESULTS, ...ERROR_CODES],
    held_send_outcome: [...HELD_RESULTS],
  };
  const commands = audit.filter((entry) => entry.kind in RESULTS);
  const offList = commands.filter(
    (entry) =>
      !RESULTS[entry.kind].includes(readDetail(entry.detail ?? null)?.result),
  );
  check(
    `send and stop rows carry a listed result (${commands.length} rows)`,
    commands.length >= 2 && offList.length === 0,
    JSON.stringify(offList[0]),
  );
  const trail = JSON.stringify(audit);
  const leaked = [link.secret, ...issuedTickets].filter((secret) =>
    trail.includes(secret),
  );
  check(
    "no audit row holds the pairing secret or a ticket",
    leaked.length === 0,
    `${leaked.length} secret(s) found`,
  );
}

try {
  await main();
} catch (error) {
  check("the run finished without an exception", false, String(error?.stack));
}
console.log(
  failed === 0
    ? `\nPASS: all ${number} checks passed.`
    : `\nFAIL: ${failed} of ${number} checks failed.`,
);
finish(failed === 0 ? 0 : 1);
