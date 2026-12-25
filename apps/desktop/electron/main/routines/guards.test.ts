// BE-68: the quota pause, the failure count, the skip notice and a one-off
// outside the run window.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  afterRoutineRun,
  pausedForFailures,
  quotaPauseOf,
  quotaPauseText,
  routinePausedReason,
  routineRunAgent,
  tellsSkip,
} from "../../../shared/routines";
import { deferredOnce, keptMove, nextSlot, planSlots } from "./slots";

const NOW = Date.parse("2026-12-24T03:00:00Z");
const LIMIT = 90;
const windows = (fiveHour: number, weekly: number) => [
  { windowMinutes: 300, usedPercent: fiveHour, resetsAt: NOW + 3_600_000 },
  { windowMinutes: 10080, usedPercent: weekly, resetsAt: NOW + 86_400_000 },
];

test("V1: a Codex routine runs while Claude's weekly window is at 95%", () => {
  const quota = [
    quotaPauseOf("claude", windows(10, 95), NOW, LIMIT),
    quotaPauseOf("codex", windows(10, 20), NOW, LIMIT),
  ].filter((pause) => pause !== null);
  assert.equal(routinePausedReason("codex", false, quota), null);
  assert.equal(routinePausedReason("claude", false, quota), "quota_paused");
  assert.equal(routinePausedReason("antigravity", false, quota), null);
});

test("V2: Claude's 5-hour window pauses, and the reason names both", () => {
  const pause = quotaPauseOf("claude", windows(92, 10), NOW, LIMIT);
  assert.ok(pause);
  assert.equal(routinePausedReason("claude", false, [pause]), "quota_paused");
  assert.equal(
    quotaPauseText(pause),
    "Claude's 5-hour window is near its limit",
  );
});

test("V4: three failures in a row pause once; a success resets", () => {
  let routine = { enabled: true, failures: 0 };
  const notices: string[] = [];
  const run = (status: "failed" | "timed_out" | "succeeded") => {
    const after = afterRoutineRun(routine, status);
    routine = {
      enabled: routine.enabled && !after.pause,
      failures: after.failures,
    };
    notices.push(after.notice);
  };
  run("failed");
  run("timed_out");
  run("succeeded");
  assert.equal(routine.failures, 0);
  run("failed");
  run("failed");
  assert.equal(routine.enabled, true);
  run("failed");
  assert.equal(routine.enabled, false);
  run("failed");
  assert.deepEqual(notices.slice(3), ["end", "end", "paused", "none"]);
});

test("a failed Test of a routine the user turned off is not counted", () => {
  const off = { enabled: false, failures: 2 };
  const after = afterRoutineRun(off, "failed");
  assert.equal(after.failures, 2);
  assert.equal(after.pause, false);
  assert.equal(after.notice, "end");
  assert.equal(pausedForFailures({ ...off, failures: after.failures }), false);
});

test("only the first skip outside the window is told", () => {
  assert.equal(tellsSkip({}, "outside_hours"), true);
  assert.equal(tellsSkip({ skipNotified: true }, "outside_hours"), false);
  assert.equal(tellsSkip({}, "missed"), false);
});

test("a one-off on Saturday moves to Monday 08:00 in its zone", () => {
  const routine = {
    schedule: { kind: "once" as const, at: "2026-12-26T10:00:00+07:00" },
    timezone: "Asia/Ho_Chi_Minh",
    graceMinutes: 60,
  };
  const monday = "2026-12-28T01:00:00.000Z";
  assert.equal(nextSlot(routine, new Date(NOW)), monday);
  const plan = planSlots(
    routine,
    new Date(Date.parse(monday) - 1),
    new Date(monday),
  );
  assert.deepEqual(plan.run, { slot: monday, trigger: "schedule" });
});

test("a conductor's routine pauses on the conductor's agent", () => {
  const pause = quotaPauseOf("codex", windows(95, 10), NOW, LIMIT);
  assert.ok(pause);
  const routine = { agent: "claude" as const, conductor: "lead" };
  const chat = [{ conductor: "lead", agent: "codex" as const }];
  const agent = routineRunAgent(routine, chat);
  assert.equal(agent, "codex");
  assert.equal(routinePausedReason(agent, false, [pause]), "quota_paused");
  assert.equal(routineRunAgent(routine, []), null);
  assert.equal(routinePausedReason(null, false, [pause]), null);
});

test("a one-off picked up after the window closed waits for the opening", () => {
  // Thursday 18:30 in Saigon, seen at 19:10, inside its hour of grace.
  const routine = {
    schedule: { kind: "once" as const, at: "2026-12-24T18:30:00+07:00" },
    timezone: "Asia/Ho_Chi_Minh",
    graceMinutes: 60,
  };
  const friday = "2026-12-25T01:00:00.000Z";
  assert.equal(
    deferredOnce(routine, new Date("2026-12-24T19:10:00+07:00")),
    friday,
  );
  const plan = planSlots(
    { ...routine, nextRunAt: friday },
    new Date(Date.parse(friday) - 1),
    new Date(friday),
  );
  assert.deepEqual(plan.run, { slot: friday, trigger: "schedule" });
});

describe("a moved one-off keeps its opening (BE-68/D4)", () => {
  // Thursday 18:30 in Saigon, moved to Friday's opening; it is now 20:00.
  const once = {
    kind: "once" as const,
    at: "2026-12-24T18:30:00+07:00",
  };
  const friday = "2026-12-25T01:00:00.000Z";
  const before = {
    schedule: once,
    timezone: "Asia/Ho_Chi_Minh",
    graceMinutes: 60,
    movedTo: friday,
  };
  const now = new Date("2026-12-24T20:00:00+07:00");

  test("an edit that leaves the time as it was keeps the moved time", () => {
    const movedTo = keptMove(before, { ...once });
    assert.equal(movedTo, friday);
    // The same moment written another way is the same time.
    assert.equal(
      keptMove(before, { kind: "once", at: "2026-12-24T11:30:00.000Z" }),
      friday,
    );
    // So the edit is not refused as "That time has passed".
    assert.equal(nextSlot({ ...before, movedTo }, now), friday);
  });

  test("Off then On keeps the moved time", () => {
    const movedTo = keptMove(before, before.schedule);
    assert.equal(
      nextSlot({ ...before, movedTo, nextRunAt: null }, now),
      friday,
    );
  });

  test("an edit that sets another time drops it: the new time wins", () => {
    const later = { kind: "once" as const, at: "2026-12-26T09:00:00+07:00" };
    assert.equal(keptMove(before, later), null);
    assert.equal(
      nextSlot({ ...before, schedule: later, movedTo: null }, now),
      "2026-12-28T01:00:00.000Z",
    );
  });

  test("once the moved time has passed too, the time has passed", () => {
    assert.equal(nextSlot(before, new Date("2026-12-25T09:00:00+07:00")), null);
  });
});
