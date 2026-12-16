// The metadata-only rule for a mobile audit row's `detail` (BE-43, D4).
//
// A detail is a small flat JSON object of short scalars: a reason, a code, a
// port, an interface name, a flag. It never holds a prompt, a pairing code, a
// ticket, a proof or a key, and this guard keeps a careless caller from
// writing one: anything outside the shape is replaced by `{"dropped":true}`.
//
// NOTE: Electron-free, so it is unit-tested on its own; `audit.ts` applies it
// to every row before the insert.

/** A detail's fields, as stored and as Settings reads them. */
export type AuditDetail = Record<string, string | number | boolean | null>;

const KEYS_MAX = 8;
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const VALUE_MAX = 80;
const DROPPED = JSON.stringify({ dropped: true });

/** `fields` if every one is a short scalar under a short key, else null. */
function checkFields(fields: unknown): AuditDetail | null {
  if (typeof fields !== "object" || fields === null || Array.isArray(fields))
    return null;
  const entries = Object.entries(fields);
  if (entries.length > KEYS_MAX) return null;
  for (const [key, value] of entries) {
    if (!KEY.test(key)) return null;
    if (value === null || typeof value === "boolean") continue;
    if (typeof value === "number" && Number.isFinite(value)) continue;
    if (typeof value === "string" && value.length <= VALUE_MAX) continue;
    return null;
  }
  return fields as AuditDetail;
}

/**
 * The detail to store: `detail` as given when it is a flat object of short
 * scalars, `{"dropped":true}` when it is anything else, undefined when there
 * is none.
 */
export function safeDetail(detail: string | undefined): string | undefined {
  if (detail === undefined) return undefined;
  try {
    return checkFields(JSON.parse(detail)) ? detail : DROPPED;
  } catch {
    return DROPPED;
  }
}

/** A stored detail, parsed for Settings; null when absent or not the shape. */
export function readDetail(detail: string | null): AuditDetail | null {
  if (detail === null) return null;
  try {
    return checkFields(JSON.parse(detail));
  } catch {
    return null;
  }
}

// ── Device name (BE-46/V1) ────────────────────────────────────────────────

/**
 * `detail` with the device's name as `device`, so a row still reads after
 * the phone is revoked or re-paired. Unchanged when there is no name, the
 * detail already has a `device` field, or it is full (8 fields).
 *
 * NOTE: A name is the user's own label (at most 60 characters when paired);
 * it is cut to 80 here so the row never fails the guard because of it.
 */
export function withDeviceName(
  detail: string | undefined,
  name: string | null,
): string | undefined {
  if (!name) return detail;
  const fields = detail === undefined ? {} : parsed(detail);
  if (!fields || "device" in fields) return detail;
  if (Object.keys(fields).length >= KEYS_MAX) return detail;
  return JSON.stringify({ ...fields, device: name.slice(0, VALUE_MAX) });
}

function parsed(detail: string): AuditDetail | null {
  try {
    return checkFields(JSON.parse(detail));
  } catch {
    return null;
  }
}

// ── Results (BE-46/V2) ────────────────────────────────────────────────────
//
// The `result` field of these rows is one of a fixed list of short strings,
// documented in docs/protocol.md (Audit). A refusal's result is the
// protocol's error code (`ERROR_CODES` in @lanework/contracts).

/** `session_send`: delivered now, or held for the Mac's approval. */
export const SEND_RESULTS = ["sent", "held"] as const;
/** `session_stop`: the turn was stopped. */
export const STOP_RESULTS = ["stopped"] as const;
/** `held_send_outcome`: how a held send ended. */
export const HELD_RESULTS = [
  "allowed",
  "denied",
  "expired",
  "dropped",
  "failed",
] as const;

export type SendResult = (typeof SEND_RESULTS)[number];
export type StopResult = (typeof STOP_RESULTS)[number];
export type HeldResult = (typeof HELD_RESULTS)[number];
