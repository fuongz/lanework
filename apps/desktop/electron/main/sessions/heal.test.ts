// Run with `bun test ./electron/main/sessions/heal.test.ts` from apps/desktop.
//
// A finished session whose last background shell ended only in a
// `queue-operation` line: its row must stop counting the task, with no new
// write to the transcript.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openSessionStore } from "../../session-store";
import { healStuckBackground } from "./heal";
import { claudeFolderDir } from "./ingest";

const home = mkdtempSync(join(tmpdir(), "lanework-heal-"));
after(() => rmSync(home, { recursive: true, force: true }));

const folder = "/Users/someone/project";
const id = "00000000-0000-4000-8000-000000000001";
const task = "bn5b68i0e";

test("a stale row whose shell ended in a queue-operation line is healed", async () => {
  const dir = claudeFolderDir(home, folder);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  const line = (value: unknown) => `${JSON.stringify(value)}\n`;
  writeFileSync(
    file,
    [
      line({
        type: "user",
        timestamp: "2026-10-31T10:00:00.000Z",
        cwd: folder,
        message: { role: "user", content: "run it" },
      }),
      line({
        type: "assistant",
        timestamp: "2026-10-31T10:00:01.000Z",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "Bash",
              input: { command: "sleep 999", run_in_background: true },
            },
          ],
        },
      }),
      line({
        type: "user",
        timestamp: "2026-10-31T10:00:02.000Z",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "toolu_1", content: "ok" },
          ],
        },
        toolUseResult: { backgroundTaskId: task },
      }),
      line({
        type: "queue-operation",
        operation: "enqueue",
        timestamp: "2026-10-31T10:05:00.000Z",
        content: `<task-notification><task-id>${task}</task-id><status>killed</status><summary>stopped</summary></task-notification>`,
      }),
      line({ type: "queue-operation", operation: "dequeue" }),
    ].join(""),
  );
  const old = new Date(Date.now() - 60 * 60_000);
  utimesSync(file, old, old);

  const store = openSessionStore({ path: ":memory:" });
  const key = `claude:${id}`;
  store.upsertSession({
    agent: "claude",
    id,
    project: "p",
    folder,
    cliTitle: "run it",
    updatedAt: old.toISOString(),
    working: false,
    background: { running: 1, total: 1 },
    sourcePath: file,
  });
  store.saveIngest(key, {
    size: 1,
    mtime: old.getTime(),
    offset: 1,
    state: null,
  });
  assert.equal(store.getSession(key)?.background.running, 1);

  assert.deepEqual(await healStuckBackground(store), ["p"]);
  assert.equal(store.getSession(key)?.background.running, 0);
  assert.equal(store.stuckBackground(Date.now()).length, 0);
});
