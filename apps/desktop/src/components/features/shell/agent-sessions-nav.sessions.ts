import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";
import type { AgentSession, TerminalSession } from "#/../shared/terminal";
import { partitionProjectSessions } from "#/components/shared/agents/session-nav";
import { useChatAgent } from "#/components/shared/conversation/chat-agent";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import { useAgentsCheck } from "#/hooks/use-agents-check";
import { useOrchestrationRuns } from "#/hooks/use-orchestration-runs";
import { useSessionListing } from "#/hooks/use-session-listing";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { NO_CHATS, useChatEngines } from "#/stores/chat-engines";
import { type NewChat, useNewChats } from "#/stores/new-chats";
import { listableAgents, useTerminal } from "#/stores/terminal";

/** Stable empty lists: a selector that allocates one re-renders forever. */
const NONE: AgentSession[] = [];
const NO_TERMINALS: TerminalSession[] = [];

/**
 * A conversation from the new-conversation page with no listed row yet: the
 * page itself, or one it started whose transcript is not listed.
 */
export interface PendingChat {
  key: string;
  agent: NewChat["agent"];
  label: string;
  working: boolean;
  current: boolean;
  open: () => void;
}

/**
 * What the rail's Agents groups list, and how a row opens: the conversations,
 * the agents running them, and which one is on screen.
 *
 * Owns the reads and their refresh policy. The listing is not read on
 * entering the project: only once `wanted` (the group opened, Search) or an
 * agent at work needs it (`useSessionListing`). From then on it is read again
 * on focus, when its terminals change, as a started conversation's first
 * turn lands, and once a Pull ends (FE-112). Never on a timer, the Changes
 * badge's rule.
 *
 * The listing is Lanework's own (`lw.db`): one started outside Lanework joins
 * only through a Pull.
 *
 * `visible` is false when there is nothing here to do: no agent CLI on this
 * machine, or no folder and no conversation (FE-23/D9). A CLI check that has
 * not finished counts as neither: `unchecked`.
 */
export function useAgentRail(
  project: string,
  slug: string,
  hasFolder: boolean,
  /** Something on screen shows the listing: read it if it is not yet. */
  wanted = false,
) {
  const all = useAgentSessions((state) => state.byProject[project] ?? NONE);
  /** The listing has been read: until then no row can be told apart. */
  const listed = useAgentSessions(
    (state) => state.byProject[project] !== undefined,
  );
  useSessionListing(project, wanted);
  // The CLIs not asked for yet: the rail draws its groups' skeleton, not
  // nothing. An unread listing does not: the folded group needs none.
  const asked = useTerminal((state) => state.agentsAsked);
  const loading = !asked;
  const load = useAgentSessions((state) => state.load);
  const agents = useTerminal((state) => state.agents);
  const answered = useTerminal((state) => state.agentsAnswered);
  // Asked, with no answer yet: nothing is hidden as if no CLI were here.
  const unchecked = asked && !answered;
  const listable = useTerminal(listableAgents);
  const running = useAgentTerminals(
    (state) => state.sessions[project] ?? NO_TERMINALS,
  );
  const refreshRunning = useAgentTerminals((state) => state.refresh);
  // Conversations the chat runs count as Running too, like a live tab.
  const chats = useChatEngines((state) => state.alive[project] ?? NO_CHATS);
  // Orchestration runs (FE-87): a lead's workers nest under its row.
  const runs = useOrchestrationRuns(project);
  const refreshChats = useChatEngines((state) => state.refresh);
  const watchChats = useChatEngines((state) => state.watch);
  const navigate = useNavigate();
  const {
    terminalId,
    conversation: viewing,
    sub: viewingSub,
    task: viewingTask,
  } = useParams({
    strict: false,
  }) as {
    terminalId?: string;
    conversation?: string;
    sub?: string;
    task?: string;
  };
  const onScreen = running.find((entry) => entry.id === terminalId);
  const live = useAgentSessions((state) => state.live);
  const watchActivity = useAgentSessions((state) => state.watchActivity);
  // The new-conversation page, and what it started that is not listed yet.
  const onNewPage = useRouterState({
    select: (state) => state.location.pathname === `/w/${slug}/agents/chat/new`,
  });
  const chatAgent = useChatAgent();
  const starting = useNewChats((state) => state.starting[project]);
  const started = useNewChats((state) => state.started);
  const forgetStarted = useNewChats((state) => state.forget);

  useEffect(() => watchActivity(project), [watchActivity, project]);
  useEffect(() => watchChats(), [watchChats]);
  useEffect(() => {
    void refreshChats(project);
  }, [refreshChats, project]);

  // The live terminals on entering the project and when they change: the
  // folded group counts them, listed or not.
  useEffect(() => {
    void refreshRunning(project);
    return window.desktop?.terminal.onChange((changed) => {
      if (changed !== project && changed !== "*") return;
      void refreshRunning(project);
    });
  }, [refreshRunning, project]);

  // Once listed, re-read on focus and when its terminals change: an agent tab
  // exiting is when a conversation gets its last words and its title. Never
  // on a timer, the Changes badge's rule.
  useEffect(() => {
    if (!listed) return;
    const onFocus = () => void load(project);
    window.addEventListener("focus", onFocus);
    const off = window.desktop?.terminal.onChange((changed) => {
      if (changed !== project && changed !== "*") return;
      void load(project);
    });
    return () => {
      window.removeEventListener("focus", onFocus);
      off?.();
    };
  }, [listed, load, project]);

  // A started conversation stops standing in once the listing has it.
  useEffect(() => {
    const listed = all
      .map((session) => session.id)
      .filter((id) => id in started);
    if (listed.length > 0) forgetStarted(listed);
  }, [all, started, forgetStarted]);

  // And the listing is read again as its first turn lands, not only on focus
  // or a terminal change: that is when its transcript (and title) appears.
  const waiting = Object.values(started).some(
    (chat) => chat.project === project,
  );
  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!waiting || !surface) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = surface.onEvent((event) => {
      if (
        (event.type !== "state" &&
          event.type !== "turn" &&
          event.type !== "moved") ||
        event.project !== project ||
        !(event.conversation in useNewChats.getState().started) ||
        timer
      )
        return;
      timer = setTimeout(() => {
        timer = null;
        void load(project);
      }, 500);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [waiting, load, project]);

  // Asked only once there is something to filter (FE-23/D8): the probe starts
  // the pty host and a shell, which a project with no conversation has no
  // reason to pay for.
  const any = all.length > 0 || hasFolder;
  useAgentsCheck(any);

  // A conductor's own conversation is its row under Conductors, not here
  // (FE-95/D13): Reset brings it back, and so does its conductor going away
  // (deleted, or its repo file removed). Until the list is read it stays out,
  // so it never flashes here first.
  //
  // A session a conductor or the Assistant started (FE-128) is in that
  // conductor's details panel, not here: the rail is the user's own. Once
  // its conductor is gone it comes back, as an orphan does.
  const leads = useTeamLeads(project);
  const {
    sessions,
    inRunning,
    idle,
    pinnedIdle: pinned,
    rest,
    runningFor,
    chatFor,
    runFor,
    isRunning,
  } = useMemo(
    () =>
      partitionProjectSessions({
        all,
        agents: listable,
        running,
        chats,
        leads,
        runs,
      }),
    [all, listable, running, chats, leads, runs],
  );

  /** Thinking or working: a turn open in its transcript. */
  const isWorking = (session: AgentSession) =>
    live[agentKey(session)] ?? session.working;
  const now = Date.now();

  /**
   * Agents running a new conversation, started from +, whose transcript is
   * not listed yet. They need a row too, or leaving one would lose it.
   */
  const fresh = running.filter(
    (entry) =>
      entry.kind !== "shell" &&
      !entry.exit &&
      !all.some(
        (session) =>
          session.id === entry.resume && session.agent === entry.kind,
      ),
  );

  /**
   * Conversations from the new-conversation page with no listed row yet: the
   * page itself while it is open or its first message is starting, then
   * each one started, under its first message, until the listing has it.
   */
  const pending: PendingChat[] = [];
  if (onNewPage || (starting && !starting.conductor))
    pending.push({
      key: "new",
      agent: starting?.agent ?? chatAgent ?? "claude",
      label: starting?.text.trim() || "New session",
      working: Boolean(starting),
      current: onNewPage,
      open: () =>
        void navigate({ to: "/w/$slug/agents/chat/new", params: { slug } }),
    });
  for (const [id, chat] of Object.entries(started)) {
    if (
      chat.project !== project ||
      chat.conductor ||
      all.some((session) => session.id === id)
    )
      continue;
    pending.push({
      key: id,
      agent: chat.agent,
      label: chat.text.trim() || "New session",
      working: true,
      current: viewing === id && !viewingSub && !viewingTask,
      open: () =>
        void navigate({
          to: "/w/$slug/agents/chat/$conversation",
          params: { slug, conversation: id },
        }),
    });
  }

  const hasRunning =
    pending.length > 0 || fresh.length > 0 || inRunning.length > 0;
  const visible =
    (unchecked || agents.length > 0 || sessions.length > 0) &&
    (hasRunning || idle.length > 0 || hasFolder);

  const go = (next: TerminalSession | null) => {
    if (next)
      void navigate({
        to: "/w/$slug/agents/$terminalId",
        params: { slug, terminalId: next.id },
      });
  };

  /**
   * Open a conversation's row as a chat (FE-62/D3), OpenCode's too
   * (FE-104).
   *
   * Unless a tab is running it, where it was last used; then that tab opens.
   */
  const openSession = (session: AgentSession) => {
    const tab = runningFor(session);
    if (tab) go(tab);
    else
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug, conversation: session.id },
      });
  };
  /** On screen: its terminal, or its chat. */
  const isCurrent = (session: AgentSession) =>
    (onScreen?.resume === session.id && onScreen.kind === session.agent) ||
    (viewing === session.id && !viewingSub && !viewingTask);

  return {
    visible,
    loading,
    unchecked,
    listed,
    /** The CLIs on this machine: the ones a Pull can read (FE-112). */
    agents,
    sessions,
    pending,
    fresh,
    inRunning,
    idle,
    pinned,
    rest,
    hasRunning,
    now,
    terminalId,
    viewing,
    isWorking,
    isRunning,
    isCurrent,
    runningFor,
    chatFor,
    runFor,
    openSession,
    go,
  };
}
