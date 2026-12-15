import { useEffect } from "react";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useAwaiting } from "#/stores/awaiting";
import { useChatEngines } from "#/stores/chat-engines";

/**
 * Have `project`'s conversations listed once they are needed.
 *
 * Nothing lists a project just for being opened: the rail's Sessions group
 * starts folded, and reading every conversation at startup and on each
 * project switch was work nobody looked at. They are read when `wanted`
 * says a view shows them, or when an agent is at work here: a chat engine
 * running, or one waiting on the person. Those need the listing to be told
 * apart (the user's own, a conductor's, one it started), and their dots and
 * counts would lie without it. Agent terminals alone do not: the rail counts
 * each live one as running whether or not it is listed.
 *
 * Once listed, the rail keeps the listing fresh (`useAgentRail`).
 */
export function useSessionListing(
  project: string | null | undefined,
  wanted = false,
) {
  const ensure = useAgentSessions((state) => state.ensure);
  const chatting = useChatEngines((state) =>
    project ? (state.alive[project]?.length ?? 0) > 0 : false,
  );
  const awaiting = useAwaiting((state) =>
    project
      ? Object.keys(state.byKey).some((key) => key.startsWith(`${project}:`))
      : false,
  );
  const needed = wanted || chatting || awaiting;
  useEffect(() => {
    if (project && needed) ensure(project);
  }, [project, needed, ensure]);
}
