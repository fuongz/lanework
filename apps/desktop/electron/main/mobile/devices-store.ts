// The gateway's paired devices and its socket tickets (BE-39, BE-40).
//
// - `mobile_devices` (migration 5) holds a device per row: its public key
//   (JWK), scopes, the projects it may see, and a soft `revoked_at`.
// - Tickets live in memory only: a restart invalidates them, which is
//   intended (plan 4.4, 6.1). They are keyed by the SHA-256 of the ticket, so
//   the map never holds a value a socket could present.
//
// NOTE: Only public keys are stored. A device's private key never leaves the
// phone, and the pairing secret is not stored at all.
import { createHash, randomBytes } from "node:crypto";
import {
  type DeviceKey,
  isDeviceKey,
  MOBILE_LIMITS,
  SCOPES,
  type Scope,
  TICKET_TTL_SECONDS,
} from "@lanework/contracts";
import { appDb } from "../app-db/db";

export interface DeviceRecord {
  id: string;
  name: string;
  key: DeviceKey;
  scopes: Scope[];
  /** Project keys (`Project.id`, else its slug). Empty until the user ticks some. */
  projects: string[];
  createdAt: number;
  lastSeenAt: number | null;
  lastIp: string | null;
  revokedAt: number | null;
  /** Prompts it sends wait for an Allow on the Mac (slice 4). Off by default. */
  sendNeedsApproval: boolean;
}

interface DeviceRow {
  id: string;
  name: string;
  public_key: string;
  scopes: string;
  projects: string;
  created_at: number;
  last_seen_at: number | null;
  last_ip: string | null;
  revoked_at: number | null;
  send_needs_approval: number;
}

function parseList(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function recordOf(row: DeviceRow): DeviceRecord | null {
  let key: unknown;
  try {
    key = JSON.parse(row.public_key);
  } catch {
    return null;
  }
  if (!isDeviceKey(key)) return null;
  return {
    id: row.id,
    name: row.name,
    key,
    scopes: parseList(row.scopes).filter((scope): scope is Scope =>
      (SCOPES as readonly string[]).includes(scope),
    ),
    projects: parseList(row.projects),
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    lastIp: row.last_ip,
    revokedAt: row.revoked_at,
    sendNeedsApproval: row.send_needs_approval === 1,
  };
}

const COLUMNS = `id, name, public_key, scopes, projects, created_at,
  last_seen_at, last_ip, revoked_at, send_needs_approval`;

/** One device by id, revoked or not, or null. */
export function getDevice(id: string): DeviceRecord | null {
  const row = appDb()
    .prepare(`SELECT ${COLUMNS} FROM mobile_devices WHERE id = ?`)
    .get(id) as DeviceRow | undefined;
  return row ? recordOf(row) : null;
}

/** Every device that is not revoked, oldest first. */
export function listDevices(): DeviceRecord[] {
  const rows = appDb()
    .prepare(
      `SELECT ${COLUMNS} FROM mobile_devices
       WHERE revoked_at IS NULL ORDER BY created_at, id`,
    )
    .all() as unknown as DeviceRow[];
  return rows.flatMap((row) => recordOf(row) ?? []);
}

/** How many devices are paired and not revoked. */
export function activeDeviceCount(): number {
  const row = appDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM mobile_devices WHERE revoked_at IS NULL",
    )
    .get() as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/** Whether another device may be paired: fewer than {@link MOBILE_LIMITS}`.devices`. */
export function hasRoomForDevice(): boolean {
  return activeDeviceCount() < MOBILE_LIMITS.devices;
}

export interface NewDevice {
  id: string;
  name: string;
  key: DeviceKey;
  scopes: readonly Scope[];
  projects: readonly string[];
  /** The hash of the code that paired it: for forensics, never the code. */
  codeHash: string;
  ip: string | null;
  now: number;
}

/** Save a device. The caller has checked there is room. */
export function insertDevice(device: NewDevice): DeviceRecord {
  appDb()
    .prepare(
      `INSERT INTO mobile_devices
         (id, name, public_key, scopes, projects, created_at, last_ip, pair_code_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      device.id,
      device.name,
      JSON.stringify(device.key),
      JSON.stringify(device.scopes),
      JSON.stringify(device.projects),
      device.now,
      device.ip,
      device.codeHash,
    );
  const saved = getDevice(device.id);
  if (!saved) throw new Error("Device not saved");
  return saved;
}

/**
 * Pair an active device again (BE-45/D3): the same key came back through a
 * new code, SAS and Allow. Its row is kept, with its id, name, approval
 * switch and pairing date; key, scopes, projects, address and code hash are
 * the new pairing's. False when it is gone or revoked.
 */
export function repairDevice(
  id: string,
  device: NewDevice,
): DeviceRecord | null {
  const result = appDb()
    .prepare(
      `UPDATE mobile_devices
         SET public_key = ?, scopes = ?, projects = ?, last_ip = ?, pair_code_hash = ?
       WHERE id = ? AND revoked_at IS NULL`,
    )
    .run(
      JSON.stringify(device.key),
      JSON.stringify(device.scopes),
      JSON.stringify(device.projects),
      device.ip,
      device.codeHash,
      id,
    );
  return Number(result.changes) > 0 ? getDevice(id) : null;
}

/** Set the device's "Sending requires approval" switch. False when it is gone or revoked. */
export function setSendNeedsApproval(id: string, on: boolean): boolean {
  const result = appDb()
    .prepare(
      "UPDATE mobile_devices SET send_needs_approval = ? WHERE id = ? AND revoked_at IS NULL",
    )
    .run(on ? 1 : 0, id);
  return Number(result.changes) > 0;
}

/** Replace the projects a device may see. False when it is gone or revoked. */
export function setProjects(id: string, projects: readonly string[]): boolean {
  const result = appDb()
    .prepare(
      "UPDATE mobile_devices SET projects = ? WHERE id = ? AND revoked_at IS NULL",
    )
    .run(JSON.stringify(projects), id);
  return Number(result.changes) > 0;
}

/** Record that a device was seen now, from `ip`. */
export function touchDevice(id: string, ip: string | null, now: number): void {
  appDb()
    .prepare(
      "UPDATE mobile_devices SET last_seen_at = ?, last_ip = ? WHERE id = ?",
    )
    .run(now, ip, id);
}

/** Soft-revoke one device. False when it is gone or already revoked. */
export function markRevoked(id: string, now: number): boolean {
  const result = appDb()
    .prepare(
      "UPDATE mobile_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
    )
    .run(now, id);
  return Number(result.changes) > 0;
}

interface Ticket {
  deviceId: string;
  expiresAt: number;
}

/** Live socket tickets by the hash of their value. A restart empties it. */
const tickets = new Map<string, Ticket>();
const TICKETS_PER_DEVICE = 3;
const TICKETS_MAX = 64;

const hashOf = (ticket: string): string =>
  createHash("sha256").update(ticket).digest("base64url");

/** Make a ticket for `deviceId`: 32 random bytes, 60 s, one use. */
export function mintTicket(
  deviceId: string,
  now = Date.now(),
): { ticket: string; expiresAt: number } {
  const own = [...tickets].filter(([, value]) => value.deviceId === deviceId);
  // NOTE: A device holds a few tickets at once and the gateway a few dozen,
  // oldest dropped first, so a loop of mints cannot grow the map.
  while (own.length >= TICKETS_PER_DEVICE) {
    const [oldest] = own.shift() as [string, Ticket];
    tickets.delete(oldest);
  }
  while (tickets.size >= TICKETS_MAX)
    tickets.delete(tickets.keys().next().value as string);
  const ticket = randomBytes(32).toString("base64url");
  const expiresAt = now + TICKET_TTL_SECONDS * 1000;
  tickets.set(hashOf(ticket), { deviceId, expiresAt });
  return { ticket, expiresAt };
}

/**
 * Burn `ticket` and say whose it was.
 *
 * NOTE: Deleted before anything else is checked, so a ticket that fails a
 * later check (expired, revoked device) is spent as well.
 *
 * @returns the device id, or null when the ticket is unknown, used or expired.
 */
export function burnTicket(ticket: string, now = Date.now()): string | null {
  const key = hashOf(ticket);
  const found = tickets.get(key);
  tickets.delete(key);
  return found && found.expiresAt > now ? found.deviceId : null;
}

/** Forget every ticket of one device. */
export function clearDeviceTickets(deviceId: string): void {
  for (const [key, value] of tickets)
    if (value.deviceId === deviceId) tickets.delete(key);
}

/** Forget every ticket. */
export function clearTickets(): void {
  tickets.clear();
}
