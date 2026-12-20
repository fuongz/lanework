import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";

import { userMayActOn } from "#/../shared/terminal";
import type { LaunchedSession } from "#/components/features/conversation/turn-view.launched-session.utils";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { StatusPing } from "#/components/shared/agents/status-ping";
import { useProjectKey } from "#/hooks/use-project-key";
import { cn } from "#/lib/utils";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { awaitingKey, useAwaiting } from "#/stores/awaiting";

/**
 * A session the conductor started, under the commands that started it: its
 * agent, the state the rail would show, its name. A click opens it.
 */
export function LaunchedSessionCard({
  session,
  slug,
}: {
  session: LaunchedSession;
  slug: string;
}) {
  const navigate = useNavigate();
  const project = useProjectKey(slug);
  const listed = useAgentSessions((state) =>
    project
      ? state.byProject[project]?.find(
          (entry) => entry.id === session.sessionId,
        )
      : undefined,
  );
  const agent = listed?.agent ?? session.agent ?? "claude";
  const live = useAgentSessions(
    (state) => state.live[agentKey({ agent, id: session.sessionId })],
  );
  const awaiting = useAwaiting((state) =>
    project
      ? Boolean(state.byKey[awaitingKey(project, session.sessionId)])
      : false,
  );
  const working = !awaiting && (live ?? listed?.working ?? false);
  // Only the conductor's say lets the user answer it; one not listed yet
  // was just started, without access unless told otherwise.
  const forYou = listed ? userMayActOn(listed) : false;
  const title = listed?.title || session.title;
  return (
    <button
      type="button"
      onClick={() =>
        void navigate({
          to: "/w/$slug/agents/chat/$conversation",
          params: { slug, conversation: session.sessionId },
        })
      }
      title={`Open “${title}”`}
      aria-label={`Open “${title}”${awaiting ? (forYou ? ", waiting for you" : ", waiting") : working ? ", working" : ""}`}
      className="group/launched border-border hover:bg-foreground/[0.03] flex max-w-full min-w-0 items-center gap-2.5 self-start rounded-xl border px-3 py-2 text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors"
    >
      <span className="relative flex shrink-0">
        <AgentMark kind={agent} className="size-3.5" />
        {(awaiting || working) && (
          <StatusPing tone={awaiting ? "awaiting" : "working"} />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 truncate font-medium",
          working && "text-breathe",
        )}
      >
        {title}
      </span>
      {awaiting && (
        <span className="text-destructive shrink-0 text-xs">
          {forYou ? "Waiting for you" : "Waiting"}
        </span>
      )}
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        className="text-muted-foreground group-hover/launched:text-foreground size-3.5 shrink-0 transition-colors"
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </button>
  );
}
