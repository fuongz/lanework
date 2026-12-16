// The mobile gateway (BE-39, BE-40): the opt-in server a phone pairs with.
// Off until Settings → Mobile switches it on; while off there is no listener,
// no port, no certificate and no timer.
//
// What this file does: keeps the setting, makes the identity, picks the one
// interface to bind, starts and stops `server.ts`, watches the interface,
// wires pairing and tickets (`pairing.ts`, `tickets.ts`) into the server, and
// answers Settings (`shared/mobile-settings.ts`, `pairing-ipc.ts`).
//
// NOTE: The setting lives in the app database's `mobile` row, never in
// `~/.claude.json`, `~/.lanew` or the environment, so no hook or MCP process
// reads it.
//
// NOTE: Binds one address, never a wildcard. If the saved interface has no
// address the gateway stays not-listening and says why; it never moves to
// another network on its own.
import { X509Certificate } from "node:crypto";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { DEFAULT_MOBILE_PORT, MOBILE_CLOSE_CODES } from "@lanework/contracts";
import { app, powerMonitor, safeStorage } from "electron";
import {
  type MobileGatewayReason,
  type MobileGatewayState,
  type MobileGatewayStatus,
  type MobileHeldSend,
  mobileChannels,
} from "../../../shared/mobile-settings";
import { settingSlot } from "../app-db/settings";
import { encryptionAvailable } from "../auth/store";
import { remoteBridge } from "../conversation";
import { handle, sendTo, windowContents } from "../ipc";
import { setMobileRow } from "../menu-bar";
import { boardCardForPhone, boardForPhone } from "../projects";
import { menuBarProjects } from "../projects/session";
import { onQuit } from "../quit";
import { isTrustedUrl } from "../security";
import { pruneAudit, recordAudit } from "./audit";
import { listInterfaces, resolveBinding } from "./bind";
import { deviceByThumbprint, endOldPairing, revokeDevice } from "./devices";
import {
  burnTicket,
  clearTickets,
  getDevice,
  hasRoomForDevice,
  insertDevice,
  mintTicket,
  repairDevice,
  touchDevice,
} from "./devices-store";
import type { HeldView } from "./held";
import { createPairing } from "./pairing";
import { registerPairingIpc } from "./pairing-ipc";
import { defaultRouteInterface } from "./route";
import { createRpc, fromWebSocket } from "./rpc";
import {
  createSocketRegistry,
  type Gateway,
  type Listener,
  PORT_ATTEMPTS,
  randomId,
  startListener,
} from "./server";
import { createTickets } from "./tickets";
import { type Identity, loadOrCreateIdentity } from "./tls";
import { gatewayProjectsOf } from "./wire";

interface MobileSettings {
  enabled: boolean;
  /** The interface's name, or null for the default route's LAN one. */
  interface: string | null;
  port: number;
  desktopId: string | null;
}

const DEFAULTS: MobileSettings = {
  enabled: false,
  interface: null,
  port: DEFAULT_MOBILE_PORT,
  desktopId: null,
};

const POLL_MS = 10_000;

function checkSettings(raw: unknown): MobileSettings {
  const value = (raw ?? {}) as Partial<Record<keyof MobileSettings, unknown>>;
  const name = value.interface;
  const port = value.port;
  const id = value.desktopId;
  return {
    enabled: value.enabled === true,
    interface:
      typeof name === "string" && name.length > 0 && name.length <= 64
        ? name
        : null,
    port:
      typeof port === "number" &&
      Number.isInteger(port) &&
      port >= 1024 &&
      port <= 65_535
        ? port
        : DEFAULTS.port,
    desktopId:
      typeof id === "string" && /^[A-Za-z0-9_-]{22}$/.test(id) ? id : null,
  };
}

const slot = settingSlot<MobileSettings>("mobile", checkSettings, DEFAULTS);
const save = (patch: Partial<MobileSettings>): MobileSettings => {
  const next = { ...slot.get(), ...patch };
  slot.set(next);
  return next;
};

const registry = createSocketRegistry();
const pairing = createPairing({
  audit: recordAudit,
  hasRoom: hasRoomForDevice,
  saveDevice: insertDevice,
  sameKey: deviceByThumbprint,
  repairDevice,
  repaired: (id) => {
    endOldPairing(registry, id);
    rpc.dropHeld(id);
  },
  desktop: () => ({
    id: slot.get().desktopId ?? "",
    name: hostname(),
    version: app.getVersion(),
  }),
  newId: randomId,
  changed: notify,
});
const tickets = createTickets({
  audit: recordAudit,
  getDevice,
  mint: mintTicket,
  burn: burnTicket,
  touch: touchDevice,
});
// NOTE: One epoch per app run: a phone that sees a new one drops its cursors.
const rpc = createRpc({
  bridge: remoteBridge,
  device: getDevice,
  projects: async () => gatewayProjectsOf(await menuBarProjects()),
  board: {
    view: boardForPhone,
    card: boardCardForPhone,
  },
  audit: recordAudit,
  revoke: (id) => {
    revokeDevice(registry, id, "phone");
    notify();
  },
  heldChanged: tellHeldSends,
  desktop: () => ({
    id: slot.get().desktopId ?? "",
    name: hostname().slice(0, 80) || "Mac",
    version: app.getVersion(),
  }),
  epoch: randomId(),
  newId: randomId,
});
const gateway: Gateway = {
  pairingOpen: () => pairing.isOpen(),
  nonce: () => pairing.issueNonce(),
  pair: (body, source, gone) => pairing.handle(body, source, gone),
  ticket: (authorization, source) => tickets.mint(authorization, source),
  redeem: (protocols, source) => tickets.redeem(protocols, source),
  hostRefused(route) {
    // NOTE: One row a minute: a page that keeps retrying must not fill the
    // table or push out older rows.
    const at = Date.now();
    if (route === "hello" || at - lastHostAudit < 60_000) return;
    lastHostAudit = at;
    recordAudit({
      kind: route === "ticket" ? "ticket_refused" : "pair_refused",
      detail: detail({ reason: "host", route }),
    });
  },
  opened(deviceId, socket, source) {
    rpc.attach(fromWebSocket(socket), deviceId);
    notify();
    recordAudit({
      kind: "socket_opened",
      deviceId,
      detail: detail({ from: source || null }),
    });
    socket.once("close", (code) => {
      recordAudit({
        kind: "socket_closed",
        deviceId,
        detail: detail({ code }),
      });
      notify();
    });
  },
};
let listener: Listener | null = null;
let boundName: string | null = null;
let state: MobileGatewayState = "off";
let reason: MobileGatewayReason | null = null;
let identity: Identity | null = null;
/** Bumped by every disable, so a start that was awaiting knows it lost. */
let generation = 0;
/** Starts and rebinds run one at a time. */
let chain: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setInterval> | null = null;
/** The last failure audited, so a retry every poll writes one row, not many. */
let lastFailure = "";
let lastHostAudit = 0;
/** The OS errno or fixed code of the last bind or identity failure. */
let failureDetail: string | null = null;
let devUrlSeen: string | undefined;
let notifyQueued = false;

/** Tell every trusted window the gateway's status changed, once per tick. */
function notify(): void {
  if (notifyQueued) return;
  notifyQueued = true;
  setImmediate(() => {
    notifyQueued = false;
    const current = status();
    // NOTE: The menu bar says so only while a phone can reach the Mac.
    setMobileRow(current.state === "listening" ? "Mobile on" : null);
    for (const contents of windowContents()) {
      if (isTrustedUrl(contents.getURL(), devUrlSeen))
        sendTo(contents, mobileChannels.statusChanged, current);
    }
  });
}

/** Tell every trusted window which prompts wait for Allow or Deny. */
function tellHeldSends(list: HeldView[]): void {
  const held: MobileHeldSend[] = list.map((entry) => ({ ...entry }));
  for (const contents of windowContents()) {
    if (isTrustedUrl(contents.getURL(), devUrlSeen))
      sendTo(contents, mobileChannels.heldSendsChanged, held);
  }
}

/** An errno-style code from `error`, else `fallback`. Never its message. */
function codeOf(error: unknown, fallback: string): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,31}$/.test(code)
    ? code
    : fallback;
}

/** The DNS names in a certificate's SAN, for the `Host` check. */
function certNames(cert: string): string[] {
  try {
    const san = new X509Certificate(cert).subjectAltName ?? "";
    return san
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.startsWith("DNS:"))
      .map((part) => part.slice(4))
      .filter((name) => /^[A-Za-z0-9.-]{1,253}$/.test(name));
  } catch {
    return [];
  }
}

function status(): MobileGatewayStatus {
  const settings = slot.get();
  const pair = pairing.state();
  return {
    enabled: settings.enabled,
    state,
    reason,
    interface: settings.interface,
    address: listener?.host ?? null,
    port: listener?.port ?? settings.port,
    pin: identity?.pin ?? null,
    desktopId: settings.desktopId,
    interfaces: listInterfaces(networkInterfaces()),
    detail:
      reason === "bind-failed" || reason === "identity-failed"
        ? failureDetail
        : null,
    connectedDevices: registry.size,
    pairing:
      pair.codeId !== null && pair.expiresAt !== null
        ? {
            codeId: pair.codeId,
            expiresAt: pair.expiresAt,
            pending: pair.request !== null,
          }
        : null,
  };
}

function detail(fields: Record<string, string | number | null>): string {
  return JSON.stringify(fields);
}

function identityStore() {
  return {
    file: join(app.getPath("userData"), "mobile", "identity.json"),
    seal: (text: string) => safeStorage.encryptString(text),
    open: (data: Buffer) => safeStorage.decryptString(data),
    host: hostname(),
  };
}

function fail(
  why: MobileGatewayReason,
  name: string | null,
  port: number,
  code: string | null = null,
) {
  failureDetail = code;
  state =
    why === "no-lan" || why === "interface-missing" ? "no-interface" : "error";
  reason = why;
  const key = `${why}:${name}:${port}:${code}`;
  if (key === lastFailure) return;
  lastFailure = key;
  recordAudit({
    kind: "listener_failed",
    detail: detail({ reason: why, interface: name, port, code }),
  });
  notify();
}

async function closeListener(): Promise<void> {
  const current = listener;
  listener = null;
  boundName = null;
  if (!current) return;
  current.disable();
  // NOTE: The open code's QR names the old address, so it is no use now.
  pairing.close("disabled");
  registry.closeAll(MOBILE_CLOSE_CODES.address_changed, "address changed");
  notify();
  await current.close();
}

/** Bind what the setting says now; a no-op when the listener already matches. */
async function reconcile(gen: number): Promise<void> {
  const settings = slot.get();
  if (!settings.enabled || gen !== generation) return;
  const primary =
    settings.interface === null ? await defaultRouteInterface() : null;
  if (gen !== generation) return;
  const binding = resolveBinding(
    settings.interface,
    networkInterfaces(),
    primary,
  );
  if (!binding.ok) {
    if (listener) {
      const name = boundName;
      await closeListener();
      recordAudit({
        kind: "interface_changed",
        detail: detail({ interface: name }),
      });
    }
    fail(binding.reason, settings.interface, settings.port);
    return;
  }
  const { name, address } = binding.choice;
  if (listener && listener.host === address && boundName === name) return;
  if (listener) {
    await closeListener();
    recordAudit({
      kind: "interface_changed",
      detail: detail({ interface: name }),
    });
    if (gen !== generation) return;
  }
  try {
    identity ??= await loadOrCreateIdentity(identityStore());
  } catch (error) {
    fail(
      "identity-failed",
      name,
      settings.port,
      codeOf(error, "IDENTITY_ERROR"),
    );
    return;
  }
  const desktopId =
    settings.desktopId ?? save({ desktopId: randomId() }).desktopId;
  if (gen !== generation || !desktopId) return;
  const ports = Array.from(
    { length: PORT_ATTEMPTS },
    (_, i) => settings.port + i,
  ).filter((port) => port <= 65_535);
  let started: Listener;
  try {
    started = await startListener({
      host: address,
      ports,
      tls: { key: identity.key, cert: identity.cert },
      desktopId,
      registry,
      gateway,
      names: certNames(identity.cert),
    });
  } catch (error) {
    const busy = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
    fail(
      busy ? "port-unavailable" : "bind-failed",
      name,
      settings.port,
      busy ? null : codeOf(error, "BIND_ERROR"),
    );
    return;
  }
  if (gen !== generation) {
    await started.close();
    return;
  }
  listener = started;
  boundName = name;
  state = "listening";
  reason = null;
  failureDetail = null;
  lastFailure = "";
  if (started.port !== settings.port) save({ port: started.port });
  recordAudit({
    kind: "listener_bound",
    detail: detail({ interface: name, port: started.port }),
  });
  notify();
}

/** Queue a reconcile behind the one running. */
function rebind(): Promise<void> {
  const gen = generation;
  chain = chain.then(
    () => reconcile(gen),
    () => reconcile(gen),
  );
  return chain.catch(() => {});
}

function poll(): void {
  void rebind();
}

function startWatcher(): void {
  if (timer) return;
  timer = setInterval(poll, POLL_MS);
  timer.unref();
  powerMonitor.on("resume", poll);
  powerMonitor.on("unlock-screen", poll);
}

function stopWatcher(): void {
  if (timer) clearInterval(timer);
  timer = null;
  powerMonitor.off("resume", poll);
  powerMonitor.off("unlock-screen", poll);
}

/**
 * Stop everything, in one synchronous section (plan 6.1): refuse what is in
 * flight, close every socket, forget tickets and the open pairing code, close
 * the listener, write one audit row. Paired devices stay.
 */
function disable(kind: "gateway_disabled" | "kill_switch"): void {
  generation += 1;
  save({ enabled: false });
  stopWatcher();
  const current = listener;
  current?.disable();
  registry.closeAll(MOBILE_CLOSE_CODES.kill_switch, "disabled");
  clearTickets();
  pairing.close("disabled");
  // NOTE: A prompt held for Allow dies with the gateway: nothing is sent
  // later by a gateway that is off.
  rpc.dropHeld(null);
  listener = null;
  boundName = null;
  void current?.close();
  state = "off";
  reason = null;
  failureDetail = null;
  lastFailure = "";
  recordAudit({ kind });
  notify();
}

async function enable(): Promise<MobileGatewayStatus> {
  if (!encryptionAvailable()) {
    reason = "secure-storage-unavailable";
    state = "error";
    return { ...status(), enabled: false };
  }
  if (slot.get().enabled && state !== "off") return status();
  save({ enabled: true });
  reason = null;
  state = "no-interface";
  recordAudit({ kind: "gateway_enabled" });
  notify();
  startWatcher();
  await rebind();
  return status();
}

/** Close what quit must not leave open; the setting stays as it was. */
function shutdown(): void {
  const active = listener !== null || state !== "off";
  generation += 1;
  stopWatcher();
  const current = listener;
  current?.disable();
  registry.closeAll(MOBILE_CLOSE_CODES.shutdown, "shutting down");
  clearTickets();
  pairing.close("disabled");
  rpc.dropHeld(null);
  listener = null;
  void current?.close();
  if (active) pruneAudit();
}

export function registerMobile(devUrl?: string): void {
  devUrlSeen = devUrl;
  onQuit("mobile-gateway", shutdown);

  // NOTE: Started in the background. A bind that fails never delays startup,
  // and nothing happens at all while the setting is off.
  if (slot.get().enabled) {
    if (!encryptionAvailable()) {
      state = "error";
      reason = "secure-storage-unavailable";
    } else {
      state = "no-interface";
      startWatcher();
      void rebind();
    }
  }

  handle(mobileChannels.status, devUrl, (args): MobileGatewayStatus => {
    if (args.length) throw new Error("This operation takes no arguments");
    return status();
  });

  handle(mobileChannels.setEnabled, devUrl, async (args) => {
    const [enabled] = args;
    if (args.length !== 1 || typeof enabled !== "boolean")
      throw new Error("On or off is required.");
    if (enabled) return enable();
    disable("gateway_disabled");
    return status();
  });

  handle(mobileChannels.setInterface, devUrl, async (args) => {
    const [name] = args;
    if (args.length !== 1 || (name !== null && typeof name !== "string"))
      throw new Error("An interface name, or null, is required.");
    if (
      name !== null &&
      !listInterfaces(networkInterfaces()).some(
        (choice) => choice.name === name,
      )
    )
      throw new Error("That interface cannot be used.");
    const settings = slot.get();
    if (settings.interface === name) return status();
    save({ interface: name });
    notify();
    if (settings.enabled) await rebind();
    return status();
  });

  registerPairingIpc(devUrl, {
    pairing,
    registry,
    changed: notify,
    revoked: (id) => rpc.dropHeld(id),
    heldSends: () => rpc.heldSends(),
    answerHeldSend: (id, decision) => rpc.answerHeldSend(id, decision),
    endpoint: () => {
      const { desktopId } = slot.get();
      if (state !== "listening" || !listener || !identity || !desktopId)
        return null;
      return {
        host: listener.host,
        port: listener.port,
        pin: identity.pin,
        desktopId,
      };
    },
  });

  handle(mobileChannels.killSwitch, devUrl, (args): MobileGatewayStatus => {
    if (args.length) throw new Error("This operation takes no arguments");
    disable("kill_switch");
    return status();
  });
}
