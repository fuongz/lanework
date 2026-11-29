import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import {
  CONTROL_TOKEN_LENGTH,
  deriveControlToken,
  newControlSecret,
  parseControlSecret,
} from "./control-token";

// BE-02/D5: a lead's token must be the same after a restart, and differ by
// run and by install.

const secret = Buffer.alloc(32, 7);

test("a run's token is stable, 64 hex characters, and HMAC-SHA256", () => {
  const token = deriveControlToken(secret, "run-1");
  assert.equal(token, deriveControlToken(secret, "run-1"));
  assert.equal(token.length, CONTROL_TOKEN_LENGTH);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(
    token,
    createHmac("sha256", secret).update("run-1").digest("hex"),
  );
});

test("another run or another install's secret gives another token", () => {
  const token = deriveControlToken(secret, "run-1");
  assert.notEqual(token, deriveControlToken(secret, "run-2"));
  assert.notEqual(token, deriveControlToken(Buffer.alloc(32, 8), "run-1"));
});

test("a short secret or an empty run id is refused", () => {
  assert.throws(() => deriveControlToken(Buffer.alloc(16), "run-1"));
  assert.throws(() => deriveControlToken(secret, ""));
});

test("a fresh secret reads back; anything else does not", () => {
  const fresh = newControlSecret();
  const parsed = parseControlSecret(`${fresh}\n`);
  assert.ok(parsed);
  assert.equal(parsed.toString("hex"), fresh);
  assert.equal(parseControlSecret(""), null);
  assert.equal(parseControlSecret("zz".repeat(32)), null);
  assert.equal(parseControlSecret("ab".repeat(16)), null);
  assert.equal(parseControlSecret("ab".repeat(33)), null);
});
