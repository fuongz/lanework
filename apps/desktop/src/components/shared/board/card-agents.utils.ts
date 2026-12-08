import { AGENT_LABELS } from "#/../shared/conversation";
import type { BoardPresence } from "#/../shared/projects";
import type { AgentSession } from "#/../shared/terminal";
import { TERMINAL_KIND_LABELS } from "#/components/shared/terminal/terminal-kind-icon.constants";
import { relativeTime } from "#/lib/relative-time";
import { presenceKind } from "#/stores/board-presence";

/**
 * One agent on a card: this machine's, known from its transcript, or one the
 * service saw calling about it from anywhere.
 */
export type CardAgent =
  | { from: "local"; session: AgentSession }
  | { from: "cloud"; row: BoardPresence; name: string };

/** "Claude", or the client's own slug for an agent this app has no mark for. */
export function agentLabel(agent: string): string {
  const kind = presenceKind(agent);
  return kind ? TERMINAL_KIND_LABELS[kind] : agent;
}

/**
 * "Claude working: Fix the login test" for this machine's agent, "Claude on
 * Decio, 2 minutes ago" for one the service saw (BE-16/D6a).
 */
export function describe(agent: CardAgent, now: number): string {
  if (agent.from === "local")
    return `${AGENT_LABELS[agent.session.agent]} working: ${agent.session.title}`;
  return `${agentLabel(agent.row.agent)} on ${agent.name}, ${relativeTime(agent.row.lastSeenAt, now)}`;
}

/** Every agent on the card, one after another, for an `aria-label`. */
export function describeAgents(agents: CardAgent[]): string {
  const now = Date.now();
  return agents.map((agent) => describe(agent, now)).join(", ");
}
