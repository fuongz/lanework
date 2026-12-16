// The byte rules of pairing and ticket proofs (BE-40), as the contracts state
// them (`@lanework/contracts` mobile/pairing.ts and ticket.ts). Pure: no
// Electron, no state, no clock but the one a caller passes in.
//
// NOTE: Nothing here is logged or returned in an error. A failed check says
// only that it failed, so a log line cannot carry a secret, a signature or a
// key by accident.
import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify,
} from "node:crypto";
import {
  type CommandProof,
  type DeviceKey,
  isCommandProof,
  isTicketRequestProof,
  PAIR_PROOF_LAYOUT,
  PROOF_SKEW_SECONDS,
  SAS_LAYOUT,
  sasFromDigest,
  type TicketRequestProof,
} from "@lanework/contracts";

const BASE64URL = /^[A-Za-z0-9_-]*$/;
/** A compact JWS this long is never a ticket proof: refuse before decoding. */
export const PROOF_CHARS_MAX = 1_024;

/** Raw bytes of base64url `text`, or null when it is not canonical base64url. */
export function fromBase64url(text: string): Buffer | null {
  if (!BASE64URL.test(text)) return null;
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : null;
}

/** The 132 bytes a phone signs at pairing: label, secret, nonce, x, y. */
export function pairProofMessage(
  secret: string,
  nonce: Buffer,
  key: DeviceKey,
): Buffer | null {
  const x = fromBase64url(key.x);
  const y = fromBase64url(key.y);
  if (!x || !y || x.length !== 32 || y.length !== 32 || nonce.length !== 32)
    return null;
  return Buffer.concat([
    Buffer.from(PAIR_PROOF_LAYOUT, "ascii"),
    Buffer.from(secret, "ascii"),
    nonce,
    x,
    y,
  ]);
}

/** A public key object for `key`, or null when the point is not on P-256. */
function publicKeyOf(key: DeviceKey) {
  try {
    return createPublicKey({
      key: { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
      format: "jwk",
    });
  } catch {
    return null;
  }
}

/** Whether `signature` (JOSE r then s, base64url) is `key`'s ES256 over `message`. */
export function verifyEs256(
  key: DeviceKey,
  message: Buffer,
  signature: string,
): boolean {
  const raw = fromBase64url(signature);
  const publicKey = publicKeyOf(key);
  if (raw?.length !== 64 || !publicKey) return false;
  try {
    return verify(
      "sha256",
      message,
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      raw,
    );
  } catch {
    return false;
  }
}

/**
 * The six digits both screens show, or null when a coordinate or the pin is
 * not the right length. `pin` is the base64url text of the SPKI hash.
 */
export function sasOf(
  secret: string,
  key: DeviceKey,
  pin: string,
): string | null {
  const x = fromBase64url(key.x);
  const y = fromBase64url(key.y);
  const raw = fromBase64url(pin);
  if (
    !x ||
    !y ||
    !raw ||
    x.length !== 32 ||
    y.length !== 32 ||
    raw.length !== 32
  )
    return null;
  const digest = createHash("sha256")
    .update(Buffer.from(SAS_LAYOUT, "ascii"))
    .update(Buffer.from(secret, "ascii"))
    .update(x)
    .update(y)
    .update(raw)
    .digest();
  return sasFromDigest(digest);
}

/** RFC 7638 thumbprint of an EC key: SHA-256 of the canonical JWK, base64url. */
export function thumbprintOf(key: DeviceKey): string {
  const canonical = `{"crv":"${key.crv}","kty":"${key.kty}","x":"${key.x}","y":"${key.y}"}`;
  return createHash("sha256").update(canonical).digest("base64url");
}

/** Whether two byte strings are equal, in time that does not depend on where they differ. */
export function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface ParsedTicketProof {
  proof: TicketRequestProof;
  /** The `header.payload` text exactly as it arrived: what was signed. */
  signingInput: string;
  signature: string;
}

/**
 * A compact JWS cut into its parts and checked against `TicketRequestProof`,
 * or null. Nothing is trusted until {@link verifyTicketProof} says so.
 */
export function parseTicketProof(compact: string): ParsedTicketProof | null {
  if (compact.length === 0 || compact.length > PROOF_CHARS_MAX) return null;
  const parts = compact.split(".");
  if (parts.length !== 3) return null;
  const [head = "", body = "", signature = ""] = parts;
  const headBytes = fromBase64url(head);
  const bodyBytes = fromBase64url(body);
  if (!headBytes || !bodyBytes || !fromBase64url(signature)) return null;
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(headBytes.toString("utf8"));
    payload = JSON.parse(bodyBytes.toString("utf8"));
  } catch {
    return null;
  }
  const proof = { header, payload };
  if (!isTicketRequestProof(proof)) return null;
  return { proof, signingInput: `${head}.${body}`, signature };
}

/** Why a parsed ticket proof was refused. */
export type TicketProofFault = "signature" | "device" | "key" | "skew";

/**
 * Check a parsed proof against the stored `key` of device `deviceId`: the
 * signature over the parts as received, `kid` and `did` both the device,
 * `jkt` the stored key's thumbprint, `iat` within the skew window.
 *
 * @returns null when the proof is good, else the first thing that failed.
 */
export function verifyTicketProof(
  parsed: ParsedTicketProof,
  key: DeviceKey,
  deviceId: string,
  nowSeconds: number,
): TicketProofFault | null {
  const { header, payload } = parsed.proof;
  if (
    !verifyEs256(
      key,
      Buffer.from(parsed.signingInput, "ascii"),
      parsed.signature,
    )
  )
    return "signature";
  if (header.kid !== deviceId || payload.did !== deviceId) return "device";
  if (payload.jkt !== thumbprintOf(key)) return "key";
  if (
    !Number.isInteger(payload.iat) ||
    Math.abs(nowSeconds - payload.iat) > PROOF_SKEW_SECONDS
  )
    return "skew";
  return null;
}

/** The ticket carried by a `Sec-WebSocket-Protocol` header, or null. */
export function ticketFromProtocols(
  header: string | undefined,
  subprotocol: string,
  prefix: string,
): string | null {
  if (!header || header.length > 256) return null;
  const offered = header.split(",").map((item) => item.trim());
  if (offered.filter((item) => item === subprotocol).length !== 1) return null;
  const tickets = offered.filter((item) => item.startsWith(prefix));
  if (tickets.length !== 1) return null;
  const ticket = (tickets[0] as string).slice(prefix.length);
  return /^[A-Za-z0-9_-]{43}$/.test(ticket) ? ticket : null;
}

/** RFC 4648 base32 without padding, upper case. */
export function base32(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

/**
 * `value` as canonical JSON, RFC 8785: no spaces, object keys sorted by
 * UTF-16 code units, numbers as ECMAScript prints them, strings escaped as
 * `JSON.stringify` does.
 *
 * NOTE: `JSON.stringify` already writes numbers and strings the way the RFC
 * wants (its number rule is the RFC's, `-0` is `0`, control characters are
 * `\u00xx` or the short escapes, a lone surrogate is `\udxxx`), and the
 * default `sort` compares UTF-16 code units. Only the object walk is ours.
 *
 * @throws On a value JSON cannot hold: NaN, an infinity, undefined, a
 * function, a bigint, a cycle too deep to be a frame.
 */
export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 64) throw new Error("too deep");
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new Error("not JSON");
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value))
        return `[${value.map((item) => canonicalJson(item, depth + 1)).join(",")}]`;
      const record = value as Record<string, unknown>;
      return `{${Object.keys(record)
        .sort()
        .map(
          (name) =>
            `${JSON.stringify(name)}:${canonicalJson(record[name], depth + 1)}`,
        )
        .join(",")}}`;
    }
    default:
      throw new Error("not JSON");
  }
}

/** The `ph` a command proof carries: SHA-256 of `params` as canonical JSON, base64url. */
export function paramsHashOf(params: unknown): string | null {
  try {
    return createHash("sha256")
      .update(canonicalJson(params), "utf8")
      .digest("base64url");
  } catch {
    return null;
  }
}

export interface ParsedCommandProof {
  proof: CommandProof;
  /** The `header.payload` text exactly as it arrived: what was signed. */
  signingInput: string;
  signature: string;
}

/** A command's compact JWS cut into parts and checked against `CommandProof`, or null. */
export function parseCommandProof(compact: unknown): ParsedCommandProof | null {
  if (
    typeof compact !== "string" ||
    compact.length === 0 ||
    compact.length > PROOF_CHARS_MAX * 2
  )
    return null;
  const parts = compact.split(".");
  if (parts.length !== 3) return null;
  const [head = "", body = "", signature = ""] = parts;
  const headBytes = fromBase64url(head);
  const bodyBytes = fromBase64url(body);
  if (!headBytes || !bodyBytes || !fromBase64url(signature)) return null;
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(headBytes.toString("utf8"));
    payload = JSON.parse(bodyBytes.toString("utf8"));
  } catch {
    return null;
  }
  const proof = { header, payload };
  if (!isCommandProof(proof)) return null;
  return { proof, signingInput: `${head}.${body}`, signature };
}

/** Why a parsed command proof was refused. */
export type CommandProofFault =
  | TicketProofFault
  | "method"
  | "client"
  | "params";

/**
 * Check a parsed command proof as {@link verifyTicketProof} checks a ticket
 * one, and that it signs this very command: `method` is the frame's, `cid`
 * the params' `clientId`, `ph` the hash of the params as canonical JSON.
 *
 * NOTE: A replayed `jti` is the caller's to refuse: it needs a memory.
 *
 * @returns null when the proof is good, else the first thing that failed.
 */
export function verifyCommandProof(
  parsed: ParsedCommandProof,
  key: DeviceKey,
  deviceId: string,
  nowSeconds: number,
  command: { method: string; params: Record<string, unknown> },
): CommandProofFault | null {
  const { header, payload } = parsed.proof;
  if (
    !verifyEs256(
      key,
      Buffer.from(parsed.signingInput, "ascii"),
      parsed.signature,
    )
  )
    return "signature";
  if (header.kid !== deviceId || payload.did !== deviceId) return "device";
  if (payload.jkt !== thumbprintOf(key)) return "key";
  if (Math.abs(nowSeconds - payload.iat) > PROOF_SKEW_SECONDS) return "skew";
  if (payload.method !== command.method) return "method";
  if (payload.cid !== command.params.clientId) return "client";
  const hash = paramsHashOf(command.params);
  if (hash === null || !sameBytes(Buffer.from(hash), Buffer.from(payload.ph)))
    return "params";
  return null;
}
