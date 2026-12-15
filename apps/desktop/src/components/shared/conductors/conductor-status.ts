import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { create } from "zustand";
import type { ConductorStopPreview } from "#/../shared/conductor-sessions";
import type { OrchestrationRun, TeamLead } from "#/../shared/orchestration";
import {
  proposalRun,
  useProposalEdits,
} from "#/components/features/orchestration/orchestration-panel.store";
import type { MentionDot } from "#/components/shared/conversation/composer";
import { liveRun, useOrchestrationRuns } from "#/hooks/use-orchestration-runs";
import { useSessionListing } from "#/hooks/use-session-listing";
import { conductorConversation } from "#/lib/conductors";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { awaitingKey, useAwaiting } from "#/stores/awaiting";
import { useChatEngines } from "#/stores/chat-engines";
import { useNewChats } from "#/stores/new-chats";

/**
 * Where a conductor stands, as its dot says it (FE-95/D4).
 *
 * - `needs-you`: its conversation waits on a permission, its proposal on
 *   approval, a run under it is paused or waits on a scope, or a session it
 *   started waits on the person.
 * - `working`: its conversation is answering, a run under it is going, or
 *   a session it started is working: those are never rows under Sessions
 *   either, so its dot stays lit while they research or build (FE-128).
 * - `running`: between turns, with background jobs still going (Claude
 *   only): its conversation is never a row under Sessions, so this row is
 *   the rail's only sign of them.
 * - `done`: idle, but its last turn or run ended while it was not open, and
 *   it has not been opened since. Never from {@link useConductorStatuses}:
 *   the rail lays it over `idle` ({@link useFinishedConductors}).
 * - `idle`: none of these.
 */
export type ConductorState =
  | "idle"
  | "working"
  | "running"
  | "needs-you"
  | "done";

/**
 * The conductors that finished while nobody was looking, by
 * `project:conductor`, until each is opened.
 *
 * Without it the dot just went out when a conductor finished, and a
 * conductor left working in the background read the same as one never
 * started. In memory: after a restart nothing is "just finished".
 */
export const useFinishedConductors = create<{
  keys: ReadonlySet<string>;
  mark: (key: string) => void;
  clear: (key: string) => void;
}>((set, get) => ({
  keys: new Set(),
  mark: (key) => {
    if (get().keys.has(key)) return;
    set({ keys: new Set(get().keys).add(key) });
  },
  clear: (key) => {
    if (!get().keys.has(key)) return;
    const keys = new Set(get().keys);
    keys.delete(key);
    set({ keys });
  },
}));

export interface ConductorStatus {
  state: ConductorState;
  /** Why, in a few words, for the tooltip and screen readers. */
  reason: string;
  /** Its own conversation in this project; null before it has one. */
  conversation: string | null;
}

const IDLE: ConductorStatus = {
  state: "idle",
  reason: "Idle",
  conversation: null,
};

/**
 * The conversations of `project` that wait on a permission answer, from
 * the engine's events since the rail mounted.
 */
function useWaitingPermissions(project: string): ReadonlySet<string> {
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());
  // NOTE: Another project starts empty, reset while rendering: the last
  // one's waits never paint under the new project. Only the subscription is
  // an effect.
  const [waitingFor, setWaitingFor] = useState(project);
  if (waitingFor !== project) {
    setWaitingFor(project);
    setWaiting(new Set());
  }
  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!surface) return;
    return surface.onEvent((event) => {
      if (event.project !== project) return;
      if (event.type === "permission")
        setWaiting((current) => new Set(current).add(event.conversation));
      else if (
        event.type === "permission-done" ||
        (event.type === "state" && event.engine.state !== "running")
      )
        setWaiting((current) => {
          if (!current.has(event.conversation)) return current;
          const next = new Set(current);
          next.delete(event.conversation);
          return next;
        });
    });
  }, [project]);
  return waiting;
}

/**
 * The conductor conversations whose latest proposal waits on the user:
 * asked of main, on mount and whenever one goes idle.
 *
 * NOTE: Main answers only the proposal's id (`latestProposal`), never the
 * conversation: the proposal is the transcript's (FE-87), kept nowhere
 * else, and reading the whole transcript over IPC for one id cost a full
 * parse and copy of up to 32 MB per conductor per turn.
 */
function useWaitingProposals(
  project: string,
  conversations: readonly string[],
  leads: readonly TeamLead[],
  runs: readonly OrchestrationRun[],
): ReadonlySet<string> {
  const edits = useProposalEdits((state) => state.edits);
  // Each conversation's latest ready proposal id, or null.
  const [latest, setLatest] = useState<Record<string, string | null>>({});
  const key = conversations.join(",");
  // NOTE: Read through a ref, never a dependency: a list that changes
  // identity (a caller that builds it each render) re-read every transcript
  // on every render, and each answer rendered again (an idle main at 95%
  // CPU). A lead edited since is read with the next idle turn. Written once
  // the render commits, before the effect below reads it.
  const leadsRef = useRef(leads);
  useLayoutEffect(() => {
    leadsRef.current = leads;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the list.
  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!surface || conversations.length === 0) return;
    let gone = false;
    const read = (id: string) =>
      surface
        .latestProposal(project, id, leadsRef.current)
        .then((value) => {
          if (gone) return;
          // The same answer keeps the same object: a new one renders the
          // rail again, which must not be what asks for the next read.
          setLatest((current) =>
            id in current && current[id] === value
              ? current
              : { ...current, [id]: value },
          );
        })
        .catch(() => {});
    for (const id of conversations) void read(id);
    const off = surface.onEvent((event) => {
      if (
        event.type === "state" &&
        event.project === project &&
        event.engine.state === "idle" &&
        conversations.includes(event.conversation)
      )
        void read(event.conversation);
    });
    return () => {
      gone = true;
      off();
    };
  }, [project, key]);
  return useMemo(() => {
    const waiting = new Set<string>();
    for (const [id, proposal] of Object.entries(latest)) {
      if (
        proposal &&
        !proposalRun(proposal, edits, runs) &&
        !edits[proposal]?.cancelled
      )
        waiting.add(id);
    }
    return waiting;
  }, [latest, edits, runs]);
}

/** Every conductor's status in `project`, by its id. */
export function useConductorStatuses(
  project: string,
  conductors: readonly TeamLead[],
): Record<string, ConductorStatus> {
  const sessions = useAgentSessions((state) => state.byProject[project]);
  const live = useAgentSessions((state) => state.live);
  const started = useNewChats((state) => state.started);
  const starting = useNewChats((state) => state.starting[project]);
  const runs = useOrchestrationRuns(project);
  const permissions = useWaitingPermissions(project);
  const awaiting = useAwaiting((state) => state.byKey);
  // Listed once one of its engines runs or waits on the person: the
  // statuses map those onto conversations through it. With none, every
  // status reads idle, listed or not.
  useSessionListing(project);

  // NOTE: Keyed on the ids, not the list: `conversations` follows `own`, so
  // a list built afresh each render must not make a new one each render.
  const ids = conductors.map((conductor) => conductor.id).join("\n");
  const own = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const id of ids ? ids.split("\n") : [])
      out[id] = conductorConversation(sessions, started, project, id);
    return out;
  }, [ids, sessions, started, project]);
  const conversations = useMemo(
    () => Object.values(own).filter((id): id is string => id !== null),
    [own],
  );
  const proposals = useWaitingProposals(
    project,
    conversations,
    conductors,
    runs,
  );

  const out: Record<string, ConductorStatus> = {};
  for (const conductor of conductors) {
    const conversation = own[conductor.id] ?? null;
    const session = conversation
      ? sessions?.find((entry) => entry.id === conversation)
      : undefined;
    const mine = runs.filter((run) => run.teamLead === conductor.id);
    // Only its current conversation's runs can wait on the person: the
    // panel draws no other (`run.lead`), so a run left paused under a reset
    // conversation would keep the dot red with nothing to answer.
    const current = mine.filter(
      (run) => conversation !== null && run.lead === conversation,
    );
    const paused = current.some((run) => run.status === "paused");
    const scope = current.some(
      (run) =>
        liveRun(run) &&
        run.tasks.some((task) => (task.scopeApproval?.length ?? 0) > 0),
    );
    const asking = conversation !== null && permissions.has(conversation);
    const proposing = conversation !== null && proposals.has(conversation);
    const answering =
      starting?.conductor === conductor.id ||
      (conversation !== null &&
        ((session ? (live[agentKey(session)] ?? session.working) : false) ||
          (!session && conversation in started)));
    const running = mine.some((run) => run.status === "active");
    // The sessions it started: hidden from the Sessions rail, so its dot
    // speaks for them, as their own rows would (ConductorSessions).
    let launchedWaiting = false;
    let launchedWorking = 0;
    // Background tasks a launched session's finished turn left running: not
    // a turn working, so they read as running, never as working.
    let launchedBackground = 0;
    for (const entry of sessions ?? []) {
      if (entry.launchedBy?.conductor !== conductor.id) continue;
      if (awaiting[awaitingKey(project, entry.id)]) launchedWaiting = true;
      else if (live[agentKey(entry)] ?? entry.working) launchedWorking += 1;
      else if (entry.agent === "claude")
        launchedBackground += entry.background.running;
    }
    // Its own background tasks still running, and those of the sessions it
    // started; only Claude counts them (FE-42/D1).
    const background =
      (session?.agent === "claude" ? session.background.running : 0) +
      launchedBackground;
    if (asking || proposing || paused || scope || launchedWaiting)
      out[conductor.id] = {
        state: "needs-you",
        reason: asking
          ? "Waiting for a permission"
          : proposing
            ? "A proposal waits for your approval"
            : paused
              ? "A run is paused"
              : scope
                ? "A worker waits for a wider scope"
                : "A session it started waits for you",
        conversation,
      };
    else if (answering || running || launchedWorking > 0)
      out[conductor.id] = {
        state: "working",
        reason: answering
          ? "Working"
          : running
            ? "Running workers"
            : `${launchedWorking} session${launchedWorking === 1 ? "" : "s"} working`,
        conversation,
      };
    else if (background > 0)
      out[conductor.id] = {
        state: "running",
        reason: `${background} background job${background === 1 ? "" : "s"}`,
        conversation,
      };
    else out[conductor.id] = { ...IDLE, conversation };
  }
  return out;
}

/**
 * A conductor's dot in the Assistant's `@` list (FE-228/D18): working or
 * running is running, needing the person is waiting, no conversation yet is
 * unopened, the rest is idle.
 */
export function mentionDot(status: ConductorStatus | undefined): MentionDot {
  if (!status) return "unopened";
  if (status.state === "needs-you") return "waiting";
  if (status.state === "working" || status.state === "running")
    return "running";
  return status.conversation === null ? "unopened" : "idle";
}

/**
 * What Stop on each conductor's row would end now, by its id: its
 * conversations, the sessions it started and the run it leads, as main
 * counts them. Read again whenever the project's chat engines, their turns
 * or its runs change, and on `refresh`.
 *
 * NOTE: Main's answer, not worked out here: an earlier conversation still
 * running after a Reset is known to main alone.
 */
export function useConductorStops(
  project: string,
  conductors: readonly TeamLead[],
): {
  stops: Record<string, ConductorStopPreview>;
  refresh: () => void;
} {
  const [stops, setStops] = useState<Record<string, ConductorStopPreview>>({});
  const [tick, setTick] = useState(0);
  const alive = useChatEngines((state) => state.alive[project]);
  const runs = useOrchestrationRuns(project);
  const ids = conductors.map((lead) => lead.id).join("\n");
  const aliveKey = alive?.join("\n") ?? "";
  // What a run's Stop would say changes with its status and its workers.
  const runsKey = runs
    .map(
      (run) =>
        `${run.id}:${run.status}:${run.tasks.filter((task) => task.status === "running").length}`,
    )
    .join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the keys stand for the lists, `tick` for a refresh.
  useEffect(() => {
    const surface = window.desktop?.conductors;
    if (!surface || !ids) {
      setStops({});
      return;
    }
    let gone = false;
    void Promise.all(
      ids.split("\n").map((id) =>
        surface
          .stopPreview(project, id)
          .then((preview) => [id, preview] as const)
          .catch(() => null),
      ),
    ).then((entries) => {
      if (gone) return;
      const next: Record<string, ConductorStopPreview> = {};
      for (const entry of entries) if (entry) next[entry[0]] = entry[1];
      setStops(next);
    });
    return () => {
      gone = true;
    };
  }, [project, ids, aliveKey, runsKey, tick]);
  const refresh = useCallback(() => setTick((value) => value + 1), []);
  // A new conversation is bound to its conductor only once its engine
  // runs, so the alive list alone can be read too early: each turn's start
  // and end are read again.
  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!surface) return;
    return surface.onEvent((event) => {
      if (event.type === "state" && event.project === project) refresh();
    });
  }, [project, refresh]);
  return { stops, refresh };
}
