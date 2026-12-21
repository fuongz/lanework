// The mobile gateway's audit trail (BE-39): `mobile_audit` rows in the app
// database, and the last few in memory for Settings.
//
// NOTE: Metadata only. A row names what happened, which device, project or
// interface, and a short fixed detail. It never holds a pairing code, ticket,
// proof, key, pin or message text, so there is nothing to redact on the way
// out. A failed write is logged and dropped: the gateway never stops, and a
// kill switch never fails, because a row could not be saved.
import type { MobileAuditRow } from "../../../shared/mobile-settings";
import { appDb } from "../app-db/db";
import { readDetail, safeDetail, withDeviceName } from "./audit-detail";

export type AuditKind =
  | "gateway_enabled"
  | "gateway_disabled"
  | "listener_bound"
  | "listener_failed"
  | "interface_changed"
  | "kill_switch"
  | "pairing_opened"
  | "pairing_closed"
  | "pair_requested"
  | "pair_allowed"
  | "pair_denied"
  | "pair_refused"
  | "ticket_refused"
  | "device_revoked"
  | "device_expired"
  | "device_send_approval"
  | "keep_awake"
  | "socket_opened"
  | "socket_closed"
  | "session_subscribed"
  | "session_send"
  | "session_stop"
  | "permission_answer"
  | "assistant_open"
  | "assistant_start"
  | "assistant_clear"
  | "assistant_wrapup"
  | "board_view"
  | "board_card"
  | "held_send_outcome"
  | "proof_refused"
  | "rpc_refused";

export interface AuditEntry {
  kind: AuditKind;
  deviceId?: string;
  project?: string;
  conversation?: string;
  /** Short and fixed in shape, such as `{"interface":"utun4","port":47610}`. */
  detail?: string;
}

export interface AuditRow extends AuditEntry {
  at: number;
}

const RING_MAX = 500;
const ROWS_MAX = 5_000;
const RETAIN_MS = 90 * 24 * 60 * 60 * 1000;

const ring: AuditRow[] = [];

let deviceName: (id: string) => string | null = () => null;

/**
 * How a row finds its device's name (BE-46/V1): set once by the gateway, so
 * this file needs no import of the device store.
 */
export function setAuditDeviceNames(lookup: (id: string) => string | null) {
  deviceName = lookup;
}

/** The device's name, or null when it is unknown or the lookup fails. */
function nameOf(id: string | undefined): string | null {
  if (id === undefined) return null;
  try {
    return deviceName(id);
  } catch {
    return null;
  }
}

/** Save one row, synchronously, and keep it in the ring. */
export function recordAudit(entry: AuditEntry): void {
  // NOTE: Metadata only (BE-43/D4): a detail that is not a flat object of
  // short scalars is stored as `{"dropped":true}`.
  // The device's name is copied in at write time, so the row still names the
  // phone after it is revoked or re-paired.
  const detail = safeDetail(
    withDeviceName(entry.detail, nameOf(entry.deviceId)),
  );
  const row: AuditRow = {
    ...entry,
    ...(detail === undefined ? {} : { detail }),
    at: Date.now(),
  };
  ring.push(row);
  if (ring.length > RING_MAX) ring.shift();
  try {
    appDb()
      .prepare(
        `INSERT INTO mobile_audit (at, device_id, kind, project, conversation, detail)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.at,
        row.deviceId ?? null,
        row.kind,
        row.project ?? null,
        row.conversation ?? null,
        row.detail ?? null,
      );
  } catch {
    console.error("[mobile] audit row not saved");
  }
}

/** The newest rows this run wrote, newest last. */
export function recentAudit(limit = RING_MAX): AuditRow[] {
  return ring.slice(-limit);
}

/** At most this many rows go to Settings at once. */
export const AUDIT_LIST_MAX = 200;

interface AuditDbRow {
  at: number;
  kind: string;
  device_id: string | null;
  project: string | null;
  conversation: string | null;
  detail: string | null;
}

/**
 * The newest saved rows, newest first, for Settings' audit list. Reads the
 * table, so it spans earlier runs (up to the 90 day, 5 000 row retention).
 * An unreadable table answers an empty list.
 */
export function listAudit(limit = AUDIT_LIST_MAX): MobileAuditRow[] {
  const count = Math.max(1, Math.min(AUDIT_LIST_MAX, Math.floor(limit)));
  try {
    const rows = appDb()
      .prepare(
        `SELECT at, kind, device_id, project, conversation, detail
         FROM mobile_audit ORDER BY id DESC LIMIT ?`,
      )
      .all(count) as unknown as AuditDbRow[];
    return rows.map((row) => ({
      at: row.at,
      kind: row.kind,
      deviceId: row.device_id,
      project: row.project,
      conversation: row.conversation,
      detail: readDetail(row.detail),
    }));
  } catch {
    console.error("[mobile] audit list not read");
    return [];
  }
}

/** Drop rows older than 90 days, then all but the newest 5 000. */
export function pruneAudit(now = Date.now()): void {
  try {
    const db = appDb();
    db.prepare("DELETE FROM mobile_audit WHERE at < ?").run(now - RETAIN_MS);
    db.prepare(
      `DELETE FROM mobile_audit WHERE id NOT IN
         (SELECT id FROM mobile_audit ORDER BY id DESC LIMIT ?)`,
    ).run(ROWS_MAX);
  } catch {
    console.error("[mobile] audit prune failed");
  }
}
