// BE-19: the conductors of a project that have no conversation yet, as the
// project's Assistant's conversations.list shows them. Pure: main passes the
// project's leads and the conductor ids that already have a conversation.

import { conductorRole, isAssistantLead } from "../../../../shared/assistant";
import type { SessionResults } from "../../../../shared/conductor-sessions";
import type { TeamLead } from "../../../../shared/orchestration";
import type { TerminalAgent } from "../../../../shared/terminal";

type Reachable = SessionResults["conversations.list"]["reachable"][number];

/**
 * One `reachable` entry per lead that is not the Assistant, is not `self` and
 * has no conversation in `opened`. `to` is the conductor's id, which
 * `conversations.message` with `start: true` takes as is.
 *
 * @param agentOf - The CLI the conductor's conversation would run on.
 */
export function unopenedConductors(
  leads: readonly TeamLead[],
  opened: ReadonlySet<string>,
  self: string,
  agentOf: (lead: TeamLead) => TerminalAgent,
): Reachable[] {
  return leads
    .filter(
      (lead) =>
        !isAssistantLead(lead) && lead.id !== self && !opened.has(lead.id),
    )
    .map((lead) => ({
      to: lead.id,
      name: lead.name,
      agent: agentOf(lead),
      busy: false,
      conductor: lead.id,
      role: conductorRole(lead),
      status: "unopened" as const,
    }));
}
