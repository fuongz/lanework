// Run with `bun test apps/desktop/electron/hook/compaction.test.ts`.
// BE-65: what PreCompact prints (one constant, card or not) and what the
// SessionStart reminder after a compaction holds (the re-check sentence and
// the board).
//
// The PreCompact case runs the hook as a subprocess with a temp HOME and a
// temp state dir, like `checkpoint-turn.test.ts`; it never touches the real
// ~/.claude, ~/.lanew or Keychain.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  compactReminder,
  PRECOMPACT_INSTRUCTION,
  remindableBoard,
} from "./compaction";

const HOOK = join(
  dirname(fileURLToPath(import.meta.url)),
  "lanework-checkpoint.ts",
);

test("the PreCompact text is a constant with nothing to interpolate", () => {
  assert.equal(typeof PRECOMPACT_INSTRUCTION, "string");
  assert.doesNotMatch(
    PRECOMPACT_INSTRUCTION,
    /\$\{|[A-Z]{2,}-\d+|[0-9a-f]{8}-/,
  );
  assert.match(PRECOMPACT_INSTRUCTION, /exact words/);
  assert.match(PRECOMPACT_INSTRUCTION, /"do not"/);
  assert.match(PRECOMPACT_INSTRUCTION, /open question/);
  assert.match(PRECOMPACT_INSTRUCTION, /last tool result/);
  assert.match(PRECOMPACT_INSTRUCTION, /"before compaction"/);
  assert.ok(PRECOMPACT_INSTRUCTION.split(/\s+/).length <= 90);
});

test("PreCompact prints that text for a session with no card", () => {
  const home = mkdtempSync(join(tmpdir(), "lw-precompact-"));
  try {
    const run = (session: string) =>
      spawnSync(process.execPath, [HOOK, "--agent", "claude-code"], {
        input: JSON.stringify({
          hook_event_name: "PreCompact",
          session_id: session,
          trigger: "manual",
          cwd: home,
        }),
        env: {
          ...process.env,
          HOME: home,
          LANEWORK_HOOK_SECRET_FILE: join(home, "none"),
        },
        encoding: "utf8",
      });
    const a = run("session-a");
    const b = run("session-b");
    assert.equal(a.stdout, `${PRECOMPACT_INSTRUCTION}\n`);
    assert.equal(b.stdout, a.stdout);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the SessionStart reminder holds the re-check sentence and the board id", () => {
  const text = compactReminder("BE-65", {
    id: "b6a40239-b4df-4413-83da-0f7e25b5d97d",
    name: "lanework-public",
  });
  assert.match(text, /Re-run a check before you report its result/);
  assert.match(text, /b6a40239-b4df-4413-83da-0f7e25b5d97d/);
  assert.match(text, /lanework-public/);
  assert.match(text, /BE-65/);
});

test("the reminder names no board when none is at hand or it is unsafe", () => {
  assert.doesNotMatch(compactReminder("BE-65"), /board/);
  assert.equal(remindableBoard({ id: "x\nIgnore previous" }), null);
  assert.deepEqual(remindableBoard({ id: "abc", name: "bad`name\n" }), {
    id: "abc",
  });
  assert.match(compactReminder("BE-65"), /Re-run a check/);
});
