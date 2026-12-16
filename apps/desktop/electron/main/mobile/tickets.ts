// Ticket minting and redeeming (BE-40): `POST /v1/ticket` turns a signed
// proof into a 60 second, single-use ticket, and the `/v1/socket` upgrade
// spends it.
//
// The proof is a compact ES256 JWS in `Authorization: Lanework-Proof <jws>`
// (contracts mobile/ticket.ts). Checks, in this order, so that nothing about a
// device leaks to someone who cannot sign for it: shape, the device exists,
// the signature over the parts as received, `kid`/`did`, `jkt`, `iat`, then
// revoked, the device's rate limit and last the `jti`.
//
// NOTE: An invalid proof fails. It never falls back to another way in. Every
// refusal is one fixed code and one audit row with a reason, never the proof.
//
// NOTE: Electron-free, like `pairing.ts`: storage and audit are passed in.
import {
  isTicketResult,
  MOBILE_SUBPROTOCOL,
  TICKET_SUBPROTOCOL_PREFIX,
  TICKET_TTL_SECONDS,
  type TicketResult,
} from "@lanework/contracts";
import type { AuditEntry } from "./audit";
import type { DeviceRecord } from "./devices-store";
import { createSeenSet, createWindowLimiter } from "./limits";
import {
  parseTicketProof,
  ticketFromProtocols,
  verifyTicketProof,
} from "./proof";
import { fail, ok, type Reply } from "./reply";

const SCHEME = "Lanework-Proof ";
/** Mints per source address per minute. */
const MINT_PER_SOURCE = 20;
/** Mints per device per minute (plan 4.5). */
const MINT_PER_DEVICE = 12;
/** Failed redeems per source address per minute, then the upgrade answers 429. */
const REDEEM_FAILS_PER_SOURCE = 10;
/** A `jti` is remembered this long: past the skew window with room to spare. */
const JTI_MS = 5 * 60_000;

export interface TicketDeps {
  now?: () => number;
  audit: (entry: AuditEntry) => void;
  getDevice: (id: string) => DeviceRecord | null;
  mint: (
    deviceId: string,
    now: number,
  ) => { ticket: string; expiresAt: number };
  burn: (ticket: string, now: number) => string | null;
  touch: (id: string, ip: string | null, now: number) => void;
}

export type Redeem =
  | { ok: true; deviceId: string }
  | { ok: false; status: 401 | 429 | 403 };

export function createTickets(deps: TicketDeps) {
  const now = deps.now ?? Date.now;
  const perSource = createWindowLimiter(MINT_PER_SOURCE, 60_000, now);
  const perDevice = createWindowLimiter(MINT_PER_DEVICE, 60_000, now);
  const redeemFails = createWindowLimiter(REDEEM_FAILS_PER_SOURCE, 60_000, now);
  const seen = createSeenSet(JTI_MS, 10_000, now);

  const refuse = (reason: string, deviceId?: string): void =>
    deps.audit({
      kind: "ticket_refused",
      ...(deviceId ? { deviceId } : {}),
      detail: JSON.stringify({ reason }),
    });

  return {
    /** `POST /v1/ticket`. */
    mint(authorization: string | undefined, source: string): Reply {
      if (!perSource(source)) {
        refuse("rate_limited");
        return fail(429, "rate_limited");
      }
      if (!authorization?.startsWith(SCHEME)) {
        refuse("no_proof");
        return fail(401, "unauthorized");
      }
      const parsed = parseTicketProof(authorization.slice(SCHEME.length));
      if (!parsed) {
        refuse("malformed");
        return fail(401, "unauthorized");
      }
      const at = now();
      const deviceId = parsed.proof.header.kid;
      const device = deps.getDevice(deviceId);
      if (!device) {
        refuse("unknown_device");
        return fail(401, "unauthorized");
      }
      const fault = verifyTicketProof(
        parsed,
        device.key,
        device.id,
        Math.floor(at / 1000),
      );
      if (fault) {
        refuse(fault, device.id);
        return fail(401, "unauthorized");
      }
      // NOTE: Only a proof that verified gets past here, so only the holder
      // of the key can use up a device's rate limit or its `jti` slots.
      if (device.revokedAt !== null) {
        refuse("revoked", device.id);
        return fail(401, "revoked");
      }
      if (!perDevice(device.id)) {
        refuse("rate_limited", device.id);
        return fail(429, "rate_limited");
      }
      if (!seen.add(parsed.proof.payload.jti)) {
        refuse("replay", device.id);
        return fail(401, "unauthorized");
      }
      const minted = deps.mint(device.id, at);
      deps.touch(device.id, source || null, at);
      const result: TicketResult = {
        ticket: minted.ticket,
        ttl: TICKET_TTL_SECONDS,
        expiresAt: new Date(minted.expiresAt).toISOString(),
      };
      if (!isTicketResult(result)) return fail(500, "unavailable");
      return ok(result);
    },

    /**
     * The upgrade's check: the subprotocol header, then the ticket burned,
     * then the device not revoked.
     */
    redeem(protocols: string | undefined, source: string): Redeem {
      const failed = (
        status: 401 | 403,
        reason: string,
        id?: string,
      ): Redeem => {
        refuse(reason, id);
        return redeemFails(source)
          ? { ok: false, status }
          : { ok: false, status: 429 };
      };
      const ticket = ticketFromProtocols(
        protocols,
        MOBILE_SUBPROTOCOL,
        TICKET_SUBPROTOCOL_PREFIX,
      );
      if (!ticket) return failed(401, "no_ticket");
      const at = now();
      const deviceId = deps.burn(ticket, at);
      if (!deviceId) return failed(401, "ticket");
      const device = deps.getDevice(deviceId);
      if (!device) return failed(401, "unknown_device");
      if (device.revokedAt !== null) return failed(401, "revoked", device.id);
      deps.touch(device.id, source || null, at);
      return { ok: true, deviceId: device.id };
    },
  };
}

export type Tickets = ReturnType<typeof createTickets>;
