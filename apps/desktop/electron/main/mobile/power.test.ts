// Run with `bun test ./electron/main/mobile/power.test.ts` from apps/desktop.
// Keep the Mac awake for a phone (BE-43): held only while the switch is on
// and a socket is open, released on the last close, the switch, the kill
// switch and quit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKeepAwake } from "./power";

function setup() {
  const calls: string[] = [];
  let next = 1;
  const awake = createKeepAwake({
    start: () => {
      const id = next++;
      calls.push(`start:${id}`);
      return id;
    },
    stop: (id) => calls.push(`stop:${id}`),
  });
  return { awake, calls };
}

test("held only while the switch is on and a socket is open", () => {
  const { awake, calls } = setup();
  awake.update({ enabled: true, sockets: 0 });
  assert.equal(awake.held, false);
  awake.update({ enabled: false, sockets: 2 });
  assert.equal(awake.held, false);
  awake.update({ enabled: true, sockets: 1 });
  assert.equal(awake.held, true);
  assert.deepEqual(calls, ["start:1"]);
});

test("a second socket takes no second blocker; the last close releases it", () => {
  const { awake, calls } = setup();
  awake.update({ enabled: true, sockets: 1 });
  awake.update({ enabled: true, sockets: 2 });
  awake.update({ enabled: true, sockets: 1 });
  assert.deepEqual(calls, ["start:1"]);
  awake.update({ enabled: true, sockets: 0 });
  assert.equal(awake.held, false);
  assert.deepEqual(calls, ["start:1", "stop:1"]);
});

test("switching it off with a phone connected releases at once", () => {
  const { awake, calls } = setup();
  awake.update({ enabled: true, sockets: 1 });
  awake.update({ enabled: false, sockets: 1 });
  assert.equal(awake.held, false);
  assert.deepEqual(calls, ["start:1", "stop:1"]);
});

test("release (kill switch, quit) lets go once and is idempotent", () => {
  const { awake, calls } = setup();
  awake.update({ enabled: true, sockets: 3 });
  awake.release();
  awake.release();
  awake.update({ enabled: true, sockets: 0 });
  assert.deepEqual(calls, ["start:1", "stop:1"]);
  awake.update({ enabled: true, sockets: 1 });
  assert.deepEqual(calls, ["start:1", "stop:1", "start:2"]);
});

test("a blocker that cannot be taken leaves it not held and does not throw", () => {
  const awake = createKeepAwake({
    start: () => {
      throw new Error("no");
    },
    stop: () => assert.fail("nothing to stop"),
  });
  const error = console.error;
  console.error = () => {};
  try {
    awake.update({ enabled: true, sockets: 1 });
  } finally {
    console.error = error;
  }
  assert.equal(awake.held, false);
  awake.release();
});
