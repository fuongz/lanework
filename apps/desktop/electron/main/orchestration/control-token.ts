// A run's control token, derived (BE-02/D5): HMAC-SHA256 of the run id
// under a per-install secret. The same run always gets the same token, so a
// lead keeps its credential across turns and app restarts until the run
// finishes or is stopped, when the runtime stops honouring it.
//
// Pure: the secret is handed in. Where it is kept, and how it is made on
// first use, is the runtime's (`runtime.ts`).

import { createHmac, randomBytes } from "node:crypto";

/** The secret's size in bytes; it is kept as hex, one line. */
export const CONTROL_SECRET_BYTES = 32;

/** A token's length: SHA-256 as hex, what `runOfToken` checks. */
export const CONTROL_TOKEN_LENGTH = 64;

const SECRET_PATTERN = new RegExp(`^[0-9a-f]{${CONTROL_SECRET_BYTES * 2}}$`);

/** A fresh secret, as the file keeps it: lowercase hex. */
export function newControlSecret(): string {
  return randomBytes(CONTROL_SECRET_BYTES).toString("hex");
}

/**
 * The secret a file holds, or null when it is not one: anything but
 * {@link CONTROL_SECRET_BYTES} bytes of hex, surrounding whitespace aside.
 */
export function parseControlSecret(text: string): Buffer | null {
  const trimmed = text.trim().toLowerCase();
  return SECRET_PATTERN.test(trimmed) ? Buffer.from(trimmed, "hex") : null;
}

/**
 * The control token of run `runId`: 64 lowercase hex characters.
 *
 * @throws When `secret` is shorter than {@link CONTROL_SECRET_BYTES} or
 *   `runId` is empty: a weak key or no run must never yield a token.
 */
export function deriveControlToken(secret: Buffer, runId: string): string {
  if (secret.length < CONTROL_SECRET_BYTES)
    throw new Error("The control secret is too short.");
  if (!runId) throw new Error("A control token needs a run id.");
  return createHmac("sha256", secret).update(runId, "utf8").digest("hex");
}
