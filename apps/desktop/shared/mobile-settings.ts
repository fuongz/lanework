// Settings → Mobile (BE-39): what the page reads and sets about the mobile
// gateway, the opt-in WSS listener a phone pairs with. Main owns the
// listener, the certificate and the port; the page only asks.
//
// NOTE: The wire protocol (hello, frames, close codes) lives in
// `@lanework/contracts`; nothing here redefines it.
import type { Scope } from "@lanework/contracts";

/** Where the gateway is: not asked for, serving, waiting, or failed. */
export type MobileGatewayState = "off" | "listening" | "no-interface" | "error";

/**
 * Why the gateway is not listening, when it was asked to.
 *
 * - `secure-storage-unavailable`: the OS cannot encrypt the identity's key.
 * - `no-lan`: automatic mode found no LAN address on the default route's
 *   interface (offline, or the route goes through a tunnel).
 * - `no-tailscale`: no longer sent (automatic mode was Tailscale before
 *   2026-12-16); kept so older renderers still type-check.
 * - `interface-missing`: the chosen interface has no usable address now.
 * - `port-unavailable`: the saved port and the next ten are all taken.
 * - `bind-failed`: the OS refused the address for another reason.
 * - `identity-failed`: the certificate could not be made or read.
 */
export type MobileGatewayReason =
  | "secure-storage-unavailable"
  | "no-lan"
  | "no-tailscale"
  | "interface-missing"
  | "port-unavailable"
  | "bind-failed"
  | "identity-failed";

/** An interface the gateway may bind: Tailscale, or a private LAN. */
export interface MobileInterfaceChoice {
  name: string;
  kind: "tailscale" | "lan";
  address: string;
}

export interface MobileGatewayStatus {
  /** The saved switch. False while a start was refused, whatever `state` says. */
  enabled: boolean;
  state: MobileGatewayState;
  reason: MobileGatewayReason | null;
  /**
   * The interface the person chose, or null for automatic: the default
   * route's Wi-Fi or Ethernet (LAN). Tailscale is picked by name.
   */
  interface: string | null;
  /** The address the listener is bound to, while it listens. */
  address: string | null;
  /** The port it is bound to, else the one saved for the next start. */
  port: number;
  /** Base64url SHA-256 of the certificate's public key, once one exists. */
  pin: string | null;
  /** This install's id, made the first time the gateway is switched on. */
  desktopId: string | null;
  /** What could be chosen now. */
  interfaces: MobileInterfaceChoice[];
  /**
   * A short code for `bind-failed` and `identity-failed`: the OS errno
   * (`EADDRNOTAVAIL`) or a fixed code (`BIND_ERROR`, `IDENTITY_ERROR`). Null
   * for every other reason. Never a message, a path or a secret, so the
   * renderer writes the words.
   */
  detail: string | null;
  /** Distinct paired devices with a live socket now. */
  connectedDevices: number;
  /** The open pairing code, or null when none is open or held. */
  pairing: MobilePairingSummary | null;
  /**
   * "Keep the Mac awake while a phone is connected" (BE-43): the saved
   * opt-in switch. Off by default.
   */
  keepAwake: boolean;
  /** True while the gateway holds the Mac awake: the switch is on and a phone is connected. */
  awake: boolean;
}

/**
 * One row of the gateway's audit trail (BE-43), as Settings lists it.
 * Metadata only: what happened, to which device or project, and a short flat
 * detail. Never a prompt, code, ticket, proof or key.
 */
export interface MobileAuditRow {
  /** Epoch milliseconds. */
  at: number;
  /**
   * What happened, such as `socket_opened`, `device_revoked`,
   * `device_expired`, `kill_switch`. A plain string so a newer kind reads
   * in an older renderer; show unknown kinds as they are.
   */
  kind: string;
  deviceId: string | null;
  project: string | null;
  conversation: string | null;
  /**
   * Short fixed fields, such as `{ "by": "phone" }` on a revoke the phone
   * asked for, `{ "idleDays": 91 }` on an expiry or `{ "code": 4403 }` on a
   * closed socket. Null when there are none.
   */
  detail: Record<string, string | number | boolean | null> | null;
}

export interface MobilePairingSummary {
  codeId: string;
  expiresAt: number;
  /** True while a held request waits for Allow or Deny. */
  pending: boolean;
}

/** A paired phone, as Settings lists it. Never holds a key. */
export interface MobileDevice {
  id: string;
  /** From the phone: untrusted text, at most 60 characters. */
  name: string;
  scopes: Scope[];
  /** The project keys it may see: explicit, empty until the user ticks some. */
  projects: string[];
  createdAt: number;
  lastSeenAt: number | null;
  /** The address it last connected from. */
  lastIp: string | null;
  /** Live sockets of this device: 0 or 1 (a newer socket replaces an older one). */
  connected: number;
  /**
   * "Sending requires approval on the Mac": a prompt this phone sends waits
   * for an Allow on the Mac (`MobileHeldSend`). Off by default.
   */
  sendNeedsApproval: boolean;
}

/**
 * Why a pairing code ended.
 *
 * - `allowed`, `denied`: the person answered a held request.
 * - `timeout`: nobody answered in time. `aborted`: the phone hung up first.
 * - `expired`: 15 minutes passed. `attempts`: too many bad proofs.
 * - `cancelled`: Settings closed it. `replaced`: a newer code opened.
 * - `disabled`: the gateway was switched off or the app quit.
 */
export type MobilePairingEnd =
  | "allowed"
  | "denied"
  | "timeout"
  | "aborted"
  | "expired"
  | "attempts"
  | "cancelled"
  | "replaced"
  | "disabled";

/** A request the Mac holds until the person clicks Allow or Deny. */
export interface MobilePairingRequest {
  /** From the phone: untrusted text. */
  deviceName: string;
  /** The six digits, as `123 456`; the phone shows the same ones. */
  sas: string;
  /** When the held request is refused if nobody answers. */
  expiresAt: number;
}

export interface MobilePairingState {
  /** A code is open and nobody has used it yet. */
  open: boolean;
  codeId: string | null;
  expiresAt: number | null;
  confirmSas: boolean;
  /** The request waiting for Allow or Deny, if any. */
  request: MobilePairingRequest | null;
  /** How the last code ended, until the next one opens. */
  ended: { codeId: string; reason: MobilePairingEnd; at: number } | null;
}

export interface MobilePairingStartOptions {
  /** Ask the person to compare the six digits and click Allow. On unless false. */
  confirmSas?: boolean;
}

export interface MobilePairing {
  /** `lanework://pair?...#c=...`: the secret is only after the `#`. */
  url: string;
  /** The URL as a QR code: an SVG data URL. */
  qr: string;
  codeId: string;
  expiresAt: number;
  confirmSas: boolean;
}

/**
 * `gateway-off`: not listening. `device-limit`: five devices are paired, so
 * the person must revoke one first.
 */
export type MobilePairingStartResult =
  | ({ ok: true } & MobilePairing)
  | { ok: false; reason: "gateway-off" | "device-limit" };

export const mobileChannels = {
  status: "mobile:status",
  setEnabled: "mobile:set-enabled",
  /** An interface name, or null for automatic. */
  setInterface: "mobile:set-interface",
  /** Main to renderer: the new `MobileGatewayStatus`, on every change. */
  statusChanged: "mobile:status",
  /** Disconnect every phone and switch the gateway off. Devices stay paired. */
  killSwitch: "mobile:kill-switch",
  /** True or false: keep the Mac awake while a phone is connected. */
  setKeepAwake: "mobile:set-keep-awake",
  /** The newest audit rows, newest first: an optional count, at most 200. */
  auditList: "mobile:audit-list",
  /** Open a pairing code: `{ confirmSas? }` in, a link and its QR out. */
  startPairing: "mobile:pairing-start",
  cancelPairing: "mobile:pairing-cancel",
  /** The open code and the held request, if any. */
  pending: "mobile:pairing-pending",
  /** `"allow" | "deny"`, then the project keys the device may see. */
  answerPairing: "mobile:pairing-answer",
  listDevices: "mobile:devices",
  revokeDevice: "mobile:device-revoke",
  revokeAll: "mobile:devices-revoke-all",
  setDeviceProjects: "mobile:device-projects",
  /** A device id, then true or false. */
  setDeviceSendApproval: "mobile:device-send-approval",
  /** The prompts a phone sent that wait for Allow or Deny on the Mac. */
  heldSends: "mobile:held-sends",
  /** Main to renderer: the new `MobileHeldSend[]`, on every change. */
  heldSendsChanged: "mobile:held-sends",
  /** A held send's id, then `"allow"` or `"deny"`. */
  answerHeldSend: "mobile:held-send-answer",
} as const;

/**
 * A prompt held on the Mac (BE-39 slice 4): the phone's "Sending requires
 * approval on the Mac" switch is on, so nothing was sent yet. It is dropped
 * when nobody answers by `expiresAt`, or when the device is revoked or the
 * gateway goes off.
 */
export interface MobileHeldSend {
  id: string;
  deviceId: string;
  /** The phone's own name for itself: untrusted text. */
  deviceName: string;
  /** The project's id, as the device's share record has it. */
  project: string;
  projectName: string;
  conversation: string;
  /** The start of the prompt, one line, at most 200 characters. */
  preview: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export interface DesktopMobileApi {
  status: () => Promise<MobileGatewayStatus>;
  setEnabled: (enabled: boolean) => Promise<MobileGatewayStatus>;
  /**
   * Choose the interface to bind: a name from `status().interfaces`, or null
   * for automatic.
   *
   * @throws ("That interface cannot be used.") When the name is unknown or
   *   unusable. The saved choice is left as it was.
   */
  setInterface: (name: string | null) => Promise<MobileGatewayStatus>;
  /** Hear every status change (see `mobileChannels.statusChanged`); returns the unsubscribe. */
  onStatus: (listener: (status: MobileGatewayStatus) => void) => () => void;
  killSwitch: () => Promise<MobileGatewayStatus>;
  /**
   * Turn "Keep the Mac awake while a phone is connected" on or off. The Mac
   * is held awake only while the gateway has a phone socket open; it is let
   * go on the last disconnect, on the kill switch and at quit.
   */
  setKeepAwake: (on: boolean) => Promise<MobileGatewayStatus>;
  /**
   * The newest saved audit rows, newest first, across app runs (rows are
   * kept 90 days, at most 5 000). `limit` is 1 to 200, default 200.
   */
  auditList: (limit?: number) => Promise<MobileAuditRow[]>;
  startPairing: (
    options?: MobilePairingStartOptions,
  ) => Promise<MobilePairingStartResult>;
  cancelPairing: () => Promise<MobilePairingState>;
  pending: () => Promise<MobilePairingState>;
  answerPairing: (
    decision: "allow" | "deny",
    projects: string[],
  ) => Promise<MobilePairingState>;
  listDevices: () => Promise<MobileDevice[]>;
  revokeDevice: (id: string) => Promise<MobileDevice[]>;
  revokeAll: () => Promise<MobileDevice[]>;
  setDeviceProjects: (id: string, projects: string[]) => Promise<MobileDevice>;
  /**
   * Turn "Sending requires approval on the Mac" on or off for one device.
   *
   * @throws ("That device is not paired.") When it is unknown or revoked.
   */
  setDeviceSendApproval: (id: string, on: boolean) => Promise<MobileDevice>;
  /** The prompts waiting for an answer on the Mac, oldest first. */
  heldSends: () => Promise<MobileHeldSend[]>;
  /** Hear every change to the held prompts; returns the unsubscribe. */
  onHeldSends: (listener: (held: MobileHeldSend[]) => void) => () => void;
  /**
   * Send a held prompt (`"allow"`) or drop it (`"deny"`). The phone gets no
   * signal either way: it learns from the transcript.
   *
   * @throws ("That prompt is not waiting any more.") When it timed out, was
   *   answered, or its device was revoked.
   */
  answerHeldSend: (
    id: string,
    decision: "allow" | "deny",
  ) => Promise<MobileHeldSend[]>;
}
