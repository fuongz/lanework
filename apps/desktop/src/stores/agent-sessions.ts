import { create } from "zustand";
import { forgetDraft } from "#/lib/conversation-draft";
import { ipcMessage } from "#/lib/ipc-error";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { useChatEngines } from "#/stores/chat-engines";
import { useNewChats } from "#/stores/new-chats";
import type { HarnessAgent } from "../../shared/harness";
import {
  type AgentActivity,
  type AgentCard,
  type AgentPullProgress,
  type AgentPullResult,
  type AgentSession,
  type AgentSubagent,
  type ClaudeUsage,
  type CodexGoal,
  type CodexQuota,
  type CodexResetOutcome,
  type DesktopTerminalApi,
  isTerminalAgent,
  isWorkflowAgentKey,
  type OpenCodeUsage,
  type TerminalAgent,
} from "../../shared/terminal";

/**
 * The Pull in progress (FE-112): main runs one at a time.
 */
export interface AgentPull {
  /** The project it reads, or null for every project with a folder here. */
  project: string | null;
  agents: TerminalAgent[];
  /** Main's latest word for each project and agent, by `project\nagent`. */
  progress: Record<string, AgentPullProgress>;
  /** The project main last reported on: the one it reads now. */
  reading: string | null;
  /** Cancel was pressed: main stops after the conversation it is reading. */
  cancelling: boolean;
}

/** How the last Pull ended (FE-112). */
export interface AgentPullEnd {
  project: string | null;
  agents: TerminalAgent[];
  /** Conversations added to Lanework or brought up to date. */
  pulled: number;
  cancelled: boolean;
  /** The CLIs whose part failed; what they read before stays. */
  failed: TerminalAgent[];
  /** Why main refused the whole Pull, when it did. */
  error: string | null;
}

/** How far a Pull has got, summed over its agents (and projects). */
export interface AgentPullCount {
  done: number;
  total: number;
  /** Some part still looks for its conversations: `total` is not final. */
  scanning: boolean;
}

/**
 * The conversations Lanework keeps for each project (FE-112: `lw.db`).
 *
 * As the rail's Sessions group last read them. One started outside Lanework
 * joins only through a Pull.
 */
interface AgentSessionsState {
  byProject: Record<string, AgentSession[]>;
  /**
   * Whether each conversation's agent is working, by `agent:id`.
   *
   * As the watcher last reported it: newer than the listing's own `working`
   * until the next listing, which clears it. A sub-agent's is under
   * {@link subagentKey}.
   */
  live: Record<string, boolean>;
  /**
   * Whether each conversation's sub-agents are shown, by `agent:id`.
   *
   * As somebody last chose (FE-33/D2). Unset follows them: open while one is
   * working. Kept for the app's run, never on disk.
   */
  open: Record<string, boolean>;
  setOpen: (session: AgentSession, open: boolean) => void;
  /**
   * Conversations marked unread (or finished unseen while not on screen),
   * mapped by `agent:id` to the epoch ms they became unread (FE-260/D1).
   */
  unread: Record<string, number>;
  setUnread: (
    session: { agent: HarnessAgent; id: string },
    unread: boolean,
    project?: string,
  ) => void;
  /** The `agent:id` of the session currently on screen, if any. */
  activeKey: string | null;
  setActiveKey: (key: string | null) => void;
  /** The card each is on, by `agent:id`, as `live` is to `working`. */
  cards: Record<string, AgentCard | null>;
  load: (project: string) => Promise<void>;
  /**
   * {@link load} `project` once, unless it is listed already or its first
   * read is on its way.
   *
   * NOTE: Nothing lists a project on entering it any more: the rail's
   * Sessions group starts folded, so the listing is read only once
   * something needs it (the group opened, Search, a view that shows one of
   * its conversations, an agent at work). Listed once, the rail keeps it
   * fresh.
   */
  ensure: (project: string) => void;
  /**
   * Name a conversation in Lanework.
   *
   * @param name Empty goes back to the CLI's title.
   */
  rename: (
    project: string,
    session: AgentSession,
    name: string,
  ) => Promise<void>;
  pin: (
    project: string,
    session: AgentSession,
    pinned: boolean,
  ) => Promise<void>;
  /**
   * Let a conversation go from its conductor (FE-95): Reset. It stays, and
   * the rail lists it under Agents again.
   *
   * @throws What main refused, when it did.
   */
  releaseConductor: (project: string, session: AgentSession) => Promise<void>;
  /**
   * Delete a conversation's transcript for good.
   *
   * @throws What main refused, when it did.
   */
  remove: (project: string, session: AgentSession) => Promise<void>;
  /**
   * Drop a conversation from Lanework only, its name and pin with it
   * (FE-112). The CLI keeps its transcript, so a later Pull finds it again.
   *
   * Off the list at once; the row comes back when main refuses.
   *
   * @throws What main refused, when it did.
   */
  forget: (project: string, session: AgentSession) => Promise<void>;
  /** The Pull in progress, if one is. */
  pulling: AgentPull | null;
  /** How the last Pull ended, until the next one starts. */
  lastPull: AgentPullEnd | null;
  /**
   * Read `project`'s conversations in from `agents`' own files, then list it
   * again (FE-112). Never throws: a refusal is the answer's `error`.
   *
   * Answers null when a Pull is already running.
   */
  pull: (
    project: string,
    agents: TerminalAgent[],
  ) => Promise<AgentPullEnd | null>;
  /** {@link pull} for every project with a folder here. */
  pullAll: (agents: TerminalAgent[]) => Promise<AgentPullEnd | null>;
  /** Stop the Pull in progress. What it already read stays. */
  cancelPull: () => Promise<void>;
  /**
   * Archive it in its CLI's own archive; it leaves the rail.
   *
   * @throws what main refused, e.g. a conversation a tab is running.
   */
  archive: (project: string, session: AgentSession) => Promise<void>;
  /**
   * Start listening for transcript writes.
   *
   * Every project's writes mark its rows, but only `project`, the one on
   * screen, is listed again (FE-111/D3): another is listed when it is opened.
   *
   * @returns The stop.
   */
  watchActivity: (project: string) => () => void;
  /**
   * The Codex account's usage, as its newest turn on this machine reported it.
   *
   * It is the account's, so one for every project (FE-41/D1). Null until
   * read, or when no turn ever reported one.
   */
  codexQuota: CodexQuota | null;
  /**
   * The Claude account's usage.
   *
   * From the listings' usage read or from `refreshClaudeUsage`, whichever
   * answered last. Null until read, or when main has nothing to show.
   */
  claudeUsage: ClaudeUsage | null;
  /**
   * OpenCode Go's limits (FE-104/D10), read with Codex's usage.
   *
   * The account's, so one for every project. Null without a Go subscription,
   * or until read.
   */
  opencodeUsage: OpenCodeUsage | null;
  /** A `refreshClaudeUsage` is in flight: the strip's ⟳ spins. */
  claudeRefreshing: boolean;
  /**
   * Fetch Claude's usage now, past main's cache.
   *
   * Concurrent calls share one request. Never throws: a refused call keeps
   * what was shown.
   */
  refreshClaudeUsage: () => Promise<void>;
  /** Each project's Codex conversations' goals, by thread id (FE-41/D4). */
  codexGoals: Record<string, Record<string, CodexGoal>>;
  /** Read the usage and goals again, for `project`'s conversations. */
  loadCodexUsage: (project: string) => Promise<void>;
  /**
   * Ask Codex itself for the account's limits and banked resets, then read
   * them (FE-74). `force` asks even when the last answer is under a minute
   * old — ⟳; the popover opening does not. Never throws.
   */
  refreshCodexUsage: (project: string, force: boolean) => Promise<void>;
  /**
   * Spend the banked reset `creditId`, then read the usage again (FE-74).
   * ⚠️ Not undoable: only on the user's confirmed click. Rejects with
   * Codex's message when it fails.
   */
  consumeCodexReset: (
    project: string,
    creditId: string,
  ) => Promise<CodexResetOutcome>;
}

/**
 * A conversation's key across both CLIs.
 *
 * Ids are only unique per agent.
 */
export function agentKey(session: { agent: HarnessAgent; id: string }): string {
  return `${session.agent}:${session.id}`;
}

/** A sub-agent's key: its conversation's {@link agentKey}, then its own id. */
export function subagentKey(
  session: { agent: HarnessAgent; id: string },
  subagent: { id: string },
): string {
  return `${agentKey(session)}/${subagent.id}`;
}

function sameSubagents(a: AgentSubagent[], b: AgentSubagent[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, index) =>
        entry.id === b[index]?.id &&
        entry.title === b[index]?.title &&
        entry.updatedAt === b[index]?.updatedAt &&
        entry.working === b[index]?.working,
    )
  );
}

function sameCard(
  a: AgentCard | null | undefined,
  b: AgentCard | null | undefined,
): boolean {
  return a?.boardId === b?.boardId && a?.card === b?.card;
}

/**
 * The conversations of `project` working on `card` right now.
 *
 * The ones whose latest Lanework MCP call named it, on this board.
 *
 * NOTE: The agent may have typed the task id or the uuid, so both match. Only
 * a call that named this board counts: `FE-3` is another card on every other
 * board. Selected with `useShallow`, so a card no agent is on keeps one empty
 * list and does not redraw.
 *
 * @param project The cloud project id, which is also the board's.
 */
export function workingOn(
  state: Pick<AgentSessionsState, "byProject" | "live" | "cards">,
  project: string,
  card: { id: string; taskId: string | null },
): AgentSession[] {
  const out: AgentSession[] = [];
  for (const session of state.byProject[project] ?? []) {
    const key = agentKey(session);
    if (!(state.live[key] ?? session.working)) continue;
    const on = key in state.cards ? state.cards[key] : session.card;
    if (
      on &&
      on.boardId === project &&
      (on.card === card.id ||
        (card.taskId !== null &&
          on.card.toUpperCase() === card.taskId.toUpperCase()))
    )
      out.push(session);
  }
  return out;
}

/**
 * Request tickets for listings, by project.
 *
 * A read that started before a later one must not land after it, or the rail
 * would flip back to the older list. The same counter as the terminal's.
 */
const latest = new Map<string, number>();

/** Projects whose first listing `ensure` already asked for. */
const firstReads = new Set<string>();

/**
 * How often unknown ids re-list at most: a new conversation Lanework just
 * began.
 *
 * NOTE: One inside the window is put off to its end, never dropped (FE-31).
 * Otherwise a second agent started within it, or a first whose transcript had
 * no title yet at the first read, is not listed until the window loses and
 * regains focus.
 */
const RELIST_MS = 2_000;
const relisted = new Map<string, number>();
const relistLater = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * How often the usage is read again after turns write, at most.
 *
 * A turn opens and closes once, but a spawned thread reports every settled
 * write. One inside the window is put off to its end, as a relist is.
 */
const USAGE_MS = 2_000;
const usageRead = new Map<string, number>();
const usageLater = new Map<string, ReturnType<typeof setTimeout>>();
/** As {@link latest}, for the usage reads. */
const usageLatest = new Map<string, number>();
/**
 * How long a usage read is current for a listing.
 *
 * NOTE: Every listing asked for the usage again, and a listing is asked for
 * by each relist, sub-agent poll and focus. Writes already ask for it
 * (throttled by {@link USAGE_MS}), so a listing asks only when the last read
 * is older than this, or when the Codex conversations it lists changed: their
 * goals are what that ask is for.
 */
const USAGE_FRESH_MS = 30_000;
/** When each project's usage was last asked for (epoch ms). */
const usageAt = new Map<string, number>();
/**
 * The projects whose usage was due while the window was hidden.
 *
 * NOTE: A hidden window shows nothing of it, and a turn writing in the
 * background would have it read every {@link USAGE_MS} for no one. They are
 * read once the window is shown again.
 */
const usageDue = new Set<string>();
const hidden = () => document.visibilityState === "hidden";

/** The Codex conversations of a listing, as a comparable text. */
const codexIdsOf = (sessions: readonly AgentSession[] | undefined): string =>
  (sessions ?? [])
    .filter((entry) => entry.agent === "codex")
    .map((entry) => entry.id)
    .sort()
    .join(",");

/** The `refreshClaudeUsage` in flight, so a second click joins it. */
let claudeRefresh: Promise<void> | null = null;
/**
 * Bumped by every refresh answer.
 *
 * A usage read that started before it is older than what the refresh
 * brought, and leaves Claude's part alone.
 */
let claudeAnswers = 0;

/**
 * Whether `next` comes from an older fetch than `shown`.
 *
 * `fetchedAt` is when main last tried, so a usage read must not undo a newer
 * refresh. An answer without one counts as the oldest.
 */
const olderAttempt = (next: ClaudeUsage | null, shown: ClaudeUsage | null) =>
  (next?.fetchedAt ?? 0) < (shown?.fetchedAt ?? 0);

/**
 * How often a project is listed again while one of its sub-agents shows
 * working (FE-100/S2).
 *
 * NOTE: A background sub-agent can end, or go still, without a write the
 * watcher would see: its conversation sits quiet, and its own last write was
 * before. Only while one shows working; no listing is polled otherwise.
 */
const SUBAGENT_POLL_MS = 30_000;

/** Whether one of `sessions`' sub-agents shows working. */
function subagentWorking(
  sessions: AgentSession[],
  live: Record<string, boolean>,
): boolean {
  return sessions.some((session) =>
    session.subagents.some(
      (sub) => live[subagentKey(session, sub)] ?? sub.working,
    ),
  );
}

/**
 * Whether two serializable answers say the same, so the rail need not redraw.
 */
const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether Lanework started `agent:id` in `project`, so main lists it without
 * a Pull (FE-112).
 *
 * One the new-conversation page started or is starting, one the chat's engine
 * runs, or one a live tab of the project runs: a new Codex tab has no id
 * until its first turn, so any tab of that CLI counts.
 */
function startedHere(
  project: string,
  agent: HarnessAgent,
  id: string,
): boolean {
  const chats = useNewChats.getState();
  if (chats.started[id]?.project === project) return true;
  if (chats.starting[project]?.agent === agent) return true;
  if (useChatEngines.getState().alive[project]?.includes(id)) return true;
  return (useAgentTerminals.getState().sessions[project] ?? []).some(
    (tab) =>
      tab.kind === agent &&
      !tab.exit &&
      (tab.resume === id || tab.resume === null),
  );
}

/**
 * How far `pull` has got: for `project` (and `agent`), or for all of it.
 *
 * Zero of zero for none, or for a Pull of another project.
 */
export function pullCount(
  pull: AgentPull | null,
  project?: string,
  agent?: TerminalAgent,
): AgentPullCount {
  const count: AgentPullCount = { done: 0, total: 0, scanning: false };
  if (!pull) return count;
  for (const entry of Object.values(pull.progress)) {
    if (project !== undefined && entry.project !== project) continue;
    if (agent !== undefined && entry.agent !== agent) continue;
    count.done += entry.done;
    count.total += entry.total;
    if (entry.phase === "scan") count.scanning = true;
  }
  return count;
}

/**
 * Whether `pull` reads `project`: a Pull of it, or one of every project that
 * has reached it.
 */
export function pullReads(pull: AgentPull | null, project: string): boolean {
  if (!pull) return false;
  if (pull.project !== null) return pull.project === project;
  return Object.values(pull.progress).some(
    (entry) => entry.project === project,
  );
}

/**
 * Keep `unread` aligned with a freshly loaded or mutated project listing:
 * remove keys dropped from `previous` (deleted/archived/forgotten) and
 * hydrate `unreadAt` timestamps from `next`.
 */
function syncUnreadFromProject(
  current: Record<string, number>,
  previous: readonly AgentSession[] | undefined,
  next: readonly AgentSession[],
): Record<string, number> {
  const nextKeys = new Set(next.map((entry) => agentKey(entry)));
  let changed = false;
  const out: Record<string, number> = { ...current };
  if (previous) {
    for (const entry of previous) {
      const key = agentKey(entry);
      if (!nextKeys.has(key) && key in out) {
        delete out[key];
        changed = true;
      }
    }
  }
  for (const entry of next) {
    const key = agentKey(entry);
    if (entry.unreadAt != null) {
      if (out[key] !== entry.unreadAt) {
        out[key] = entry.unreadAt;
        changed = true;
      }
    } else if (key in out) {
      delete out[key];
      changed = true;
    }
  }
  return changed ? out : current;
}

/**
 * Persist an unread/read mark to main while bumping `latest` for `project`
 * so an older in-flight listing cannot overwrite the optimistic mark,
 * applying the returned listing when still current and reloading on failure.
 */
function persistUnread(
  project: string,
  session: { agent: HarnessAgent; id: string },
  unread: boolean,
): void {
  const surface = window.desktop?.terminal;
  if (!surface) return;
  const mine = (latest.get(project) ?? 0) + 1;
  latest.set(project, mine);
  void surface
    .unreadAgentSession(project, session.agent, session.id, unread)
    .then((listed) => {
      if (latest.get(project) !== mine) return;
      latest.set(project, mine + 1);
      useAgentSessions.setState((state) => ({
        byProject: { ...state.byProject, [project]: listed },
        unread: syncUnreadFromProject(
          state.unread,
          state.byProject[project],
          listed,
        ),
      }));
    })
    .catch(() => {
      void useAgentSessions.getState().load(project);
    });
}

export const useAgentSessions = create<AgentSessionsState>()((set, get) => ({
  byProject: {},
  live: {},
  cards: {},
  open: {},
  unread: {},
  activeKey: null,
  codexQuota: null,
  claudeUsage: null,
  opencodeUsage: null,
  claudeRefreshing: false,
  codexGoals: {},

  refreshClaudeUsage: () => {
    const surface = window.desktop?.terminal;
    if (!surface?.refreshClaudeUsage) return Promise.resolve();
    if (claudeRefresh) return claudeRefresh;
    set({ claudeRefreshing: true });
    claudeRefresh = (async () => {
      try {
        const usage = await surface.refreshClaudeUsage();
        claudeAnswers += 1;
        set((state) =>
          sameJson(state.claudeUsage, usage) ? {} : { claudeUsage: usage },
        );
      } catch {
        // Main answers a failure as `error` on the last known values; a
        // refused call (no handler yet, a closing window) keeps what was shown.
      } finally {
        claudeRefresh = null;
        set({ claudeRefreshing: false });
      }
    })();
    return claudeRefresh;
  },

  setOpen: (session, open) =>
    set((state) => ({ open: { ...state.open, [agentKey(session)]: open } })),

  setUnread: (session, unread, project) => {
    const key = agentKey(session);
    const state = get();
    const targetProject =
      project ??
      Object.entries(state.byProject).find(([, list]) =>
        list.some((entry) => agentKey(entry) === key),
      )?.[0];
    set((current) => {
      if (Boolean(current.unread[key]) === unread) return current;
      const at = unread ? (current.unread[key] ?? Date.now()) : null;
      const nextUnread = (() => {
        if (!unread) {
          const { [key]: _, ...rest } = current.unread;
          return rest;
        }
        return { ...current.unread, [key]: at as number };
      })();
      const listed = targetProject
        ? current.byProject[targetProject]
        : undefined;
      return {
        unread: nextUnread,
        ...(targetProject && listed
          ? {
              byProject: {
                ...current.byProject,
                [targetProject]: listed.map((entry) =>
                  agentKey(entry) === key ? { ...entry, unreadAt: at } : entry,
                ),
              },
            }
          : {}),
      };
    });
    if (targetProject) {
      persistUnread(targetProject, session, unread);
    }
  },

  setActiveKey: (key) => {
    let cleared: {
      project: string;
      agent: HarnessAgent;
      id: string;
    } | null = null;
    set((state) => {
      if (state.activeKey === key) return state;
      if (!key || !state.unread[key]) return { activeKey: key };
      const { [key]: _, ...rest } = state.unread;
      for (const [project, list] of Object.entries(state.byProject)) {
        const hit = list.find((entry) => agentKey(entry) === key);
        if (hit) {
          cleared = { project, agent: hit.agent, id: hit.id };
          break;
        }
      }
      return {
        activeKey: key,
        unread: rest,
        ...(cleared
          ? {
              byProject: {
                ...state.byProject,
                [cleared.project]: state.byProject[cleared.project].map(
                  (entry) =>
                    agentKey(entry) === key
                      ? { ...entry, unreadAt: null }
                      : entry,
                ),
              },
            }
          : {}),
      };
    });
    if (cleared) {
      const { project, agent, id } = cleared as {
        project: string;
        agent: HarnessAgent;
        id: string;
      };
      persistUnread(project, { agent, id }, false);
    }
  },

  rename: async (project, session, name) => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    const listed = await surface.renameAgentSession(
      project,
      session.agent,
      session.id,
      name,
    );
    latest.set(project, (latest.get(project) ?? 0) + 1);
    set((state) => ({
      byProject: { ...state.byProject, [project]: listed },
      unread: syncUnreadFromProject(
        state.unread,
        state.byProject[project],
        listed,
      ),
    }));
  },

  pin: async (project, session, pinned) => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    // NOTE: Pinned in the list at once, saved behind it: a slow write must not
    // hold the row where it was. Bumping `latest` drops a read already in
    // flight, which would put the old pin back.
    const mine = (latest.get(project) ?? 0) + 1;
    latest.set(project, mine);
    set((state) => {
      const listed = state.byProject[project];
      if (!listed) return {};
      return {
        byProject: {
          ...state.byProject,
          [project]: listed.map((entry) =>
            entry.agent === session.agent && entry.id === session.id
              ? { ...entry, pinnedAt: pinned ? Date.now() : null }
              : entry,
          ),
        },
      };
    });
    try {
      const listed = await surface.pinAgentSession(
        project,
        session.agent,
        session.id,
        pinned,
      );
      // A later pin or read already drew a newer list.
      if (latest.get(project) !== mine) return;
      latest.set(project, mine + 1);
      set((state) => ({
        byProject: { ...state.byProject, [project]: listed },
        unread: syncUnreadFromProject(
          state.unread,
          state.byProject[project],
          listed,
        ),
      }));
    } catch (error) {
      // Not saved: the list as main has it puts the row back.
      void get().load(project);
      throw error;
    }
  },

  releaseConductor: async (project, session) => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    const listed = await surface.releaseAgentSessionConductor(
      project,
      session.agent,
      session.id,
    );
    latest.set(project, (latest.get(project) ?? 0) + 1);
    set((state) => ({
      byProject: { ...state.byProject, [project]: listed },
      unread: syncUnreadFromProject(
        state.unread,
        state.byProject[project],
        listed,
      ),
    }));
  },

  archive: async (project, session) => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    // agy has no archive of its own (BE-25); the rail offers none.
    const agent = session.agent;
    if (!isTerminalAgent(agent))
      throw new Error("An Antigravity chat cannot be archived here.");
    const listed = await surface.archiveAgentSession(
      project,
      agent,
      session.id,
    );
    latest.set(project, (latest.get(project) ?? 0) + 1);
    set((state) => ({
      byProject: { ...state.byProject, [project]: listed },
      unread: syncUnreadFromProject(
        state.unread,
        state.byProject[project],
        listed,
      ),
    }));
  },

  remove: async (project, session) => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    // agy's history is its own profile's (BE-25): Remove, not Delete.
    const agent = session.agent;
    if (!isTerminalAgent(agent))
      throw new Error("An Antigravity chat cannot be deleted here.");
    const listed = await surface.deleteAgentSession(project, agent, session.id);
    forgetDraft(session.id);
    latest.set(project, (latest.get(project) ?? 0) + 1);
    set((state) => ({
      byProject: { ...state.byProject, [project]: listed },
      unread: syncUnreadFromProject(
        state.unread,
        state.byProject[project],
        listed,
      ),
    }));
  },

  forget: async (project, session) => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    // NOTE: Off the list at once, as a pin is: nothing is lost, so there is
    // nothing to ask. Bumping `latest` drops a read already in flight, which
    // would put the row back.
    const mine = (latest.get(project) ?? 0) + 1;
    latest.set(project, mine);
    set((state) => {
      const listed = state.byProject[project];
      if (!listed) return {};
      const nextList = listed.filter(
        (entry) => agentKey(entry) !== agentKey(session),
      );
      return {
        byProject: {
          ...state.byProject,
          [project]: nextList,
        },
        unread: syncUnreadFromProject(state.unread, listed, nextList),
      };
    });
    try {
      const listed = await surface.forgetAgentSession(
        project,
        session.agent,
        session.id,
      );
      forgetDraft(session.id);
      if (latest.get(project) !== mine) return;
      latest.set(project, mine + 1);
      set((state) => ({
        byProject: { ...state.byProject, [project]: listed },
        unread: syncUnreadFromProject(
          state.unread,
          state.byProject[project],
          listed,
        ),
      }));
    } catch (error) {
      // Not forgotten: the list as main has it puts the row back.
      void get().load(project);
      throw error;
    }
  },

  pulling: null,
  lastPull: null,

  pull: (project, agents) =>
    runPull(project, agents, (surface) =>
      surface.pullAgentSessions(project, agents),
    ),

  pullAll: (agents) =>
    runPull(null, agents, (surface) => surface.pullAllAgentSessions(agents)),

  cancelPull: async () => {
    const surface = window.desktop?.terminal;
    if (!surface || !get().pulling) return;
    set((state) =>
      state.pulling ? { pulling: { ...state.pulling, cancelling: true } } : {},
    );
    try {
      await surface.cancelAgentSessionsPull();
    } catch {
      // Nothing to stop any more: the Pull's own answer ends it.
    }
  },

  watchActivity: (shown) => {
    const surface = window.desktop?.terminal;
    if (!surface) return () => {};
    /** List `project` again, but not on every write that asks. */
    const relistSoon = (project: string) => {
      // Not listed yet: nothing on screen shows its rows, and whatever lists
      // it first reads it fresh anyway.
      if (project !== shown || !(project in get().byProject)) return;
      const relist = () => {
        relistLater.delete(project);
        relisted.set(project, Date.now());
        void get().load(project);
      };
      const wait = RELIST_MS - (Date.now() - (relisted.get(project) ?? 0));
      if (wait <= 0) relist();
      else if (!relistLater.has(project))
        relistLater.set(project, setTimeout(relist, wait));
    };
    /** Read the usage again, but not on every write that asks. */
    const usageSoon = (project: string) => {
      const read = () => {
        usageLater.delete(project);
        if (hidden()) {
          usageDue.add(project);
          return;
        }
        usageRead.set(project, Date.now());
        void get().loadCodexUsage(project);
      };
      const wait = USAGE_MS - (Date.now() - (usageRead.get(project) ?? 0));
      if (wait <= 0) read();
      else if (!usageLater.has(project))
        usageLater.set(project, setTimeout(read, wait));
    };
    const stopWritten = surface.onAgentWritten((write) => {
      if (write.agent === "claude") usageSoon(write.project);
    });
    const stopActivity = surface.onAgentActivity((activity: AgentActivity) => {
      // A settled write may carry new usage, or move a Codex goal on.
      usageSoon(activity.project);
      const known = get().byProject[activity.project] ?? [];
      const parent = known.find(
        (entry) => agentKey(entry) === agentKey(activity),
      );
      // A workflow's agent is listed under its run, never on the rail
      // (FE-01/D5): nothing here to mark, nothing to list again.
      if (isWorkflowAgentKey(activity.subagent)) return;
      if (activity.subagent) {
        const key = subagentKey(activity, { id: activity.subagent });
        set((state) =>
          state.live[key] === activity.working
            ? state
            : { live: { ...state.live, [key]: activity.working } },
        );
        // A sub-agent the rail has not listed was just spawned: list again,
        // as for a new conversation Lanework started.
        if (
          parent
            ? !parent.subagents.some((entry) => entry.id === activity.subagent)
            : startedHere(activity.project, activity.agent, activity.id)
        )
          relistSoon(activity.project);
        return;
      }
      const key = agentKey(activity);
      let markedUnread = false;
      set((state) => {
        const wasWorking =
          state.live[key] ??
          state.byProject[activity.project]?.find(
            (entry) => agentKey(entry) === key,
          )?.working ??
          false;
        const finishedUnseen =
          wasWorking && !activity.working && state.activeKey !== key;
        const liveSame =
          state.live[key] === activity.working &&
          sameCard(state.cards[key], activity.card);
        if (liveSame && (!finishedUnseen || state.unread[key])) return state;
        if (finishedUnseen && !state.unread[key]) markedUnread = true;
        return {
          live: { ...state.live, [key]: activity.working },
          cards: { ...state.cards, [key]: activity.card },
          ...(finishedUnseen
            ? {
                unread: {
                  ...state.unread,
                  [key]: state.unread[key] ?? Date.now(),
                },
              }
            : {}),
        };
      });
      if (markedUnread) {
        persistUnread(activity.project, activity, true);
      }
      // A conversation Lanework started is not listed yet: main has it now,
      // so list again, but not on every write of it.
      // NOTE: Only one Lanework started (FE-112). Main lists one started
      // outside only after a Pull, so listing again on its writes would read
      // the same list over and over.
      if (!parent && startedHere(activity.project, activity.agent, activity.id))
        relistSoon(activity.project);
    });
    // The shown project listed again every SUBAGENT_POLL_MS while a sub-agent
    // shows working.
    const polls = new Map<string, ReturnType<typeof setInterval>>();
    const poll = (state: AgentSessionsState) => {
      for (const [project, sessions] of Object.entries(state.byProject)) {
        const busy = project === shown && subagentWorking(sessions, state.live);
        const timer = polls.get(project);
        if (busy && !timer)
          polls.set(
            project,
            setInterval(() => {
              // A hidden window is listed again when it is shown.
              if (document.visibilityState !== "hidden")
                void get().load(project);
            }, SUBAGENT_POLL_MS),
          );
        else if (!busy && timer) {
          clearInterval(timer);
          polls.delete(project);
        }
      }
    };
    poll(get());
    const stopPoll = useAgentSessions.subscribe(poll);
    // The usage that fell due while hidden, read now it can be seen.
    const shownAgain = () => {
      if (hidden()) return;
      for (const project of usageDue) {
        usageDue.delete(project);
        usageRead.set(project, Date.now());
        void get().loadCodexUsage(project);
      }
    };
    document.addEventListener("visibilitychange", shownAgain);
    return () => {
      document.removeEventListener("visibilitychange", shownAgain);
      stopWritten();
      stopActivity();
      stopPoll();
      for (const timer of polls.values()) clearInterval(timer);
      polls.clear();
    };
  },

  ensure: (project) => {
    if (project in get().byProject || firstReads.has(project)) return;
    firstReads.add(project);
    void get()
      .load(project)
      .finally(() => firstReads.delete(project));
  },

  load: async (project) => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    const mine = (latest.get(project) ?? 0) + 1;
    latest.set(project, mine);
    try {
      const listed = await surface.agentSessions(project);
      if (latest.get(project) !== mine) return;
      const previous = get().byProject[project];
      // The goals are its Codex threads': read when those changed, else only
      // once the last read is stale (see USAGE_FRESH_MS).
      if (
        codexIdsOf(previous) !== codexIdsOf(listed) ||
        Date.now() - (usageAt.get(project) ?? 0) > USAGE_FRESH_MS
      ) {
        if (hidden()) usageDue.add(project);
        else void get().loadCodexUsage(project);
      }
      // Unchanged: keep the old array, so the rail does not redraw.
      const unchanged =
        previous &&
        previous.length === listed.length &&
        previous.every(
          (entry, index) =>
            entry.id === listed[index]?.id &&
            entry.title === listed[index]?.title &&
            entry.updatedAt === listed[index]?.updatedAt &&
            entry.pinnedAt === listed[index]?.pinnedAt &&
            entry.unreadAt === listed[index]?.unreadAt &&
            entry.conductor === listed[index]?.conductor &&
            entry.formerConductor === listed[index]?.formerConductor &&
            entry.launchedBy?.conductor ===
              listed[index]?.launchedBy?.conductor &&
            // `sessions.access` changes only this: the chat opens or closes.
            entry.launchedBy?.userAccess ===
              listed[index]?.launchedBy?.userAccess &&
            // A conductor deleted changes only this: the session is the
            // user's again.
            entry.managed === listed[index]?.managed &&
            entry.working === listed[index]?.working &&
            sameCard(entry.card, listed[index]?.card) &&
            sameSubagents(entry.subagents, listed[index]?.subagents ?? []) &&
            entry.background.running === listed[index]?.background.running &&
            entry.background.total === listed[index]?.background.total,
        );
      // NOTE: A fresh listing is the truth. What the watcher said about these
      // conversations before it is older, and is dropped, even when the
      // listing itself did not change: a sub-agent the watcher last saw
      // working may have ended since without a write it would see.
      set((state) => {
        const stale = listed.flatMap((entry) => [
          agentKey(entry),
          ...entry.subagents.map((sub) => subagentKey(entry, sub)),
        ]);
        const liveStale = stale.some((key) => key in state.live);
        const cardsStale = listed.some(
          (entry) => agentKey(entry) in state.cards,
        );
        const nextUnread = syncUnreadFromProject(
          state.unread,
          previous,
          listed,
        );
        const unreadChanged = nextUnread !== state.unread;
        if (unchanged && !liveStale && !cardsStale && !unreadChanged)
          return state;
        const live = { ...state.live };
        const cards = { ...state.cards };
        for (const key of stale) delete live[key];
        for (const entry of listed) delete cards[agentKey(entry)];
        return {
          byProject: unchanged
            ? state.byProject
            : { ...state.byProject, [project]: listed },
          unread: nextUnread,
          live: liveStale ? live : state.live,
          cards: cardsStale ? cards : state.cards,
        };
      });
    } catch {
      // No folder, not signed in, a file mid-write: the group keeps what it
      // showed, or stays hidden (FE-23/D9). A first read that failed reads
      // as none, so the rail's skeleton does not wait forever.
      if (
        latest.get(project) === mine &&
        get().byProject[project] === undefined
      )
        set((state) => ({
          byProject: { ...state.byProject, [project]: [] },
        }));
    }
  },

  loadCodexUsage: async (project) => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    const mine = (usageLatest.get(project) ?? 0) + 1;
    usageLatest.set(project, mine);
    usageAt.set(project, Date.now());
    usageDue.delete(project);
    const answers = claudeAnswers;
    try {
      const usage = await surface.codexUsage(project);
      if (usageLatest.get(project) !== mine) return;
      // Unchanged: keep the old objects, so nothing redraws.
      set((state) => {
        const quota = sameJson(state.codexQuota, usage.quota)
          ? state.codexQuota
          : usage.quota;
        const claude =
          answers !== claudeAnswers ||
          claudeRefresh ||
          olderAttempt(usage.claude ?? null, state.claudeUsage) ||
          sameJson(state.claudeUsage, usage.claude ?? null)
            ? state.claudeUsage
            : (usage.claude ?? null);
        const opencode = sameJson(state.opencodeUsage, usage.opencode ?? null)
          ? state.opencodeUsage
          : (usage.opencode ?? null);
        const goals = sameJson(state.codexGoals[project], usage.goals)
          ? state.codexGoals
          : { ...state.codexGoals, [project]: usage.goals };
        return quota === state.codexQuota &&
          claude === state.claudeUsage &&
          opencode === state.opencodeUsage &&
          goals === state.codexGoals
          ? state
          : {
              codexQuota: quota,
              claudeUsage: claude,
              opencodeUsage: opencode,
              codexGoals: goals,
            };
      });
    } catch {
      // Main answers empty rather than failing; a refused call keeps what
      // the rail showed.
    }
  },

  refreshCodexUsage: async (project, force) => {
    const surface = window.desktop?.terminal;
    if (!surface?.refreshCodexUsage) return;
    try {
      await surface.refreshCodexUsage(force);
    } catch {
      // Codex not there, or signed out: what the rollouts said stands.
    }
    await get().loadCodexUsage(project);
  },

  consumeCodexReset: async (project, creditId) => {
    const surface = window.desktop?.terminal;
    if (!surface?.consumeCodexReset)
      throw new Error("Codex resets are not available here.");
    try {
      return await surface.consumeCodexReset(creditId);
    } finally {
      await get().loadCodexUsage(project);
    }
  },
}));

/**
 * Run a Pull to its end, with its progress in the store, then list again what
 * it read (FE-112).
 *
 * NOTE: Subscribed before main is asked, so no progress is missed, and
 * unsubscribed once it answers: a late word belongs to no Pull here.
 */
async function runPull(
  project: string | null,
  agents: TerminalAgent[],
  start: (surface: DesktopTerminalApi) => Promise<AgentPullResult>,
): Promise<AgentPullEnd | null> {
  const { getState, setState } = useAgentSessions;
  const surface = window.desktop?.terminal;
  if (!surface || getState().pulling || agents.length === 0) return null;
  setState({
    pulling: {
      project,
      agents,
      progress: {},
      reading: project,
      cancelling: false,
    },
    lastPull: null,
  });
  const stop = surface.onAgentPullProgress((progress) =>
    setState((state) =>
      state.pulling
        ? {
            pulling: {
              ...state.pulling,
              progress: {
                ...state.pulling.progress,
                [`${progress.project}\n${progress.agent}`]: progress,
              },
              reading: progress.project,
            },
          }
        : {},
    ),
  );
  let pulled = 0;
  let error: string | null = null;
  try {
    pulled = (await start(surface)).pulled;
  } catch (failure) {
    error = ipcMessage(failure, "Could not pull the sessions.");
  } finally {
    stop();
  }
  const ended = getState().pulling;
  const finals = Object.values(ended?.progress ?? {});
  const end: AgentPullEnd = {
    project,
    agents,
    pulled,
    cancelled:
      Boolean(ended?.cancelling) ||
      finals.some((entry) => entry.phase === "cancelled"),
    failed: [
      ...new Set(
        finals
          .filter((entry) => entry.phase === "failed")
          .map((entry) => entry.agent),
      ),
    ],
    error,
  };
  setState({ pulling: null, lastPull: end });
  // What it read, listed again: the project, or every one it reached that
  // the rail has listed. Another is listed when it is opened.
  const listed = getState().byProject;
  const read = project
    ? [project]
    : [...new Set(finals.map((entry) => entry.project))].filter(
        (key) => key in listed,
      );
  for (const key of read) void getState().load(key);
  return end;
}
