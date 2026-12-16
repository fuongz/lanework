// Run with `bun test ./electron/main/mobile/expiry.test.ts` from apps/desktop.
// Device idle expiry and the socket clock (BE-43, plan 4.4).
import assert from "node:assert/strict";
import { test } from "node:test";
import { MOBILE_CLOSE_CODES } from "@lanework/contracts";
import type { AuditEntry } from "./audit";
import {
  createSocketClock,
  type ExpiryDeps,
  expireIfIdle,
  IDLE_EXPIRY_MS,
  idleExpired,
  PING_MS,
  SOCKET_LIFE_MS,
  sweepIdle,
} from "./expiry";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 16);

function fakes() {
  const revoked = new Set<string>();
  const calls: string[] = [];
  const audit: AuditEntry[] = [];
  const deps: ExpiryDeps = {
    markRevoked: (id) => {
      if (revoked.has(id)) return false;
      revoked.add(id);
      calls.push(`revoke:${id}`);
      return true;
    },
    clearTickets: (id) => calls.push(`tickets:${id}`),
    closeDevice: (id, code, reason) =>
      calls.push(`close:${id}:${code}:${reason}`),
    audit: (entry) => {
      calls.push(`audit:${entry.kind}`);
      audit.push(entry);
    },
  };
  return { deps, calls, audit, revoked };
}

const device = (
  id: string,
  lastSeenAt: number | null,
  createdAt = NOW - 400 * DAY,
) => ({
  id,
  createdAt,
  lastSeenAt,
  revokedAt: null,
});

test("idle is measured from last seen, else from pairing; 90 days is expired", () => {
  assert.equal(idleExpired(device("a", NOW - 89 * DAY), NOW), false);
  assert.equal(idleExpired(device("a", NOW - IDLE_EXPIRY_MS), NOW), true);
  assert.equal(idleExpired(device("a", null, NOW - 10 * DAY), NOW), false);
  assert.equal(idleExpired(device("a", null, NOW - 91 * DAY), NOW), true);
  assert.equal(
    idleExpired({ ...device("a", null), revokedAt: NOW - DAY }, NOW),
    false,
  );
});

test("an expired device is revoked in the revoke order, with one metadata row", () => {
  const { deps, calls, audit } = fakes();
  assert.equal(expireIfIdle(deps, device("old", NOW - 91 * DAY), NOW), true);
  assert.deepEqual(calls, [
    "revoke:old",
    "tickets:old",
    `close:old:${MOBILE_CLOSE_CODES.revoked}:expired`,
    "audit:device_expired",
  ]);
  assert.deepEqual(audit, [
    { kind: "device_expired", deviceId: "old", detail: '{"idleDays":91}' },
  ]);
});

test("a device seen lately, or already revoked, is left alone", () => {
  const { deps, calls } = fakes();
  assert.equal(expireIfIdle(deps, device("new", NOW - DAY), NOW), false);
  const { deps: again, calls: againCalls, revoked } = fakes();
  revoked.add("gone");
  assert.equal(
    expireIfIdle(again, device("gone", NOW - 200 * DAY), NOW),
    false,
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(againCalls, []);
});

test("the sweep expires only the idle ones and counts them", () => {
  const { deps, audit } = fakes();
  const count = sweepIdle(
    deps,
    [device("a", NOW - 100 * DAY), device("b", NOW - DAY), device("c", null)],
    NOW,
  );
  assert.equal(count, 2);
  assert.deepEqual(
    audit.map((entry) => entry.deviceId),
    ["a", "c"],
  );
});

test("a socket that answers pings stays open", () => {
  const clock = createSocketClock(NOW);
  for (let i = 1; i <= 10; i++) {
    assert.deepEqual(clock.tick(NOW + i * PING_MS), { action: "ping" });
    clock.pong();
  }
});

test("two pings without a pong close it with 1001", () => {
  const clock = createSocketClock(NOW);
  assert.deepEqual(clock.tick(NOW + PING_MS), { action: "ping" });
  assert.deepEqual(clock.tick(NOW + 2 * PING_MS), { action: "ping" });
  assert.deepEqual(clock.tick(NOW + 3 * PING_MS), {
    action: "close",
    code: 1001,
    reason: "no pong",
  });
});

test("one missed pong is forgiven when the next arrives", () => {
  const clock = createSocketClock(NOW);
  clock.tick(NOW + PING_MS);
  clock.tick(NOW + 2 * PING_MS);
  clock.pong();
  assert.deepEqual(clock.tick(NOW + 3 * PING_MS), { action: "ping" });
});

test("at 12 h the socket closes with 4401, pongs or not", () => {
  const clock = createSocketClock(NOW);
  clock.pong();
  assert.deepEqual(clock.tick(NOW + SOCKET_LIFE_MS - 1), { action: "ping" });
  clock.pong();
  assert.deepEqual(clock.tick(NOW + SOCKET_LIFE_MS), {
    action: "close",
    code: MOBILE_CLOSE_CODES.reauth,
    reason: "reauth",
  });
});
