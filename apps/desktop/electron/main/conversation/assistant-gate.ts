// The project Assistant's policy at a permission request (FE-206).
//
// Its process starts with the policy's `ask` and `always_ask` rows as
// permission rules (`assistantAskPlan`), so the CLI asks before them even in
// a permissive mode. When it asks, this decides what the engine does before
// the project's own permission rules (FE-165) may answer:
//
// - `user`: an `always_ask` row: the card goes to the user, no rule answers.
// - `allow`: a `set_status` the `card_done` rule caught that moves to no
//   done lane, in a mode that would not have asked: it goes through.
// - null: the engine's usual path (the project's rules, else the card).
//
// Nothing here imports Electron.

import {
  type AssistantAskPlan,
  isDoneStatus,
  SET_STATUS_TOOL,
} from "../../../shared/assistant";
import type { Permission } from "../../../shared/conversation";
import { bashDenyRule } from "../connectors/flags";

/** The board server's `set_status`, under either of the names it runs as. */
const SET_STATUS_TOOLS = new Set([
  SET_STATUS_TOOL,
  "mcp__lanework_local__set_status",
]);

/** The shell command of a `Bash` call, or null. */
function commandOf(input: unknown): string | null {
  const command = (input as { command?: unknown } | null)?.command;
  return typeof command === "string" ? command : null;
}

/**
 * What the engine does with a request of the Assistant's own process.
 *
 * @param permission The mode its process runs in now.
 */
export function assistantGate(
  plan: AssistantAskPlan | null,
  tool: string,
  input: unknown,
  permission: Permission | null,
): "user" | "allow" | null {
  if (!plan) return null;
  if (SET_STATUS_TOOLS.has(tool)) {
    if (!plan.ask.includes(SET_STATUS_TOOL)) return null;
    const status = (input as { status?: unknown } | null)?.status;
    if (isDoneStatus(status))
      return plan.always.includes(SET_STATUS_TOOL) ? "user" : null;
    // Only the full-access mode would not have asked: elsewhere the move
    // takes the usual path, as any board call does.
    return permission === "bypassPermissions" ? "allow" : null;
  }
  if (tool === "Bash") {
    const command = commandOf(input);
    return command && bashDenyRule(command, plan.always) ? "user" : null;
  }
  return plan.always.includes(tool) ? "user" : null;
}

/** Whether a shell command falls under one of the plan's `always_ask` rules. */
export function assistantCommandAsks(
  plan: AssistantAskPlan | null,
  command: string,
): boolean {
  return Boolean(plan && command && bashDenyRule(command, plan.always));
}
