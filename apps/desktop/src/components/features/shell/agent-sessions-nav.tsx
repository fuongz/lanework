import {
  Add01Icon,
  ArrowDown01Icon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { AGENT_LABELS } from "#/../shared/conversation";
import type { HarnessAgent } from "#/../shared/harness";
import type { AgentSession } from "#/../shared/terminal";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { StatusPing } from "#/components/shared/agents/status-ping";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { TERMINAL_KIND_LABELS } from "#/components/shared/terminal/terminal-kind-icon.constants";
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
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useCloseSessionTab } from "#/hooks/use-close-session-tab";
import { useSessionListing } from "#/hooks/use-session-listing";
import { ipcMessage } from "#/lib/ipc-error";
import { readStored, writeStored } from "#/lib/stored";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { useAwaiting } from "#/stores/awaiting";
import { useSessionTabs } from "#/stores/session-tabs";
import { AgentSessionSearch } from "./agent-session-search";
import { AgentSessionsMini } from "./agent-sessions-nav.mini";
import {
  PullMenu,
  PullProblemDialog,
  PullProgress,
  SessionsEmpty,
  useSessionsPull,
} from "./agent-sessions-nav.pull";
import {
  SessionRow,
  type StopConfirm,
  StopItem,
} from "./agent-sessions-nav.row";
import { useAgentRail } from "./agent-sessions-nav.sessions";
import { RenameAgentDialog } from "./rename-agent-dialog";

/** What would have found a deleted conversation again, per CLI. */
const RESUME_COMMAND: Record<HarnessAgent, string> = {
  claude: "claude --resume",
  codex: "codex resume",
  opencode: "opencode --session",
  // Never asked: an Antigravity row offers no Delete (BE-25).
  antigravity: "Antigravity",
};

/**
 * Rows before "Show more"; the rest, up to the listing's 20, after it
 * (FE-23/D4).
 */
const FOLDED = 5;

/**
 * The rail's Sessions group: the Claude, Codex and OpenCode conversations this
 * project's folder has.
 *
 * A row opens its agent full size in the main view: the one already resuming
 * it, or a new one.
 *
 * - The rail is the agents' tab list (FE-26/D1). The row whose agent is on
 *   screen is marked the way an active link is, and a new conversation with
 *   no transcript yet still has a row, so it can be got back to.
 * - One list, in three runs: the pinned ones first, newest pin on top and
 *   marked with a pin; then the ones running (a live pty, the chat's engine,
 *   or a run they lead); then the rest, newest first, past a fold. A row's
 *   dot under its icon says where it stands; Stop is in its context menu.
 * - Hidden when there is nothing here to do: no agent CLI on this machine, or
 *   no folder and no conversation (FE-23/D9). A folder with no conversation
 *   yet keeps the group, for its + (FE-26/D3), and says a Pull would bring
 *   the ones its CLIs already had (FE-112).
 * - Lists Lanework's own record (`lw.db`). Its … menu pulls a CLI's
 *   conversations in; a row's Remove from Lanework takes one out and leaves
 *   the transcript, Delete transcript deletes that too (FE-112).
 */
export function AgentSessionsNav({
  project,
  slug,
  hasFolder,
  row,
  active,
  mini = false,
}: {
  project: string;
  slug: string;
  /**
   * The folded rail's form: one icon per agent (running, then pinned, then
   * the most recent idle ones) and no sub-agents.
   */
  mini?: boolean;
  /** Whether this project has a folder here for a new agent to run in. */
  hasFolder: boolean;
  /** The rail's row classes, so these read as its rows. */
  row: string;
  /** The rail's active-row classes. */
  active: string;
}) {
  // The folded rail has no fold of its own: its icons (pinned, then the
  // most recent) are the listing, so showing it is what wants it read.
  const rail = useAgentRail(project, slug, hasFolder, mini);
  // Its conversations are still being read: the group's shape, so the rail
  // does not jump when they land.
  if (rail.loading && hasFolder && !mini)
    return (
      <nav aria-label="Sessions" className="flex flex-col gap-0.5">
        <div className="flex min-w-0 items-center pt-4 pr-1 pb-1">
          <span className="text-muted-foreground px-2 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tracking-wide uppercase">
            Sessions
          </span>
        </div>
        <ListSkeleton
          label="Reading the conversations"
          rows={4}
          className="px-0 py-0"
        />
      </nav>
    );
  if (!rail.visible) return null;
  if (mini)
    return (
      <AgentSessionsMini
        pending={rail.pending}
        fresh={rail.fresh}
        inRunning={rail.inRunning}
        pinned={rail.pinned}
        recent={rail.rest.slice(0, FOLDED)}
        terminalId={rail.terminalId}
        now={rail.now}
        isWorking={rail.isWorking}
        isRunning={rail.isRunning}
        isCurrent={rail.isCurrent}
        openSession={rail.openSession}
        go={rail.go}
      />
    );
  return (
    <AgentSessionsList
      project={project}
      slug={slug}
      hasFolder={hasFolder}
      row={row}
      active={active}
      rail={rail}
    />
  );
}

/**
 * Where the Sessions group remembers that it is folded: "1" folded, "0"
 * open. Unset, it starts folded; the dot and count on its header say what
 * runs inside.
 */
const COLLAPSED_KEY = "lanework.rail.sessions-collapsed";

/** The full rail's Sessions group, and its dialogs. */
function AgentSessionsList({
  project,
  slug,
  hasFolder,
  row,
  active: activeClass,
  rail,
}: {
  project: string;
  slug: string;
  hasFolder: boolean;
  row: string;
  active: string;
  rail: ReturnType<typeof useAgentRail>;
}) {
  const {
    agents,
    sessions,
    pending,
    fresh,
    inRunning,
    pinned: pinnedIdle,
    rest,
    now,
    terminalId,
    viewing,
    go,
    openSession,
  } = rail;
  const navigate = useNavigate();
  const closeTab = useCloseSessionTab(slug);
  const stop = useAgentTerminals((state) => state.stop);
  const remove = useAgentSessions((state) => state.remove);
  const pull = useSessionsPull(project);
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  /** The whole group folded to its header, remembered across launches. */
  const [collapsed, setCollapsed] = useState(
    () => readStored(COLLAPSED_KEY) !== "0",
  );
  // The listing is read the first time the group is opened or Search is,
  // never just for the folded header: its dot and count come from the live
  // terminals and the starts, which need no listing (`useAgentRail`).
  const [searching, setSearching] = useState(false);
  useSessionListing(project, !collapsed || searching);
  const { listed } = rail;
  const toggleCollapsed = () =>
    setCollapsed((value) => {
      writeStored(COLLAPSED_KEY, value ? "0" : "1");
      return !value;
    });
  // What the folded header still tells: how many run, and whether any waits
  // on the person (FE-97), so folding never hides one.
  const awaitingByKey = useAwaiting((state) => state.byKey);
  /** Conversations whose sub-agents are all shown, past the fold (FE-33/D4). */
  const [allSubagents, setAllSubagents] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [renaming, setRenaming] = useState<AgentSession | null>(null);
  /**
   * Why a row's Archive, Remove from Lanework or Open in terminal was
   * refused: they have no dialog of their own to show it in.
   */
  const [rowError, setRowError] = useState<{
    title: string;
    message: string;
  } | null>(null);
  /** The conversation whose transcript is about to go for good. */
  const [deleting, setDeleting] = useState<{
    session: AgentSession;
    busy: boolean;
    error: string | null;
  } | null>(null);
  /** The working agent whose Stop asked first (FE-26/D5), as the view does. */
  const [confirming, setConfirming] = useState<StopConfirm | null>(null);

  const shown = expanded ? rest : rest.slice(0, FOLDED);
  // Pinned lead the list whether or not they run, newest pin on top.
  const pinned = [
    ...inRunning.filter((session) => session.pinnedAt !== null),
    ...pinnedIdle,
  ].sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  const runningUnpinned = inRunning.filter(
    (session) => session.pinnedAt === null,
  );
  const waiting = sessions.filter((session) =>
    Object.values(awaitingByKey).some(
      (entry) => entry.conversation === session.id,
    ),
  ).length;
  const live = inRunning.length + fresh.length + pending.length;
  const busy =
    inRunning.some((session) => rail.isWorking(session)) ||
    pending.some((entry) => entry.working);
  const liveTone = waiting > 0 ? "awaiting" : busy ? "working" : "running";
  const liveText = [
    live > 0 && `${live} running`,
    waiting > 0 && `${waiting} waiting for you`,
  ]
    .filter(Boolean)
    .join(", ");
  // A folder with nothing in Lanework yet: what a Pull would bring (FE-112).
  // Only once listed: unread is not empty, and "No sessions yet" would lie.
  const empty =
    listed &&
    hasFolder &&
    sessions.length === 0 &&
    pending.length === 0 &&
    fresh.length === 0;
  // With nothing to list, the group stays open: its empty state is how a
  // first Pull is found.
  const folded = collapsed && !empty;

  const sessionRow = (session: AgentSession) => {
    const key = agentKey(session);
    const all = allSubagents.has(key);
    return (
      <SessionRow
        key={key}
        project={project}
        slug={slug}
        session={session}
        running={rail.isRunning(session)}
        row={row}
        active={activeClass}
        now={now}
        working={rail.isWorking(session)}
        current={rail.isCurrent(session)}
        tab={rail.runningFor(session)}
        chat={rail.chatFor(session)}
        workers={rail.runFor(session)?.tasks}
        run={rail.runFor(session)}
        allShown={all}
        onToggleAll={() =>
          setAllSubagents((keys) => {
            const next = new Set(keys);
            if (all) next.delete(key);
            else next.add(key);
            return next;
          })
        }
        onResume={() => openSession(session)}
        onRename={() => setRenaming(session)}
        onError={(title, message) => setRowError({ title, message })}
        onDelete={() => setDeleting({ session, busy: false, error: null })}
        onConfirmStop={setConfirming}
      />
    );
  };

  return (
    // One provider for the rail's quick actions. Base UI's own 600ms is longer
    // than a pointer rests on a 20px icon, so the tip would never show; and
    // once one is open, the next row's Pin opens without waiting.
    <TooltipProvider delay={50}>
      {(sessions.length > 0 ||
        pending.length > 0 ||
        fresh.length > 0 ||
        hasFolder) && (
        <nav aria-label="Sessions" className="flex flex-col gap-0.5">
          <div className="group/header flex min-w-0 items-center justify-between gap-2 pt-4 pb-1 pr-1">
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
                        ? `Show sessions, ${liveText}`
                        : folded
                          ? "Show sessions"
                          : "Hide sessions"
                    }
                    disabled={empty}
                    onClick={toggleCollapsed}
                    className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1 rounded-md px-2 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tracking-wide uppercase transition-colors"
                  />
                }
              >
                Sessions
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  aria-hidden
                  className={`size-3 transition-[opacity,rotate] duration-150 ease-out motion-reduce:transition-none ${folded ? "-rotate-90 opacity-100" : "opacity-0 group-hover/header:opacity-100 group-focus-within/header:opacity-100"}`}
                  strokeWidth={2}
                />
                {folded && liveText && (
                  <span
                    aria-hidden="true"
                    className="flex items-center gap-1 tabular-nums normal-case tracking-normal"
                  >
                    <StatusPing tone={liveTone} inline />
                    {live || waiting}
                  </span>
                )}
              </TooltipTrigger>
              <TooltipContent>
                {folded
                  ? liveText
                    ? `Show sessions (${liveText})`
                    : "Show sessions"
                  : "Hide sessions"}
              </TooltipContent>
            </Tooltip>
            <span className="flex min-w-0 items-center gap-0.5">
              {/* A Pull reading this project takes Search's and the menu's
                place: how far it has got, and Cancel (FE-112). */}
              {pull.here ? (
                <PullProgress pull={pull} />
              ) : (
                // Every conversation by title, past the fold: Claude Code's
                // and Codex's in one list.
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Search conversations"
                        disabled={listed && sessions.length === 0}
                        onClick={() => setSearching(true)}
                        className="hover:bg-rail-hover text-muted-foreground hover:text-foreground flex size-5 items-center justify-center rounded-md transition-colors disabled:opacity-50"
                      />
                    }
                  >
                    <HugeiconsIcon
                      icon={Search01Icon}
                      className="size-3.5"
                      strokeWidth={2}
                    />
                  </TooltipTrigger>
                  <TooltipContent>Search conversations</TooltipContent>
                </Tooltip>
              )}
              {/* A new conversation opens as a chat: its model picks the CLI,
                Claude Code or Codex, and its composer starts it. */}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label="New conversation"
                      disabled={!hasFolder}
                      onClick={() =>
                        void navigate({
                          to: "/w/$slug/agents/chat/new",
                          params: { slug },
                        })
                      }
                      className="hover:bg-rail-hover text-muted-foreground hover:text-foreground flex size-5 items-center justify-center rounded-md transition-colors disabled:opacity-50"
                    />
                  }
                >
                  <HugeiconsIcon
                    icon={Add01Icon}
                    className="size-3.5"
                    strokeWidth={2}
                  />
                </TooltipTrigger>
                <TooltipContent>New conversation</TooltipContent>
              </Tooltip>
              {!pull.here && (
                <PullMenu pull={pull} agents={agents} hasFolder={hasFolder} />
              )}
            </span>
          </div>
          <div id={listId} hidden={folded} className="flex flex-col gap-0.5">
            {/* Opened before its first read: the rows' shape until they land. */}
            {!listed ? (
              <ListSkeleton
                label="Reading the conversations"
                rows={4}
                className="px-0 py-0"
              />
            ) : (
              <>
                {empty && <SessionsEmpty pull={pull} agents={agents} />}
                {pinned.map((session) => sessionRow(session))}
                {pending.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    aria-current={entry.current ? "page" : undefined}
                    aria-label={`Open “${entry.label}”`}
                    aria-busy={entry.working || undefined}
                    title={`${entry.label}\n${AGENT_LABELS[entry.agent]}, ${entry.working ? "starting" : "new"}`}
                    onClick={entry.open}
                    className={`${row} w-full text-left ${entry.current ? activeClass : ""}`}
                  >
                    <span className="relative flex shrink-0">
                      <AgentMark
                        kind={entry.agent}
                        className="size-3 shrink-0"
                      />
                      {entry.working && <StatusPing tone="working" />}
                    </span>
                    <span
                      className={`min-w-0 flex-1 truncate ${entry.working ? "text-breathe" : "text-muted-foreground"}`}
                    >
                      {entry.label}
                    </span>
                  </button>
                ))}
                {fresh.map((entry) => {
                  const agent = TERMINAL_KIND_LABELS[entry.kind];
                  const current = entry.id === terminalId;
                  return (
                    <div key={entry.id} className="group/row relative">
                      <ContextMenu>
                        <ContextMenuTrigger
                          render={
                            <button
                              type="button"
                              aria-current={current ? "page" : undefined}
                              aria-label={`Open new ${agent} session`}
                              onClick={() => go(entry)}
                              className={`${row} w-full text-left ${current ? activeClass : ""}`}
                            />
                          }
                        >
                          <span className="relative flex shrink-0">
                            <AgentMark
                              kind={entry.kind}
                              className="size-3 shrink-0"
                            />
                            <StatusPing tone="running" />
                          </span>
                          <span className="text-muted-foreground min-w-0 flex-1 truncate">
                            New {agent} session
                          </span>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <StopItem
                            onStop={() => void stop(project, entry.id)}
                          />
                        </ContextMenuContent>
                      </ContextMenu>
                    </div>
                  );
                })}
                {runningUnpinned.map((session) => sessionRow(session))}
                {shown.map((session) => sessionRow(session))}
                {rest.length > FOLDED && (
                  <button
                    type="button"
                    onClick={() => setExpanded((value) => !value)}
                    aria-expanded={expanded}
                    className={`${row} text-muted-foreground w-full text-left text-xs`}
                  >
                    {expanded
                      ? "Show less"
                      : `Show ${rest.length - FOLDED} more`}
                  </button>
                )}
              </>
            )}
          </div>
        </nav>
      )}
      <AgentSessionSearch
        open={searching}
        onOpenChange={setSearching}
        sessions={sessions}
        loading={!listed}
        onPick={openSession}
      />
      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirming?.title ??
                `Stop ${confirming?.label} while it is working?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirming?.description ??
                "Whatever it is doing now is interrupted. The conversation is kept and can be resumed from Sessions."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it running</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                confirming?.stop();
                setConfirming(null);
              }}
            >
              {confirming?.action ?? "Stop"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && !deleting?.busy && setDeleting(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete the transcript of “{deleting?.session.title}”?
            </AlertDialogTitle>
            <AlertDialogDescription>
              It is deleted from this machine for good. There is no undo, and{" "}
              {RESUME_COMMAND[deleting?.session.agent ?? "claude"]} will no
              longer find it. To only take it off this list, use Remove from
              Lanework.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleting?.error && (
            <p
              role="alert"
              className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))]"
            >
              {deleting.error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting?.busy}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting?.busy}
              onClick={(event) => {
                // NOTE: Kept open until main answers, so a refusal is shown
                // here, not lost with a dialog that already closed.
                event.preventDefault();
                if (!deleting) return;
                const { session } = deleting;
                setDeleting({ session, busy: true, error: null });
                remove(project, session).then(
                  () => {
                    setDeleting(null);
                    // NOTE: Its tab goes too, as the tab's × would: left
                    // open, it showed "has no transcript". On screen, its
                    // neighbour opens instead.
                    const tabbed = (
                      useSessionTabs.getState().bySlug[slug] ?? []
                    ).includes(session.id);
                    closeTab(session.id);
                    if (!tabbed && viewing === session.id)
                      void navigate({
                        to: "/w/$slug/issues",
                        params: { slug },
                      });
                  },
                  (error: unknown) =>
                    setDeleting({
                      session,
                      busy: false,
                      error: ipcMessage(error, "Could not delete it."),
                    }),
                );
              }}
            >
              {deleting?.busy ? "Deleting…" : "Delete transcript"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={rowError !== null}
        onOpenChange={(open) => !open && setRowError(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{rowError?.title}</AlertDialogTitle>
            <AlertDialogDescription>{rowError?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>OK</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <PullProblemDialog pull={pull} />
      <RenameAgentDialog
        project={project}
        session={renaming}
        onClose={() => setRenaming(null)}
      />
    </TooltipProvider>
  );
}
