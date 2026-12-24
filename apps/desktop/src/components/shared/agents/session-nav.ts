import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { ASSISTANT_DEFAULT_ID } from "#/../shared/assistant";
import type { HarnessAgent } from "#/../shared/harness";
import type { LeadsList, OrchestrationRun } from "#/../shared/orchestration";
import {
  type AgentSession,
  isTerminalAgent,
  type TerminalSession,
} from "#/../shared/terminal";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import { liveRun, useOrchestrationRuns } from "#/hooks/use-orchestration-runs";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { awaitingKey, useAwaiting } from "#/stores/awaiting";
import { NO_CHATS, useChatEngines } from "#/stores/chat-engines";
import { listableAgents, useTerminal } from "#/stores/terminal";

const NONE: AgentSession[] = [];
const NO_TERMINALS: TerminalSession[] = [];
const NO_RUNS: readonly OrchestrationRun[] = [];

export interface ProjectSessionPartitionInput {
  all: readonly AgentSession[];
  agents: readonly HarnessAgent[];
  running: readonly TerminalSession[];
  chats: readonly string[];
  leads: LeadsList | null;
  runs: readonly OrchestrationRun[];
}

/**
 * Shared rail filtering and ordering used by both the Sessions rail and
 * keyboard/palette navigation so both agree on orphans, running leads, and
 * pin order (FE-260/V2).
 */
export function partitionProjectSessions({
  all,
  agents,
  running,
  chats,
  leads,
  runs,
}: ProjectSessionPartitionInput) {
  const known = leads ? new Set(leads.leads.map((lead) => lead.id)) : null;
  const orphan = (conductor: string | null | undefined) =>
    !conductor || (known !== null && !known.has(conductor));

  const sessions = all.filter(
    (session) =>
      (isTerminalAgent(session.agent)
        ? agents.includes(session.agent)
        : true) &&
      orphan(session.conductor) &&
      orphan(session.formerConductor) &&
      orphan(session.launchedBy?.conductor) &&
      !session.chainStep,
  );

  const runningFor = (session: AgentSession) =>
    running.find(
      (entry) =>
        entry.resume === session.id &&
        entry.kind === session.agent &&
        !entry.exit,
    );
  const chatFor = (session: AgentSession) => chats.includes(session.id);
  const runFor = (session: AgentSession) =>
    runs.find(
      (run) =>
        liveRun(run) &&
        run.lead === session.id &&
        run.leadAgent === session.agent,
    );
  const isRunning = (session: AgentSession) =>
    Boolean(runningFor(session)) ||
    chatFor(session) ||
    Boolean(runFor(session));

  const inRunning = sessions.filter(isRunning);
  const idle = sessions.filter((session) => !isRunning(session));

  const pinnedIdle = idle
    .filter((session) => session.pinnedAt !== null)
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  const pinned = [
    ...inRunning.filter((session) => session.pinnedAt !== null),
    ...pinnedIdle,
  ].sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));

  const runningUnpinned = inRunning.filter(
    (session) => session.pinnedAt === null,
  );
  const rest = idle.filter((session) => session.pinnedAt === null);

  return {
    sessions,
    inRunning,
    idle,
    pinnedIdle,
    pinned,
    runningUnpinned,
    rest,
    ordered: [...pinned, ...runningUnpinned, ...rest],
    runningFor,
    chatFor,
    runFor,
    isRunning,
  };
}

/**
 * Visible user sessions in the exact visual order of the Sessions rail:
 * pinned (newest pin first), then running unpinned, then idle unpinned.
 */
export function orderedProjectSessions(
  project: string,
  options?: { leads?: LeadsList | null; runs?: readonly OrchestrationRun[] },
): AgentSession[] {
  const all = useAgentSessions.getState().byProject[project] ?? NONE;
  const agents = listableAgents(useTerminal.getState());
  const running =
    useAgentTerminals.getState().sessions[project] ?? NO_TERMINALS;
  const chats = useChatEngines.getState().alive[project] ?? NO_CHATS;
  return partitionProjectSessions({
    all,
    agents,
    running,
    chats,
    leads: options?.leads ?? null,
    runs: options?.runs ?? NO_RUNS,
  }).ordered;
}

export function currentViewedSession(
  project: string,
  params: {
    terminalId?: string;
    conversation?: string;
    sub?: string;
    task?: string;
  },
  options?: { leads?: LeadsList | null; runs?: readonly OrchestrationRun[] },
): AgentSession | null {
  const sessions = orderedProjectSessions(project, options);
  const running =
    useAgentTerminals.getState().sessions[project] ?? NO_TERMINALS;
  const onScreen = running.find((entry) => entry.id === params.terminalId);
  return (
    sessions.find(
      (session) =>
        (onScreen?.resume === session.id && onScreen.kind === session.agent) ||
        (params.conversation === session.id && !params.sub && !params.task),
    ) ?? null
  );
}

export function openProjectSession(
  project: string,
  slug: string,
  session: AgentSession,
  navigate: ReturnType<typeof useNavigate>,
): void {
  const running =
    useAgentTerminals.getState().sessions[project] ?? NO_TERMINALS;
  const tab = running.find(
    (entry) =>
      entry.resume === session.id &&
      entry.kind === session.agent &&
      !entry.exit,
  );
  if (tab) {
    void navigate({
      to: "/w/$slug/agents/$terminalId",
      params: { slug, terminalId: tab.id },
    });
  } else {
    void navigate({
      to: "/w/$slug/agents/chat/$conversation",
      params: { slug, conversation: session.id },
    });
  }
}

export function isSessionAttention(
  project: string,
  session: AgentSession,
): boolean {
  const unread = useAgentSessions.getState().unread;
  const awaiting = useAwaiting.getState().byKey;
  return (
    Boolean(unread[agentKey(session)]) ||
    awaitingKey(project, session.id) in awaiting
  );
}

export function cycleProjectSession(
  project: string,
  slug: string,
  direction: 1 | -1,
  params: {
    terminalId?: string;
    conversation?: string;
    sub?: string;
    task?: string;
  },
  navigate: ReturnType<typeof useNavigate>,
  options?: { leads?: LeadsList | null; runs?: readonly OrchestrationRun[] },
): boolean {
  const sessions = orderedProjectSessions(project, options);
  if (sessions.length === 0) return false;
  const current = currentViewedSession(project, params, options);
  const currentIndex = current
    ? sessions.findIndex((s) => agentKey(s) === agentKey(current))
    : -1;
  const nextIndex =
    currentIndex === -1
      ? direction === 1
        ? 0
        : sessions.length - 1
      : (currentIndex + direction + sessions.length) % sessions.length;
  const target = sessions[nextIndex];
  if (!target) return false;
  openProjectSession(project, slug, target, navigate);
  return true;
}

/**
 * Jump to the next session that needs attention: awaiting chats first (oldest
 * first), then unread chats (oldest first) (FE-260/D6).
 */
export function jumpToNextUnreadSession(
  project: string,
  slug: string,
  params: {
    terminalId?: string;
    conversation?: string;
    sub?: string;
    task?: string;
  },
  navigate: ReturnType<typeof useNavigate>,
  options?: { leads?: LeadsList | null; runs?: readonly OrchestrationRun[] },
): boolean {
  const sessions = orderedProjectSessions(project, options);
  if (sessions.length === 0) return false;
  const current = currentViewedSession(project, params, options);
  const currentKey = current ? agentKey(current) : null;
  const candidates = sessions.filter(
    (session) => !currentKey || agentKey(session) !== currentKey,
  );
  const awaitingByKey = useAwaiting.getState().byKey;
  const unreadByKey = useAgentSessions.getState().unread;

  const awaiting = candidates
    .map((session) => ({
      session,
      since: awaitingByKey[awaitingKey(project, session.id)]?.since,
    }))
    .filter((item): item is { session: AgentSession; since: string } =>
      Boolean(item.since),
    )
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since));

  if (awaiting.length > 0) {
    openProjectSession(project, slug, awaiting[0].session, navigate);
    return true;
  }

  const unread = candidates
    .map((session) => ({
      session,
      at: unreadByKey[agentKey(session)],
    }))
    .filter(
      (item): item is { session: AgentSession; at: number } =>
        typeof item.at === "number",
    )
    .sort((a, b) => a.at - b.at);

  if (unread.length > 0) {
    openProjectSession(project, slug, unread[0].session, navigate);
    return true;
  }
  return false;
}

/**
 * Keep `useAgentSessions.activeKey` synced with the active route (terminal,
 * session chat, conductor chat, or Assistant) so both sessions and conductors
 * share one unread state and never mark the viewed conversation unread.
 */
export function useSyncActiveSessionKey(
  project: string | null,
  slug: string | undefined,
): void {
  const { terminalId, conversation, lead, sub, task } = useParams({
    strict: false,
  }) as {
    terminalId?: string;
    conversation?: string;
    lead?: string;
    sub?: string;
    task?: string;
  };
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const onAssistantPage = Boolean(slug && pathname === `/w/${slug}/assistant`);
  const all = useAgentSessions((state) =>
    project ? (state.byProject[project] ?? NONE) : NONE,
  );
  const running = useAgentTerminals((state) =>
    project ? (state.sessions[project] ?? NO_TERMINALS) : NO_TERMINALS,
  );
  const setActiveKey = useAgentSessions((state) => state.setActiveKey);

  let activeSession: AgentSession | undefined;
  if (terminalId) {
    const onScreen = running.find((entry) => entry.id === terminalId);
    if (onScreen?.resume && onScreen.kind !== "shell") {
      activeSession = all.find(
        (entry) =>
          entry.id === onScreen.resume && entry.agent === onScreen.kind,
      );
    }
  } else if (conversation && !sub && !task) {
    activeSession = all.find((entry) => entry.id === conversation);
  } else if (lead) {
    activeSession = all.find((entry) => entry.conductor === lead);
  } else if (onAssistantPage) {
    activeSession = all.find(
      (entry) => entry.conductor === ASSISTANT_DEFAULT_ID,
    );
  }
  const activeKey = activeSession ? agentKey(activeSession) : null;
  useEffect(() => {
    setActiveKey(activeKey);
  }, [activeKey, setActiveKey]);
  useEffect(() => () => setActiveKey(null), [setActiveKey]);
}

/**
 * Keyboard shortcuts for cycling sessions (`Mod+Shift+[` / `]`, `Ctrl+Tab` /
 * `Ctrl+Shift+Tab`) and jumping to the next unread/awaiting session
 * (`Mod+Shift+J`) (FE-260/D4, D6).
 */
export function useSessionCycleKeys(
  project: string | null,
  slug: string | undefined,
): void {
  useSyncActiveSessionKey(project, slug);
  const navigate = useNavigate();
  const leads = useTeamLeads(project);
  const runs = useOrchestrationRuns(project);
  const { terminalId, conversation, sub, task } = useParams({
    strict: false,
  }) as {
    terminalId?: string;
    conversation?: string;
    sub?: string;
    task?: string;
  };

  useEffect(() => {
    if (!project || !slug) return;
    const currentParams = { terminalId, conversation, sub, task };
    const options = { leads, runs };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[role="dialog"], [role="alertdialog"]')) return;

      const mod = event.metaKey || event.ctrlKey;
      const isNextBracket =
        mod &&
        event.shiftKey &&
        (event.key === "]" ||
          event.key === "}" ||
          event.code === "BracketRight");
      const isPrevBracket =
        mod &&
        event.shiftKey &&
        (event.key === "[" ||
          event.key === "{" ||
          event.code === "BracketLeft");
      const isCtrlTab = event.ctrlKey && !event.metaKey && event.key === "Tab";
      const isJumpUnread =
        mod && event.shiftKey && event.key.toLowerCase() === "j";

      if (!isNextBracket && !isPrevBracket && !isCtrlTab && !isJumpUnread) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const run = () => {
        if (isJumpUnread) {
          jumpToNextUnreadSession(
            project,
            slug,
            currentParams,
            navigate,
            options,
          );
        } else if (isNextBracket || (isCtrlTab && !event.shiftKey)) {
          cycleProjectSession(
            project,
            slug,
            1,
            currentParams,
            navigate,
            options,
          );
        } else {
          cycleProjectSession(
            project,
            slug,
            -1,
            currentParams,
            navigate,
            options,
          );
        }
      };

      if (!(project in useAgentSessions.getState().byProject)) {
        void useAgentSessions.getState().load(project).then(run);
        return;
      }
      run();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    project,
    slug,
    terminalId,
    conversation,
    sub,
    task,
    navigate,
    leads,
    runs,
  ]);
}
