// Pairing (BE-40): the one open code, the request the Mac holds for Allow or
// Deny, and the hello nonces a pair proof signs.
//
// The flow, as `@lanework/contracts` (mobile/pairing.ts) states it:
//   1. Settings opens a code: 128 random bits as base32, 15 minutes, single use.
//      The Mac keeps only a salted hash of the secret, in memory.
//   2. The phone reads the QR, takes `/v1/hello`'s nonce and posts `/v1/pair`
//      with a signature over label, secret, nonce and its own key.
//   3. The Mac checks the code, the nonce and the signature, burns the code,
//      works out the six-digit SAS and HOLDS the request until Allow or Deny.
//   4. Allow saves the device (no project selected unless the person ticks
//      some) and answers; Deny, a timeout or a hang-up saves nothing.
//
// NOTE: A request is "used" at step 3, before anyone answers: whatever the
// person decides, the code is dead. A wrong secret, nonce or signature counts
// against the code, and the third one kills it.
//
// NOTE: Electron-free and clock-injectable: storage and audit come in through
// {@link PairingDeps}, so the whole flow runs in a unit test.
import { createHash, randomBytes } from "node:crypto";
import {
  CAPABILITIES,
  type DeviceKey,
  type DeviceView,
  formatPairingUrl,
  isPairRequest,
  isPairResult,
  MOBILE_LIMITS,
  type PairResult,
  SCOPES,
  type Scope,
} from "@lanework/contracts";
import type {
  MobilePairingEnd,
  MobilePairingState,
} from "../../../shared/mobile-settings";
import type { AuditEntry } from "./audit";
import type { DeviceRecord, NewDevice } from "./devices-store";
import { createWindowLimiter } from "./limits";
import {
  base32,
  fromBase64url,
  pairProofMessage,
  sameBytes,
  sasOf,
  thumbprintOf,
  verifyEs256,
} from "./proof";
import { fail, ok, type Reply } from "./reply";

const CODE_MS = 15 * 60_000;
/** How long a request waits for the person before it is refused. */
const HOLD_MS = 120_000;
const NONCE_MS = 60_000;
const NONCES_MAX = 256;
/** `/v1/pair` calls per source address per minute, good or bad. */
const PAIR_PER_MINUTE = 5;
/** Bad proofs that kill the open code. */
const BAD_MAX = 3;
/** How long a finished pairing answers the same `clientId` again. */
const RETRY_MS = 10 * 60_000;

export interface DesktopInfo {
  id: string;
  name: string;
  version: string;
}

export interface PairingDeps {
  now?: () => number;
  audit: (entry: AuditEntry) => void;
  hasRoom: () => boolean;
  saveDevice: (device: NewDevice) => DeviceRecord;
  /**
   * The active device paired with the key of this thumbprint, if any
   * (BE-45/D3). A phone that unpaired while the Mac was away and pairs
   * again with the same key gets its row back instead of a second one.
   */
  sameKey: (thumbprint: string) => DeviceRecord | null;
  /** Pair that row again in place; null when it went meanwhile. */
  repairDevice: (id: string, device: NewDevice) => DeviceRecord | null;
  /** Told after a row was paired again: its old tickets and socket go. */
  repaired?: (id: string) => void;
  desktop: () => DesktopInfo;
  newId: () => string;
  /** Called after the open code or the held request changes. */
  changed?: () => void;
  holdMs?: number;
  codeMs?: number;
}

export interface OpenOptions {
  host: string;
  port: number;
  /** A MagicDNS name, when known. */
  name?: string;
  /** The SPKI pin of the certificate the phone must see. */
  pin: string;
  desktopId: string;
  confirmSas: boolean;
}

export type OpenResult =
  | { ok: true; url: string; codeId: string; expiresAt: number }
  | { ok: false; reason: "device-limit" };

interface Held {
  deviceName: string;
  sas: string;
  expiresAt: number;
  settle: (decision: Decision) => void;
}

type Decision =
  | { kind: "allow"; projects: readonly string[] }
  | { kind: "deny" | "timeout" | "aborted" | "closed"; end: MobilePairingEnd };

interface OpenCode {
  codeId: string;
  hash: Buffer;
  hashText: string;
  expiresAt: number;
  pin: string;
  confirmSas: boolean;
  bad: number;
  held: Held | null;
  timer: ReturnType<typeof setTimeout>;
}

interface Finished {
  codeId: string;
  hash: Buffer;
  clientId: string;
  thumbprint: string;
  result: PairResult;
  until: number;
}

/** `123456` as `123 456`, as both screens show it. */
export function showSas(digits: string): string {
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/** A device name from the phone, cleaned of control characters, or a fallback. */
export function cleanName(name: string): string {
  const text = name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MOBILE_LIMITS.deviceNameChars);
  return text || "Phone";
}

function viewOf(device: DeviceRecord): DeviceView {
  return {
    id: device.id,
    name: device.name,
    scopes: device.scopes,
    projects: device.projects,
    createdAt: new Date(device.createdAt).toISOString(),
    lastSeenAt:
      device.lastSeenAt === null
        ? null
        : new Date(device.lastSeenAt).toISOString(),
  };
}

export function createPairing(deps: PairingDeps) {
  const now = deps.now ?? Date.now;
  const holdMs = deps.holdMs ?? HOLD_MS;
  const codeMs = deps.codeMs ?? CODE_MS;
  // NOTE: Salted per run. The hash exists to avoid holding the secret, and a
  // restart ends every code anyway.
  const salt = randomBytes(16);
  const hashOf = (secret: string): Buffer =>
    createHash("sha256").update(salt).update(secret, "ascii").digest();
  const allowPair = createWindowLimiter(PAIR_PER_MINUTE, 60_000, now);
  const nonces = new Map<string, number>();

  let open: OpenCode | null = null;
  let finished: Finished | null = null;
  let ended: MobilePairingState["ended"] = null;
  let lastLimitedAudit = 0;

  function end(code: OpenCode, reason: MobilePairingEnd): void {
    clearTimeout(code.timer);
    if (open === code) open = null;
    ended = { codeId: code.codeId, reason, at: now() };
    deps.changed?.();
  }

  /** Close the open code (and refuse a request it holds), once, with a row. */
  function close(reason: MobilePairingEnd): void {
    const code = open;
    if (!code) return;
    const held = code.held;
    end(code, reason);
    code.held = null;
    deps.audit({
      kind: "pairing_closed",
      detail: JSON.stringify({ codeId: code.codeId, reason }),
    });
    held?.settle({ kind: "closed", end: reason });
  }

  function refuse(reason: string, codeId?: string): void {
    deps.audit({
      kind: "pair_refused",
      detail: JSON.stringify({ reason, ...(codeId ? { codeId } : {}) }),
    });
  }

  /**
   * Whether a retry's secret and signature check out against the finished
   * pairing (the nonce is spent like any other).
   */
  function proves(
    request: {
      secret: string;
      nonce: string;
      signature: string;
      devicePublicKey: DeviceKey;
    },
    hash: Buffer,
    thumbprint: string,
  ): boolean {
    const at = now();
    const until = nonces.get(request.nonce);
    nonces.delete(request.nonce);
    const nonce = fromBase64url(request.nonce);
    if (!nonce || until === undefined || until <= at) return false;
    if (!sameBytes(hashOf(request.secret), hash)) return false;
    if (thumbprintOf(request.devicePublicKey) !== thumbprint) return false;
    const message = pairProofMessage(
      request.secret,
      nonce,
      request.devicePublicKey,
    );
    return (
      message !== null &&
      verifyEs256(request.devicePublicKey, message, request.signature)
    );
  }

  return {
    /** A hello nonce: 32 random bytes, valid 60 s, redeemed once. */
    issueNonce(): string {
      const at = now();
      for (const [nonce, until] of nonces) {
        if (until > at) break;
        nonces.delete(nonce);
      }
      while (nonces.size >= NONCES_MAX)
        nonces.delete(nonces.keys().next().value as string);
      const nonce = randomBytes(32).toString("base64url");
      nonces.set(nonce, at + NONCE_MS);
      return nonce;
    },

    /** Whether a code can still be redeemed: open, unused, not expired. */
    isOpen(): boolean {
      return open !== null && open.held === null && open.expiresAt > now();
    },

    /** Open a code, closing the one before it. */
    open(options: OpenOptions): OpenResult {
      if (!deps.hasRoom()) return { ok: false, reason: "device-limit" };
      close("replaced");
      const secret = base32(randomBytes(16));
      const codeId = deps.newId();
      const expiresAt = now() + codeMs;
      const code: OpenCode = {
        codeId,
        hash: hashOf(secret),
        hashText: hashOf(secret).toString("base64url"),
        expiresAt,
        pin: options.pin,
        confirmSas: options.confirmSas,
        bad: 0,
        held: null,
        timer: setTimeout(() => {
          if (open === code && code.held === null) close("expired");
        }, codeMs),
      };
      code.timer.unref();
      open = code;
      finished = null;
      ended = null;
      deps.changed?.();
      deps.audit({
        kind: "pairing_opened",
        detail: JSON.stringify({ codeId, confirmSas: options.confirmSas }),
      });
      const url = formatPairingUrl({
        version: 1,
        host: options.host,
        port: options.port,
        ...(options.name ? { name: options.name } : {}),
        codeId,
        secret,
        pin: options.pin,
        desktopId: options.desktopId,
      });
      return { ok: true, url, codeId, expiresAt };
    },

    /** Close the open code: Settings cancelled, or the gateway stopped. */
    close,

    state(): MobilePairingState {
      const code = open;
      return {
        open: code !== null && code.held === null && code.expiresAt > now(),
        codeId: code?.codeId ?? null,
        expiresAt: code?.expiresAt ?? null,
        confirmSas: code?.confirmSas ?? true,
        request:
          code?.held && code.confirmSas
            ? {
                deviceName: code.held.deviceName,
                sas: code.held.sas,
                expiresAt: code.held.expiresAt,
              }
            : null,
        ended,
      };
    },

    /**
     * The person's answer to the held request.
     *
     * @returns false when nothing is held.
     */
    answer(decision: "allow" | "deny", projects: readonly string[]): boolean {
      const held = open?.held;
      if (!held) return false;
      held.settle(
        decision === "allow"
          ? { kind: "allow", projects }
          : { kind: "deny", end: "denied" },
      );
      return true;
    },

    /** `POST /v1/pair`: answers once the person has, so it can take a while. */
    async handle(
      body: unknown,
      source: string,
      gone: AbortSignal,
    ): Promise<Reply> {
      if (!allowPair(source)) {
        const at = now();
        if (at - lastLimitedAudit > 60_000) {
          lastLimitedAudit = at;
          refuse("rate_limited");
        }
        return fail(429, "rate_limited");
      }
      if (!isPairRequest(body)) {
        refuse("invalid");
        return fail(400, "invalid");
      }
      const request = body;
      const at = now();

      // A retry after a dropped answer gets the same result, not a new device.
      const done = finished;
      if (
        done &&
        done.until > at &&
        done.codeId === request.codeId &&
        done.clientId === request.clientId
      ) {
        const proven = proves(request, done.hash, done.thumbprint);
        if (proven) return ok(done.result);
      }

      const code = open;
      if (!code || code.codeId !== request.codeId || code.expiresAt <= at) {
        refuse("closed", request.codeId);
        return fail(404, "pairing_closed");
      }
      if (code.held) {
        refuse("closed", request.codeId);
        return fail(404, "pairing_closed");
      }
      const bad = (reason: string): Reply => {
        code.bad += 1;
        refuse(reason, code.codeId);
        if (code.bad >= BAD_MAX) close("attempts");
        return fail(401, "pairing_failed");
      };

      if (!sameBytes(hashOf(request.secret), code.hash)) return bad("secret");
      const nonce = fromBase64url(request.nonce);
      const until = nonces.get(request.nonce);
      nonces.delete(request.nonce);
      if (nonce?.length !== 32 || until === undefined || until <= at)
        return bad("nonce");
      const message = pairProofMessage(
        request.secret,
        nonce,
        request.devicePublicKey,
      );
      if (
        !message ||
        !verifyEs256(request.devicePublicKey, message, request.signature)
      )
        return bad("signature");
      const sas = sasOf(request.secret, request.devicePublicKey, code.pin);
      if (!sas) return bad("key");
      // A key already paired takes no new slot: its row is replaced on Allow.
      const thumbprint = thumbprintOf(request.devicePublicKey);
      const room = () => deps.hasRoom() || deps.sameKey(thumbprint) !== null;
      if (!room()) {
        refuse("device_limit", code.codeId);
        return fail(409, "device_limit");
      }

      // From here the code is used, whatever the person answers.
      const name = cleanName(request.deviceName);
      deps.audit({
        kind: "pair_requested",
        detail: JSON.stringify({ codeId: code.codeId }),
      });
      const decision = await new Promise<Decision>((resolve) => {
        const settle = (value: Decision): void => {
          clearTimeout(timer);
          gone.removeEventListener("abort", onAbort);
          resolve(value);
        };
        const onAbort = (): void => settle({ kind: "aborted", end: "aborted" });
        const timer = setTimeout(
          () => settle({ kind: "timeout", end: "timeout" }),
          holdMs,
        );
        timer.unref();
        if (gone.aborted) return settle({ kind: "aborted", end: "aborted" });
        gone.addEventListener("abort", onAbort, { once: true });
        if (code.confirmSas) {
          code.held = {
            deviceName: name,
            sas: showSas(sas),
            expiresAt: now() + holdMs,
            settle,
          };
          deps.changed?.();
        } else {
          code.held = { deviceName: name, sas, expiresAt: 0, settle };
          settle({ kind: "allow", projects: [] });
        }
        deps.audit({
          kind: "pairing_closed",
          detail: JSON.stringify({ codeId: code.codeId, reason: "used" }),
        });
        clearTimeout(code.timer);
      });

      if (decision.kind !== "allow") {
        code.held = null;
        end(code, decision.end);
        deps.audit({
          kind: "pair_denied",
          detail: JSON.stringify({
            codeId: code.codeId,
            reason: decision.kind,
          }),
        });
        return decision.kind === "timeout"
          ? fail(408, "pair_timeout")
          : fail(403, "pair_denied");
      }

      code.held = null;
      end(code, "allowed");
      if (!room()) {
        refuse("device_limit", code.codeId);
        return fail(409, "device_limit");
      }
      const scopes: Scope[] = [...SCOPES];
      // BE-45/D3: the SAS and the Allow above were never skipped; only the
      // row is reused. It keeps its name, and its projects unless this
      // pairing picked some.
      const previous = deps.sameKey(thumbprint);
      const fields = {
        key: request.devicePublicKey,
        scopes,
        projects: decision.projects,
        codeHash: code.hashText,
        ip: source || null,
        now: now(),
      };
      const replaced = previous
        ? deps.repairDevice(previous.id, {
            ...fields,
            id: previous.id,
            name: previous.name,
            projects: decision.projects.length
              ? decision.projects
              : previous.projects,
          })
        : null;
      if (replaced) deps.repaired?.(replaced.id);
      else if (previous && !deps.hasRoom()) {
        // The row went while the request was held: a new one needs a slot.
        refuse("device_limit", code.codeId);
        return fail(409, "device_limit");
      }
      const saved =
        replaced ?? deps.saveDevice({ ...fields, id: deps.newId(), name });
      const result: PairResult = {
        device: viewOf(saved),
        desktop: deps.desktop(),
        capabilities: [...CAPABILITIES],
        serverTime: new Date(now()).toISOString(),
      };
      if (!isPairResult(result)) return fail(500, "unavailable");
      finished = {
        codeId: code.codeId,
        hash: code.hash,
        clientId: request.clientId,
        thumbprint,
        result,
        until: now() + RETRY_MS,
      };
      deps.audit({
        kind: "pair_allowed",
        deviceId: saved.id,
        detail: JSON.stringify({
          codeId: code.codeId,
          auto: !code.confirmSas,
          projects: saved.projects.length,
          replaced: replaced !== null,
        }),
      });
      return ok(result);
    },
  };
}

export type Pairing = ReturnType<typeof createPairing>;
