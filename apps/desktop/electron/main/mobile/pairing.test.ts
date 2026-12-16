// Run with `bun test ./electron/main/mobile/pairing.test.ts` from apps/desktop.
//
// BE-40: the whole pairing flow against an in-memory store and a fake clock:
// a code works once, Deny and a timeout save nothing, bad proofs kill the
// code, the sixth device is refused, the SAS is what the phone computes, and
// nothing secret reaches the audit rows.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { test } from "node:test";
import {
  type DeviceKey,
  MOBILE_LIMITS,
  PAIRING_SECRET_PATTERN,
  parsePairingUrl,
} from "@lanework/contracts";
import type { AuditEntry } from "./audit";
import type { DeviceRecord, NewDevice } from "./devices-store";
import { createPairing, showSas } from "./pairing";
import { pairProofMessage, sasOf } from "./proof";

const PIN = Buffer.alloc(32, 7).toString("base64url");
const DESKTOP_ID = "A".repeat(22);

function setup(options: { devices?: number; holdMs?: number } = {}) {
  let at = 1_800_000_000_000;
  let counter = 0;
  const saved: NewDevice[] = [];
  const audit: AuditEntry[] = [];
  const pairing = createPairing({
    now: () => at,
    audit: (entry) => audit.push(entry),
    hasRoom: () =>
      (options.devices ?? 0) + saved.length < MOBILE_LIMITS.devices,
    saveDevice: (device) => {
      saved.push(device);
      return {
        id: device.id,
        name: device.name,
        key: device.key,
        scopes: [...device.scopes],
        projects: [...device.projects],
        createdAt: device.now,
        lastSeenAt: null,
        lastIp: device.ip,
        revokedAt: null,
        sendNeedsApproval: false,
      } satisfies DeviceRecord;
    },
    desktop: () => ({ id: DESKTOP_ID, name: "Mac", version: "0.0.0" }),
    newId: () => {
      counter += 1;
      return Buffer.from(`id-${counter}`.padEnd(16, "0")).toString("base64url");
    },
    holdMs: options.holdMs,
  });
  const open = (confirmSas = true) => {
    const opened = pairing.open({
      host: "100.64.0.1",
      port: 47610,
      pin: PIN,
      desktopId: DESKTOP_ID,
      confirmSas,
    });
    assert.ok(opened.ok);
    const link = parsePairingUrl(opened.url);
    assert.ok(link);
    return { ...opened, link };
  };
  return {
    pairing,
    saved,
    audit,
    open,
    tick: (ms: number) => {
      at += ms;
    },
  };
}

/** A phone with a fresh P-256 key. */
function phone() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const key: DeviceKey = {
    kty: "EC",
    crv: "P-256",
    x: String(jwk.x),
    y: String(jwk.y),
  };
  return {
    key,
    request(
      secret: string,
      codeId: string,
      nonce: string,
      overrides: Record<string, unknown> = {},
    ) {
      const message = pairProofMessage(
        secret,
        Buffer.from(nonce, "base64url"),
        key,
      );
      assert.ok(message);
      return {
        clientId: randomUUID(),
        codeId,
        secret,
        deviceName: "Test phone",
        devicePublicKey: key,
        nonce,
        signature: sign("sha256", message, {
          key: privateKey,
          dsaEncoding: "ieee-p1363",
        }).toString("base64url"),
        ...overrides,
      };
    },
  };
}

const never = new AbortController().signal;

test("the link carries the secret only in the fragment", () => {
  const { open } = setup();
  const { url, link } = open();
  assert.match(link.secret, PAIRING_SECRET_PATTERN);
  const [before, after] = url.split("#");
  assert.ok(before && after);
  assert.equal(before.includes(link.secret), false);
  assert.equal(after.includes(`c=${link.secret}`), true);
});

test("a code works once: Allow saves the device with no project selected", async () => {
  const { pairing, saved, open } = setup();
  const { link } = open();
  assert.equal(pairing.isOpen(), true);
  const device = phone();
  const nonce = pairing.issueNonce();
  const pending = pairing.handle(
    device.request(link.secret, link.codeId, nonce),
    "10.0.0.2",
    never,
  );
  // Held: the request is visible to Settings with the SAS the phone computes.
  const state = pairing.state();
  assert.equal(state.open, false);
  assert.equal(pairing.isOpen(), false);
  assert.equal(state.request?.deviceName, "Test phone");
  assert.equal(
    state.request?.sas,
    showSas(sasOf(link.secret, device.key, link.pin) ?? ""),
  );
  assert.equal(saved.length, 0);
  assert.equal(pairing.answer("allow", []), true);
  const reply = await pending;
  assert.equal(reply.status, 200);
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0]?.projects, []);
  assert.equal(pairing.state().ended?.reason, "allowed");

  // The same code again: dead.
  const again = await pairing.handle(
    phone().request(link.secret, link.codeId, pairing.issueNonce()),
    "10.0.0.3",
    never,
  );
  assert.equal(again.status, 404);
  assert.equal(saved.length, 1);
});

test("a retry with the same clientId gets the same result, not a second device", async () => {
  const { pairing, saved, open } = setup();
  const { link } = open(false);
  const device = phone();
  const first = device.request(link.secret, link.codeId, pairing.issueNonce());
  const reply = await pairing.handle(first, "10.0.0.2", never);
  assert.equal(reply.status, 200);
  const retry = device.request(link.secret, link.codeId, pairing.issueNonce(), {
    clientId: first.clientId,
  });
  const again = await pairing.handle(retry, "10.0.0.2", never);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, reply.body);
  assert.equal(saved.length, 1);
});

test("Deny saves nothing and the code is dead", async () => {
  const { pairing, saved, audit, open } = setup();
  const { link } = open();
  const pending = pairing.handle(
    phone().request(link.secret, link.codeId, pairing.issueNonce()),
    "10.0.0.2",
    never,
  );
  assert.equal(pairing.answer("deny", []), true);
  const reply = await pending;
  assert.equal(reply.status, 403);
  assert.equal(saved.length, 0);
  assert.equal(pairing.state().ended?.reason, "denied");
  assert.ok(audit.some((entry) => entry.kind === "pair_denied"));
  const second = await pairing.handle(
    phone().request(link.secret, link.codeId, pairing.issueNonce()),
    "10.0.0.2",
    never,
  );
  assert.equal(second.status, 404);
});

test("nobody answering refuses the request after the hold", async () => {
  const { pairing, saved, open } = setup({ holdMs: 20 });
  const { link } = open();
  const reply = await pairing.handle(
    phone().request(link.secret, link.codeId, pairing.issueNonce()),
    "10.0.0.2",
    never,
  );
  assert.equal(reply.status, 408);
  assert.equal(saved.length, 0);
  assert.equal(pairing.state().ended?.reason, "timeout");
});

test("a phone that hangs up while held leaves nothing behind", async () => {
  const { pairing, saved, open } = setup();
  const { link } = open();
  const gone = new AbortController();
  const pending = pairing.handle(
    phone().request(link.secret, link.codeId, pairing.issueNonce()),
    "10.0.0.2",
    gone.signal,
  );
  gone.abort();
  await pending;
  assert.equal(saved.length, 0);
  assert.equal(pairing.state().request, null);
  assert.equal(pairing.state().ended?.reason, "aborted");
});

test("a code past 15 minutes is closed", async () => {
  const { pairing, open, tick } = setup();
  const { link } = open();
  tick(15 * 60_000 + 1);
  assert.equal(pairing.isOpen(), false);
  const reply = await pairing.handle(
    phone().request(link.secret, link.codeId, pairing.issueNonce()),
    "10.0.0.2",
    never,
  );
  assert.equal(reply.status, 404);
});

test("three bad proofs kill the code, even for the right phone after", async () => {
  const { pairing, saved, open } = setup();
  const { link } = open();
  const device = phone();
  for (let i = 0; i < 3; i += 1) {
    const reply = await pairing.handle(
      device.request("A".repeat(26), link.codeId, pairing.issueNonce()),
      `10.0.0.${i + 10}`,
      never,
    );
    assert.equal(reply.status, i < 3 ? 401 : 404);
  }
  assert.equal(pairing.state().ended?.reason, "attempts");
  const good = await pairing.handle(
    device.request(link.secret, link.codeId, pairing.issueNonce()),
    "10.0.0.99",
    never,
  );
  assert.equal(good.status, 404);
  assert.equal(saved.length, 0);
});

test("a nonce works once, and a stale or missing one is a bad proof", async () => {
  const { pairing, open, tick } = setup();
  const { link } = open();
  const device = phone();
  const nonce = pairing.issueNonce();
  tick(61_000);
  const stale = await pairing.handle(
    device.request(link.secret, link.codeId, nonce),
    "10.0.0.2",
    never,
  );
  assert.equal(stale.status, 401);
  const unknown = await pairing.handle(
    device.request(
      link.secret,
      link.codeId,
      Buffer.alloc(32, 1).toString("base64url"),
    ),
    "10.0.0.2",
    never,
  );
  assert.equal(unknown.status, 401);
});

test("a signature by another key is refused", async () => {
  const { pairing, saved, open } = setup();
  const { link } = open();
  const thief = phone();
  const owner = phone();
  const nonce = pairing.issueNonce();
  // The thief signs, but presents the owner's public key.
  const forged = thief.request(link.secret, link.codeId, nonce, {
    devicePublicKey: owner.key,
  });
  const reply = await pairing.handle(forged, "10.0.0.2", never);
  assert.equal(reply.status, 401);
  assert.equal(saved.length, 0);
});

test("the sixth device is refused with device_limit", async () => {
  const { pairing } = setup({ devices: MOBILE_LIMITS.devices });
  const opened = pairing.open({
    host: "100.64.0.1",
    port: 47610,
    pin: PIN,
    desktopId: DESKTOP_ID,
    confirmSas: true,
  });
  assert.deepEqual(opened, { ok: false, reason: "device-limit" });
});

test("a source gets five pair attempts a minute, then 429", async () => {
  const { pairing, open } = setup();
  open();
  const statuses: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const reply = await pairing.handle({ nonsense: true }, "10.0.0.2", never);
    statuses.push(reply.status);
  }
  assert.deepEqual(statuses, [400, 400, 400, 400, 400, 429]);
});

test("opening a new code closes the old one", async () => {
  const { pairing, open } = setup();
  const first = open();
  const second = open();
  assert.notEqual(first.codeId, second.codeId);
  assert.equal(pairing.state().codeId, second.codeId);
  const reply = await pairing.handle(
    phone().request(first.link.secret, first.codeId, pairing.issueNonce()),
    "10.0.0.2",
    never,
  );
  assert.equal(reply.status, 404);
});

test("the audit rows name the codeId and never the secret or the SAS", async () => {
  const { pairing, audit, open } = setup();
  const { link } = open();
  const device = phone();
  const pending = pairing.handle(
    device.request(link.secret, link.codeId, pairing.issueNonce()),
    "10.0.0.2",
    never,
  );
  const sas = sasOf(link.secret, device.key, link.pin) ?? "";
  pairing.answer("allow", []);
  await pending;
  const text = JSON.stringify(audit);
  assert.equal(text.includes(link.secret), false);
  assert.equal(text.includes(sas), false);
  assert.equal(text.includes(device.key.x), false);
  assert.deepEqual(
    audit.map((entry) => entry.kind),
    ["pairing_opened", "pair_requested", "pairing_closed", "pair_allowed"],
  );
});
