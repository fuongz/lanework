// How long a phone's trust and a phone's socket last (BE-43, plan 4.4).
//
// - A device nobody has seen for 90 days expires: it is revoked (soft, as a
//   revoke from Settings is) with an audit row `device_expired`, and stays
//   refused until it is paired again. Checked when the gateway starts, once a
//   day while it runs, and at every ticket mint and socket upgrade.
// - A socket is pinged every 60 s. Two pings left without a pong close it
//   with 1001 (the phone reconnects), and after 12 h it is closed with 4401
//   (re-authenticate), so a socket never outlives the checks a fresh ticket
//   would run.
//
// NOTE: Electron-free and storage-free: everything it changes is passed in,
// so the rules are unit-tested with fakes.
import { MOBILE_CLOSE_CODES } from "@lanework/contracts";
import type { AuditEntry } from "./audit";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A device idle this long is expired. */
export const IDLE_EXPIRY_MS = 90 * DAY_MS;
/** How often an open socket is pinged. */
export const PING_MS = 60_000;
/** Pings left without a pong before the socket is closed. */
export const MISSED_PONGS_MAX = 2;
/** The longest a socket stays open before the phone must re-authenticate. */
export const SOCKET_LIFE_MS = 12 * 60 * 60 * 1000;
/** How often the gateway sweeps idle devices and prunes the audit table. */
export const SWEEP_MS = DAY_MS;

/** The part of a device the idle rule reads. */
export interface IdleFacts {
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

/**
 * Whether an active device has been idle 90 days or more at `now`: since it
 * was last seen, else since it was paired. A revoked device is never
 * "expired"; it is already out.
 */
export function idleExpired(device: IdleFacts, now: number): boolean {
  if (device.revokedAt !== null) return false;
  return now - (device.lastSeenAt ?? device.createdAt) >= IDLE_EXPIRY_MS;
}

/** Whole days idle at `now`, for the audit row. */
export function idleDays(device: IdleFacts, now: number): number {
  return Math.floor((now - (device.lastSeenAt ?? device.createdAt)) / DAY_MS);
}

export interface ExpiryDeps {
  /** Mark `id` revoked at `now`; false when it already was. */
  markRevoked: (id: string, now: number) => boolean;
  clearTickets: (id: string) => void;
  /** Close the device's socket, if one is open. */
  closeDevice: (id: string, code: number, reason: string) => void;
  audit: (entry: AuditEntry) => void;
}

/**
 * Expire `device` if it is idle past the limit, in the order a revoke runs:
 * `revoked_at`, its tickets, its socket (4403), one audit row.
 *
 * @returns true when this call expired it.
 */
export function expireIfIdle(
  deps: ExpiryDeps,
  device: IdleFacts & { id: string },
  now: number,
): boolean {
  if (!idleExpired(device, now)) return false;
  if (!deps.markRevoked(device.id, now)) return false;
  deps.clearTickets(device.id);
  deps.closeDevice(device.id, MOBILE_CLOSE_CODES.revoked, "expired");
  deps.audit({
    kind: "device_expired",
    deviceId: device.id,
    detail: JSON.stringify({ idleDays: idleDays(device, now) }),
  });
  return true;
}

/** Expire every idle device in `devices`; returns how many went. */
export function sweepIdle(
  deps: ExpiryDeps,
  devices: readonly (IdleFacts & { id: string })[],
  now: number,
): number {
  let expired = 0;
  for (const device of devices) if (expireIfIdle(deps, device, now)) expired++;
  return expired;
}

/** What one 60 s tick of a socket's clock asks for. */
export type SocketTick =
  | { action: "ping" }
  | { action: "close"; code: number; reason: "no pong" | "reauth" };

/**
 * One socket's clock: call `tick(now)` every {@link PING_MS} and `pong()`
 * when the phone answers a ping.
 */
export function createSocketClock(openedAt: number) {
  let missed = 0;
  return {
    tick(now: number): SocketTick {
      if (now - openedAt >= SOCKET_LIFE_MS)
        return {
          action: "close",
          code: MOBILE_CLOSE_CODES.reauth,
          reason: "reauth",
        };
      if (missed >= MISSED_PONGS_MAX)
        return {
          action: "close",
          // NOTE: 1001, so the phone reconnects with a fresh ticket.
          code: MOBILE_CLOSE_CODES.restart,
          reason: "no pong",
        };
      missed += 1;
      return { action: "ping" };
    },
    pong(): void {
      missed = 0;
    },
  };
}

export type SocketClock = ReturnType<typeof createSocketClock>;
