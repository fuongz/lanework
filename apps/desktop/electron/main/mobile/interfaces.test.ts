// Run with `bun test ./electron/main/mobile/interfaces.test.ts` from apps/desktop.
// The interface watcher's decision (BE-43): stop when the interface goes,
// move when its address changes, bind again when it comes back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type NetInterfaces, resolveBinding } from "./bind";
import { watchStep } from "./interfaces";

const v4 = (address: string) => ({ address, family: "IPv4", internal: false });
const en0 = { name: "en0", kind: "lan" as const, address: "192.168.1.20" };

test("bound to what the setting resolves to: stay", () => {
  assert.deepEqual(
    watchStep({ name: "en0", host: "192.168.1.20" }, { ok: true, choice: en0 }),
    { kind: "stay" },
  );
});

test("the saved interface vanished while listening: stop and say why", () => {
  const nets: NetInterfaces = { en1: [v4("10.0.0.4")] };
  const binding = resolveBinding("en0", nets, null);
  assert.deepEqual(watchStep({ name: "en0", host: "192.168.1.20" }, binding), {
    kind: "stop",
    reason: "interface-missing",
  });
});

test("still gone on the next look: wait, not stop again", () => {
  assert.deepEqual(
    watchStep(null, { ok: false, reason: "interface-missing" }),
    { kind: "wait", reason: "interface-missing" },
  );
});

test("its address changed: move to the new one", () => {
  const moved = { ...en0, address: "192.168.1.77" };
  assert.deepEqual(
    watchStep(
      { name: "en0", host: "192.168.1.20" },
      { ok: true, choice: moved },
    ),
    { kind: "move", choice: moved },
  );
});

test("automatic mode switched networks: move to the new interface", () => {
  const en1 = { name: "en1", kind: "lan" as const, address: "192.168.1.20" };
  assert.deepEqual(
    watchStep({ name: "en0", host: "192.168.1.20" }, { ok: true, choice: en1 }),
    { kind: "move", choice: en1 },
  );
});

test("it came back: bind again", () => {
  const nets: NetInterfaces = { en0: [v4("192.168.1.20")] };
  const binding = resolveBinding("en0", nets, null);
  assert.deepEqual(watchStep(null, binding), { kind: "bind", choice: en0 });
});
