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
import { pairProofMessage, sasOf, thumbprintOf } from "./proof";

const PIN = Buffer.alloc(32, 7).toString("base64url");
const DESKTOP_ID = "A".repeat(22);

function setup(options: { devices?: number; holdMs?: number } = {}) {
  let at = 1_800_000_000_000;
  let counter = 0;
  const saved: NewDevice[] = [];
  const audit: AuditEntry[] = [];
  /** The active rows, as the store keeps them. */
  const rows: DeviceRecord[] = [];
  const repaired: string[] = [];
  const recordOf = (device: NewDevice): DeviceRecord => ({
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
  });
  const pairing = createPairing({
    now: () => at,
    audit: (entry) => audit.push(entry),
    hasRoom: () => (options.devices ?? 0) + rows.length < MOBILE_LIMITS.devices,
    saveDevice: (device) => {
      saved.push(device);
      const record = recordOf(device);
      rows.push(record);
      return record;
    },
    sameKey: (thumbprint) =>
      rows.find((row) => thumbprintOf(row.key) === thumbprint) ?? null,
    repairDevice: (id, device) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) return null;
      const old = rows[index] as DeviceRecord;
      rows[index] = { ...recordOf(device), createdAt: old.createdAt };
      return rows[index] as DeviceRecord;
    },
    repaired: (id) => repaired.push(id),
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
    rows,
    repaired,
    audit,
    open,
    tick: (ms: number) => {
      at += ms;
    },
  };
}

/** A phone with a fresh P-256 key, or the key pair it kept. */
function phone(pair = generateKeyPairSync("ec", { namedCurve: "P-256" })) {
  const { publicKey, privateKey } = pair;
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
    pair,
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

/** A source per pairing: five attempts a minute each (see above). */
let sources = 0;
const source = () => `10.0.1.${++sources}`;

/** Pair `device` through a fresh code, held for the SAS, then Allow. */
async function pairOnce(
  env: ReturnType<typeof setup>,
  device: ReturnType<typeof phone>,
  projects: string[] = [],
  name = "Test phone",
) {
  const { link } = env.open();
  const pending = env.pairing.handle(
    device.request(link.secret, link.codeId, env.pairing.issueNonce(), {
      deviceName: name,
    }),
    source(),
    never,
  );
  // BE-45/D3: the SAS is still shown and the Allow still asked.
  assert.ok(env.pairing.state().request?.sas);
  assert.equal(env.pairing.answer("allow", projects), true);
  return pending;
}

test("BE-45: the same key paired again replaces its row, keeping name and projects", async () => {
  const env = setup();
  const device = phone();
  const first = await pairOnce(env, device, ["project-a"], "iPhone");
  assert.equal(first.status, 200);
  assert.equal(env.rows.length, 1);
  const id = env.rows[0]?.id;

  // Unpaired on the phone while the Mac was away; the same key pairs again.
  const again = phone(device.pair);
  const second = await pairOnce(env, again, [], "iPhone (2)");
  assert.equal(second.status, 200);
  assert.equal(env.rows.length, 1);
  assert.equal(env.rows[0]?.id, id);
  assert.equal(env.rows[0]?.name, "iPhone");
  assert.deepEqual(env.rows[0]?.projects, ["project-a"]);
  assert.deepEqual(env.repaired, [id]);
  assert.equal((second.body as { device?: { id?: string } }).device?.id, id);
  const allowed = env.audit.filter((row) => row.kind === "pair_allowed");
  assert.equal(allowed.length, 2);
  assert.equal(JSON.parse(String(allowed[1]?.detail)).replaced, true);
});

test("BE-45: projects picked on the new pairing replace the old ones", async () => {
  const env = setup();
  const device = phone();
  await pairOnce(env, device, ["project-a"]);
  await pairOnce(env, phone(device.pair), ["project-b"]);
  assert.equal(env.rows.length, 1);
  assert.deepEqual(env.rows[0]?.projects, ["project-b"]);
});

test("BE-45: another key is another device", async () => {
  const env = setup();
  await pairOnce(env, phone());
  await pairOnce(env, phone());
  assert.equal(env.rows.length, 2);
  assert.deepEqual(env.repaired, []);
});

test("BE-45: at the cap, the same key pairs again in its own slot; a new key is refused", async () => {
  const env = setup();
  const device = phone();
  for (let i = 0; i < MOBILE_LIMITS.devices - 1; i++)
    await pairOnce(env, phone());
  await pairOnce(env, device);
  assert.equal(env.rows.length, MOBILE_LIMITS.devices);

  // Opening a code needs room (unchanged): free it the way the Mac would
  // see it, then fill it again before the phone answers.
  const extra = env.rows.pop() as DeviceRecord;
  const { link } = env.open();
  env.rows.push(extra);
  const refused = await env.pairing.handle(
    phone().request(link.secret, link.codeId, env.pairing.issueNonce()),
    source(),
    never,
  );
  assert.equal(refused.status, 409);
  assert.equal(env.rows.length, MOBILE_LIMITS.devices);

  env.rows.pop();
  const opened = env.open();
  env.rows.push(extra);
  const pending = env.pairing.handle(
    phone(device.pair).request(
      opened.link.secret,
      opened.link.codeId,
      env.pairing.issueNonce(),
    ),
    source(),
    never,
  );
  assert.equal(env.pairing.answer("allow", []), true);
  assert.equal((await pending).status, 200);
  assert.equal(env.rows.length, MOBILE_LIMITS.devices);
});
