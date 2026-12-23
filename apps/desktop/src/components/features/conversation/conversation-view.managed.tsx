import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { ConversationAgent } from "#/../shared/conversation";
import type { TeamLead } from "#/../shared/orchestration";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { modelLabel } from "#/components/shared/agents/facts.utils";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import { ReadOnlyBar } from "#/components/shared/conversation/read-only-bar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";

const NAME =
  "text-foreground min-w-0 truncate font-medium underline-offset-2 hover:underline";

interface NoticeProps {
  agent: ConversationAgent | null;
  /** The model of its newest answer, or null before one. */
  model: string | null;
}

/** Who manages a chat the user only reads, and the model it runs on. */
function NoticeBar({
  agent,
  model,
  children,
}: NoticeProps & { children: ReactNode }) {
  return (
    <ReadOnlyBar
      data-testid="managed-notice"
      end={
        model && (
          <Tooltip>
            <TooltipTrigger
              render={<div />}
              className="text-foreground flex shrink-0 cursor-default items-center gap-1.5"
            >
              {agent && (
                <AgentMark kind={agent} className="size-3.5 shrink-0" />
              )}
              {modelLabel(model)}
            </TooltipTrigger>
            <TooltipContent>Model: {model}</TooltipContent>
          </Tooltip>
        )
      }
    >
      {children}
    </ReadOnlyBar>
  );
}

/**
 * The foot of a session a conductor started and did not let the user work in
 * (`sessions.access`): who manages it, and the way to that conductor, the one
 * to ask.
 *
 * @param conductor The conductor, once the leads are read; null until then,
 *   or when it is gone, and the notice names no one.
 */
export function ManagedNotice({
  slug,
  conductor,
  ...bar
}: NoticeProps & {
  slug: string;
  conductor: Pick<TeamLead, "id" | "name" | "icon"> | null;
}) {
  return (
    <NoticeBar {...bar}>
      {conductor ? (
        <>
          <ConductorMark
            lead={conductor}
            className="size-3.5 shrink-0"
            strokeWidth={1.5}
          />
          <span className="shrink-0">Managed by</span>
          <Tooltip>
            <TooltipTrigger
              render={
                <Link
                  to="/w/$slug/conductors/$lead"
                  params={{ slug, lead: conductor.id }}
                />
              }
              className={NAME}
            >
              {conductor.name}
            </TooltipTrigger>
            <TooltipContent>
              Read-only here. Ask {conductor.name} to steer this session.
            </TooltipContent>
          </Tooltip>
        </>
      ) : (
        "Managed by its conductor"
      )}
    </NoticeBar>
  );
}

/** The foot of an orchestration worker's chat: the way to its lead. */
export function WorkerNotice({
  onOpenLead,
  ...bar
}: NoticeProps & {
  onOpenLead: () => void;
}) {
  return (
    <NoticeBar {...bar}>
      <span className="shrink-0">Managed by</span>
      <Tooltip>
        <TooltipTrigger
          render={<button type="button" onClick={onOpenLead} />}
          className={NAME}
        >
          its lead
        </TooltipTrigger>
        <TooltipContent>
          Read-only here. Its lead answers its questions and reviews its work.
        </TooltipContent>
      </Tooltip>
    </NoticeBar>
  );
}
