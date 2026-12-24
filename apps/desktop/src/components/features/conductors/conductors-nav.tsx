import {
  Add01Icon,
  ArrowDown01Icon,
  MoreHorizontalIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMatchRoute, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { isAssistantLead } from "#/../shared/assistant";
import {
  type ConductorStopPreview,
  hasConductorStop,
} from "#/../shared/conductor-sessions";
import type { TeamLead } from "#/../shared/orchestration";
import {
  RailPreviewCard,
  SessionPreviewTrigger,
} from "#/components/shared/agents/session-preview-card";
import { StatusPing } from "#/components/shared/agents/status-ping";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import {
  type ConductorState,
  type ConductorStatus,
  useConductorStatuses,
  useConductorStops,
} from "#/components/shared/conductors/conductor-status";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Badge } from "#/components/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useOpenInTerminal } from "#/hooks/use-open-in-terminal";
import { orderConductors } from "#/lib/conductors";
import { ipcMessage } from "#/lib/ipc-error";
import { readStored, writeStored } from "#/lib/stored";
import { cn } from "#/lib/utils";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { useAttentionCount } from "#/stores/assistant";
import { useChatEngines } from "#/stores/chat-engines";
import { useContextCost } from "#/stores/context-cost";
import { notify } from "#/stores/notify";
import { ConductorDialog, type ConductorDialogMode } from "./conductor-dialog";
import { ConductorProfile } from "./conductor-profile";

/**
 * Where the Conductors group remembers that it is folded: "1" folded, "0"
 * open. Unset, it starts expanded; the dot and count on its header say what
 * runs inside when folded.
 */
const COLLAPSED_KEY = "lanework.rail.conductors-collapsed";

/**
 * What Stop ends, one short line each, for its dialog: its conversations,
 * the sessions it started, the run it leads.
 */
function stopLines(preview: ConductorStopPreview): string[] {
  const lines: string[] = [];
  const { conversations, sessions, run } = preview;
  if (conversations === 1)
    lines.push(
      preview.answering
        ? "Its conversation (answering now)"
        : "Its conversation",
    );
  else if (conversations > 1)
    lines.push(
      `${conversations} of its conversations${preview.answering ? " (one answering now)" : ""}`,
    );
  if (sessions > 0)
    lines.push(
      `${sessions} ${sessions === 1 ? "session" : "sessions"} it started`,
    );
  if (run)
    lines.push(
      run.workers > 0
        ? `Run "${run.title}" and ${run.workers} working ${run.workers === 1 ? "worker" : "workers"}`
        : `Run "${run.title}"`,
    );
  return lines;
}

function ConductorIcon({
  lead,
  state,
  className,
}: {
  lead: TeamLead;
  state: ConductorState;
  className?: string;
}) {
  return (
    <span className={cn("relative flex shrink-0", className)}>
      <ConductorMark lead={lead} className="size-full" strokeWidth={1.5} />
      {/* As a session's: nothing at rest, a dot under the corner else. */}
      {state !== "idle" && (
        <StatusPing
          tone={
            state === "needs-you"
              ? "awaiting"
              : state === "done"
                ? "done"
                : state
          }
        />
      )}
    </span>
  );
}

/**
 * The rail's Conductors (FE-95): every team lead, each with a conversation
 * of its own in this project, as Monocode's Monos have.
 *
 * - A row opens its conductor's conversation, or the composer that starts it.
 * - Its dot says where it stands (`useConductorStatuses`); the tooltip and
 *   the row's label say why.
 * - `+` opens the New conductor dialog; a row's menu (right click, or `⋯`)
 *   edits, copies, makes it the default, or resets its conversation. Reset
 *   only lets the conversation go: it stays, under Agents.
 * - Stop, in the same menu, ends every engine the conductor still runs in
 *   the project, after a dialog that lists them.
 *
 * With `part="assistant"` it draws only the project's Assistant (FE-206):
 * one row above the Project section, with a badge counting what waits on
 * the user. It opens `/w/$slug/assistant`; its menu has no Duplicate and no
 * Delete. The Conductors section lists every other conductor.
 *
 * Draws nothing for a project with no folder here: a conductor's
 * conversation runs in it.
 */
export function ConductorsNav({
  project,
  slug,
  hasFolder,
  row,
  active,
  mini = false,
  part = "conductors",
}: {
  project: string;
  slug: string;
  hasFolder: boolean;
  row: string;
  active: string;
  /** The folded rail: one icon per conductor. */
  mini?: boolean;
  /** The Assistant's own row, or the Conductors section without it. */
  part?: "conductors" | "assistant";
}) {
  const navigate = useNavigate();
  const matchRoute = useMatchRoute();
  const list = useTeamLeads(project, hasFolder);
  const assistantPart = part === "assistant";
  // NOTE: Memoized: the statuses read every conductor's whole transcript
  // whenever this list changes identity, so a fresh array each render
  // re-read them on every render, and each read rendered again.
  const conductors = useMemo(
    () =>
      orderConductors(list).filter(
        (lead) => isAssistantLead(lead) === assistantPart,
      ),
    [list, assistantPart],
  );
  const waiting = useAttentionCount(
    assistantPart && hasFolder ? project : null,
  );
  const onAssistantPage = Boolean(
    matchRoute({ to: "/w/$slug/assistant", params: { slug } }),
  );
  const live = useConductorStatuses(project, conductors);
  const projectSessions = useAgentSessions((state) => state.byProject[project]);
  const unread = useAgentSessions((state) => state.unread);
  const setUnread = useAgentSessions((state) => state.setUnread);
  const releaseConductor = useAgentSessions((state) => state.releaseConductor);
  const openInTerminal = useOpenInTerminal(slug, project);
  const [dialog, setDialog] = useState<{
    key: number;
    mode: ConductorDialogMode;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TeamLead | null>(null);
  const listId = useId();
  /** The Conductors group folded to its header, remembered across launches. */
  const [collapsed, setCollapsed] = useState(
    () => readStored(COLLAPSED_KEY) === "1",
  );
  const toggleCollapsed = () =>
    setCollapsed((value) => {
      writeStored(COLLAPSED_KEY, value ? "0" : "1");
      return !value;
    });
  // Stop always asks first, listing what it ends.
  const [stopping, setStopping] = useState<{
    lead: TeamLead;
    preview: ConductorStopPreview;
  } | null>(null);
  const alive = useChatEngines((state) => state.alive[project]);
  const refreshChats = useChatEngines((state) => state.refresh);
  const loadSessions = useAgentSessions((state) => state.load);
  const { stops, refresh: refreshStops } = useConductorStops(
    project,
    conductors,
  );
  /** Open Stop's dialog, then bring what it lists up to date. */
  const askStop = (lead: TeamLead, preview: ConductorStopPreview) => {
    setStopping({ lead, preview });
    void window.desktop?.conductors
      .stopPreview(project, lead.id)
      .then((fresh) =>
        setStopping((current) =>
          current?.lead.id === lead.id ? { lead, preview: fresh } : current,
        ),
      )
      .catch(() => {});
  };
  /**
   * End every engine a conductor runs here: its conversations, the
   * sessions it started, the run it leads. A turn in progress is cut off;
   * conversations, transcripts and memory are kept, and the next message
   * starts it again. Its row is not under Sessions, so without this a
   * conductor left running could not be stopped from the rail.
   */
  const stopAll = (lead: TeamLead) => {
    const surface = window.desktop?.conductors;
    if (!surface) return;
    void surface
      .stopAll(project, lead.id)
      .then(() => notify("success", `Stopped ${lead.name}`, { inbox: false }))
      .catch((failure: unknown) =>
        notify("error", `Could not stop ${lead.name}`, {
          description: ipcMessage(failure, "Try again in a moment."),
        }),
      )
      .finally(() => {
        // The switcher's marks and this row read these: clear them now,
        // not on the next event.
        void refreshChats(project);
        void loadSessions(project);
        refreshStops();
      });
  };
  const { lead: viewingLead, conversation: viewing } = useParams({
    strict: false,
  }) as { lead?: string; conversation?: string };
  const isCurrent = (lead: TeamLead, status: ConductorStatus) =>
    viewingLead === lead.id ||
    (isAssistantLead(lead) && onAssistantPage) ||
    (status.conversation !== null && viewing === status.conversation);

  // A conductor that stops working while another screen is open keeps a
  // still green dot until it is opened: otherwise the dot just goes out, and
  // work left running in the background is easy to forget.
  const seen = useRef<Record<string, ConductorState>>({});
  const conductorSession = (id: string, status: ConductorStatus) =>
    projectSessions?.find(
      (entry) =>
        (status.conversation !== null && entry.id === status.conversation) ||
        entry.conductor === id,
    );
  useEffect(() => {
    for (const lead of conductors) {
      const status = live[lead.id];
      if (!status) continue;
      const key = `${project}:${lead.id}`;
      const was = seen.current[key];
      seen.current[key] = status.state;
      const session = conductorSession(lead.id, status);
      if (!session) continue;
      const isUnread = Boolean(unread[agentKey(session)]);
      if (isCurrent(lead, status) || status.state !== "idle") {
        if (isUnread) setUnread(session, false, project);
      } else if ((was === "working" || was === "running") && !isUnread) {
        setUnread(session, true, project);
      }
    }
  });
  const statuses: Record<string, ConductorStatus> = {};
  for (const [id, status] of Object.entries(live)) {
    const session = conductorSession(id, status);
    const isUnread = session ? Boolean(unread[agentKey(session)]) : false;
    statuses[id] =
      status.state === "idle" && isUnread
        ? { ...status, state: "done", reason: "Finished, not opened yet" }
        : // Its engine still runs between turns (the row offers Stop): a
          // still green dot, as a session's (StatusPing `running`).
          status.state === "idle" &&
            status.conversation !== null &&
            alive?.includes(status.conversation)
          ? { ...status, state: "running", reason: "Running, between turns" }
          : status;
  }

  if (!hasFolder || (mini && (!list || conductors.length === 0))) return null;
  // The Assistant's row: none until the listing has made it.
  if (assistantPart && list && conductors.length === 0) return null;
  if (assistantPart && !list)
    return (
      <ListSkeleton
        label="Reading the Assistant"
        rows={1}
        className={mini ? "px-0 py-0" : "px-0 pt-3 pb-0"}
      />
    );
  // Still reading them: the section's shape, so the rail does not jump.
  if (!list)
    return (
      <nav aria-label="Conductors" className="flex flex-col gap-0.5">
        <div className="flex min-w-0 items-center pt-4 pr-1 pb-1">
          <span className="text-muted-foreground px-2 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tracking-wide uppercase">
            Conductors
          </span>
        </div>
        <ListSkeleton
          label="Reading the conductors"
          rows={2}
          className="px-0 py-0"
        />
      </nav>
    );

  const open = (lead: TeamLead) =>
    void (isAssistantLead(lead)
      ? navigate({ to: "/w/$slug/assistant", params: { slug } })
      : navigate({
          to: "/w/$slug/conductors/$lead",
          params: { slug, lead: lead.id },
        }));
  const waitingLabel =
    waiting === 1 ? "1 item waits on you" : `${waiting} items wait on you`;
  const openDialog = (mode: ConductorDialogMode) =>
    setDialog({ key: Date.now(), mode });

  const reset = async (lead: TeamLead, status: ConductorStatus) => {
    const session = useAgentSessions
      .getState()
      .byProject[project]?.find((entry) => entry.id === status.conversation);
    if (!session) return;
    try {
      await releaseConductor(project, session);
      setError(null);
      if (viewing === session.id) open(lead);
    } catch (failure) {
      setError(ipcMessage(failure, "Could not reset the conversation."));
    }
  };

  /**
   * Wrap up and start fresh (FE-178): its conversation opens and asks the
   * conductor for a handoff, then offers to start the next one from it.
   */
  const wrapUp = (status: ConductorStatus) => {
    const conversation = status.conversation;
    if (!conversation) return;
    useContextCost.getState().askWrap(conversation);
    void navigate({
      to: "/w/$slug/agents/chat/$conversation",
      params: { slug, conversation },
    });
  };

  const setDefault = async (lead: TeamLead | null) => {
    try {
      await window.desktop?.leads.setDefault(project, lead?.id ?? null);
      setError(null);
    } catch (failure) {
      setError(ipcMessage(failure, "Could not change the default."));
    }
  };

  /**
   * Delete one of the user's own: its conversation goes back to Agents
   * first, so it is never left hidden under a conductor that is gone.
   */
  const remove = async (lead: TeamLead) => {
    const conversation = statuses[lead.id]?.conversation ?? null;
    const session = conversation
      ? useAgentSessions
          .getState()
          .byProject[project]?.find((entry) => entry.id === conversation)
      : undefined;
    try {
      if (session) await releaseConductor(project, session);
      await window.desktop?.leads.removePersonal(project, lead.id);
      setError(null);
      if (viewingLead === lead.id || (conversation && viewing === conversation))
        void navigate({ to: "/w/$slug/issues", params: { slug } });
    } catch (failure) {
      setError(ipcMessage(failure, "Could not delete the conductor."));
    }
  };

  /**
   * The menu's items, for the context menu and the `⋯` dropdown alike: the
   * conductor itself, then its conversation, then Delete apart.
   */
  const items = (
    lead: TeamLead,
    status: ConductorStatus,
    Item: typeof ContextMenuItem | typeof DropdownMenuItem,
    Separator: typeof ContextMenuSeparator | typeof DropdownMenuSeparator,
  ) => (
    <>
      {/* A repo's conductor is its file's: copy it to make it yours. */}
      {lead.source === "personal" && (
        <Item onClick={() => openDialog({ kind: "edit", lead })}>Edit</Item>
      )}
      {lead.source === "repo" && (
        <Item onClick={() => openDialog({ kind: "connectors", lead })}>
          Connectors…
        </Item>
      )}
      {/* FE-206: a project has exactly one Assistant. */}
      {!isAssistantLead(lead) && (
        <Item onClick={() => openDialog({ kind: "duplicate", lead })}>
          Duplicate
        </Item>
      )}
      <Item
        onClick={() =>
          void setDefault(list.defaultId === lead.id ? null : lead)
        }
      >
        {list.defaultId === lead.id ? "Clear default" : "Set as default"}
      </Item>
      <Separator />
      {/* Its conversation in a terminal, not while it answers (D3). */}
      <Item
        disabled={status.conversation === null || status.state === "working"}
        onClick={() => {
          const session = useAgentSessions
            .getState()
            .byProject[project]?.find(
              (entry) => entry.id === status.conversation,
            );
          if (session)
            void openInTerminal(session).then((failure) => setError(failure));
        }}
      >
        Open in terminal
      </Item>
      <Item
        disabled={status.conversation === null || status.state === "working"}
        onClick={() => void reset(lead, status)}
      >
        Reset conversation
      </Item>
      <Item
        disabled={status.conversation === null || status.state === "working"}
        onClick={() => wrapUp(status)}
      >
        Wrap up and start fresh
      </Item>
      {/* Whenever it runs anything here, not only its current conversation. */}
      {stops[lead.id] && hasConductorStop(stops[lead.id]) && (
        <Item onClick={() => askStop(lead, stops[lead.id])}>Stop</Item>
      )}
      {lead.source === "personal" && !isAssistantLead(lead) && (
        <>
          <Separator />
          <Item
            variant="destructive"
            disabled={status.state === "working"}
            onClick={() => setDeleting(lead)}
          >
            Delete…
          </Item>
        </>
      )}
    </>
  );

  const stopDialog = (
    <AlertDialog
      open={stopping !== null}
      onOpenChange={(open) => !open && setStopping(null)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Stop {stopping?.lead.name}?</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <ul className="mb-2 flex list-disc flex-col gap-0.5 ps-4">
              {stopping &&
                stopLines(stopping.preview).map((line) => (
                  <li key={line}>{line}</li>
                ))}
            </ul>
            <p>Conversations are kept; your next message starts it again.</p>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it running</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="border-0"
            onClick={() => {
              const target = stopping;
              setStopping(null);
              if (target) stopAll(target.lead);
            }}
          >
            Stop
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  const dialogNode = dialog && (
    <ConductorDialog
      key={dialog.key}
      mode={dialog.mode}
      project={project}
      slug={slug}
      list={list}
      onClose={() => setDialog(null)}
      onSaved={(input) => {
        setDialog(null);
        if (dialog.mode.kind !== "edit")
          void navigate({
            to: "/w/$slug/conductors/$lead",
            params: { slug, lead: input.id },
          });
      }}
    />
  );

  if (mini)
    return (
      <>
        {conductors.map((lead) => {
          const status = statuses[lead.id] ?? {
            state: "idle",
            reason: "Idle",
            conversation: null,
          };
          return (
            <Tooltip key={lead.id}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => open(lead)}
                    aria-label={`${lead.name}, ${status.reason.toLowerCase()}${assistantPart && waiting > 0 ? `, ${waitingLabel}` : ""}`}
                    aria-current={isCurrent(lead, status) ? "page" : undefined}
                    aria-busy={status.state === "working" || undefined}
                    className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] aria-[current]:bg-foreground/[0.08] aria-[current]:text-foreground relative grid size-9 shrink-0 place-items-center rounded-lg transition-colors duration-150"
                  />
                }
              >
                <ConductorIcon
                  lead={lead}
                  state={status.state}
                  className={assistantPart ? "size-[18px]" : "size-4"}
                />
                {assistantPart && waiting > 0 && (
                  <span
                    aria-hidden="true"
                    className="bg-accent-brand text-accent-brand-foreground absolute top-0.5 right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full px-1 text-[length:calc(9px*var(--lw-font-scale,1))] leading-none font-medium tabular-nums"
                  >
                    {waiting > 9 ? "9+" : waiting}
                  </span>
                )}
              </TooltipTrigger>
              <TooltipContent side="right" className="max-w-56">
                {lead.name}: {status.reason}
                {assistantPart && waiting > 0 && (
                  <span className="opacity-60">{waitingLabel}</span>
                )}
              </TooltipContent>
            </Tooltip>
          );
        })}
        {dialogNode}
        {stopDialog}
      </>
    );

  const Group = assistantPart ? "div" : "nav";
  const empty = conductors.length === 0;
  // With nothing to list, the group stays open so the + New conductor row
  // remains visible.
  const folded = !assistantPart && collapsed && !empty;

  let needsYouCount = 0;
  let workingCount = 0;
  let runningCount = 0;
  let doneCount = 0;
  for (const lead of conductors) {
    const state = statuses[lead.id]?.state ?? "idle";
    if (state === "needs-you") needsYouCount += 1;
    else if (state === "working") workingCount += 1;
    else if (state === "running") runningCount += 1;
    else if (state === "done") doneCount += 1;
  }
  const nonIdleCount = needsYouCount + workingCount + runningCount + doneCount;
  const liveTone =
    needsYouCount > 0
      ? "awaiting"
      : workingCount > 0
        ? "working"
        : runningCount > 0
          ? "running"
          : "done";
  const liveText = [
    workingCount + runningCount > 0 && `${workingCount + runningCount} running`,
    needsYouCount > 0 && `${needsYouCount} waiting for you`,
    doneCount > 0 && `${doneCount} finished`,
  ]
    .filter(Boolean)
    .join(", ");

  const listContent = (
    <>
      {conductors.map((lead) => {
        const status = statuses[lead.id] ?? {
          state: "idle" as const,
          reason: "Idle",
          conversation: null,
        };
        const current = isCurrent(lead, status);
        return (
          <div key={lead.id} className="group/row relative">
            {/* Its conversation's facts on hover, as a session row's; its
                own model until it has one. */}
            <RailPreviewCard
              className="w-72 max-w-[calc(100vw-1rem)] max-h-(--available-height) overflow-y-auto rounded-2xl p-4"
              body={
                <ConductorProfile
                  lead={lead}
                  project={project}
                  conversation={status.conversation}
                  status={status.reason}
                  onProfile={() =>
                    openDialog({
                      kind: lead.source === "personal" ? "edit" : "connectors",
                      lead,
                    })
                  }
                  onChat={() => open(lead)}
                  menu={
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            aria-label={`Actions for ${lead.name}`}
                            className="text-muted-foreground hover:bg-muted grid size-7 place-items-center rounded-md"
                          />
                        }
                      >
                        <HugeiconsIcon
                          icon={MoreHorizontalIcon}
                          className="size-4"
                        />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="w-max min-w-40 whitespace-nowrap"
                      >
                        {items(
                          lead,
                          status,
                          DropdownMenuItem,
                          DropdownMenuSeparator,
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  }
                />
              }
            >
              <ContextMenu>
                <ContextMenuTrigger
                  render={
                    <SessionPreviewTrigger
                      render={
                        <button
                          type="button"
                          onClick={() => open(lead)}
                          aria-current={current ? "page" : undefined}
                          aria-label={`${lead.name}, ${status.reason.toLowerCase()}${assistantPart && waiting > 0 ? `, ${waitingLabel}` : ""}`}
                          aria-busy={status.state === "working" || undefined}
                          className={`${row} w-full text-left group-focus-within/row:pe-7 group-hover/row:pe-7 ${current ? active : ""}`}
                        />
                      }
                    />
                  }
                >
                  <ConductorIcon
                    lead={lead}
                    state={status.state}
                    className={assistantPart ? "size-4" : "size-3.5"}
                  />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      status.state === "working" && "text-breathe",
                    )}
                  >
                    {lead.name}
                  </span>
                  {/* What waits on the user, as Inbox's count of new pull
                      requests. It stays while the row is hovered: the row
                      makes room for the ⋯ after it. */}
                  {assistantPart && waiting > 0 && (
                    <Badge
                      aria-hidden="true"
                      className="h-4 min-w-4 shrink-0 rounded-[4px] bg-accent-brand px-1 text-[length:calc(10px*var(--lw-font-scale,1))] leading-none text-accent-brand-foreground tabular-nums"
                    >
                      {waiting > 99 ? "99+" : waiting}
                    </Badge>
                  )}
                </ContextMenuTrigger>
                <ContextMenuContent className="w-max min-w-40">
                  {items(lead, status, ContextMenuItem, ContextMenuSeparator)}
                </ContextMenuContent>
              </ContextMenu>
            </RailPreviewCard>
            <div className="pointer-events-none absolute inset-y-0 right-1 flex items-center opacity-0 transition-opacity group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`More for ${lead.name}`}
                      title="More"
                      className="hover:bg-foreground/[0.06] text-muted-foreground hover:text-foreground flex size-5 items-center justify-center rounded-md transition-colors"
                    />
                  }
                >
                  <HugeiconsIcon
                    icon={MoreHorizontalIcon}
                    className="size-3.5"
                    strokeWidth={2}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-max min-w-40">
                  {items(lead, status, DropdownMenuItem, DropdownMenuSeparator)}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        );
      })}
      {!assistantPart && conductors.length === 0 && (
        <button
          type="button"
          onClick={() => openDialog({ kind: "new" })}
          className={`${row} text-muted-foreground hover:text-foreground w-full text-left`}
        >
          <HugeiconsIcon
            icon={Add01Icon}
            className="size-3.5 shrink-0"
            strokeWidth={2}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">New conductor</span>
        </button>
      )}
      {error && (
        <p role="alert" className="text-destructive px-2 text-xs">
          {error}
        </p>
      )}
    </>
  );

  return (
    // The Assistant is a row of the rail's Project group (FE-206), not a
    // landmark of its own.
    <TooltipProvider delay={50}>
      <Group
        {...(assistantPart
          ? { className: "contents" }
          : { "aria-label": "Conductors", className: "flex flex-col gap-0.5" })}
      >
        {!assistantPart && (
          <div className="group/header flex min-w-0 items-center justify-between gap-2 pt-4 pr-1 pb-1">
            {/* The caret shows on hover, and stays while folded so the fold
              is never hidden. */}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-expanded={!folded}
                    aria-controls={listId}
                    aria-label={
                      folded && liveText
                        ? `Show conductors, ${liveText}`
                        : folded
                          ? "Show conductors"
                          : "Hide conductors"
                    }
                    disabled={empty}
                    onClick={toggleCollapsed}
                    className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1 rounded-md px-2 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tracking-wide uppercase transition-colors"
                  />
                }
              >
                Conductors
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  aria-hidden
                  className={`size-3 transition-[opacity,rotate] duration-150 ease-out motion-reduce:transition-none ${folded ? "-rotate-90 opacity-100" : "opacity-0 group-hover/header:opacity-100 group-focus-within/header:opacity-100"}`}
                  strokeWidth={2}
                />
                {folded && nonIdleCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="flex items-center gap-1 tabular-nums normal-case tracking-normal"
                  >
                    <StatusPing tone={liveTone} inline />
                    {nonIdleCount}
                  </span>
                )}
              </TooltipTrigger>
              <TooltipContent>
                {folded
                  ? liveText
                    ? `Show conductors (${liveText})`
                    : "Show conductors"
                  : "Hide conductors"}
              </TooltipContent>
            </Tooltip>
            {/* Empty, the row below says it; the + comes with the first one. */}
            {conductors.length > 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label="New conductor"
                      onClick={() => openDialog({ kind: "new" })}
                      className="hover:bg-foreground/[0.06] text-muted-foreground hover:text-foreground flex size-5 items-center justify-center rounded-md transition-colors"
                    />
                  }
                >
                  <HugeiconsIcon
                    icon={Add01Icon}
                    className="size-3.5"
                    strokeWidth={2}
                  />
                </TooltipTrigger>
                <TooltipContent>New conductor</TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
        {assistantPart ? (
          listContent
        ) : (
          <div id={listId} hidden={folded} className="flex flex-col gap-0.5">
            {listContent}
          </div>
        )}
        {dialogNode}
        {stopDialog}
        <AlertDialog
          open={deleting !== null}
          onOpenChange={(open) => !open && setDeleting(null)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                It is removed from this project. Its conversations stay, under
                Agents, and runs already started under it keep going.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                className="border-0"
                onClick={() => {
                  const target = deleting;
                  setDeleting(null);
                  if (target) void remove(target);
                }}
              >
                Delete conductor
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </Group>
    </TooltipProvider>
  );
}
