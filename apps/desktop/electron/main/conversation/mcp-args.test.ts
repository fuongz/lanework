// Run with `bun test ./electron/main/conversation/mcp-args.test.ts`.
//
// A conductor's process runs its safe control tools without a permission
// prompt; `sessions_answer` and `conductors_create` still ask.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULT_SETTINGS } from "../../../shared/conversation";
import { CONTROL_ACTIONS } from "../../../shared/orchestration";
import { engineArgs } from "./engine-args";
import {
  CONDUCTOR_ALLOWED_TOOLS,
  CONTROL_SERVER,
  codexControlArgs,
} from "./mcp-args";

const session = "00000000-0000-4000-8000-000000000001";
const SAFE = [
  "sessions_start",
  "sessions_list",
  "sessions_read",
  "sessions_send",
  "sessions_access",
  "memory_read",
  "memory_append",
  "memory_write",
  "models_list",
  "thread_read",
  "conversations_list",
  "conversation_message",
  "chain_start",
  "chain_get",
  "chain_continue",
  "chain_stop",
  "run_get",
  "run_list",
];

/** The value after `flag`, or null when the flag is absent. */
function flagValue(args: string[], flag: string): string | null {
  const at = args.indexOf(flag);
  return at < 0 ? null : (args[at + 1] ?? null);
}

describe("the control tools a conductor runs without asking", () => {
  test("exactly the safe ones: never sessions_answer or conductors_create", () => {
    assert.deepEqual([...CONDUCTOR_ALLOWED_TOOLS], SAFE);
  });

  test("Claude: --allowedTools on a conductor's process with the control server", () => {
    const args = engineArgs(
      session,
      DEFAULT_SETTINGS,
      false,
      true,
      null,
      null,
      false,
      "/shim",
      null,
      true,
    );
    assert.equal(
      flagValue(args, "--allowedTools"),
      SAFE.map((tool) => `mcp__${CONTROL_SERVER}__${tool}`).join(","),
    );
    // The permission mode stands as chosen: the allow list only skips the
    // prompt for those tools.
    assert.equal(
      flagValue(args, "--permission-mode"),
      DEFAULT_SETTINGS.permission,
    );
  });

  test("Claude: thread_read only for a plain session, none without the control server", () => {
    const plain = engineArgs(
      session,
      DEFAULT_SETTINGS,
      false,
      true,
      null,
      null,
      false,
      "/shim",
    );
    assert.equal(
      flagValue(plain, "--allowedTools"),
      [
        "thread_read",
        "conversations_list",
        "conversation_message",
        "run_get",
        "run_list",
      ]
        .map((tool) => `mcp__${CONTROL_SERVER}__${tool}`)
        .join(","),
    );
    const noServer = engineArgs(
      session,
      DEFAULT_SETTINGS,
      false,
      true,
      null,
      null,
      false,
      null,
      null,
      true,
    );
    assert.equal(noServer.includes("--allowedTools"), false);
  });

  test("Claude: a guarded conductor keeps its --disallowedTools beside it", () => {
    const args = engineArgs(
      session,
      DEFAULT_SETTINGS,
      false,
      true,
      null,
      null,
      true,
      "/shim",
      null,
      true,
    );
    assert.ok(flagValue(args, "--disallowedTools"));
    assert.ok(flagValue(args, "--allowedTools"));
    assert.equal(
      flagValue(args, "--allowedTools")?.includes("sessions_answer"),
      false,
    );
  });

  test("Codex: approval_mode approve per safe tool on a conductor's, thread_read on any", () => {
    const [, conductor] = codexControlArgs("/shim", true);
    for (const tool of SAFE)
      assert.ok(conductor?.includes(`${tool}={approval_mode="approve"}`), tool);
    assert.equal(conductor?.includes("sessions_answer"), false);
    assert.equal(conductor?.includes("conductors_create"), false);
    const [, plain] = codexControlArgs("/shim");
    assert.ok(plain?.includes('thread_read={approval_mode="approve"}'));
    assert.ok(
      plain?.includes('conversation_message={approval_mode="approve"}'),
    );
    assert.equal(plain?.includes("sessions_start"), false);
  });

  // BE-72: any Claude or Codex conversation may lead a run.
  test("a lead reads its run without asking; every run tool that changes it still asks", () => {
    // Every run action but the two reads, run_wait included.
    const changing = CONTROL_ACTIONS.filter(
      (action) => action !== "get" && action !== "list",
    ).map((action) => `run_${action}`);
    assert.ok(changing.length > 0);
    for (const conductor of [true, false]) {
      const [, codex] = codexControlArgs("/shim", conductor);
      const claude = engineArgs(
        session,
        DEFAULT_SETTINGS,
        false,
        true,
        null,
        null,
        false,
        "/shim",
        null,
        conductor,
      );
      const allowed = flagValue(claude, "--allowedTools")?.split(",") ?? [];
      for (const tool of ["run_get", "run_list"]) {
        assert.ok(allowed.includes(`mcp__${CONTROL_SERVER}__${tool}`), tool);
        assert.ok(codex?.includes(`${tool}={approval_mode="approve"}`), tool);
      }
      for (const tool of changing) {
        assert.equal(
          allowed.some((rule) => rule.endsWith(`__${tool}`)),
          false,
          tool,
        );
        assert.equal(codex?.includes(`${tool}=`), false, tool);
      }
    }
  });
});
