// Run with `bun test ./electron/main/mobile/tickets.test.ts` from apps/desktop.
//
// BE-40: ticket minting and redeeming. The accepted proof is the contracts'
// own vector (`fixtures/auth-v1.json`, from github.com/lanework-dev/contracts
// at commit bc2922d), with the clock set to its `iat`.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  isTicketResult,
  MOBILE_SUBPROTOCOL,
  PROOF_SKEW_SECONDS,
  TICKET_SUBPROTOCOL_PREFIX,
} from "@lanework/contracts";
import type { AuditEntry } from "./audit";
import type { DeviceRecord } from "./devices-store";
import { thumbprintOf } from "./proof";
import { createTickets } from "./tickets";

const vectors = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/auth-v1.json", import.meta.url)),
    "utf8",
  ),
);
const proof = vectors.ticketProof;
const IAT_MS = proof.payload.iat * 1000;

function setup(overrides: Partial<DeviceRecord> = {}) {
  let at = IAT_MS;
  const audit: AuditEntry[] = [];
  const device: DeviceRecord = {
    id: proof.header.kid,
    name: "Test phone",
    key: vectors.devicePublicKey,
    scopes: [],
    projects: [],
    createdAt: 0,
    lastSeenAt: null,
    lastIp: null,
    revokedAt: null,
    sendNeedsApproval: false,
    ...overrides,
  };
  const live = new Map<string, number>();
  const tickets = createTickets({
    now: () => at,
    audit: (entry) => audit.push(entry),
    getDevice: (id) => (id === device.id ? device : null),
    mint: (_id, now) => {
      const ticket = randomBytes(32).toString("base64url");
      live.set(ticket, now + 60_000);
      return { ticket, expiresAt: now + 60_000 };
    },
    burn: (ticket, now) => {
      const until = live.get(ticket);
      live.delete(ticket);
      return until !== undefined && until > now ? device.id : null;
    },
    touch: () => {},
  });
  return { tickets, audit, device, tick: (ms: number) => (at += ms) };
}

const header = (jws: string) => `Lanework-Proof ${jws}`;
const protocols = (ticket: string) =>
  `${MOBILE_SUBPROTOCOL}, ${TICKET_SUBPROTOCOL_PREFIX}${ticket}`;

/** A P-256 key we hold: its public half and a proof signer. */
function ownKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const key = {
    kty: "EC" as const,
    crv: "P-256" as const,
    x: String(jwk.x),
    y: String(jwk.y),
  };
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return {
    key,
    proof(jti: string, iat: number, typ = "lw-ticket+jwt") {
      const head = part({ alg: "ES256", typ, kid: proof.header.kid });
      const body = part({
        htm: "POST",
        htu: "/v1/ticket",
        iat,
        jti,
        did: proof.header.kid,
        jkt: thumbprintOf(key),
      });
      const signature = sign("sha256", Buffer.from(`${head}.${body}`), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url");
      return `${head}.${body}.${signature}`;
    },
  };
}

test("the vector's proof mints a ticket the contracts' checker accepts", () => {
  const { tickets } = setup();
  const reply = tickets.mint(header(proof.compact), "10.0.0.2");
  assert.equal(reply.status, 200);
  assert.ok(isTicketResult(reply.body));
});

test("the same proof, so the same jti, is refused the second time", () => {
  const { tickets, audit } = setup();
  assert.equal(tickets.mint(header(proof.compact), "10.0.0.2").status, 200);
  const again = tickets.mint(header(proof.compact), "10.0.0.2");
  assert.equal(again.status, 401);
  assert.deepEqual(JSON.parse(audit.at(-1)?.detail ?? "{}"), {
    reason: "replay",
  });
});

test("a proof signed by a different key is refused", () => {
  const { tickets, audit } = setup();
  const other = ownKey();
  const reply = tickets.mint(
    header(other.proof("B".repeat(22), proof.payload.iat)),
    "10.0.0.2",
  );
  assert.equal(reply.status, 401);
  assert.deepEqual(JSON.parse(audit.at(-1)?.detail ?? "{}"), {
    reason: "signature",
  });
});

test("a proof with typ JWT, no header or an old iat is refused", () => {
  const { tickets, tick } = setup();
  const mine = ownKey();
  const { tickets: own } = setup({ key: mine.key });
  assert.equal(
    own.mint(
      header(mine.proof("C".repeat(22), proof.payload.iat, "JWT")),
      "10.0.0.2",
    ).status,
    401,
  );
  assert.equal(tickets.mint(undefined, "10.0.0.2").status, 401);
  assert.equal(tickets.mint("Bearer x", "10.0.0.2").status, 401);
  tick((PROOF_SKEW_SECONDS + 1) * 1000);
  assert.equal(tickets.mint(header(proof.compact), "10.0.0.2").status, 401);
});

test("a revoked device cannot mint", () => {
  const { tickets } = setup({ revokedAt: IAT_MS - 1 });
  const reply = tickets.mint(header(proof.compact), "10.0.0.2");
  assert.equal(reply.status, 401);
  assert.deepEqual(reply.body, { error: "revoked" });
});

test("a ticket opens one socket, and the second use is refused", () => {
  const { tickets } = setup();
  const minted = tickets.mint(header(proof.compact), "10.0.0.2");
  const { ticket } = minted.body as { ticket: string };
  assert.deepEqual(tickets.redeem(protocols(ticket), "10.0.0.2"), {
    ok: true,
    deviceId: proof.header.kid,
  });
  assert.deepEqual(tickets.redeem(protocols(ticket), "10.0.0.2"), {
    ok: false,
    status: 401,
  });
});

test("an expired ticket, a missing one and a bad header are 401", () => {
  const { tickets, tick } = setup();
  const { ticket } = tickets.mint(header(proof.compact), "10.0.0.2").body as {
    ticket: string;
  };
  tick(60_001);
  assert.equal(tickets.redeem(protocols(ticket), "10.0.0.2").ok, false);
  assert.equal(tickets.redeem(undefined, "10.0.0.2").ok, false);
  assert.equal(tickets.redeem("lw.v1", "10.0.0.2").ok, false);
});

test("a device revoked after the mint is refused at the upgrade, ticket spent", () => {
  const { tickets, device } = setup();
  const { ticket } = tickets.mint(header(proof.compact), "10.0.0.2").body as {
    ticket: string;
  };
  device.revokedAt = IAT_MS;
  assert.equal(tickets.redeem(protocols(ticket), "10.0.0.2").ok, false);
});

test("a device gets 12 mints a minute, then 429", () => {
  const mine = ownKey();
  const { tickets } = setup({ key: mine.key });
  const statuses: number[] = [];
  for (let i = 0; i < 13; i += 1) {
    const jti = Buffer.alloc(16, i + 1).toString("base64url");
    const jws = mine.proof(jti, proof.payload.iat);
    statuses.push(tickets.mint(header(jws), `10.0.0.${i}`).status);
  }
  assert.deepEqual(statuses, [...Array(12).fill(200), 429]);
});
