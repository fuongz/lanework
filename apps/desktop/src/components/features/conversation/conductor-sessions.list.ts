// The sessions a conductor started (FE-128), where each stands: read by its
// Sessions panel and by the capsules above its chat's prompt.
import { useMemo } from "react";
import type { AgentSession } from "#/../shared/terminal";
import { useSessionListing } from "#/hooks/use-session-listing";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { awaitingKey, useAwaiting } from "#/stores/awaiting";
import type { SessionActivity } from "./conductor-sessions.item";

/** Stable empty list: a selector that allocates one re-renders forever. */
const NONE: AgentSession[] = [];

/**
 * How many background tasks (a shell left running, a Monitor) `session`
 * still has going: its turn can end with them running. Only Claude counts
 * them (FE-42/D1).
 */
export function backgroundRunning(session: AgentSession): number {
  return session.agent === "claude" ? session.background.running : 0;
}

/**
 * `conductor`'s sessions in `project` and where each stands: the active
 * (working, waiting for the user, or with a background task still going)
 * first, then newest first.
 *
 * NOTE: `activity` is the turn's, and Stop acts on it; `background` counts
 * the tasks a finished turn left running, so a session is not "done" while
 * one is.
 */
export function useConductorSessions(
  project: string,
  conductor: string | null,
) {
  const all = useAgentSessions((state) => state.byProject[project] ?? NONE);
  const listing = useAgentSessions(
    (state) => state.byProject[project] === undefined,
  );
  const live = useAgentSessions((state) => state.live);
  // The sessions it started are the listing's.
  useSessionListing(project, true);
  const waiting = useAwaiting((state) => state.byKey);
  const sessions = useMemo(() => {
    const activity = (session: AgentSession): SessionActivity =>
      waiting[awaitingKey(project, session.id)]
        ? "awaiting"
        : (live[agentKey(session)] ?? session.working)
          ? "working"
          : "idle";
    // A chat that is no conductor's (FE-128's panel, opened on any chat)
    // has no sessions of its own.
    if (!conductor) return [];
    return all
      .filter(
        (session) =>
          session.launchedBy?.conductor === conductor && !session.chainStep,
      )
      .map((session) => ({
        session,
        activity: activity(session),
        background: backgroundRunning(session),
      }))
      .sort(
        (a, b) =>
          Number(b.activity !== "idle" || b.background > 0) -
            Number(a.activity !== "idle" || a.background > 0) ||
          b.session.updatedAt.localeCompare(a.session.updatedAt),
      );
  }, [all, conductor, live, waiting, project]);
  return { sessions, listing };
}
