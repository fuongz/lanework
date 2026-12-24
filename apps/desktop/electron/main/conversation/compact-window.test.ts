// Run with `bun test ./electron/main/conversation/compact-window.test.ts`.
//
// FE-258: where a conductor's process compacts. The environment's variable
// wins (even empty), then the conductor's own limit, then the app's, then
// 200k; the CLI's own limit sets no variable; a session, worker or routine
// gets neither variable; a saved conductor without the field, or with a
// value this build does not know, still loads.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  COMPACT_ENV,
  checkPowerSettings,
  compactEnvValue,
  compactTokensOf,
  resolveCompactWindow,
} from "../../../shared/conversation";
import { parseTeamLead } from "../../../shared/orchestration";
import { applyCompactWindow, compactEnv } from "./compact-window";

const target = {
  project: "p",
  conversation: "00000000-0000-4000-8000-000000000001",
  folder: "/tmp/x",
};

describe("resolveCompactWindow", () => {
  test("defaults to 200k", () => {
    assert.deepEqual(
      resolveCompactWindow("claude", undefined, undefined, undefined),
      { env: false, value: "200k", tokens: 200_000 },
    );
  });

  test("the conductor's limit wins over the app's", () => {
    assert.deepEqual(
      resolveCompactWindow("claude", undefined, "200k", "400k"),
      {
        env: false,
        value: "200k",
        tokens: 200_000,
      },
    );
    assert.deepEqual(
      resolveCompactWindow("claude", undefined, undefined, "400k"),
      { env: false, value: "400k", tokens: 400_000 },
    );
  });

  test("the environment wins over both, even empty", () => {
    assert.deepEqual(resolveCompactWindow("claude", "300k", "200k", "400k"), {
      env: true,
      value: null,
      tokens: 300_000,
    });
    assert.deepEqual(resolveCompactWindow("claude", "", "200k", "400k"), {
      env: true,
      value: null,
      tokens: null,
    });
  });

  test("the CLI's own limit sets nothing", () => {
    assert.deepEqual(resolveCompactWindow("claude", undefined, "cli", "400k"), {
      env: false,
      value: null,
      tokens: null,
    });
    assert.deepEqual(
      resolveCompactWindow("antigravity", undefined, undefined, "cli"),
      { env: false, value: null, tokens: null },
    );
  });

  test("agy gets its own upper-case sizes", () => {
    assert.equal(compactEnvValue("antigravity", "200k"), "200K");
    assert.equal(compactEnvValue("antigravity", "400k"), "400K");
    assert.equal(compactEnvValue("claude", "400k"), "400k");
  });

  test("reads a variable's tokens", () => {
    assert.equal(compactTokensOf("200k"), 200_000);
    assert.equal(compactTokensOf("400K"), 400_000);
    assert.equal(compactTokensOf("1.5m"), 1_500_000);
    assert.equal(compactTokensOf("250000"), 250_000);
    assert.equal(compactTokensOf(""), null);
    assert.equal(compactTokensOf("lots"), null);
  });
});

describe("applyCompactWindow", () => {
  test("a conductor's Claude process gets 200k by default", async () => {
    const env: Record<string, string> = {};
    assert.equal(
      await applyCompactWindow(env, "claude", true, target),
      167_000,
    );
    assert.equal(env[COMPACT_ENV.claude], "200k");
  });

  test("a conductor's agy process gets 200K by default", async () => {
    const env: Record<string, string> = {};
    assert.equal(
      await applyCompactWindow(env, "antigravity", true, target),
      200_000,
    );
    assert.equal(env[COMPACT_ENV.antigravity], "200K");
  });

  test("takes main's lookup (conductor, else app)", async () => {
    const env: Record<string, string> = {};
    const at = await applyCompactWindow(
      env,
      "claude",
      true,
      target,
      async () => "400k",
    );
    assert.equal(at, 367_000);
    assert.equal(env[COMPACT_ENV.claude], "400k");
  });

  test("the CLI's own limit sets no variable", async () => {
    const env: Record<string, string> = {};
    const at = await applyCompactWindow(
      env,
      "antigravity",
      true,
      target,
      async () => "cli",
    );
    assert.equal(at, undefined);
    assert.equal(Object.hasOwn(env, COMPACT_ENV.antigravity), false);
  });

  test("the environment's value is kept and never looked past", async () => {
    const env: Record<string, string> = { [COMPACT_ENV.claude]: "300k" };
    let asked = false;
    const at = await applyCompactWindow(
      env,
      "claude",
      true,
      target,
      async () => {
        asked = true;
        return "400k";
      },
    );
    assert.equal(asked, false);
    assert.equal(at, 267_000);
    assert.equal(env[COMPACT_ENV.claude], "300k");
  });

  test("an empty environment value is kept too", async () => {
    const env: Record<string, string> = { [COMPACT_ENV.claude]: "" };
    assert.equal(
      await applyCompactWindow(env, "claude", true, target),
      undefined,
    );
    assert.equal(env[COMPACT_ENV.claude], "");
  });

  test("sessions, workers and routines get neither variable", async () => {
    const env: Record<string, string> = {};
    for (const agent of ["claude", "antigravity"] as const)
      assert.equal(
        await applyCompactWindow(env, agent, false, target, async () => "400k"),
        undefined,
      );
    assert.deepEqual(env, {});
  });

  test("a lookup that fails counts as 200k", async () => {
    const env: Record<string, string> = {};
    const at = await applyCompactWindow(env, "claude", true, target, () =>
      Promise.reject(new Error("no lead")),
    );
    assert.equal(at, 167_000);
    assert.equal(env[COMPACT_ENV.claude], "200k");
  });
});

describe("power settings", () => {
  test("default 200k, and an unknown value reads as it", () => {
    assert.equal(checkPowerSettings(null).compactWindow, "200k");
    assert.equal(
      checkPowerSettings({ compactWindow: "9m" }).compactWindow,
      "200k",
    );
    assert.equal(
      checkPowerSettings({ compactWindow: "cli" }).compactWindow,
      "cli",
    );
  });

  test("the environment's values are never saved", () => {
    const checked = checkPowerSettings({
      compactWindow: "400k",
      compactEnv: { claude: "300k", antigravity: null },
    });
    assert.equal(Object.hasOwn(checked, "compactEnv"), false);
  });

  test("reads which variables the environment sets", () => {
    assert.deepEqual(compactEnv({}), { claude: null, antigravity: null });
    assert.deepEqual(
      compactEnv({
        [COMPACT_ENV.claude]: "",
        [COMPACT_ENV.antigravity]: "300K",
      }),
      { claude: "", antigravity: "300K" },
    );
  });
});

describe("parseTeamLead keeps old conductors", () => {
  const base = {
    id: "backend",
    name: "Backend",
    icon: "Robot02Icon",
    lead: { agent: "claude", model: "claude-sonnet-5-6", effort: null },
    instructions: "",
    contextFiles: [],
    workers: [],
    maxWorkers: 3,
    checks: [],
    jev: null,
    permission: null,
  };

  test("a conductor saved without the field loads, with none", () => {
    const lead = parseTeamLead(base, "personal");
    assert.equal(Object.hasOwn(lead, "compactWindow"), false);
  });

  test("a value it knows is kept", () => {
    const lead = parseTeamLead({ ...base, compactWindow: "400k" }, "personal");
    assert.equal(lead.compactWindow, "400k");
  });

  test("a value it does not know is dropped, never thrown", () => {
    for (const compactWindow of ["9m", 400_000, null, { a: 1 }]) {
      const lead = parseTeamLead({ ...base, compactWindow }, "personal");
      assert.equal(Object.hasOwn(lead, "compactWindow"), false);
    }
  });
});
