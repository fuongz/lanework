// Run with `bun test ./electron/main/mobile/limits.test.ts` from apps/desktop.
// The gateway's window limiter and seen-set (BE-40), on a fake clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSeenSet, createWindowLimiter } from "./limits";

test("a key gets `max` calls a window, then none until the window ends", () => {
  let at = 0;
  const allow = createWindowLimiter(3, 1_000, () => at);
  assert.deepEqual(
    [1, 2, 3, 4].map(() => allow("a")),
    [true, true, true, false],
  );
  assert.equal(allow("b"), true);
  at = 1_000;
  assert.equal(allow("a"), true);
});

test("an id is new once, and again after its time is up", () => {
  let at = 0;
  const seen = createSeenSet(1_000, 10, () => at);
  assert.equal(seen.add("x"), true);
  assert.equal(seen.add("x"), false);
  at = 1_000;
  assert.equal(seen.add("x"), true);
});

test("a full seen-set drops its oldest id instead of growing", () => {
  const seen = createSeenSet(60_000, 2);
  seen.add("a");
  seen.add("b");
  seen.add("c");
  assert.equal(seen.size(), 2);
});
