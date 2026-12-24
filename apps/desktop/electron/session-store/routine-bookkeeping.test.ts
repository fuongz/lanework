// BE-68: migration 15, the failure count, skip mark and moved time of a
// routine.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Routine } from "../../shared/routines";
import { migrate, openSessionStore, SCHEMA_VERSION } from "./index";

const dir = mkdtempSync(join(tmpdir(), "lanework-routine-bookkeeping-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const routine: Routine = {
  id: "r1",
  project: "proj-a",
  name: "r1",
  prompt: "Do it.",
  agent: "claude",
  settings: {} as Routine["settings"],
  workspace: "current",
  schedule: { kind: "preset", preset: "daily", hour: 9, minute: 0 },
  timezone: "UTC",
  graceMinutes: 60,
  timeoutMinutes: 30,
  enabled: true,
  nextRunAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

test("a routine saved before 15 loads as it was, then keeps all three fields", () => {
  const store = openSessionStore({ path: join(dir, "lw.db") });
  try {
    store.saveRoutine(routine);
    store.db.exec(`
      ALTER TABLE routine DROP COLUMN failures;
      ALTER TABLE routine DROP COLUMN skip_notified;
      ALTER TABLE routine DROP COLUMN moved_to;
      PRAGMA user_version = 14;
    `);
    assert.equal(migrate(store.db), SCHEMA_VERSION);
    assert.deepEqual(store.getRoutine("r1"), routine);
    store.saveRoutine({ ...routine, failures: 2, skipNotified: true });
    assert.equal(store.getRoutine("r1")?.failures, 2);
    assert.equal(store.getRoutine("r1")?.skipNotified, true);
    store.saveRoutine({ ...routine, failures: 0, skipNotified: true });
    assert.equal(store.getRoutine("r1")?.failures, undefined);
    const moved = "2026-12-25T01:00:00.000Z";
    store.saveRoutine({ ...routine, enabled: false, movedTo: moved });
    assert.equal(store.getRoutine("r1")?.movedTo, moved);
    store.saveRoutine({ ...routine, movedTo: null });
    assert.equal(store.getRoutine("r1")?.movedTo, undefined);
  } finally {
    store.close();
  }
});
