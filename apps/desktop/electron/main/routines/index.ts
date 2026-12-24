// Routines in main (FE-99): the scheduler, the runner and the page's IPC.
//
// - The scheduler ticks every 30 s and on a wake from sleep. A routine
//   is due once its stored `nextRunAt` has passed; `planSlots` (pure, in
//   `slots.ts`) turns the slots since then into at most one run and a list
//   of skipped ones, and gives the next slot.
// - A run is a fresh headless conversation (Claude or Codex) started through
//   the chat's engines, named `Routine: <name>` on the rail. At most
//   ROUTINE_MAX_CONCURRENT run at once across the app; the rest wait as
//   `queued`. One routine never has two runs going.
// - Its end is heard from the chat's own events (`routines.onEvent`,
//   called beside the conductor's in `conversation/index.ts`). A last answer
//   of exactly NOTHING_TO_REPORT archives the conversation quietly; any
//   other end notifies.
// - A run's engine is gone once the app quits: a run left `running` or
//   `queued` by an earlier process is closed as `failed` at start.
// - A self-paced `loop` (FE-172) has no slots: a due `nextRunAt` queues one
//   run. Its process gets the schedule_next / schedule_stop tools
//   (`routineLoop`, through the conductor sessions' control channel); the
//   run's end sets `nextRunAt` from what the agent asked, else the loop's
//   default, or turns the routine off on a stop.
// - Guardrails (FE-234): caps on save, and when a run is planned Pause all,
//   the agent's quota pause, the run window and the hourly cap skip it with a
//   `skipReason`, never retried. An unattended run is read-only unless its
//   routine allows writes, and Sonnet at most.
// - BE-68: the first skip outside the window is notified, and 3 failures in a
//   row turn the routine off.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { app, powerMonitor } from "electron";
import { assistantRoutineKind } from "../../../shared/assistant";
import { permissionInFolder } from "../../../shared/autonomy";
import type {
  SessionInputs,
  SessionResults,
} from "../../../shared/conductor-sessions";
import type {
  ComposerSettings,
  ConversationAgent,
  ConversationEvent,
  EngineState,
  Permission,
  PermissionRequest,
  Turn,
} from "../../../shared/conversation";
import {
  type AllowedCommand,
  afterRoutineRun,
  checkRoutineInput,
  NOTHING_TO_REPORT,
  parseAllowCommand,
  quotaPauseOf,
  quotaPauseText,
  ROUTINE_APPROVAL_EXPIRY_MINUTES,
  ROUTINE_CAPS,
  ROUTINE_ERROR_CODES,
  ROUTINE_FAILURE_PAUSE_TEXT,
  ROUTINE_MAX_CONCURRENT,
  ROUTINE_QUOTA_AGENTS,
  ROUTINE_QUOTA_WINDOWS,
  ROUTINE_RUNS_KEPT,
  type Routine,
  type RoutineAgent,
  type RoutineInput,
  type RoutineQuotaPause,
  type RoutineRun,
  type RoutineRunStatus,
  type RoutineSkipReason,
  type RoutinesChange,
  type RoutinesPauseState,
  type RoutineTokens,
  type RoutineTrigger,
  routineError,
  routinePausedReason,
  routineRunAgent,
  routineRunPrompt,
  routinesChannels,
  tellsSkip,
} from "../../../shared/routines";
import { AGENT_NAME_MAX } from "../../../shared/terminal";
import type { SessionStore } from "../../session-store";
import { routineInstance } from "../accounts/instances";
import { trust as projectTrust } from "../agent-setup";
import { setRoutineAdmin } from "../assistant/routine-tools";
import { sharedEngines } from "../conversation/engine";
import type { Outgoing } from "../conversation/queue";
import { assertHarnessEnabled, isHarnessEnabled } from "../harness/enabled";
import { broadcast, handle } from "../ipc";
import { notify } from "../notifications";
import { onEngineResult } from "../orchestration/engine-tap";
import {
  createWorktree,
  hasChanges,
  removeWorktree,
  type WorkerCheckout,
} from "../orchestration/git";
import { NEAR_LIMIT_PERCENT } from "../orchestration/quota";
import { knownProject, terminalFolder } from "../projects";
import {
  conductorConversationsIn,
  nameConversation,
  registerAgentSession,
  sessionStore,
} from "../terminal";
import { archiveAgentTranscript } from "../terminal/agent-archive";
import { runCodex, usageWindowsOf } from "../terminal/usage";
import { agentHomeDir } from "../test-seams";
import { alwaysAsks, isAllowedAsk, isReadOnlyAsk } from "./read-only";
import {
  deferredOnce,
  inRunWindow,
  keptMove,
  minGapMinutes,
  nextSlot,
  nextSlotInWindow,
  planSlots,
  scheduleError,
} from "./slots";

export { nextSlot, ON_TIME_MS, planSlots, type SlotPlan } from "./slots";

/** How often the scheduler looks for due slots. */
const TICK_MS = 30_000;

/** Why a run left by an earlier process, or cut by a quit, failed. */
const QUIT_ERROR = "Lanework quit before the run ended.";

// ── Store ───────────────────────────────────────────────────────────────────

/** Set at quit: nothing new starts after it. */
let closed = false;

/**
 * Lanework's session store (`lw.db`): the one handle main shares.
 *
 * @throws Once the app is quitting.
 */
function store(): SessionStore {
  return sessionStore();
}

function changed(project: string, routineId: string): void {
  broadcast(routinesChannels.changed, {
    project,
    routineId,
  } satisfies RoutinesChange);
}

// ── Runs going on ───────────────────────────────────────────────────────────

interface Live {
  runId: string;
  routine: Routine;
  /** Its native conversation, once known. */
  conversation: string | null;
  /**
   * The project's id, as the engines, the rail and the chat key it; null
   * until resolved. The routine itself keeps the slug the page gave.
   */
  key: string | null;
  /** The project's folder: the git root a worktree is made from. */
  root: string | null;
  /** Where the agent works: the project's folder or the worktree. */
  folder: string | null;
  tree: (WorkerCheckout & { branch: string }) | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** Its turn was seen running: an idle after that is its end. */
  working: boolean;
  /** The last text the agent wrote, from the `turn` events. */
  lastText: string;
  timedOut: boolean;
  /**
   * Why the turn failed though its engine went back to idle: Claude refused
   * it for a sign-in to redo (`claude-auth`). Told before the idle.
   */
  failure: string | null;
  /** Its routine was deleted: nothing is recorded or told. */
  removed: boolean;
  /** A built-in routine's run (FE-206): its conversation is not its own. */
  builtin: boolean;
  ending: boolean;
  /**
   * What the agent last asked of a self-paced loop (FE-172): the next run
   * in `minutes`, or no more runs. Null: the loop's default.
   */
  pace:
    | { kind: "next"; minutes: number; reason: string | null }
    | { kind: "stop"; reason: string | null }
    | null;
  /** Its turns' tokens so far (FE-177); null until a turn tells some. */
  tokens: RoutineTokens | null;
  /** Its turns' cost so far in USD; null until a turn tells one. */
  costUSD: number | null;
  /**
   * FE-234/D7a: nobody answers its asks, so the guards apply: an ordinary
   * run and the Assistant's brief and wrap (their own sessions, BE-37). Not
   * a conductor's routine: hidden turns in a chat the user answers in.
   */
  unattended: boolean;
  /** FE-234/D7a: a read is allowed, any other ask is answered no. */
  readOnly: boolean;
  /** FE-234/D7a: an ask is allowed unless it is one that always asks. */
  autoAllow: boolean;
  /** Ids of the permission requests still open, for the 30 minute expiry. */
  asking: Set<string>;
  approvalTimer: ReturnType<typeof setTimeout> | null;
}

/** Run id → the run going on. */
const live = new Map<string, Live>();

// ── Built-in routines (FE-206) ──────────────────────────────────────────────

/**
 * Routines a feature runs in a conversation of its own (the project
 * Assistant's morning brief and evening wrap; a conductor's routines,
 * FE-211), instead of a fresh headless one. They are listed, scheduled,
 * timed out and turned off like any other; their conversation is never
 * closed, archived or moved to a worktree.
 */
export interface BuiltinRoutines {
  /** Whether `routine` is one of them. */
  owns(routine: Routine): boolean;
  /**
   * Provisioned by the feature, so never deleted, only turned off (the
   * Assistant's); a conductor's routines are the user's to delete.
   */
  permanent: boolean;
  /**
   * Start a run of `routine` in the conversation it targets. `attach` names
   * that conversation before anything is sent, so its first events are
   * heard as the run's.
   *
   * @throws With why it could not start; the run fails with it.
   */
  start(
    routine: Routine,
    runId: string,
    attach: (project: string, conversation: string, folder: string) => void,
  ): Promise<EngineState>;
  /**
   * What a run's notification says of `answer`, when not the answer itself
   * (the wrap's answer opens with blocks main takes out, BE-37).
   */
  notice?(routine: Routine, answer: string): string;
  /**
   * The conversation a run's notification opens, when not the run's own;
   * null sends none. The Assistant's runs are archived when they end, so
   * theirs opens the Assistant's chat.
   */
  noticeTarget?(routine: Routine): Promise<string | null>;
  /** A run ended: how, and the agent's last answer. */
  ended(
    routine: Routine,
    run: {
      runId: string;
      status: RoutineRunStatus;
      answer: string;
      project: string | null;
      conversation: string | null;
    },
  ): void;
}

let builtins: readonly BuiltinRoutines[] = [];

/** Hand the routines their built-in kinds (FE-206, FE-211); [] takes them back. */
export function setBuiltinRoutines(next: readonly BuiltinRoutines[]): void {
  builtins = next;
}

/** The kind that runs `routine` in a conversation of its own, if one does. */
const ownerOf = (routine: Routine) =>
  builtins.find((owner) => owner.owns(routine)) ?? null;

const isBuiltin = (routine: Routine) => ownerOf(routine) !== null;

/** A routine by id, or null. */
export function routineById(id: string): Routine | null {
  return store().getRoutine(id);
}

/**
 * Make a built-in routine unless one with its id is stored: what is stored
 * wins, so the person's edits and their Off stay.
 *
 * @throws When the input does not check.
 */
export function provideRoutine(
  project: string,
  id: string,
  input: RoutineInput,
): Routine {
  const found = store().getRoutine(id);
  if (found) return found;
  const checked = checkRoutineInput(input);
  const refused = checked ? scheduleError(checked) : "it is not complete";
  if (!checked || refused)
    throw new Error(`A built-in routine does not check: ${refused}`);
  const now = new Date();
  const at = now.toISOString();
  const routine = scheduled(
    {
      ...checked,
      id,
      project,
      nextRunAt: null,
      createdAt: at,
      updatedAt: at,
    },
    now,
  );
  store().saveRoutine(routine);
  changed(project, routine.id);
  return routine;
}

/**
 * Set a stored routine's schedule, zone and whether it is on, the rest
 * kept, as the page's update does.
 *
 * @throws When there is no such routine, or the schedule does not parse.
 */
export function rescheduleRoutine(
  id: string,
  patch: Pick<RoutineInput, "schedule" | "timezone" | "enabled">,
): Routine {
  const before = existing(id);
  const {
    id: _id,
    project,
    nextRunAt: _next,
    createdAt,
    updatedAt: _u,
    ...rest
  } = before;
  const input = inputArg({ ...rest, ...patch });
  const now = new Date();
  const routine = scheduled(
    {
      ...input,
      ...bookkeepingOf(before, input.enabled, input.schedule),
      id,
      project,
      nextRunAt: null,
      createdAt,
      updatedAt: now.toISOString(),
    },
    now,
  );
  store().saveRoutine(routine);
  changed(project, id);
  return routine;
}
/** `project\0conversation` → run id, for the chat's events. */
const byConversation = new Map<string, string>();
/**
 * Conversation → the worktree it ran in, for every worktree run the
 * history holds: the chat reads its transcript from there.
 */
const runFolders = new Map<string, string>();

const keyOf = (project: string, conversation: string) =>
  `${project}\0${conversation}`;

/** The last text block of an assistant turn, trimmed; "" when none. */
function lastTextOf(turn: Turn): string {
  if (turn.role !== "assistant") return "";
  for (let at = turn.blocks.length - 1; at >= 0; at--) {
    const block = turn.blocks[at];
    if (block?.type === "text" && block.text.trim()) return block.text.trim();
  }
  return "";
}

/**
 * The agent's final answer: the turn's result as the engine told it, else
 * the newest assistant text the engine holds.
 */
function finalAnswer(run: Live): string {
  if (run.lastText) return run.lastText;
  const engines = sharedEngines();
  const turns =
    run.conversation && engines
      ? (engines.pending(run.key ?? run.routine.project, run.conversation)
          ?.turns ?? [])
      : [];
  for (let at = turns.length - 1; at >= 0; at--) {
    const turn = turns[at];
    if (turn?.role === "assistant") {
      const text = lastTextOf(turn);
      if (text) return text;
    }
  }
  return "";
}

function oneLine(text: string, max = 160): string {
  const line = text.split("\n").find((entry) => entry.trim()) ?? "";
  const trimmed = line.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

async function notifyEnd(
  run: Live,
  status: RoutineRunStatus,
  detail: string,
  paused = false,
): Promise<void> {
  const owner = run.builtin ? ownerOf(run.routine) : null;
  const conversation = owner?.noticeTarget
    ? await owner.noticeTarget(run.routine).catch(() => null)
    : run.conversation;
  // A pause is told even when the run never got a conversation.
  if (!conversation && !paused) return;
  const { project: found } = await knownProject(run.routine.project);
  const name = run.routine.name;
  const title = paused
    ? `Routine paused: ${name}`
    : status === "succeeded"
      ? `Routine: ${name}`
      : status === "timed_out"
        ? `Routine timed out: ${name}`
        : `Routine failed: ${name}`;
  await notify({
    kind: "routines",
    title,
    body: paused
      ? `${ROUTINE_FAILURE_PAUSE_TEXT}. Turn it on to try again.`
      : oneLine(detail) || "Finished.",
    target: {
      kind: "session",
      slug: found.slug,
      conversation: conversation ?? "",
    },
  });
}

/**
 * End a run: record how it went, tidy its conversation and worktree, tell
 * the person, and start what waits.
 *
 * @param error Why it failed, when it did.
 */
async function finish(run: Live, error: string | null): Promise<void> {
  if (run.ending) return;
  run.ending = true;
  if (run.timer) clearTimeout(run.timer);
  run.timer = null;
  if (run.approvalTimer) clearTimeout(run.approvalTimer);
  run.approvalTimer = null;
  const { project } = run.routine;
  const answer = finalAnswer(run);
  const status: RoutineRunStatus = run.timedOut
    ? "timed_out"
    : error !== null
      ? "failed"
      : answer === NOTHING_TO_REPORT
        ? "nothing_to_report"
        : "succeeded";
  const engines = sharedEngines();
  // NOTE: Its engine stays warm for a follow-up only in the project's own
  // folder: a worktree is about to go, and an archived conversation is
  // done. A built-in run's conversation is never the run's to close.
  if (
    !run.builtin &&
    run.conversation &&
    engines &&
    (run.tree || status !== "succeeded")
  )
    await engines.close(run.key ?? project, run.conversation).catch(() => {});
  // NOTE: Antigravity keeps no archive: its quiet run stays listed.
  if (
    !run.builtin &&
    status === "nothing_to_report" &&
    run.routine.agent !== "antigravity" &&
    run.conversation &&
    run.folder &&
    !closed
  )
    await archiveAgentTranscript(
      agentHomeDir(),
      run.folder,
      run.routine.agent,
      run.conversation,
      runCodex,
      store(),
    ).catch((cause: unknown) =>
      console.warn("Unable to archive a routine's conversation", cause),
    );
  if (run.tree && run.root) {
    // NOTE: A worktree the agent changed is kept, branch and all: removing
    // it would throw its work away. The run's row names it.
    const changedFiles = await hasChanges(run.tree, run.tree.baseline).catch(
      () => true,
    );
    if (!changedFiles)
      await removeWorktree(run.root, run.tree.path, run.tree.branch).catch(
        () => {},
      );
  }
  live.delete(run.runId);
  if (run.conversation)
    byConversation.delete(keyOf(run.key ?? project, run.conversation));
  if (run.builtin && !run.removed)
    try {
      ownerOf(run.routine)?.ended(run.routine, {
        runId: run.runId,
        status,
        answer,
        project: run.key,
        conversation: run.conversation,
      });
    } catch (cause) {
      console.warn("A built-in routine's end failed", cause);
    }
  if (!run.removed && !closed) {
    const endedAt = new Date();
    store().updateRoutineRun(run.runId, {
      status,
      endedAt: endedAt.toISOString(),
      error: run.timedOut
        ? `Stopped after ${run.routine.timeoutMinutes} minutes.`
        : error,
      ...(run.pace?.reason ? { note: run.pace.reason } : {}),
      tokens: run.tokens,
      costUSD: run.costUSD,
      approvalExpiresAt: null,
    });
    reschedule(run, endedAt);
    const notice = countRun(run.routine.id, status, endedAt);
    changed(project, run.routine.id);
    if (notice !== "none") {
      const owner = run.builtin ? ownerOf(run.routine) : null;
      const said = owner?.notice ? owner.notice(run.routine, answer) : answer;
      void notifyEnd(run, status, error ?? said, notice === "paused").catch(
        () => {},
      );
    }
  }
  pump();
}

/**
 * Count a finished run of routine `id` and turn it off on the third failure
 * in a row (BE-68/D9). Returns what to notify.
 */
function countRun(
  id: string,
  status: RoutineRunStatus,
  endedAt: Date,
): "end" | "paused" | "none" {
  const current = store().getRoutine(id);
  if (!current) return "none";
  const { failures, pause, notice } = afterRoutineRun(current, status);
  if (pause || failures !== (current.failures ?? 0))
    store().saveRoutine({
      ...current,
      failures,
      ...(pause
        ? {
            enabled: false,
            nextRunAt: null,
            updatedAt: endedAt.toISOString(),
          }
        : {}),
    });
  return notice;
}

/**
 * What an edit keeps of `before`'s bookkeeping (BE-68): turning it on starts
 * its failure count over, and a one-off keeps its moved time while its set
 * time stays as it was.
 */
function bookkeepingOf(
  before: Routine,
  enabled: boolean,
  schedule: Routine["schedule"],
): Pick<Routine, "failures" | "skipNotified" | "movedTo"> {
  return {
    failures: enabled && !before.enabled ? 0 : (before.failures ?? 0),
    skipNotified: before.skipNotified ?? false,
    movedTo: keptMove(before, schedule),
  };
}

/**
 * After a run of a self-paced loop (FE-172): turn it off on a stop, else
 * set its next run from `endedAt`, by what the agent asked or the loop's
 * default. A failed or timed-out run paces the loop all the same, so one
 * bad run does not end it.
 *
 * NOTE: Read from the store, not the run's copy: the person may have
 * edited, turned off or deleted the routine while the run went.
 */
function reschedule(run: Live, endedAt: Date): void {
  const current = store().getRoutine(run.routine.id);
  if (current?.schedule.kind !== "loop") return;
  if (run.pace?.kind === "stop") {
    store().saveRoutine({
      ...current,
      enabled: false,
      nextRunAt: null,
      updatedAt: endedAt.toISOString(),
    });
    return;
  }
  // Turned off meanwhile (or a manual run of an off loop): stays off.
  if (!current.enabled) return;
  // NOTE: The agent may ask for less than the floor (the contract's loop
  // minimum is 5); the hard cap is ROUTINE_CAPS.minIntervalMinutes.
  const minutes = Math.max(
    run.pace?.minutes ?? current.schedule.minutes,
    ROUTINE_CAPS.minIntervalMinutes,
  );
  store().setRoutineNextRun(
    current.id,
    new Date(endedAt.getTime() + minutes * 60_000).toISOString(),
  );
}

/** Hear the conversation `run` started, from here on. */
function attach(run: Live, conversation: string): void {
  run.conversation = conversation;
  byConversation.set(
    keyOf(run.key ?? run.routine.project, conversation),
    run.runId,
  );
}

/** Whether `engine` says the turn is over. */
function ended(engine: EngineState): boolean {
  return engine.state === "idle" || engine.state === "error";
}

/** The run's turn ended with `engine` (an idle or an error). */
function endedWith(run: Live, engine: EngineState): void {
  // NOTE: A refused turn leaves the engine idle, not in error: a sign-in
  // that ran out, a turn the CLI says failed, or a prompt still held in its
  // queue is a failed run all the same, never a quiet "succeeded".
  const held = "queue" in engine ? engine.queue?.find((m) => m.error) : null;
  void finish(
    run,
    engine.state === "error"
      ? engine.message
      : (run.failure ?? held?.error ?? null),
  );
}

/**
 * Start queued run `runId` of `routine`. Synchronous up to its first
 * await, so {@link pump} counts it at once.
 */
function launch(routine: Routine, runId: string): void {
  const run: Live = {
    runId,
    routine,
    conversation: null,
    key: null,
    root: null,
    folder: null,
    tree: null,
    timer: null,
    working: false,
    lastText: "",
    timedOut: false,
    removed: false,
    builtin: isBuiltin(routine),
    ending: false,
    failure: null,
    pace: null,
    tokens: null,
    costUSD: null,
    unattended: false,
    readOnly: false,
    autoAllow: false,
    asking: new Set(),
    approvalTimer: null,
  };
  // NOTE: The Assistant's brief and wrap (BE-37) run in sessions of their
  // own; of the built-ins only those are unattended.
  const own = assistantRoutineKind(routine.id) !== null;
  run.unattended = !run.builtin || own;
  run.readOnly = own && !routine.allowWrites;
  live.set(runId, run);
  store().updateRoutineRun(runId, {
    status: "running",
    startedAt: new Date().toISOString(),
  });
  changed(routine.project, routine.id);
  // Armed before the start: a worktree or a slow CLI counts too.
  run.timer = setTimeout(() => {
    run.timedOut = true;
    void finish(run, null);
  }, routine.timeoutMinutes * 60_000);
  void start(run).catch((error: unknown) =>
    finish(run, error instanceof Error ? error.message : String(error)),
  );
}

async function start(run: Live): Promise<void> {
  const { routine } = run;
  const { agent } = routine;
  const engines = sharedEngines();
  if (!engines) throw new Error("Conversations are not ready yet.");
  // FE-206: a built-in routine runs in its own target conversation.
  const owner = run.builtin ? ownerOf(routine) : null;
  if (owner) return startBuiltin(run, owner);
  // FE-202: a run on a disabled harness fails with why, before any
  // worktree is made.
  assertHarnessEnabled(agent);
  // NOTE: The page names the project by slug, but the engines, the rail and
  // the chat key a project by its id: a run started under the slug was a
  // conversation no rail listed and no chat could answer (its permission
  // prompts went unseen and the run hung).
  const { project: found } = await knownProject(routine.project);
  // As the page's `useProjectKey`: the id, or the slug of a project with none.
  const project = found.id ?? found.slug;
  run.key = project;
  const root = await terminalFolder(project);
  if (!root) throw new Error("This project has no folder here.");
  run.root = root;
  run.folder = root;
  if (routine.workspace === "worktree") {
    const branch = `lanework/routine/${run.runId}`;
    const path = join(
      app.getPath("userData"),
      "routines",
      "worktrees",
      run.runId,
    );
    const tree = await createWorktree(root, path, branch);
    run.tree = { ...tree, branch };
    run.folder = tree.path;
    // Timed out or deleted while git made it: nobody will tidy it but us.
    if (run.ending) {
      await removeWorktree(root, tree.path, branch).catch(() => {});
      return;
    }
    store().updateRoutineRun(run.runId, { worktree: tree.path });
  }
  const folder = run.folder;
  // FE-173/D3: nobody watches a run, so a folder its CLI does not trust runs
  // Supervised. Read for the project's own folder: a worktree is a copy of
  // the same repository, and the CLI keeps no trust record for it. A read
  // that fails counts as untrusted.
  // NOTE: Lanework keeps no folder trust for Antigravity (BE-56), as for
  // OpenCode: its run takes the permission it was given. A read-only run
  // is Supervised anyway (`unattendedSettings`).
  const trusted =
    agent === "antigravity" ||
    (await projectTrust(routine.project)
      .then((found) => found[agent].trusted)
      .catch(() => false));
  const prompt = routineRunPrompt(routine);
  const settings = unattendedSettings(
    run,
    permissionInFolder(routine.settings.permission, trusted),
  );
  const out: Outgoing = {
    id: randomUUID(),
    text: prompt,
    attachments: [],
    content: [{ type: "text", text: prompt }],
    settings,
    // FE-172: a loop's process lists schedule_next / schedule_stop.
    routine: routine.schedule.kind === "loop",
  };
  // FE-197: the harness instance the routine runs on; its harness's default
  // until one is set for it (`instances:set-conversation`, kind `routine`).
  const instance = routineInstance(agent, routine.id);
  let engine: EngineState;
  if (agent === "claude") {
    // Heard before it starts: its first events come before start answers.
    attach(run, randomUUID());
    engine = await engines.start(
      project,
      run.conversation as string,
      folder,
      out,
      instance,
    );
  } else {
    const started = await engines.startNamed(
      agent,
      project,
      folder,
      out,
      null,
      instance,
    );
    attach(run, started.conversation);
    engine = started.engine;
  }
  // NOTE: Codex answers only once its turn is under way, so the `running`
  // event can come before `attach`: without this its idle would be missed
  // and the run would stay `running` until its timeout.
  if (engine.state === "running" || engine.state === "starting")
    run.working = true;
  const conversation = run.conversation as string;
  if (run.tree) runFolders.set(conversation, folder);
  if (run.ending) {
    // Ended while its CLI started: `finish` may have missed the engine.
    await engines.close(project, conversation).catch(() => {});
  } else {
    store().updateRoutineRun(run.runId, { conversation });
    changed(routine.project, routine.id);
  }
  // NOTE: A worktree run is registered without a folder: a folder here
  // would move the project's transcript watch onto the worktree.
  await registerAgentSession(
    project,
    agent,
    conversation,
    run.tree ? null : folder,
  ).catch(() => {});
  await nameConversation(
    agent,
    conversation,
    `Routine: ${routine.name}`.slice(0, AGENT_NAME_MAX).trim(),
  ).catch(() => {});
  // A turn that ended before it was heard (a quick Codex refusal).
  if (
    !run.ending &&
    ended(engine) &&
    !engines.pending(project, conversation)?.working
  )
    endedWith(run, engine);
}

/** Start a built-in routine's run through its owner (FE-206). */
async function startBuiltin(run: Live, owner: BuiltinRoutines): Promise<void> {
  const engine = await owner.start(
    run.routine,
    run.runId,
    (project, conversation, folder) => {
      run.key = project;
      run.root = folder;
      run.folder = folder;
      attach(run, conversation);
    },
  );
  const conversation = run.conversation;
  if (!conversation) throw new Error("The routine named no conversation.");
  if (engine.state === "running" || engine.state === "starting")
    run.working = true;
  if (!run.ending) {
    store().updateRoutineRun(run.runId, { conversation });
    changed(run.routine.project, run.routine.id);
  }
  const engines = sharedEngines();
  if (
    !run.ending &&
    ended(engine) &&
    !engines?.pending(run.key ?? run.routine.project, conversation)?.working
  )
    endedWith(run, engine);
}

/** Start queued runs, oldest first, while there is room. */
function pump(): void {
  if (closed) return;
  let queued: RoutineRun[];
  try {
    queued = store()
      .activeRoutineRuns()
      .filter((run) => run.status === "queued" && !live.has(run.id));
  } catch {
    return;
  }
  for (const run of queued) {
    if (live.size >= ROUTINE_MAX_CONCURRENT) return;
    const routine = store().getRoutine(run.routineId);
    if (!routine) continue;
    // A run queued before a pause began does not start under it.
    const paused = pausedReason(routine);
    if (paused) {
      store().updateRoutineRun(run.id, {
        status: "skipped",
        endedAt: new Date().toISOString(),
        error: skipText(routine, paused),
        skipReason: paused,
      });
      changed(routine.project, routine.id);
      continue;
    }
    launch(routine, run.id);
  }
}

/** Whether `routineId` has a run queued or going. */
function busy(routineId: string): boolean {
  return store()
    .activeRoutineRuns()
    .some((run) => run.routineId === routineId);
}

function newRun(
  routine: Routine,
  trigger: RoutineTrigger,
  scheduledFor: string,
  status: RoutineRunStatus,
  error: string | null = null,
  skipReason: RoutineSkipReason | null = null,
): RoutineRun {
  const over = status === "skipped";
  return {
    id: randomUUID(),
    routineId: routine.id,
    trigger,
    scheduledFor,
    startedAt: null,
    endedAt: over ? new Date().toISOString() : null,
    status,
    agent: routine.agent,
    conversation: null,
    worktree: null,
    error,
    skipReason,
    approvalExpiresAt: null,
    note: null,
    tokens: null,
    costUSD: null,
  };
}

// ── Guardrails (FE-234) ─────────────────────────────────────────────────────

/** The model an unattended run uses when its routine picked an Opus one. */
const ROUTINE_MODEL = "claude-sonnet-5-5";

/** The quota is read at most this often, however many ticks ask. */
const QUOTA_READ_MS = 60_000;

const HOUR_MS = 60 * 60_000;

/** Why a skipped run did not start, in the history's own words. */
const SKIP_TEXT: Record<RoutineSkipReason, string> = {
  missed: "Missed.",
  paused_all: "Pause all was on.",
  quota_paused: "Paused near a usage limit.",
  outside_hours: "Outside Monday to Friday, 08:00 to 19:00.",
  hourly_cap: `${ROUTINE_CAPS.runsPerHour} runs already started in the last hour.`,
};

/** The quota pauses, held in memory: a restart reads the quota again. */
const quotaPauses = new Map<RoutineAgent, RoutineQuotaPause>();
const quotaReadAt = new Map<RoutineAgent, number>();

/**
 * A conductor's routine → its chat's agent, as last resolved; null while the
 * conductor has no chat. Read before a run is planned.
 */
const chatAgents = new Map<string, ConversationAgent | null>();

/** Resolve the agent a conductor's routine runs on (BE-68/D1). */
async function resolveRunAgent(routine: Routine): Promise<void> {
  if (typeof routine.conductor !== "string") return;
  try {
    const { project: found } = await knownProject(routine.project);
    chatAgents.set(
      routine.id,
      routineRunAgent(
        routine,
        conductorConversationsIn(found.id ?? found.slug),
      ),
    );
  } catch {
    chatAgents.set(routine.id, null);
  }
}

/** The agent `routine`'s run is on; null for a conductor with no chat. */
function runAgentOf(routine: Routine): ConversationAgent | null {
  return typeof routine.conductor === "string"
    ? (chatAgents.get(routine.id) ?? null)
    : routine.agent;
}

/** A skipped run's line in the history: a quota skip names agent and window. */
function skipText(routine: Routine, reason: RoutineSkipReason): string {
  const agent = runAgentOf(routine);
  const quota =
    reason === "quota_paused"
      ? [...quotaPauses.values()].find((pause) => pause.agent === agent)
      : undefined;
  return quota ? `${quotaPauseText(quota)}.` : SKIP_TEXT[reason];
}

function pauseState(now = new Date()): RoutinesPauseState {
  return {
    pausedAll: store().routinesPausedAll(),
    quota: [...quotaPauses.values()],
    runsLastHour: store().countRoutineRunsStartedSince(
      new Date(now.getTime() - HOUR_MS).toISOString(),
    ),
  };
}

function pauseChanged(): void {
  try {
    broadcast(routinesChannels.pauseChanged, pauseState());
  } catch {
    // The store closed at quit: nobody is left to tell.
  }
}

/**
 * Runs started in the last hour plus those queued (about to start): what the
 * hourly cap counts, so a burst planned in one tick cannot pass it.
 */
function startedLastHour(now: Date): number {
  const since = new Date(now.getTime() - HOUR_MS).toISOString();
  return (
    store().countRoutineRunsStartedSince(since) +
    store()
      .activeRoutineRuns()
      .filter((run) => run.status === "queued").length
  );
}

/**
 * `paused_all` or `quota_paused` while `routine` may not start, else null.
 *
 * NOTE: The quota pause is of the agent the run is on (BE-68/D1), a
 * conductor's chat's for its routine; Antigravity is never read for it
 * (BE-56/D5).
 */
function pausedReason(routine: Routine): "paused_all" | "quota_paused" | null {
  return routinePausedReason(runAgentOf(routine), store().routinesPausedAll(), [
    ...quotaPauses.values(),
  ]);
}

/** Whether `at` is in the run window of `routine`'s zone; a bad zone is not. */
function inWindow(routine: Routine, at: Date): boolean {
  try {
    return inRunWindow(at, routine.timezone);
  } catch {
    return false;
  }
}

/**
 * Why a scheduled run of `routine` for `slot` may not start, or null.
 *
 * NOTE: A caught-up slot is read at `now` too: it runs then, and nobody
 * wants a Friday 18:55 slot to run on Saturday morning.
 */
function blockedBy(
  routine: Routine,
  slot: Date,
  now: Date,
  caughtUp: boolean,
): RoutineSkipReason | null {
  const paused = pausedReason(routine);
  if (paused) return paused;
  if (!inWindow(routine, slot) || (caughtUp && !inWindow(routine, now)))
    return "outside_hours";
  if (startedLastHour(now) >= ROUTINE_CAPS.runsPerHour) return "hourly_cap";
  return null;
}

const isQuotaAgent = (agent: ConversationAgent | null): agent is RoutineAgent =>
  (ROUTINE_QUOTA_AGENTS as readonly (string | null)[]).includes(agent);

/**
 * Keep the quota pauses current (FE-234/D5a, BE-68/D1) for `agents` and the
 * ones paused: on at `NEAR_LIMIT_PERCENT` of the agent's 5-hour or weekly
 * window, off at its reset or when the reading drops below. No reading
 * changes nothing. Notified once per agent, when its pause begins.
 *
 * @param project The routine's project, which the notification opens.
 */
async function refreshQuota(
  now: Date,
  agents: readonly (ConversationAgent | null)[],
  project: string | null,
): Promise<void> {
  for (const [agent, pause] of quotaPauses) {
    if (!pause.resumesAt || Date.parse(pause.resumesAt) > now.getTime())
      continue;
    quotaPauses.delete(agent);
    quotaReadAt.delete(agent);
    pauseChanged();
  }
  const wanted = new Set([...agents, ...quotaPauses.keys()]);
  for (const agent of wanted) {
    if (!isQuotaAgent(agent)) continue;
    if (now.getTime() - (quotaReadAt.get(agent) ?? 0) < QUOTA_READ_MS) continue;
    quotaReadAt.set(agent, now.getTime());
    if (!isHarnessEnabled(agent)) continue;
    let windows: Awaited<ReturnType<typeof usageWindowsOf>>;
    try {
      windows = await usageWindowsOf(agent);
    } catch {
      continue;
    }
    if (closed) return;
    const before = quotaPauses.get(agent);
    // A reading without the window it paused on says nothing of it.
    const needed = before ? [ROUTINE_QUOTA_WINDOWS[before.window]] : [];
    const next = quotaPauseOf(
      agent,
      windows,
      now.getTime(),
      NEAR_LIMIT_PERCENT,
    );
    if (next) {
      quotaPauses.set(agent, next);
      if (before?.window !== next.window) pauseChanged();
      if (!before) void notifyQuota(next, project).catch(() => {});
    } else if (
      before &&
      needed.every((minutes) =>
        windows.some((window) => window.windowMinutes === minutes),
      )
    ) {
      quotaPauses.delete(agent);
      pauseChanged();
    }
  }
}

async function notifyQuota(
  pause: RoutineQuotaPause,
  project: string | null,
): Promise<void> {
  if (!project) return;
  const { project: found } = await knownProject(project);
  const resumes = pause.resumesAt
    ? ` They resume ${new Date(pause.resumesAt).toLocaleString()}.`
    : "";
  await notify({
    kind: "routines",
    title: "Routines paused",
    body: `${quotaPauseText(pause)} (${pause.usedPercent}%).${resumes}`,
    // NOTE: No run to open: an empty conversation lands on the chat list.
    target: { kind: "session", slug: found.slug, conversation: "" },
  });
}

/** Tell the first skip outside the window (BE-68/D7); later ones only add rows. */
function tellSkip(routine: Routine, reason: RoutineSkipReason): void {
  const current = store().getRoutine(routine.id);
  if (!current || !tellsSkip(current, reason)) return;
  store().saveRoutine({ ...current, skipNotified: true });
  void (async () => {
    const { project: found } = await knownProject(current.project);
    await notify({
      kind: "routines",
      title: `Routine skipped: ${current.name}`,
      body: `${SKIP_TEXT[reason]} Later skips only show in its history.`,
      target: { kind: "session", slug: found.slug, conversation: "" },
    });
  })().catch(() => {});
}

/**
 * The settings an unattended run of `run`'s routine starts with (FE-234).
 *
 * - Never Opus (D6a): an Opus pick runs on Sonnet, medium. Clamped here, not
 *   refused at save, so the page's composer keeps working as it did.
 * - Read-only (D7a) unless the routine allows writes: Supervised, and every
 *   ask is answered no ({@link onPermission}).
 * - With writes, Full access and Auto would never ask, so commit, push,
 *   release and moving a card to done could not be made to ask: they run as
 *   Auto-accept edits, and {@link onPermission} allows what is not one of
 *   those and leaves those to a person.
 */
function unattendedSettings(
  run: Live,
  permission: Permission,
): ComposerSettings {
  const { routine } = run;
  const base = routine.settings;
  const opus = routine.agent === "claude" && /opus/i.test(base.model);
  let mode = permission;
  if (!routine.allowWrites) {
    run.readOnly = true;
    mode = "manual";
  } else if (mode === "bypassPermissions" || mode === "auto") {
    run.autoAllow = true;
    mode = "acceptEdits";
  }
  return {
    ...base,
    ...(opus ? { model: ROUTINE_MODEL, effort: "medium", fast: false } : {}),
    permission: mode,
  };
}

/** Answer `request` for `run`, after the engine has finished emitting it. */
function answerLater(
  run: Live,
  request: PermissionRequest,
  allow: boolean,
): void {
  setTimeout(() => {
    if (!run.conversation || run.ending) return;
    try {
      sharedEngines()?.answer(
        run.key ?? run.routine.project,
        run.conversation,
        request.id,
        allow
          ? { behavior: "allow" }
          : {
              behavior: "deny",
              message:
                "This routine is read-only. The person can let it write in its settings.",
            },
      );
    } catch {
      // Answered already, or the engine is gone.
    }
  }, 0);
}

/**
 * A run's engine asks to use a tool. Read-only: yes for a read, else no. Writes with Full access
 * or Auto: yes, unless it always asks. Otherwise it waits on a person, and
 * unanswered after ROUTINE_APPROVAL_EXPIRY_MINUTES the run fails.
 */
function onPermission(run: Live, request: PermissionRequest): void {
  if (run.readOnly) {
    answerLater(run, request, isReadOnlyAsk(request, allowedOf(run.routine)));
    return;
  }
  if (answersAlone(run, request)) {
    answerLater(run, request, true);
    return;
  }
  run.asking.add(request.id);
  if (run.approvalTimer) return;
  const minutes = ROUTINE_APPROVAL_EXPIRY_MINUTES;
  run.approvalTimer = setTimeout(
    () =>
      void finish(
        run,
        routineError(
          ROUTINE_ERROR_CODES.approvalExpired,
          `No answer in ${minutes} minutes.`,
        ),
      ),
    minutes * 60_000,
  );
  store().updateRoutineRun(run.runId, {
    approvalExpiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  });
  changed(run.routine.project, run.routine.id);
}

/** Whether `run` answers `request` itself, at once: no person is asked. */
function answersAlone(run: Live, request: PermissionRequest): boolean {
  if (!run.unattended) return false;
  if (run.readOnly) return true;
  if (!request.questions && isAllowedAsk(request, allowedOf(run.routine)))
    return true;
  return run.autoAllow && !request.questions && !alwaysAsks(request);
}

/** `routine`'s allowed commands (BE-53/D3), read; a bad rule is dropped. */
function allowedOf(routine: Routine): AllowedCommand[] {
  return (routine.allowCommands ?? [])
    .map(parseAllowCommand)
    .filter((rule): rule is AllowedCommand => rule !== null);
}

/** The live run `event`'s conversation is, if any. */
function runOf(event: ConversationEvent): Live | undefined {
  if (typeof event.conversation !== "string" || !byConversation.size)
    return undefined;
  const runId = byConversation.get(keyOf(event.project, event.conversation));
  const run = runId ? live.get(runId) : undefined;
  return run && !run.ending ? run : undefined;
}

/** A request was answered, here or by the person: the last one stops the clock. */
function onPermissionDone(run: Live, id: string): void {
  if (!run.asking.delete(id) || run.asking.size > 0) return;
  if (run.approvalTimer) clearTimeout(run.approvalTimer);
  run.approvalTimer = null;
  store().updateRoutineRun(run.runId, { approvalExpiresAt: null });
  changed(run.routine.project, run.routine.id);
}

// ── The chat's events ───────────────────────────────────────────────────────

/** What `conversation/index.ts` tells of every engine event. */
export const routines = {
  /**
   * Whether `event` asks something a routine's run answers itself at once
   * (read-only, or allowed without asking): no island, notification or
   * phone card is due for it.
   */
  answersAlone(event: ConversationEvent): boolean {
    if (event.type !== "permission") return false;
    const run = runOf(event);
    return run !== undefined && answersAlone(run, event.request);
  },

  onEvent(event: ConversationEvent): void {
    const run = runOf(event);
    if (!run) return;
    if (event.type === "permission" && run.unattended) {
      onPermission(run, event.request);
      return;
    }
    if (event.type === "permission-done" && run.unattended) {
      onPermissionDone(run, event.id);
      return;
    }
    if (event.type === "turn") {
      const text = lastTextOf(event.turn);
      if (text) run.lastText = text;
      return;
    }
    if (event.type === "claude-auth") {
      if (event.state === "failed")
        run.failure = event.message ?? "Claude needs to sign in again.";
      return;
    }
    if (event.type !== "state") return;
    if (event.engine.state === "running" || event.engine.state === "starting")
      run.working = true;
    else if (run.working && ended(event.engine)) endedWith(run, event.engine);
  },
};

/**
 * The running run of a self-paced loop that `conversation` is, for
 * `loop.next` / `loop.stop`.
 *
 * @throws With the message the agent is told, when it is not one.
 */
function loopRunOf(project: string, conversation: string): Live {
  const runId = byConversation.get(keyOf(project, conversation));
  const run = runId ? live.get(runId) : undefined;
  if (!run || run.ending || run.removed)
    throw new Error(
      "Only a running routine's own run can set when it runs next.",
    );
  const current = store().getRoutine(run.routine.id);
  if (current?.schedule.kind !== "loop")
    throw new Error(
      "This routine runs on a fixed schedule; only a self-paced (loop) routine sets its own next run.",
    );
  return run;
}

/**
 * A self-paced routine's pace (FE-172), as its run's agent sets it with
 * schedule_next / schedule_stop. Kept on the live run until it ends; the
 * last call wins. Handed to `ConductorSessions` as its `loop` dep.
 */
export const routineLoop = {
  next(
    project: string,
    conversation: string,
    input: SessionInputs["loop.next"],
  ): SessionResults["loop.next"] {
    const run = loopRunOf(project, conversation);
    const reason = input.reason ?? null;
    run.pace = { kind: "next", minutes: input.minutes, reason };
    return {
      minutes: input.minutes,
      reason,
      next: `The next run starts ${input.minutes} minutes after this one ends. Calling schedule_next or schedule_stop again replaces this.`,
    };
  },
  stop(
    project: string,
    conversation: string,
    input: SessionInputs["loop.stop"],
  ): SessionResults["loop.stop"] {
    const run = loopRunOf(project, conversation);
    const reason = input.reason ?? null;
    run.pace = { kind: "stop", reason };
    return {
      stopped: true,
      reason,
      next: "No run is scheduled after this one; the routine turns off when it ends, until the user turns it on again.",
    };
  },
};

/**
 * The worktree a routine's conversation ran in, or null: its transcript
 * is kept under that folder, not the project's.
 */
export function routineFolderOf(conversation: string): string | null {
  return runFolders.get(conversation) ?? null;
}

// ── Scheduler ───────────────────────────────────────────────────────────────

let ticking = false;

/**
 * Look at every enabled routine whose next slot has passed: record the
 * slots that will not run, queue the one that will, move `nextRunAt` on.
 */
async function tick(now = new Date()): Promise<void> {
  if (ticking || closed) return;
  ticking = true;
  try {
    const dueNow = () =>
      store()
        .allRoutines()
        .filter((routine) => {
          if (!routine.enabled || !routine.nextRunAt) return false;
          const due = Date.parse(routine.nextRunAt);
          return !Number.isNaN(due) && due <= now.getTime();
        });
    // FE-234/D5a: the usage reading is taken before a run is planned, and
    // while paused so the pause lifts at the reset.
    const waiting = dueNow();
    for (const routine of waiting) await resolveRunAgent(routine);
    if (waiting.length || quotaPauses.size)
      await refreshQuota(
        now,
        waiting.map(runAgentOf),
        waiting[0]?.project ?? null,
      );
    if (closed) return;
    for (const routine of dueNow()) {
      const due = Date.parse(routine.nextRunAt as string);
      if (routine.schedule.kind === "loop") {
        tickLoop(routine, now);
        continue;
      }
      let plan: ReturnType<typeof planSlots>;
      try {
        plan = planSlots(routine, new Date(due - 1), now);
      } catch (error) {
        console.warn("A routine's schedule no longer parses", error);
        store().setRoutineNextRun(routine.id, null);
        changed(routine.project, routine.id);
        continue;
      }
      const reason = plan.run
        ? "A later missed slot ran instead."
        : "Missed by more than the grace period.";
      for (const slot of plan.skipped)
        store().addRoutineRun(
          newRun(routine, "schedule", slot, "skipped", reason, "missed"),
          slot,
        );
      let next = plan.next;
      if (plan.run) {
        const blocked = blockedBy(
          routine,
          new Date(plan.run.slot),
          now,
          plan.run.trigger === "catch_up",
        );
        // BE-68/D4: a one-off picked up after the window closed has no later
        // slot, so it waits for the next opening instead of being skipped.
        const moved =
          blocked === "outside_hours" ? deferredOnce(routine, now) : null;
        if (moved) {
          next = moved;
          // Kept apart from `nextRunAt`, which Off clears: Off/On and an
          // edit that keeps the time still wait for this opening.
          store().saveRoutine({ ...routine, movedTo: moved });
        } else if (blocked) {
          store().addRoutineRun(
            newRun(
              routine,
              plan.run.trigger,
              plan.run.slot,
              "skipped",
              skipText(routine, blocked),
              blocked,
            ),
          );
          tellSkip(routine, blocked);
          // NOTE: One row for the night or the weekend, not one per slot:
          // the history keeps 100, and a half-hourly cron would fill it.
          if (blocked === "outside_hours")
            next = nextSlotInWindow(routine, now) ?? plan.next;
        } else if (busy(routine.id))
          store().addRoutineRun(
            newRun(
              routine,
              plan.run.trigger,
              plan.run.slot,
              "skipped",
              "The previous run was still going.",
              "missed",
            ),
          );
        else
          store().addRoutineRun(
            newRun(routine, plan.run.trigger, plan.run.slot, "queued"),
          );
      }
      store().setRoutineNextRun(routine.id, next);
      changed(routine.project, routine.id);
    }
  } catch (error) {
    console.warn("The routines tick failed", error);
  } finally {
    ticking = false;
  }
  pump();
}

/**
 * A self-paced loop whose `nextRunAt` has passed (FE-172): queue one run,
 * unless one still goes. Never `planSlots`: a loop has no slots to skip, and
 * a run missed while the app was closed runs once now, whatever its grace.
 *
 * NOTE: `nextRunAt` moves to the default after now meanwhile, so a run
 * cut off by a quit (closed as failed at the next launch, never reaching
 * `reschedule`) does not end the loop; its end replaces it.
 */
function tickLoop(routine: Routine, now: Date): void {
  let next = nextSlot(routine, now);
  if (!busy(routine.id)) {
    const blocked = blockedBy(routine, now, now, false);
    if (blocked) {
      store().addRoutineRun(
        newRun(
          routine,
          "schedule",
          now.toISOString(),
          "skipped",
          skipText(routine, blocked),
          blocked,
        ),
      );
      tellSkip(routine, blocked);
      if (blocked === "outside_hours")
        next = nextSlotInWindow(routine, now) ?? next;
    } else
      store().addRoutineRun(
        newRun(routine, "schedule", now.toISOString(), "queued"),
      );
  }
  store().setRoutineNextRun(routine.id, next);
  changed(routine.project, routine.id);
}

let interval: ReturnType<typeof setInterval> | null = null;

/** Close what an earlier process left going: its engines are gone. */
function closeLeftovers(): void {
  const at = new Date().toISOString();
  for (const run of store().activeRoutineRuns())
    store().updateRoutineRun(run.id, {
      status: "failed",
      endedAt: at,
      error: QUIT_ERROR,
      approvalExpiresAt: null,
    });
  for (const routine of store().allRoutines())
    for (const run of store().listRoutineRuns(routine.id, ROUTINE_RUNS_KEPT))
      if (run.worktree && run.conversation)
        runFolders.set(run.conversation, run.worktree);
}

// ── IPC ─────────────────────────────────────────────────────────────────────

function idArg(value: unknown, what = "A routine"): string {
  if (typeof value !== "string" || !value || value.length > 200)
    throw new Error(`${what} is required.`);
  return value;
}

function inputArg(value: unknown): RoutineInput {
  const input = checkRoutineInput(value);
  if (!input) throw new Error("That routine is not complete.");
  const refused = scheduleError(input);
  if (refused) throw new Error(`That schedule does not parse: ${refused}`);
  return input;
}

function existing(id: string): Routine {
  const routine = store().getRoutine(id);
  if (!routine) throw new Error("That routine is gone.");
  return routine;
}

/** `routine` with its next slot from `now`; null when disabled. */
function scheduled(routine: Routine, now: Date): Routine {
  return {
    ...routine,
    nextRunAt: routine.enabled ? nextSlot(routine, now) : null,
  };
}

/**
 * Refuse a one-off whose time has passed: it would never run.
 *
 * @throws When an enabled `once` has no time to run after `now`.
 */
function assertFuture(
  input: RoutineInput & Pick<Routine, "movedTo">,
  now: Date,
): void {
  if (
    input.enabled &&
    input.schedule.kind === "once" &&
    // Outside the window it runs at the next opening (BE-68/D4).
    nextSlot(input, now) === null
  )
    throw new Error("That time has passed.");
}

/**
 * Refuse a schedule that runs more often than the cap allows (FE-234/D4a).
 *
 * @throws With `interval_min` when two runs may come under 30 minutes apart.
 */
function assertInterval(input: RoutineInput, now: Date): void {
  const gap = minGapMinutes(input, now);
  if (gap !== null && gap < ROUTINE_CAPS.minIntervalMinutes)
    throw new Error(
      routineError(
        ROUTINE_ERROR_CODES.intervalMin,
        `Runs ${Math.round(gap)} minutes apart; the minimum is ${ROUTINE_CAPS.minIntervalMinutes}.`,
      ),
    );
}

/**
 * Refuse an 11th routine in a project (FE-234/D4a). Built-in routines are
 * neither counted nor refused.
 *
 * @throws With `routine_cap` when `candidate` would pass the cap.
 */
function assertRoom(candidate: Routine): void {
  if (isBuiltin(candidate)) return;
  const count = store()
    .listRoutines(candidate.project)
    .filter((routine) => !isBuiltin(routine)).length;
  if (count >= ROUTINE_CAPS.perProject)
    throw new Error(
      routineError(
        ROUTINE_ERROR_CODES.routineCap,
        `A project has at most ${ROUTINE_CAPS.perProject} routines.`,
      ),
    );
}

/** Stop `routineId`'s run going on, if any, recording nothing. */
async function stopRunsOf(routineId: string): Promise<void> {
  for (const run of live.values()) {
    if (run.routine.id !== routineId) continue;
    run.removed = true;
    await finish(run, null);
  }
}

// ── Save (the page's IPC and the Assistant's routines_* tools) ───────────────

/** A project's routines, by slug. */
function listRoutines(project: unknown): Routine[] {
  return store().listRoutines(idArg(project, "A project"));
}

/**
 * Make a routine, the caps and the schedule checks included.
 *
 * @throws When the input does not check, or a cap refuses it.
 */
function createRoutine(projectArg: unknown, value: unknown): Routine {
  const project = idArg(projectArg, "A project");
  const input = inputArg(value);
  const now = new Date();
  assertFuture(input, now);
  assertInterval(input, now);
  const at = now.toISOString();
  // NOTE: Its first run waits for its first slot: `nextSlot` is strictly
  // after `now` for a cron or preset, `now` plus the minutes for a loop,
  // and a `once` in the past is refused above. Nothing runs at create time.
  const routine = scheduled(
    {
      ...input,
      id: randomUUID(),
      project,
      nextRunAt: null,
      createdAt: at,
      updatedAt: at,
    },
    now,
  );
  assertRoom(routine);
  store().saveRoutine(routine);
  changed(project, routine.id);
  return routine;
}

/** Change a routine, as the page's edit does. */
function updateRoutine(idArgValue: unknown, value: unknown): Routine {
  const before = existing(idArg(idArgValue));
  const input = inputArg(value);
  const now = new Date();
  const kept = bookkeepingOf(before, input.enabled, input.schedule);
  // A one-off still waiting for the window counts its moved time (BE-68/D4).
  assertFuture({ ...input, movedTo: kept.movedTo }, now);
  assertInterval(input, now);
  const routine = scheduled(
    {
      ...input,
      ...kept,
      // Writes stay as they were unless the edit says.
      allowWrites: input.allowWrites ?? before.allowWrites ?? false,
      // BE-53: so are the allowed commands; [] clears them.
      allowCommands: input.allowCommands ?? before.allowCommands ?? [],
      id: before.id,
      project: before.project,
      // An edit that says nothing of it keeps the conductor it belongs
      // to; null makes it the project's again (FE-211).
      conductor:
        input.conductor === undefined ? before.conductor : input.conductor,
      nextRunAt: null,
      createdAt: before.createdAt,
      updatedAt: now.toISOString(),
    },
    now,
  );
  store().saveRoutine(routine);
  changed(routine.project, routine.id);
  return routine;
}

/** Turn a routine on or off. */
function switchRoutine(idArgValue: unknown, enabled: boolean): Routine {
  const before = existing(idArg(idArgValue));
  const now = new Date();
  const routine = scheduled(
    {
      ...before,
      ...bookkeepingOf(before, enabled, before.schedule),
      enabled,
      updatedAt: now.toISOString(),
    },
    now,
  );
  store().saveRoutine(routine);
  changed(routine.project, routine.id);
  return routine;
}

/**
 * Register the routines' channels, close what an earlier process left
 * going, and start the scheduler.
 *
 * NOTE: After the conversation view: a run starts through its engines.
 */
export function registerRoutines(devUrl?: string): void {
  // NOTE: How a turn ended, for Claude and Codex alike, before the engine
  // goes idle: Codex streams no `turn` event, so this is the only place its
  // final answer (and NOTHING_TO_REPORT) is heard.
  onEngineResult((result) => {
    if (!result.conversation) return;
    const runId = byConversation.get(
      keyOf(result.project, result.conversation),
    );
    const run = runId ? live.get(runId) : undefined;
    if (!run || run.ending) return;
    if (result.text.trim()) run.lastText = result.text.trim();
    // FE-177: every turn of the run adds up.
    if (result.usage) {
      const before = run.tokens ?? { input: 0, output: 0, cached: 0 };
      run.tokens = {
        input: before.input + result.usage.input,
        output: before.output + result.usage.output,
        cached: before.cached + result.usage.cached,
      };
    }
    if (typeof result.costUSD === "number")
      run.costUSD = (run.costUSD ?? 0) + result.costUSD;
    if (result.error)
      run.failure = run.failure ?? (result.text.trim() || "The turn failed.");
  });
  setRoutineAdmin({
    list: listRoutines,
    create: createRoutine,
    update: updateRoutine,
    setEnabled: switchRoutine,
  });
  handle(routinesChannels.list, devUrl, (args): Routine[] => {
    if (args.length !== 1) throw new Error("A project is required.");
    return listRoutines(args[0]);
  });

  handle(routinesChannels.create, devUrl, (args): Routine => {
    if (args.length !== 2)
      throw new Error("A project and a routine are required.");
    return createRoutine(args[0], args[1]);
  });

  handle(routinesChannels.update, devUrl, (args): Routine => {
    if (args.length !== 2)
      throw new Error("A routine and its fields are required.");
    return updateRoutine(args[0], args[1]);
  });

  handle(routinesChannels.remove, devUrl, async (args): Promise<void> => {
    if (args.length !== 1) throw new Error("A routine is required.");
    const routine = existing(idArg(args[0]));
    // FE-206: a built-in routine is turned off, never deleted.
    if (ownerOf(routine)?.permanent)
      throw new Error(
        "This routine comes with the project's Assistant: turn it off instead.",
      );
    await stopRunsOf(routine.id);
    store().removeRoutine(routine.id);
    changed(routine.project, routine.id);
  });

  handle(routinesChannels.setEnabled, devUrl, (args): Routine => {
    const [id, enabled] = args;
    if (args.length !== 2 || typeof enabled !== "boolean")
      throw new Error("A routine and whether it is on are required.");
    return switchRoutine(id, enabled);
  });

  handle(routinesChannels.runNow, devUrl, async (args): Promise<RoutineRun> => {
    if (args.length !== 1) throw new Error("A routine is required.");
    const routine = existing(idArg(args[0]));
    if (busy(routine.id))
      throw new Error("A run of this routine is already going.");
    // NOTE: A Test ignores the run window, not the pauses or the cap.
    const now = new Date();
    await resolveRunAgent(routine);
    await refreshQuota(now, [runAgentOf(routine)], routine.project);
    const paused = pausedReason(routine);
    if (paused)
      throw new Error(
        routineError(
          ROUTINE_ERROR_CODES.paused,
          paused === "paused_all"
            ? "Pause all is on."
            : skipText(routine, paused),
        ),
      );
    if (startedLastHour(now) >= ROUTINE_CAPS.runsPerHour)
      throw new Error(
        routineError(
          ROUTINE_ERROR_CODES.hourlyCap,
          `${ROUTINE_CAPS.runsPerHour} runs already started in the last hour.`,
        ),
      );
    const run = newRun(routine, "manual", now.toISOString(), "queued");
    store().addRoutineRun(run);
    changed(routine.project, routine.id);
    pump();
    return store().getRoutineRun(run.id) ?? run;
  });

  handle(routinesChannels.pauseState, devUrl, (args): RoutinesPauseState => {
    if (args.length !== 0) throw new Error("It takes no arguments.");
    return pauseState();
  });

  handle(routinesChannels.setPausedAll, devUrl, (args): RoutinesPauseState => {
    const [paused] = args;
    if (args.length !== 1 || typeof paused !== "boolean")
      throw new Error("Whether to pause all is required.");
    store().setRoutinesPausedAll(paused);
    pauseChanged();
    return pauseState();
  });

  handle(routinesChannels.runs, devUrl, (args): RoutineRun[] => {
    const [id, limit] = args;
    if (args.length < 1 || args.length > 2)
      throw new Error("A routine is required.");
    if (
      limit !== undefined &&
      (typeof limit !== "number" ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > ROUTINE_RUNS_KEPT)
    )
      throw new Error(`A limit from 1 to ${ROUTINE_RUNS_KEPT} is required.`);
    return store().listRoutineRuns(idArg(id), limit);
  });

  try {
    closeLeftovers();
  } catch (error) {
    console.warn("Unable to close routine runs left going", error);
  }
  // A slot missed while the app was closed runs (or is skipped) now.
  void tick();
  interval = setInterval(() => void tick(), TICK_MS);
  // NOTE: A Mac asleep runs no timers: its missed slots are seen at wake,
  // not up to a tick later.
  powerMonitor.on("resume", () => void tick());
}

/**
 * At quit: stop the scheduler, record the runs going on as cut off (their
 * engines end with the app), and close the store handle.
 */
export function stopRoutines(): void {
  closed = true;
  setRoutineAdmin(null);
  if (interval) clearInterval(interval);
  interval = null;
  // NOTE: The terminal module closes the shared store at will-quit too; if
  // it went first, the runs are closed as left over at the next launch.
  let sessions: SessionStore | null = null;
  try {
    sessions = store();
  } catch {
    sessions = null;
  }
  const at = new Date().toISOString();
  for (const run of live.values()) {
    if (run.timer) clearTimeout(run.timer);
    if (run.removed || !sessions) continue;
    sessions.updateRoutineRun(run.runId, {
      status: "failed",
      endedAt: at,
      error: QUIT_ERROR,
    });
  }
  live.clear();
}
