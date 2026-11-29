import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChoiceUsage } from "../../../shared/orchestration";
import type { UsageHistory } from "../../../shared/usage-forecast";
import {
  agentUsage,
  isNearLimit,
  type QuotaCandidate,
  quotaLines,
  quotaPick,
  RESUME_MARGIN_MS,
  RESUME_TIMER_MAX_MS,
  resumeDelay,
  resumeDue,
  withQuota,
} from "./quota";

// BE-02/D6: a choice's quota comes from the recorded samples, and a
// standard or heavy task leaves a near-limit agent when another has room.
// D3a: a limited task resumes 30 seconds after its reset, in steps of a day
// at most.

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const history: UsageHistory = {
  "claude:five-hour": [
    { at: NOW - 2 * HOUR, usedPercent: 40, resetsAt: NOW + HOUR },
    { at: NOW - 60_000, usedPercent: 93, resetsAt: NOW + HOUR },
  ],
  "claude:weekly": [
    { at: NOW - HOUR, usedPercent: 41, resetsAt: NOW + 72 * HOUR },
  ],
  // The window reset since this sample: it says nothing now.
  "codex:five-hour": [
    { at: NOW - 6 * HOUR, usedPercent: 99, resetsAt: NOW - HOUR },
  ],
  "codex:weekly": [
    { at: NOW - HOUR, usedPercent: 20, resetsAt: NOW + 24 * HOUR },
  ],
};

test("an agent's usage is the newest live sample of each window", () => {
  assert.deepEqual(agentUsage(history, "claude", NOW), [
    { windowMinutes: 300, usedPercent: 93, resetsAt: NOW + HOUR },
    { windowMinutes: 10080, usedPercent: 41, resetsAt: NOW + 72 * HOUR },
  ]);
  assert.deepEqual(agentUsage(history, "codex", NOW), [
    { windowMinutes: 10080, usedPercent: 20, resetsAt: NOW + 24 * HOUR },
  ]);
});

test("OpenCode, and an agent with no sample, have unknown usage", () => {
  assert.equal(agentUsage(history, "opencode", NOW), null);
  assert.equal(agentUsage({}, "claude", NOW), null);
});

test("near the limit means a window at 90% or more", () => {
  const at = (usedPercent: number): ChoiceUsage[] => [
    { windowMinutes: 300, usedPercent, resetsAt: null },
  ];
  assert.equal(isNearLimit(at(89.9)), false);
  assert.equal(isNearLimit(at(90)), true);
  assert.equal(isNearLimit(null), false);
  assert.equal(isNearLimit([]), false);
});

test("an expired sample never makes a choice near its limit", () => {
  const [codex] = withQuota(
    [{ agent: "codex", model: "gpt-5.5", label: "GPT" }],
    history,
    NOW,
  );
  assert.equal(codex?.nearLimit, false);
});

test("choices carry their agent's quota, one line each", () => {
  const choices = withQuota(
    [
      { agent: "claude", model: "claude-opus-5-5", label: "Opus" },
      { agent: "codex", model: "gpt-5.5", label: "GPT" },
      { agent: "opencode", model: "x/y", label: "Y" },
    ],
    history,
    NOW,
  );
  assert.deepEqual(
    choices.map((choice) => choice.nearLimit),
    [true, false, false],
  );
  assert.equal(choices[2]?.usage, null);
  assert.deepEqual(quotaLines(choices), [
    "claude:claude-opus-5-5 5h 93%, week 41%, near limit",
    "codex:gpt-5.5 week 20%",
    "opencode:x/y usage unknown",
  ]);
});

const usageOf = (agent: string) =>
  agentUsage(history, agent as "claude" | "codex" | "opencode", NOW);
const opus: QuotaCandidate = { agent: "claude", model: "claude-opus-5-5" };
const codex: QuotaCandidate = { agent: "codex", model: "gpt-5.5" };
const opencode: QuotaCandidate = { agent: "opencode", model: "x/y" };

test("a heavy task leaves a near-limit agent for one with room", () => {
  const { pick, reason } = quotaPick("heavy", opus, [codex], usageOf);
  assert.deepEqual(pick, codex);
  assert.match(reason ?? "", /claude is near its usage limit/);
  assert.match(reason ?? "", /codex:gpt-5\.5/);
});

test("a light task ignores quota", () => {
  assert.deepEqual(quotaPick("light", opus, [codex], usageOf), {
    pick: opus,
    reason: null,
  });
});

test("an agent with room keeps its pick, with no reason", () => {
  assert.deepEqual(quotaPick("standard", codex, [opus], usageOf), {
    pick: codex,
    reason: null,
  });
});

test("an agent with unknown usage is never taken as room", () => {
  const { pick, reason } = quotaPick("heavy", opus, [opencode], usageOf);
  assert.deepEqual(pick, opus);
  assert.match(reason ?? "", /no other agent has room/);
});

test("every agent near its limit keeps the pick and says so", () => {
  const full: UsageHistory = {
    ...history,
    "codex:weekly": [{ at: NOW, usedPercent: 95, resetsAt: NOW + HOUR }],
  };
  const { pick, reason } = quotaPick("standard", opus, [codex], (agent) =>
    agentUsage(full, agent, NOW),
  );
  assert.deepEqual(pick, opus);
  assert.match(reason ?? "", /stays on claude:claude-opus-5-5/);
});

test("a resume waits for the reset and its margin, a day at most per timer", () => {
  assert.equal(resumeDelay(null, NOW), null);
  assert.equal(resumeDelay(NOW + HOUR, NOW), HOUR + RESUME_MARGIN_MS);
  assert.equal(resumeDelay(NOW - HOUR, NOW), 0);
  assert.equal(resumeDelay(NOW + 7 * 24 * HOUR, NOW), RESUME_TIMER_MAX_MS);
  assert.equal(resumeDue(NOW, NOW + RESUME_MARGIN_MS - 1), false);
  assert.equal(resumeDue(NOW, NOW + RESUME_MARGIN_MS), true);
});
