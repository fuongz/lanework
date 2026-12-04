import {
  allModels,
  type ConversationAgent,
  OPENCODE_MODEL_ID,
} from "#/../shared/conversation";

/**
 * The CLI the next message hands a thread off to: `model`'s, when that is
 * not `agent`, else null.
 *
 * NOTE: Only a model a list names (or OpenCode's `provider/model` shape)
 * counts. `agentOfModel` falls back to Claude for an id it does not know,
 * and a Codex chat whose model Codex's list has not named yet must not read
 * as a handoff to Claude.
 */
export function handoffAgent(
  model: string | null | undefined,
  agent: ConversationAgent | null,
): ConversationAgent | null {
  if (!model || !agent) return null;
  const of =
    allModels().find((entry) => entry.id === model)?.agent ??
    (OPENCODE_MODEL_ID.test(model) ? "opencode" : null);
  return of && of !== agent ? of : null;
}
