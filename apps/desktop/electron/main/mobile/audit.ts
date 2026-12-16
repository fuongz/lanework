// The mobile gateway's audit trail (BE-39): `mobile_audit` rows in the app
// database, and the last few in memory for Settings.
//
// NOTE: Metadata only. A row names what happened, which device, project or
// interface, and a short fixed detail. It never holds a pairing code, ticket,
// proof, key, pin or message text, so there is nothing to redact on the way
// out. A failed write is logged and dropped: the gateway never stops, and a
// kill switch never fails, because a row could not be saved.
import { appDb } from "../app-db/db";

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
  | "device_send_approval"
  | "socket_opened"
  | "socket_closed"
  | "session_subscribed"
  | "session_send"
  | "session_stop"
  | "permission_answer"
  | "assistant_open"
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

/** Save one row, synchronously, and keep it in the ring. */
export function recordAudit(entry: AuditEntry): void {
  const row: AuditRow = { ...entry, at: Date.now() };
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
