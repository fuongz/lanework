// The orchestration contract (FE-87): a lead conversation (Claude or Codex)
// spawns worker conversations (Claude, Codex or OpenCode, FE-105) on demand, and Jev, a cheap calibrated judge,
// answers the bounded questions on the way so the lead is asked only when
// Jev is unsure.
//
// Three surfaces share these types:
//
// - The CONTROL server in main, which the lead's CLI reaches over loopback
//   with a per-run token. It takes the twelve actions below, each a JSON
//   object checked by {@link parseControlInput}. A field this file does not
//   name is refused, never ignored: a typo in `dependsOn` must not queue a
//   worker with no dependencies.
// - The renderer, through `desktop.orchestration` and `desktop.jev`. As with
//   the conversation view, it names a project and ids, never a folder or a
//   command.
// - Main's own modules (the run engine and Jev), whose handler shapes are
//   fixed here so `main/index.ts` can register them before they exist.
//
// NOTE: No runtime logic lives here, only shapes, limits and validators. The
// file is imported by the preload and the renderer, so it must not import
// Node or Electron.
//
// NOTE: OpenCode may be a worker, never a run's lead (FE-105/D5). A run's lead
// must start with the run's control env, and OpenCode runs inside the user's
// own service, which no env of ours reaches. Every validator that reads a
// run lead's agent ({@link LEAD_AGENTS}) refuses it; the ones that read a
// worker's ({@link WORKER_AGENTS}) take it, with a `provider/model` id. A
// conductor ({@link CONDUCTOR_AGENTS}) may run on OpenCode: the app registers
// its control server with that service and tells callers apart by the
// session id OpenCode sends with each call (BE-31).

import { isInstanceId } from "./accounts";
import type { AssistantProfile } from "./assistant-profile";
import { type ConductorAvatar, parseConductorAvatar } from "./conductor-avatar";
import type { ConductorMemory } from "./conductor-sessions";
import {
  ANTIGRAVITY_MODEL_ID,
  type CompactWindow,
  type ConversationAgent,
  EFFORTS,
  type Effort,
  isCompactWindow,
  OPENCODE_MODEL_ID,
  PERMISSIONS,
  type Permission,
  SUMMARY_MAX,
} from "./conversation";

// ─── Limits ─────────────────────────────────────────────────────────────────

/** The most one control request's input may weigh, as JSON text. */
export const CONTROL_INPUT_MAX = 256 * 1024;
/** The most one control response may weigh, as JSON text. */
export const CONTROL_RESPONSE_MAX = 2_000_000;
/** The longest `wait` may block, in seconds. */
export const WAIT_MAX_SECONDS = 25;
/** The most workers one run may hold. */
export const TASKS_MAX = 40;
/** The most workers that may run at once. */
export const WORKERS_MAX = 4;
/** The most write scopes one task may claim. */
export const FILES_MAX = 64;
/** The longest a waiting tool's input may be in `needsInput`. */
export const NEEDS_INPUT_MAX = 4_000;
/** The longest a title may be. */
export const TITLE_MAX = 160;
/** The longest a worker's instructions, or a steer/message, may be. */
export const PROMPT_MAX = 30_000;
/** The longest note `adopt` keeps on a task (BE-02/D4). */
export const ADOPT_NOTE_MAX = 500;
/** The longest a request id may be. */
export const REQUEST_ID_MAX = 128;

/** What a task, run or request id may be. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** What a request id may be: a UUID, or a worker CLI's own request id. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
/**
 * What a Claude or Codex model id may be: it becomes `--model` / `-m`'s
 * value. An OpenCode worker's is `provider/model` instead
 * (`OPENCODE_MODEL_ID`, FE-105).
 */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The CLIs a run's lead (or a team lead's own model) may run on (FE-105/D5).
 * Antigravity may lead too (BE-25/D3); OpenCode may not.
 */
export const LEAD_AGENTS = ["claude", "codex", "antigravity"] as const;
export type LeadAgent = (typeof LEAD_AGENTS)[number];
/** The CLIs a worker may run on: a lead's, and OpenCode (FE-105/D5). */
export const WORKER_AGENTS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const;

/** Whether `agent` may lead a run: OpenCode may only be a worker. */
export function canLead(agent: ConversationAgent | null): agent is LeadAgent {
  return (LEAD_AGENTS as readonly string[]).includes(agent ?? "");
}

/**
 * The CLIs a conductor (and the Assistant) may run on: a run lead's, and
 * OpenCode (BE-31). Its runs still need a lead from {@link LEAD_AGENTS}.
 */
export const CONDUCTOR_AGENTS = [...LEAD_AGENTS, "opencode"] as const;
export type ConductorAgent = (typeof CONDUCTOR_AGENTS)[number];

/** Whether `agent` may run a conductor's own conversation (BE-31). */
export function canConduct(
  agent: ConversationAgent | null,
): agent is ConductorAgent {
  return (CONDUCTOR_AGENTS as readonly string[]).includes(agent ?? "");
}

// ─── Run and task ───────────────────────────────────────────────────────────

/**
 * Where a worker stands.
 *
 * - `cancelling`: asked to stop, not yet stopped.
 * - `blocked`: stopped on a policy (a write outside its scope); it waits for
 *   `message`, `retry` or `cancel`.
 * - `interrupted`: the app quit or the run paused under it; Resume continues
 *   it in its kept worktree.
 */
export const TASK_STATUSES = [
  "queued",
  "running",
  "cancelling",
  "completed",
  "failed",
  "blocked",
  "interrupted",
  "cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** A task in one of these will not change again by itself. */
export const SETTLED_STATUSES: readonly TaskStatus[] = [
  "completed",
  "failed",
  "blocked",
  "interrupted",
  "cancelled",
];

export const RUN_STATUSES = [
  "active",
  "paused",
  "stopped",
  "finished",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** Jev's three tiers, cheapest first. */
export const TIERS = ["light", "standard", "heavy"] as const;
export type Tier = (typeof TIERS)[number];

/** A task's one-line reason for its model or tier (BE-15), at most this. */
export const MODEL_REASON_MAX = 200;

/**
 * Whether a task that names `model` or `tier` must say why (BE-15/D3): the
 * heavy tier and Opus cost twice standard's, so a lead picks them only with
 * a one-line reason. Pure: the model id says it, the catalog is not read.
 */
export function needsModelReason(
  model: string | null | undefined,
  tier: Tier | null | undefined,
): boolean {
  return tier === "heavy" || /(^|[-/])opus([-.]|$)/i.test(model ?? "");
}

/** One usage window of an agent's account, as its usage reader saw it. */
export interface ChoiceUsage {
  /** The window's length: 300 for the 5-hour one, 10080 for the week. */
  windowMinutes: number;
  /** How much of it is used, 0-100. */
  usedPercent: number;
  /** When it resets, epoch ms; null when the reader did not say. */
  resetsAt: number | null;
}

/** A model a worker may run on: the CLI, the model id, and its label. */
export interface WorkerChoice {
  agent: ConversationAgent;
  model: string;
  label: string;
  /**
   * Its account's usage windows (BE-02); null or absent when unknown, and in
   * runs saved before it was kept.
   */
  usage?: ChoiceUsage[] | null;
  /** A window is close to its cap (BE-02); absent reads as false. */
  nearLimit?: boolean;
}

/**
 * A harness instance a worker may run on (FE-197/D7): one per account of
 * Claude Code or Codex, its display name and its own quota. A task names it
 * by `id` (`instance`); naming none runs on its agent's default instance.
 */
export interface RunInstance {
  /** What `instance` names: the harness's name for its default. */
  id: string;
  /** The agent whose instance it is. */
  agent: ConversationAgent;
  /** "Claude Code - Personal"; the plain harness name for the default. */
  displayName: string;
  isDefault: boolean;
  /** False: not signed in, so no worker can run on it. Null: unknown. */
  signedIn: boolean | null;
  /** Its own usage windows; null when they could not be read. */
  usage: ChoiceUsage[] | null;
  /** A window is close to its cap; false when unknown. */
  nearLimit: boolean;
}

/**
 * What a worker waits on: a tool approval, or `AskUserQuestion`.
 *
 * Workers never prompt the user. The lead answers with `respond` or `answer`.
 */
export type NeedsInput =
  | {
      kind: "permission";
      /** The control request's id, as the worker's CLI gave it. */
      requestId: string;
      tool: string;
      summary: string;
      /**
       * The tool's input as the worker sent it (the command, the path, the
       * URL), secrets redacted and cut at {@link NEEDS_INPUT_MAX}, so the
       * lead and Jev decide on what would run, not on a description (D13).
       * Absent on a request recorded before it was kept.
       */
      input?: string;
    }
  | {
      kind: "question";
      requestId: string;
      questions: {
        question: string;
        header: string;
        options: { label: string; description: string }[];
        multiSelect: boolean;
      }[];
    };

/** What a worker may say of its own task, on its report's status line (BE-64). */
export const REPORT_STATUSES = [
  "done",
  "done_with_concerns",
  "needs_context",
  "blocked",
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
/** As a task keeps it: a report with no status line is never read as done. */
export type StatedStatus = ReportStatus | "not_stated";

/**
 * The status a worker's report states: a line of its own, `Status: done`,
 * whatever its case or bold. A line inside a code fence is not one.
 *
 * @returns `not_stated` when no line says one, or two lines disagree.
 */
export function readReportStatus(report: string): StatedStatus {
  let found: ReportStatus | null = null;
  let fence: string | null = null;
  for (const raw of report.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (mark) {
      if (fence === null) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length)
        fence = null;
      continue;
    }
    if (fence !== null) continue;
    const line = raw.replace(/[*`#>]/g, "").trim();
    const said = /^(?:- )?status\s*:\s*([a-z][a-z _-]*?)\.?$/i.exec(line)?.[1];
    if (!said) continue;
    const value = said.toLowerCase().replace(/[ -]+/g, "_");
    const status = REPORT_STATUSES.find((entry) => entry === value);
    if (!status) continue;
    if (found !== null && found !== status) return "not_stated";
    found = status;
  }
  return found ?? "not_stated";
}

/** How many times a lead may send one task back before it asks the user. */
export const RETURNS_MAX = 3;

/**
 * Where a task's brief check stands (BE-64).
 *
 * - `matches`: the whole diff was read, nothing missing, nothing extra.
 * - `gaps`: something asked for is missing, or something was not asked for.
 * - `skipped`: not worth a model call; `note` says why.
 * - `unavailable`: it could not be made, or not in full. Never a pass.
 */
export const BRIEF_CHECK_STATES = [
  "checking",
  "matches",
  "gaps",
  "skipped",
  "unavailable",
] as const;
export type BriefCheckState = (typeof BRIEF_CHECK_STATES)[number];

/** One thing the brief check found. */
export interface BriefFinding {
  what: string;
  /** The brief's own words, or for work not asked for, the file. */
  where: string;
}

/** A worker's diff compared with what it was asked (BE-64). */
export interface BriefCheck {
  state: BriefCheckState;
  /** Asked for, and not in the diff. */
  missing: BriefFinding[];
  /** In the diff, and not asked for. */
  extra: BriefFinding[];
  /** What a diff cannot show, such as whether tests ran. */
  unclear: string[];
  /** Why it was skipped or unavailable; null otherwise. */
  note: string | null;
  /** The diff was too long to be read whole. */
  partial: boolean;
  model: string | null;
  /** What the call cost, as the CLI prices it; null when it did not say. */
  costUSD: number | null;
  at: number;
}

/**
 * What a finished worker's files show without a model (FE-191).
 *
 * - `exists`: each file its brief says it creates is there.
 * - `scope`: nothing outside its write scope changed.
 * - `intact`: no file was emptied, shrank below half or became a placeholder.
 */
export type FactId = "exists" | "scope" | "intact";

/** One fact: `unsure` may be what the task asked for, so the lead looks. */
export interface FactResult {
  id: FactId;
  state: "passed" | "failed" | "unsure";
  /** What was found, a line each; empty when it passed. */
  details: string[];
}

export interface FactCheck {
  facts: FactResult[];
  at: number;
}

/** The most check commands one task may name, and the longest one (FE-191). */
export const TASK_CHECKS_MAX = 5;
export const TASK_CHECK_MAX = 500;

/** One check command of a task, run by Lanework in the worker's checkout. */
export interface CheckRun {
  /** Exactly as the user approved it. */
  command: string;
  /** `stopped`: killed because its task was stopped. */
  state: "waiting" | "running" | "passed" | "failed" | "timeout" | "stopped";
  /** Its exit status; null when it has none (killed, or never started). */
  exit: number | null;
  /** How long it ran; null while it has not ended. */
  ms: number | null;
  /** Its last lines, credentials removed. */
  output: string;
}

/** A task's check commands and what came of them (FE-191). */
export interface CheckRuns {
  runs: CheckRun[];
  /** Files the commands themselves changed in the checkout. */
  changed: string[];
}

/** Whether a check command did not pass. */
export const checkRunsFailed = (
  checks: CheckRuns | null | undefined,
): boolean =>
  checks?.runs.some(
    (run) => run.state === "failed" || run.state === "timeout",
  ) === true;

/** Whether any of a task's facts failed. */
export const factsFailed = (check: FactCheck | null | undefined): boolean =>
  check?.facts.some((fact) => fact.state === "failed") === true;

/** A worker's changes as `get` with `diff` answers them (BE-64). */
export interface WorkerDiff {
  /** The unified diff, secrets redacted; "" when nothing changed. */
  text: string;
  files: { path: string; added: number; removed: number }[];
  /** Lines added and removed, over every file. */
  lines: number;
  /** `text` leaves something out: too long, a binary, a secret file. */
  partial: boolean;
}

/** Where a worker's unmerged files are, once its run let go of it (BE-60). */
export interface SavedWork {
  /** The ref that holds them; null when only `folder` does. */
  ref: string | null;
  /** Its worktree, kept because not all of it could go in a ref. */
  folder: string | null;
  /** The files, project-relative, at most {@link SAVED_FILES_MAX}. */
  files: string[];
  /** How many there are; more than `files` when the list is cut. */
  total: number;
  at: number;
  /** The user removed them with the run's leftovers. */
  removedAt?: number;
}

/** The most file names a {@link SavedWork} lists. */
export const SAVED_FILES_MAX = 50;

/** Whether a run still holds work that was never merged (BE-60). */
export function holdsSavedWork(run: Pick<OrchestrationRun, "tasks">): boolean {
  return run.tasks.some((task) => task.savedWork && !task.savedWork.removedAt);
}

export interface OrchestrationTask {
  id: string;
  title: string;
  agent: ConversationAgent;
  model: string;
  /**
   * The harness instance its worker runs on (FE-197/D7), by id. Null or
   * absent: its agent's default instance (and always for OpenCode, which
   * has none).
   */
  instance?: string | null;
  effort: Effort | null;
  /** The tier it runs on; null when the lead named the model itself. */
  tier: Tier | null;
  /** Self-contained instructions, as the lead wrote them. */
  prompt: string;
  /**
   * Write scopes, project-relative. A directory covers what is under it;
   * `["."]` claims the whole checkout.
   */
  files: string[];
  /** Task ids that must be accepted before this one starts. */
  dependsOn: string[];
  status: TaskStatus;
  /** The lead reviewed and took its result (`review`), or adopted it. */
  accepted: boolean;
  /**
   * The lead's note when it adopted the task (`adopt`, BE-02/D4): it merged
   * the work by hand, so its worktree was never merged. Null when it was not
   * adopted, and in runs saved before it was kept.
   */
  adoptedNote: string | null;
  /**
   * Its worker stopped on a usage limit of its account (BE-02); false in
   * runs saved before it was kept.
   */
  limited: boolean;
  /** When that limit lifts, epoch ms; null when unknown or not limited. */
  resumeAt: number | null;
  /** The worker's last answer; empty until it has one. */
  result: string;
  /**
   * What that answer says of the task (BE-64). Null or absent: no turn ended
   * yet, or the run was saved before this was kept.
   */
  reportStatus?: StatedStatus | null;
  /**
   * Its diff against what it was asked, when the run checks that (BE-64);
   * null or absent while there is no finished turn to check.
   */
  briefCheck?: BriefCheck | null;
  /**
   * What its files show (FE-191); null or absent while no finished turn was
   * looked at, and when its files could not be read.
   */
  facts?: FactCheck | null;
  /**
   * The shell commands the user approved with it (FE-191), run after each
   * finished turn when the run's `autoChecks` is on. Absent on a task
   * delegated later: nothing runs that the user did not see.
   */
  checks?: string[];
  /**
   * What those commands came to (FE-191); null or absent when none ran. The
   * task stays `running` until the last one ends.
   */
  checkRuns?: CheckRuns | null;
  /**
   * Lanework itself sent it back on a failed fact (FE-191). Once per task,
   * and apart from `returns`: the next failure is the lead's.
   */
  factReturn?: { reasons: string[]; at: number } | null;
  /** How many times the lead sent its finished work back (BE-64). */
  returns?: number;
  /**
   * The lead wants to send it back past {@link RETURNS_MAX}: nothing starts
   * until the user allows it on the run's panel (BE-64).
   */
  returnAsk?: { text: string; at: number } | null;
  /**
   * Background jobs its worker left running when its turn ended (BE-64): the
   * task stays `running` on them for a while. Null or absent: none known.
   */
  backgroundJobs?: number | null;
  error: string | null;
  needsInput: NeedsInput | null;
  /**
   * Write scopes the lead asked for (`delegate`, `retry`) beyond what the
   * user approved, or naming an agent config path: the task stays queued
   * until the user approves them on the run's panel, or cancels it (D11).
   * Null or absent: nothing waits on the user.
   */
  scopeApproval?: string[] | null;
  /** The worker's conversation id, once it has started. */
  conversation: string | null;
  /** The worker's branch in its own worktree, once it has one. */
  branch: string | null;
  /**
   * When its worker first ran, epoch ms (FE-137). Absent before it started,
   * and in runs saved before this was kept.
   */
  startedAt?: number | null;
  /**
   * When it last settled, epoch ms (FE-137); cleared while it runs again.
   * Absent or null while it has not ended.
   */
  endedAt?: number | null;
  /**
   * Why a queued task has not started, as main worked it out when it sent
   * the task (FE-100/O5): a dependency, files another task holds (in this
   * run or another open run of the project), a worker slot, the user.
   * Absent when it is not queued, or may start now.
   */
  waitingFor?: string;
  /**
   * The dependency it waits on was cancelled, by id: it never starts by
   * itself, so the page shows it as blocked (FE-100/O5).
   */
  cancelledDependency?: string;
  /**
   * Its worker committed against the rules (BE-35/D10): the end-of-turn audit
   * found its branch past the baseline. Its commits are kept in `ref`, the
   * branch was put back and the changes left uncommitted in its worktree.
   * Absent when it never did.
   */
  committedAgainstRules?: {
    /** The newest ref. */
    ref: string;
    /**
     * Every ref its commits were parked in, oldest first, a `-head` twin
     * included (FE-233). Absent on a mark saved before that: `ref` alone.
     */
    refs?: string[];
    /** All the commits it made, over every offence. */
    commits: number;
    at: number;
    /** The user discarded the parked commits (FE-233): the fact stays. */
    discardedAt?: number;
  } | null;
  /**
   * Work of its worker that never reached the main checkout, kept when its
   * worktree went (BE-60). Absent when there was none.
   */
  savedWork?: SavedWork | null;
  createdAt: number;
  updatedAt: number;
}

export interface OrchestrationRun {
  id: string;
  /** The project slug the run belongs to. */
  project: string;
  /** The lead's conversation id. */
  lead: string;
  leadAgent: ConversationAgent;
  status: RunStatus;
  /** Why it paused or stopped, with what to do next. */
  reason: string | null;
  maxWorkers: number;
  /** The models `delegate` may name. */
  choices: WorkerChoice[];
  /**
   * The harness instances a task may name, each with its own quota
   * (FE-197/D7). Read fresh for the lead's `list` only; absent elsewhere.
   */
  instances?: RunInstance[];
  /** Whether Jev's `model-tier` point is asked when `delegate` names no model. */
  jev: boolean;
  /** Each finished diff is checked against its brief (BE-64); absent: not. */
  briefCheck?: boolean;
  /**
   * The user turned on running its tasks' `checks` (FE-191); absent: off.
   * Never set from the lead's suggestion.
   */
  autoChecks?: boolean;
  /**
   * The user asked for its limited workers to continue by themselves once
   * their limit lifts (BE-02). False in runs saved before it was kept.
   */
  autoResume: boolean;
  /**
   * The {@link TeamLead} preset the run was approved with, by id; null when
   * it ran without one (FE-88). Not to be confused with `lead`, the lead's
   * conversation.
   */
  teamLead: string | null;
  /**
   * Who drives this run when it is not this instance (FE-138): the
   * installed app and a dev build share their runs, and only one drives
   * them. Null or absent: this instance does, and may act on it.
   */
  drivenBy?: string | null;
  tasks: OrchestrationTask[];
  /**
   * What the run came to, set once when it finishes or stops (FE-136/D4).
   * Absent on a run that is still going and on a run stored before it
   * existed.
   */
  report?: RunReport | null;
  /**
   * The lead wrote into the project outside its worker (FE-136/D1); the run
   * paused on it. Absent when it never did, and on older runs.
   */
  leadGuard?: LeadGuardEvent | null;
  /**
   * When the user removed what a stopped run left behind: its worktrees,
   * branches and refs (FE-100/O2). Absent until then.
   */
  cleanedAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * A run's outcome by task id (FE-136/D4).
 *
 * - `done`: accepted or in review (`accepted`, or completed awaiting review).
 * - `failed`: `failed`, `cancelled`, or `blocked` with an error.
 * - `needsYou`: `needsInput`, awaiting scope approval, or blocked by scope.
 *
 * A task is in at most one list; one that fits none (still queued) is in none.
 */
export interface RunReport {
  done: string[];
  failed: string[];
  needsYou: string[];
  /** Tasks whose unmerged work was kept (BE-60). Absent when there is none. */
  saved?: string[];
  finishedAt: number;
  /** The user opened the run after it finished; clears its attention dot. */
  seen: boolean;
}

/** The lead wrote a file it should have delegated (FE-136/D1). */
export interface LeadGuardEvent {
  /** The path the lead wrote, as the tool reported it. */
  path: string;
  at: number;
  /** The guard paused the run because of it. */
  paused: boolean;
}

function reportIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];
}

/** A stored report, or null when absent or not one. Missing fields default. */
export function checkRunReport(value: unknown): RunReport | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const saved = reportIds(raw.saved);
  return {
    ...(saved.length ? { saved } : {}),
    done: reportIds(raw.done),
    failed: reportIds(raw.failed),
    needsYou: reportIds(raw.needsYou),
    finishedAt: typeof raw.finishedAt === "number" ? raw.finishedAt : 0,
    seen: raw.seen === true,
  };
}

/** A stored guard event, or null when absent or without a path. */
export function checkLeadGuardEvent(value: unknown): LeadGuardEvent | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.path !== "string" || !raw.path) return null;
  return {
    path: raw.path,
    at: typeof raw.at === "number" ? raw.at : 0,
    paused: raw.paused !== false,
  };
}

/** The refs a task's parked commits are in (FE-233), old marks included. */
export function parkedRefs(
  mark: NonNullable<OrchestrationTask["committedAgainstRules"]>,
): string[] {
  return mark.refs?.length ? mark.refs : [mark.ref];
}

/** One commit a worker made against the rules (FE-233). */
export interface RogueCommit {
  sha: string;
  subject: string;
  /** How many files it changed. */
  files: number;
}

/** The commits parked for one task (FE-233), newest first, at most 20. */
export interface RogueCommitList {
  commits: RogueCommit[];
  /** How many the worker made; more than `commits` when the list is cut. */
  total: number;
  /** The ref is gone: discarded, or the run was cleaned up. */
  gone: boolean;
  /** Every parked ref's name, for the copy action. */
  refs: string[];
}

/**
 * What a stopped run, or a finished one that kept unmerged work (BE-60),
 * left in the project's git (FE-100/O2): the worktrees
 * kept with unreviewed work, their `lanework/<run>/<task>` branches, and the
 * app's own refs under `refs/lanework/baseline/` and `refs/lanework/saved/`.
 */
export interface RunLeftovers {
  worktrees: {
    path: string;
    /** The task it was made for; null for one no task names any more. */
    taskId: string | null;
    title: string | null;
  }[];
  branches: string[];
  refs: string[];
  /** When each saved ref was made, epoch ms, by ref name (BE-60). */
  savedAt?: Record<string, number>;
}

// ─── Proposal ───────────────────────────────────────────────────────────────

/** One worker the lead proposes, before the user approves the run. */
export interface ProposedTask {
  id: string;
  title: string;
  prompt: string;
  /** Null: the tier's (see {@link DelegateInput.model}). */
  agent: ConversationAgent | null;
  /** Null: the tier's (see {@link DelegateInput.model}). */
  model: string | null;
  effort: Effort | null;
  /**
   * The tier a task with no model runs on (BE-15), see
   * {@link DelegateInput.tier}. Null or absent: `standard`, or Jev's pick.
   */
  tier?: Tier | null;
  /** Why it names Opus or the heavy tier (BE-15/D3); null or absent: none. */
  reason?: string | null;
  /**
   * The harness instance its worker runs on (FE-197/D7), by id. Null or
   * absent: its agent's default instance (see {@link DelegateInput.instance}).
   */
  instance?: string | null;
  files: string[];
  dependsOn: string[];
  /** Exact shell commands that check its result (FE-191); absent: none. */
  checks?: string[];
}

export const PROPOSAL_STATUSES = [
  "planning",
  "ready",
  "invalid",
  "starting",
  "approved",
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/**
 * The lead's plan, shown as a card the user edits and approves.
 *
 * NOTE: Nothing runs until it is approved. A reload turns `planning` into
 * `invalid` and `starting` back into `ready`, so a half-written card never
 * becomes a run.
 */
export interface OrchestrationProposal {
  version: 1;
  id: string;
  project: string;
  lead: string;
  leadAgent: ConversationAgent;
  /** What the user asked for. */
  request: string;
  status: ProposalStatus;
  title: string;
  summary: string;
  maxWorkers: number;
  /**
   * The {@link TeamLead} preset the plan was made with, by id; null for none
   * (FE-88). `lead` stays the lead's conversation.
   */
  teamLead: string | null;
  /** Check each worker's diff against its brief (BE-64); absent: no. */
  briefCheck?: boolean;
  /**
   * Run each task's `checks` when its worker finishes (FE-191): the user's
   * own switch, off until they click it. Absent: off.
   */
  autoChecks?: boolean;
  tasks: ProposedTask[];
  error: string | null;
}

// ─── Control actions ────────────────────────────────────────────────────────

/** Every action the lead's CLI may send, in the order `--help` lists them. */
export const CONTROL_ACTIONS = [
  "list",
  "delegate",
  "get",
  "wait",
  "respond",
  "answer",
  "steer",
  "message",
  "retry",
  "cancel",
  "review",
  "adopt",
  "finish",
] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

export function isControlAction(value: unknown): value is ControlAction {
  return (
    typeof value === "string" &&
    (CONTROL_ACTIONS as readonly string[]).includes(value)
  );
}

/** `delegate`: queue a worker. */
export interface DelegateInput {
  title: string;
  prompt: string;
  /** Absent: the CLI of the tier's model. */
  agent?: ConversationAgent;
  /**
   * Absent: Jev's `model-tier` answer when enforced and sure; otherwise the
   * `standard` tier.
   */
  model?: string;
  effort?: Effort;
  /**
   * The tier it runs on when it names no model (BE-15): light for chores,
   * heavy only with a `reason`. Absent: Jev's `model-tier` answer when
   * enforced and sure; otherwise `standard`. Ignored when a model is named.
   */
  tier?: Tier;
  /** Why it names Opus or the heavy tier: one line, required for those. */
  reason?: string;
  /**
   * The harness instance it runs on (FE-197/D7), one of `list`'s
   * `instances`. Absent: its agent's default instance. Named without an
   * agent, the agent is the instance's.
   */
  instance?: string;
  files: string[];
  dependsOn?: string[];
}

/** What each action takes. */
export interface ControlInputs {
  /** The run, every task, and the models `delegate` may name. */
  list: Record<string, never>;
  delegate: DelegateInput;
  /** One task, with its latest result, and its changes when `diff` is true. */
  get: { taskId: string; diff?: boolean };
  /** Block until a task changes, at most {@link WAIT_MAX_SECONDS}. */
  wait: { timeoutSeconds?: number };
  /** Allow or deny the tool a worker waits on. */
  respond: {
    taskId: string;
    requestId: string;
    decision: "allow" | "deny";
  };
  /**
   * Answer the question a worker asked, by question text, or skip it.
   *
   * Exactly one of `answers` and `skip`.
   */
  answer: {
    taskId: string;
    requestId: string;
    answers?: Record<string, string>;
    skip?: true;
  };
  /** Redirect a running worker without discarding its work. */
  steer: { taskId: string; text: string; summary?: string };
  /** Another turn for a stopped worker, in its own scope and worktree. */
  message: { taskId: string; text: string; summary?: string };
  /**
   * Retry a stopped worker with corrected write scopes. With `agent` or
   * `model` (BE-02/D2), a new worker on that choice takes over the same
   * worktree; the same agent and model is a plain retry.
   */
  retry: {
    taskId: string;
    text: string;
    files: string[];
    agent?: ConversationAgent;
    model?: string;
    /**
     * Another harness instance of its agent (FE-197/D7): a new worker on
     * it takes over the same worktree, as for another model.
     */
    instance?: string;
  };
  /** Cancel a running or queued task. */
  cancel: { taskId: string };
  /** Accept a completed task's result. */
  review: { taskId: string };
  /**
   * The lead merged the task's work by hand (BE-02/D4): it ends accepted,
   * its worktree never merged, with the lead's note. A live worker is
   * stopped first.
   */
  adopt: { taskId: string; note?: string };
  /** End the run, once every task is accepted or cancelled. */
  finish: Record<string, never>;
}

/** An action with its checked input. */
export type ControlCall = {
  [A in ControlAction]: { action: A; input: ControlInputs[A] };
}[ControlAction];

/** What each action answers with, under `result`. */
export interface ControlResults {
  list: { run: OrchestrationRun };
  delegate: { taskId: string; task: OrchestrationTask };
  get: { task: OrchestrationTask; diff?: WorkerDiff };
  /** `changed` is empty on a timeout, or when nothing is left to wait on. */
  wait: { run: OrchestrationRun; changed: string[] };
  respond: { task: OrchestrationTask };
  answer: { task: OrchestrationTask };
  steer: { task: OrchestrationTask };
  /** `askedUser`: not sent; the user must allow another round (BE-64). */
  message: { task: OrchestrationTask; askedUser?: string };
  retry: { task: OrchestrationTask; askedUser?: string };
  cancel: { task: OrchestrationTask };
  review: { task: OrchestrationTask };
  adopt: { task: OrchestrationTask };
  finish: { run: OrchestrationRun };
}

/** One line the CLI writes to the control server. */
export interface ControlRequest {
  token: string;
  action: ControlAction;
  input: unknown;
  /** The run applies each id at most once; a retry reuses it. */
  requestId: string;
}

/** One line the control server writes back. */
export type ControlResponse =
  | { ok: true; result: unknown }
  | {
      ok: false;
      error: string;
      /** Set when the outcome is unknown: retry with this same id. */
      requestId?: string;
      /** False when retrying cannot help (a refused token, a bad input). */
      retryable?: boolean;
    };

/** The env main sets on the lead's process, and only that process. */
export const CONTROL_ENV = {
  endpoint: "LANEWORK_CONTROL_ENDPOINT",
  token: "LANEWORK_CONTROL_TOKEN",
} as const;

// ─── Validation ─────────────────────────────────────────────────────────────

/** A refused input. The message is meant for the lead to read and fix. */
export class ControlInputError extends Error {
  override name = "ControlInputError";
}

function fail(message: string): never {
  throw new ControlInputError(message);
}

/**
 * `value` as a plain object whose keys are all in `allowed`.
 *
 * @throws When it is not an object, or names a field not in `allowed`.
 */
function strictObject(
  value: unknown,
  allowed: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(`${label} must be a JSON object`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    fail(`${label} must be a JSON object`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length)
    fail(
      `${label} has unknown field${unknown.length > 1 ? "s" : ""} ${unknown
        .map((key) => JSON.stringify(key))
        .join(", ")}. Allowed: ${allowed.length ? allowed.join(", ") : "none"}`,
    );
  return value as Record<string, unknown>;
}

/**
 * A harness instance id (FE-197/D7). Shape only: whether it is one of the
 * task's agent's instances is the run's to say.
 */
function instance(value: unknown, label = "instance"): string {
  if (!isInstanceId(value))
    fail(`${label} must be a harness instance id from list's instances`);
  return value;
}

/**
 * An optional `summary` on a lead's steer or message (BE-06): one line of at
 * most {@link SUMMARY_MAX} characters; absent or blank, none.
 */
function runSummary(value: unknown): { summary?: string } {
  if (value === undefined) return {};
  if (typeof value !== "string")
    fail("summary must be a string: a few words on what is asked");
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length > SUMMARY_MAX)
    fail(
      `summary is longer than ${SUMMARY_MAX} characters: keep it to a few words`,
    );
  return line ? { summary: line } : {};
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim())
    fail(`Provide ${label} as a non-empty string`);
  if (value.length > max) fail(`${label} is longer than ${max} characters`);
  return value.trim();
}

function id(value: unknown, label: string): string {
  if (typeof value !== "string" || !ID_PATTERN.test(value))
    fail(`${label} must be 1-64 letters, digits, - or _`);
  return value;
}

function requestId(value: unknown): string {
  if (typeof value !== "string" || !REQUEST_ID_PATTERN.test(value))
    fail(
      `requestId must be 1-${REQUEST_ID_MAX} letters, digits, ".", ":", - or _`,
    );
  return value;
}

/** A worker's CLI: Claude, Codex, OpenCode or Antigravity (FE-105, BE-25). */
function agent(value: unknown, label = "agent"): ConversationAgent {
  if (!(WORKER_AGENTS as readonly unknown[]).includes(value))
    fail(`${label} must be "claude", "codex", "opencode" or "antigravity"`);
  return value as ConversationAgent;
}

/** A lead's CLI: Claude, Codex or Antigravity, never OpenCode (FE-105/D5). */
function leadAgent(value: unknown, label = "leadAgent"): LeadAgent {
  if (value === "opencode")
    fail(
      `${label} cannot be "opencode": OpenCode runs only as a worker. Lead with Claude, Codex or Antigravity`,
    );
  if (!canLead(value as ConversationAgent))
    fail(`${label} must be "claude", "codex" or "antigravity"`);
  return value as LeadAgent;
}

/** A conductor's own CLI: a run lead's, or OpenCode (BE-31). */
function conductorAgent(value: unknown, label: string): ConductorAgent {
  if (!canConduct(value as ConversationAgent))
    fail(`${label} must be "claude", "codex", "antigravity" or "opencode"`);
  return value as ConductorAgent;
}

/**
 * A model id: a plain name (Claude, Codex), OpenCode's `provider/model` or
 * Antigravity's `agy:<id>`. Given `on`, the id must have that CLI's shape.
 */
function model(
  value: unknown,
  label = "model",
  on: ConversationAgent | null = null,
): string {
  if (typeof value !== "string") fail(`${label} must be a model id from list`);
  const plain = MODEL_ID_PATTERN.test(value);
  const opencode = OPENCODE_MODEL_ID.test(value);
  const antigravity = ANTIGRAVITY_MODEL_ID.test(value);
  if (
    on === "antigravity"
      ? !antigravity
      : on === "opencode"
        ? !opencode
        : on
          ? !plain
          : !plain && !opencode && !antigravity
  )
    fail(
      on === "antigravity"
        ? `${label} must be an Antigravity model id from list (agy:<id>)`
        : on === "opencode"
          ? `${label} must be an OpenCode model id from list (provider/model)`
          : `${label} must be a model id from list`,
    );
  return value;
}

function effort(value: unknown, label = "effort"): Effort {
  if (
    typeof value !== "string" ||
    !(EFFORTS as readonly string[]).includes(value)
  )
    fail(`${label} must be one of ${EFFORTS.join(", ")}`);
  return value as Effort;
}

/**
 * One write scope, project-relative and normalised: `./src//a/` → `src/a`.
 *
 * @throws On an absolute path, a drive letter, or a `..` segment.
 */
export function scopePath(value: unknown, label = "files"): string {
  if (typeof value !== "string" || !value.trim() || value.length > 512)
    fail(`Each entry of ${label} must be a non-empty path`);
  const slashed = value.trim().replace(/\\/g, "/");
  if (slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed))
    fail(
      `${label} entry "${value}" is absolute. Use a project-relative path, or "." for the whole checkout`,
    );
  const parts = slashed.split("/").filter((part) => part && part !== ".");
  if (parts.includes(".."))
    fail(`${label} entry "${value}" leaves the checkout through ".."`);
  return parts.join("/") || ".";
}

/** Write scopes; `[]` is a read-only task, which may write no file at all. */
function scopes(value: unknown, label = "files"): string[] {
  if (!Array.isArray(value) || value.length > FILES_MAX)
    fail(
      `${label} must list at most ${FILES_MAX} project-relative paths, or [] for a task that edits no file`,
    );
  return [...new Set(value.map((entry) => scopePath(entry, label)))];
}

function idList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > TASKS_MAX)
    fail(`${label} must list at most ${TASKS_MAX} task ids`);
  return [...new Set(value.map((entry) => id(entry, `Each of ${label}`)))];
}

/**
 * An `adopt` note (BE-02/D4): at most {@link ADOPT_NOTE_MAX} characters,
 * trimmed; absent or blank, none.
 *
 * @throws {ControlInputError} On a value that is not a string, or too long.
 */
export function adoptNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string")
    fail("note must be a string: how the work was merged");
  const note = value.trim();
  if (note.length > ADOPT_NOTE_MAX)
    fail(`note is longer than ${ADOPT_NOTE_MAX} characters`);
  return note || null;
}

function answers(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("answers must be an object of question text to answer");
  const entries = Object.entries(value);
  if (!entries.length || entries.length > 8)
    fail("answers must hold 1-8 answers");
  return Object.fromEntries(
    entries.map(([question, answer]) => [
      text(question, "a question", 2000),
      text(answer, "an answer", 2000),
    ]),
  );
}

type Parsers = {
  [A in ControlAction]: (input: Record<string, unknown>) => ControlInputs[A];
};

/** Each action's fields, and how they are checked. */
const SCHEMAS: {
  [A in ControlAction]: { fields: readonly string[]; parse: Parsers[A] };
} = {
  list: { fields: [], parse: () => ({}) },
  delegate: {
    fields: [
      "title",
      "prompt",
      "agent",
      "model",
      "effort",
      "tier",
      "reason",
      "instance",
      "files",
      "dependsOn",
    ],
    parse: (input) => {
      const out: DelegateInput = {
        title: text(input.title, "title", TITLE_MAX),
        prompt: text(input.prompt, "prompt", PROMPT_MAX),
        files: scopes(input.files),
      };
      if (input.agent !== undefined) out.agent = agent(input.agent);
      if (input.model !== undefined)
        out.model = model(input.model, "model", out.agent ?? null);
      if (input.effort !== undefined) out.effort = effort(input.effort);
      if (input.tier !== undefined) out.tier = oneOf(input.tier, TIERS, "tier");
      if (input.reason !== undefined)
        out.reason = text(input.reason, "reason", MODEL_REASON_MAX);
      const unexplained = missingModelReason(out);
      if (unexplained) fail(unexplained);
      if (input.instance !== undefined) out.instance = instance(input.instance);
      if (input.dependsOn !== undefined)
        out.dependsOn = idList(input.dependsOn, "dependsOn");
      return out;
    },
  },
  get: {
    fields: ["taskId", "diff"],
    parse: (input) => {
      const out: ControlInputs["get"] = { taskId: id(input.taskId, "taskId") };
      if (input.diff !== undefined) {
        if (typeof input.diff !== "boolean") fail("diff must be true or false");
        out.diff = input.diff;
      }
      return out;
    },
  },
  wait: {
    fields: ["timeoutSeconds"],
    parse: (input) => {
      if (input.timeoutSeconds === undefined) return {};
      const seconds = input.timeoutSeconds;
      if (
        typeof seconds !== "number" ||
        !Number.isFinite(seconds) ||
        seconds < 0 ||
        seconds > WAIT_MAX_SECONDS
      )
        fail(`timeoutSeconds must be 0-${WAIT_MAX_SECONDS}`);
      return { timeoutSeconds: seconds };
    },
  },
  respond: {
    fields: ["taskId", "requestId", "decision"],
    parse: (input) => {
      if (input.decision !== "allow" && input.decision !== "deny")
        fail('decision must be "allow" or "deny"');
      return {
        taskId: id(input.taskId, "taskId"),
        requestId: requestId(input.requestId),
        decision: input.decision,
      };
    },
  },
  answer: {
    fields: ["taskId", "requestId", "answers", "skip"],
    parse: (input) => {
      const base = {
        taskId: id(input.taskId, "taskId"),
        requestId: requestId(input.requestId),
      };
      const hasAnswers = input.answers !== undefined;
      const hasSkip = input.skip !== undefined;
      if (hasAnswers === hasSkip)
        fail('Pass exactly one of "answers" and "skip": true');
      if (hasSkip) {
        if (input.skip !== true) fail("skip must be true");
        return { ...base, skip: true };
      }
      return { ...base, answers: answers(input.answers) };
    },
  },
  steer: {
    fields: ["taskId", "text", "summary"],
    parse: (input) => ({
      taskId: id(input.taskId, "taskId"),
      text: text(input.text, "text", PROMPT_MAX),
      ...runSummary(input.summary),
    }),
  },
  message: {
    fields: ["taskId", "text", "summary"],
    parse: (input) => ({
      taskId: id(input.taskId, "taskId"),
      text: text(input.text, "text", PROMPT_MAX),
      ...runSummary(input.summary),
    }),
  },
  retry: {
    fields: ["taskId", "text", "files", "agent", "model", "instance"],
    parse: (input) => {
      const out: ControlInputs["retry"] = {
        taskId: id(input.taskId, "taskId"),
        text: text(input.text, "text", PROMPT_MAX),
        files: scopes(input.files),
      };
      if (input.agent !== undefined) out.agent = agent(input.agent);
      if (input.model !== undefined)
        out.model = model(input.model, "model", out.agent ?? null);
      if (input.instance !== undefined) out.instance = instance(input.instance);
      return out;
    },
  },
  cancel: {
    fields: ["taskId"],
    parse: (input) => ({ taskId: id(input.taskId, "taskId") }),
  },
  review: {
    fields: ["taskId"],
    parse: (input) => ({ taskId: id(input.taskId, "taskId") }),
  },
  adopt: {
    fields: ["taskId", "note"],
    parse: (input) => {
      const note = adoptNote(input.note);
      return {
        taskId: id(input.taskId, "taskId"),
        ...(note ? { note } : {}),
      };
    },
  },
  finish: { fields: [], parse: () => ({}) },
};

// The checks a conductor's `sessions.*` actions share (conductor-sessions.ts),
// and the page's adopt and retry calls (`main/index.ts`).
export {
  agent as controlAgent,
  effort as controlEffort,
  instance as controlInstance,
  model as controlModel,
  requestId as controlRequestId,
  strictObject as controlObject,
  text as controlText,
};

/**
 * The specialist a call names (FE-223): `specialist`, or `role`, its older
 * name, kept as an alias. One line, at most {@link ROLE_NAME_MAX}
 * characters; undefined when it names none.
 *
 * NOTE: Both may be sent when they agree (case-insensitive, as the lookup
 * is); differing ones are refused rather than one silently winning.
 *
 * @param prefix Before each field's name in a message, e.g. `steps[0].`.
 * @throws {ControlInputError} On a bad value, or two that differ.
 */
export function controlSpecialist(
  specialist: unknown,
  role: unknown,
  prefix = "",
): string | undefined {
  const one = (value: unknown, field: string): string | undefined => {
    if (value === undefined) return undefined;
    const name = text(value, `${prefix}${field}`, ROLE_NAME_MAX);
    if (/[\r\n]/.test(name)) fail(`${prefix}${field} must be one line`);
    return name;
  };
  const named = one(specialist, "specialist");
  const alias = one(role, "role");
  if (named && alias && named.toLowerCase() !== alias.toLowerCase())
    fail(
      `${prefix}specialist "${named}" and ${prefix}role "${alias}" differ: "role" is the old name of "specialist", so send only "specialist".`,
    );
  return named ?? alias;
}

/** The fields each action takes, for `--help` and error messages. */
export function controlFields(action: ControlAction): readonly string[] {
  return SCHEMAS[action].fields;
}

/**
 * Check one control call: a known action, and an input with only its fields.
 *
 * Shapes only. Whether a task exists, a model is allowed or a scope is free
 * is the run's to say.
 *
 * @throws {ControlInputError} On an unknown action, an unknown or missing
 *   field, or a value of the wrong shape.
 */
export function parseControlInput(
  action: unknown,
  input: unknown,
): ControlCall {
  if (!isControlAction(action))
    fail(
      `Unknown action ${JSON.stringify(action)}. Use one of: ${CONTROL_ACTIONS.join(", ")}`,
    );
  const schema = SCHEMAS[action] as {
    fields: readonly string[];
    parse: (input: Record<string, unknown>) => unknown;
  };
  const checked = strictObject(input ?? {}, schema.fields, `${action}'s input`);
  return { action, input: schema.parse(checked) } as ControlCall;
}

/**
 * Check one line from the CLI: the envelope, then the action's input.
 *
 * @throws {ControlInputError} On anything {@link parseControlInput} refuses,
 *   or an envelope with a missing or unknown field.
 */
export function parseControlRequest(
  value: unknown,
): ControlCall & { token: string; requestId: string } {
  const envelope = strictObject(
    value,
    ["token", "action", "input", "requestId"],
    "The request",
  );
  if (typeof envelope.token !== "string" || !envelope.token)
    fail("The request carries no token");
  const call = parseControlInput(envelope.action, envelope.input);
  return {
    ...call,
    token: envelope.token,
    requestId: requestId(envelope.requestId),
  };
}

/**
 * Check a proposal's tasks before any of them may run: shapes, unique ids,
 * known dependencies, no cycle.
 *
 * Whether each agent/model pair is allowed is the caller's to check against
 * the run's choices.
 *
 * @throws {ControlInputError} On the first problem found.
 */
export function parseProposedTasks(value: unknown): ProposedTask[] {
  if (!Array.isArray(value) || !value.length || value.length > TASKS_MAX)
    fail(`Provide 1-${TASKS_MAX} tasks`);
  const tasks = value.map((entry, index): ProposedTask => {
    const label = `Task ${index + 1}`;
    const task = strictObject(
      entry,
      [
        "id",
        "title",
        "prompt",
        "agent",
        "model",
        "effort",
        "tier",
        "reason",
        "instance",
        "files",
        "dependsOn",
        "checks",
      ],
      label,
    );
    const checks = checkCommands(task.checks, label);
    const on =
      task.agent == null ? null : agent(task.agent, `${label}'s agent`);
    return {
      id: id(task.id, `${label}'s id`),
      title: text(task.title, `${label}'s title`, TITLE_MAX),
      prompt: text(task.prompt, `${label}'s prompt`, PROMPT_MAX),
      agent: on,
      model:
        task.model == null ? null : model(task.model, `${label}'s model`, on),
      effort:
        task.effort == null ? null : effort(task.effort, `${label}'s effort`),
      ...(task.tier == null
        ? {}
        : { tier: oneOf(task.tier, TIERS, `${label}'s tier`) }),
      ...(task.reason == null
        ? {}
        : {
            reason: text(task.reason, `${label}'s reason`, MODEL_REASON_MAX),
          }),
      ...(task.instance == null
        ? {}
        : { instance: instance(task.instance, `${label}'s instance`) }),
      files: scopes(task.files, `${label}'s files`),
      dependsOn: idList(task.dependsOn ?? [], `${label}'s dependsOn`),
      ...(checks.length ? { checks } : {}),
    };
  });
  const byId = new Map(tasks.map((task) => [task.id, task]));
  if (byId.size !== tasks.length) fail("Task ids must be unique");
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (key: string) => {
    const task = byId.get(key);
    if (!task) fail(`A dependency names an unknown task "${key}"`);
    if (visiting.has(key)) fail("The tasks' dependencies form a cycle");
    if (done.has(key)) return;
    visiting.add(key);
    for (const next of task.dependsOn) visit(next);
    visiting.delete(key);
    done.add(key);
  };
  for (const task of tasks) visit(task.id);
  return tasks;
}

/**
 * A task's check commands (FE-191); null or absent, none.
 *
 * NOTE: A control or invisible formatting character is refused: the card
 * must show exactly what the shell is given.
 */
function checkCommands(value: unknown, label: string): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > TASK_CHECKS_MAX)
    fail(`${label}'s checks must list at most ${TASK_CHECKS_MAX} commands`);
  return value.map((entry, index) => {
    const name = `${label}'s check ${index + 1}`;
    const command = oneLine(entry, name, TASK_CHECK_MAX);
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(command))
      fail(`${name} holds a control or invisible character`);
    return command;
  });
}

/**
 * Check a proposal the renderer asks main to approve.
 *
 * Only a `ready` proposal may be approved; its tasks go through
 * {@link parseProposedTasks}.
 *
 * @throws {ControlInputError} On a missing or unknown field, or a bad value.
 */
export function parseProposal(value: unknown): OrchestrationProposal {
  const input = strictObject(
    value,
    [
      "version",
      "id",
      "project",
      "lead",
      "leadAgent",
      "request",
      "status",
      "title",
      "summary",
      "maxWorkers",
      "teamLead",
      "briefCheck",
      "autoChecks",
      "tasks",
      "error",
    ],
    "The proposal",
  );
  // NOTE: Absent reads as null, so a card written before FE-88 still approves.
  const teamLead =
    input.teamLead == null ? null : leadRef(input.teamLead, "teamLead");
  if (input.briefCheck !== undefined && typeof input.briefCheck !== "boolean")
    fail("briefCheck must be true or false");
  if (input.autoChecks !== undefined && typeof input.autoChecks !== "boolean")
    fail("autoChecks must be true or false");
  if (input.version !== 1) fail("Unknown proposal version");
  if (input.status !== "ready") fail("Only a ready proposal can be approved");
  if (typeof input.project !== "string" || !input.project)
    fail("project must be a slug");
  if (typeof input.lead !== "string" || !input.lead)
    fail("lead must be a conversation id");
  if (
    !Number.isInteger(input.maxWorkers) ||
    (input.maxWorkers as number) < 1 ||
    (input.maxWorkers as number) > WORKERS_MAX
  )
    fail(`maxWorkers must be 1-${WORKERS_MAX}`);
  return {
    version: 1,
    id: id(input.id, "id"),
    project: input.project,
    lead: input.lead,
    leadAgent: leadAgent(input.leadAgent),
    // NOTE: Cut, never refused: it is the user's message as they sent it,
    // which the composer lets run longer, and a run only shows it.
    request: text(
      typeof input.request === "string"
        ? input.request.trim().slice(0, PROMPT_MAX)
        : input.request,
      "request",
      PROMPT_MAX,
    ),
    status: "ready",
    title: text(input.title, "title", TITLE_MAX),
    summary: text(input.summary, "summary", 2000),
    maxWorkers: input.maxWorkers as number,
    teamLead,
    briefCheck: input.briefCheck === true,
    autoChecks: input.autoChecks === true,
    tasks: parseProposedTasks(input.tasks),
    error: null,
  };
}

// ─── Jev ────────────────────────────────────────────────────────────────────
//
// Jev answers small, bounded questions — pick one of these options — with a
// calibrated probability, so the lead's expensive model is asked only when
// Jev is unsure. Every answer below its point's threshold, or made while the
// point is in shadow, goes to the lead as if Jev were not there.
//
// NOTE: Jev never decides an irreversible action (D12). The caller does not
// ask it about one; `permission` is for read-only allows and plain denies.

/** Where the judge runs. */
export const JEV_PROVIDERS = ["openrouter", "typesafe", "local"] as const;
export type JevProvider = (typeof JEV_PROVIDERS)[number];

/**
 * What Jev may be asked about (D11).
 *
 * - `model-tier`: which tier a delegated task runs on.
 * - `permission`: allow a read-only tool, or deny one plainly out of bounds.
 * - `report`: whether a worker's final report says its checks passed.
 */
export const JUDGE_POINTS = ["model-tier", "permission", "report"] as const;
export type JudgePoint = (typeof JUDGE_POINTS)[number];

/** Shadow: answer and log, never act. Enforce: act above the threshold. */
export const JUDGE_MODES = ["shadow", "enforce"] as const;
export type JudgeMode = (typeof JUDGE_MODES)[number];

export interface JudgePointConfig {
  mode: JudgeMode;
  /** 0-1: Jev acts only when its probability reaches this. */
  threshold: number;
}

/** The model a tier runs on. */
export interface TierModel {
  agent: ConversationAgent;
  model: string;
  effort: Effort | null;
}

/**
 * The tiers' models when Jev has none set, on Claude (BE-15): light for
 * chores, standard for ordinary work, heavy only with a reason. Jev's
 * defaults, a run's on a Claude lead, and a conductor's sessions.
 */
export const DEFAULT_TIERS: Readonly<Record<Tier, TierModel>> = {
  light: { agent: "claude", model: "claude-haiku-5-5", effort: "low" },
  standard: { agent: "claude", model: "claude-sonnet-5-5", effort: "medium" },
  heavy: { agent: "claude", model: "claude-opus-5-5", effort: "high" },
};

/**
 * Why a task or session must say why it named its model (BE-15/D3), or
 * null when it need not: the heavy tier and Opus cost twice standard's. A
 * tier beside a named model is ignored, so only the model counts then.
 */
export function missingModelReason(input: {
  model?: string | null;
  tier?: Tier | null;
  reason?: string | null;
}): string | null {
  const tier = input.model ? null : input.tier;
  if (input.reason || !needsModelReason(input.model, tier)) return null;
  return `${input.model ? `Model "${input.model}"` : 'Tier "heavy"'} needs "reason": one line on why it needs it. Leave model out for the standard tier (Sonnet), or set "tier":"light" for a chore.`;
}

/**
 * Jev's settings.
 *
 * NOTE: The API key is not here. It goes to main alone, through
 * {@link DesktopJevApi.setKey}, is kept with `safeStorage`, and never reaches
 * the page, an agent's env or a log; the page only learns `hasKey`.
 */
export interface JevConfig {
  /** Null: Jev is off and the lead decides everything (D14). */
  provider: JevProvider | null;
  /**
   * The API base URL. Empty: the provider's own (OpenRouter, TypeSafe).
   * Required for `local`: an OpenAI-compatible server the user runs, such as
   * Ollama, llama.cpp or LM Studio (D10).
   */
  endpoint: string;
  /** The judge's model id at the provider. */
  model: string;
  points: Record<JudgePoint, JudgePointConfig>;
  /** What `model-tier` picks between. */
  tiers: Record<Tier, TierModel>;
}

/** Main's view of the config for the page: the config, and whether a key is kept. */
export interface JevState {
  config: JevConfig;
  hasKey: boolean;
}

/** One bounded question. */
export interface JudgeRequest {
  point: JudgePoint;
  question: string;
  /** 2-16 distinct options; Jev answers with exactly one of them. */
  options: string[];
  /** What Jev may read to answer: the task, the tool call, the report. */
  context: string;
}

/** Jev's answer to one question. */
export interface JudgeResult {
  point: JudgePoint;
  /** One of the request's options; null when Jev could not answer. */
  choice: string | null;
  /** Jev's probability for `choice`, 0-1; 0 when it could not answer. */
  p: number;
  mode: JudgeMode;
  /**
   * Whether the caller may act on `choice`: enforce mode, and `p` reached the
   * threshold. False: escalate to the lead.
   */
  decided: boolean;
  /**
   * - `judge`: the provider answered.
   * - `off`: no provider is set.
   * - `error`: the provider failed; `error` says how.
   */
  source: "judge" | "off" | "error";
  error: string | null;
  /** The shadow-log entry this answer was written to. */
  logId: string;
}

/** One line of Jev's log: what it answered, and what was done in the end. */
export interface JudgeLogEntry {
  id: string;
  at: number;
  point: JudgePoint;
  question: string;
  options: string[];
  choice: string | null;
  p: number;
  mode: JudgeMode;
  decided: boolean;
  /** What the lead (or Jev, when decided) chose; null until known. */
  outcome: string | null;
}

/** The most a judge request's context may weigh, in characters. */
export const JUDGE_CONTEXT_MAX = 20_000;

/**
 * A tier's model, or a team lead's own (`lead`: Claude or Codex only). A
 * tier's runs a worker, so it may be OpenCode's (FE-105).
 */
function tierModel(
  value: unknown,
  label: string,
  conductor = false,
): TierModel {
  const input = strictObject(value, ["agent", "model", "effort"], label);
  const on = conductor
    ? conductorAgent(input.agent, `${label}'s agent`)
    : agent(input.agent, `${label}'s agent`);
  return {
    agent: on,
    model: model(input.model, `${label}'s model`, on),
    effort:
      input.effort == null ? null : effort(input.effort, `${label}'s effort`),
  };
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T {
  if (
    typeof value !== "string" ||
    !(allowed as readonly string[]).includes(value)
  )
    fail(`${label} must be one of ${allowed.join(", ")}`);
  return value as T;
}

function pointConfig(value: unknown, label: string): JudgePointConfig {
  const input = strictObject(value, ["mode", "threshold"], label);
  const threshold = input.threshold;
  if (
    typeof threshold !== "number" ||
    !Number.isFinite(threshold) ||
    threshold < 0 ||
    threshold > 1
  )
    fail(`${label}'s threshold must be 0-1`);
  return { mode: oneOf(input.mode, JUDGE_MODES, `${label}'s mode`), threshold };
}

function endpoint(value: unknown): string {
  if (typeof value !== "string" || value.length > 512)
    fail("endpoint must be a URL, or empty");
  const trimmed = value.trim();
  if (!trimmed) return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    fail("endpoint must be an http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    fail("endpoint must be an http(s) URL");
  if (url.username || url.password)
    fail("endpoint must not carry credentials; set the API key instead");
  // Plain http sends the API key in clear: only to this machine (D10).
  if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname))
    fail(
      "endpoint must use https, or http only on this machine (localhost, 127.0.0.1, ::1)",
    );
  return trimmed.replace(/\/+$/, "");
}

/** The hosts plain http may reach: `URL.hostname` keeps IPv6's brackets. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The origin Jev's key is sent to: the endpoint's, or the provider's own
 * when it is empty. Null when Jev is off.
 *
 * NOTE: The key is kept for one provider and one origin (D10). Changing
 * either forgets it, so a key typed for OpenRouter never reaches a server
 * the endpoint field was later pointed at.
 */
export function jevKeyOrigin(
  config: Pick<JevConfig, "provider" | "endpoint">,
): string | null {
  if (!config.provider) return null;
  const base = config.endpoint || JEV_DEFAULT_ENDPOINTS[config.provider];
  if (!base) return null;
  try {
    return new URL(base).origin;
  } catch {
    return null;
  }
}

/** Each provider's own API base; `local` has none. */
export const JEV_DEFAULT_ENDPOINTS: Record<JevProvider, string> = {
  openrouter: "https://openrouter.ai/api/v1",
  typesafe: "https://api.typesafe.ai",
  local: "",
};

/**
 * Check a Jev config from the renderer or from disk.
 *
 * @throws {ControlInputError} On a missing or unknown field, or a bad value.
 */
export function parseJevConfig(value: unknown): JevConfig {
  const input = strictObject(
    value,
    ["provider", "endpoint", "model", "points", "tiers"],
    "Jev's config",
  );
  const provider =
    input.provider === null
      ? null
      : oneOf(input.provider, JEV_PROVIDERS, "provider");
  const url = endpoint(input.endpoint);
  if (provider === "local" && !url)
    fail("A local judge needs the endpoint of its OpenAI-compatible server");
  if (typeof input.model !== "string" || input.model.length > 200)
    fail("model must be a model id");
  const judgeModel = input.model.trim();
  if (provider && !judgeModel) fail("Name the judge's model");
  const points = strictObject(input.points, JUDGE_POINTS, "Jev's points");
  const tiers = strictObject(input.tiers, TIERS, "Jev's tiers");
  return {
    provider,
    endpoint: url,
    model: judgeModel,
    points: {
      "model-tier": pointConfig(points["model-tier"], "model-tier"),
      permission: pointConfig(points.permission, "permission"),
      report: pointConfig(points.report, "report"),
    },
    tiers: {
      light: tierModel(tiers.light, "light"),
      standard: tierModel(tiers.standard, "standard"),
      heavy: tierModel(tiers.heavy, "heavy"),
    },
  };
}

/**
 * Check a judge request (Settings' Test connection, or main's own callers).
 *
 * @throws {ControlInputError} On a missing or unknown field, or a bad value.
 */
export function parseJudgeRequest(value: unknown): JudgeRequest {
  const input = strictObject(
    value,
    ["point", "question", "options", "context"],
    "The judge request",
  );
  if (
    !Array.isArray(input.options) ||
    input.options.length < 2 ||
    input.options.length > 16
  )
    fail("options must list 2-16 choices");
  const options = input.options.map((option) => text(option, "an option", 200));
  if (new Set(options).size !== options.length)
    fail("options must be distinct");
  if (
    typeof input.context !== "string" ||
    input.context.length > JUDGE_CONTEXT_MAX
  )
    fail(`context must be a string of at most ${JUDGE_CONTEXT_MAX} characters`);
  return {
    point: oneOf(input.point, JUDGE_POINTS, "point"),
    question: text(input.question, "question", 2000),
    options,
    context: input.context,
  };
}

/**
 * Check an API key the page hands main. Null forgets the kept key.
 *
 * @throws {ControlInputError} On anything but a short single-line string.
 */
export function parseJevKey(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !value.trim() || value.length > 1024)
    fail("The API key must be a non-empty string");
  if (/[\r\n]/.test(value)) fail("The API key must be one line");
  return value.trim();
}

// ─── Team leads (FE-88) ─────────────────────────────────────────────────────
//
// A team lead is a preset for `/orchestrate`: who leads, what it is told,
// which workers it may hand work to, how many at once, the checks a worker's
// report must cover, and Jev overrides. The user picks one on the proposal
// card; the run keeps its id.
//
// Two places hold them, and `list` merges them in this order (none ships
// with the app since FE-95):
//
// - `personal`: the user's own, saved from the rail, for every project.
// - `repo`: `.lanework/leads/<id>.md` a project checks in, frontmatter plus
//   instructions. Its id is `repo:<id>` (D3), so it never shadows a personal
//   lead, and it may not override Jev (D1). One that fails to parse is left
//   out and reported in {@link LeadsList.errors}, never half-read.

/** What a team lead's id may be: a slug, also its file name in a repo. */
export const LEAD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
/**
 * What names a team lead anywhere (D3): a built-in or personal lead's id, or
 * `repo:` and a repo file's stem. A repo lead lives in its own namespace, so
 * a file a project checks in never stands in for a lead the user trusts.
 */
export const LEAD_REF_PATTERN = /^(?:repo:)?[a-z0-9][a-z0-9-]{0,47}$/;
/** What a repo lead's id starts with. */
export const REPO_LEAD_PREFIX = "repo:";
/** The longest a team lead's name may be. */
export const LEAD_NAME_MAX = 60;
/** The longest a team lead's instructions may be. */
export const LEAD_INSTRUCTIONS_MAX = 20_000;
/** The most workers one team lead may list. */
export const LEAD_WORKERS_MAX = 16;
/** The most checks one team lead may list. */
export const LEAD_CHECKS_MAX = 8;
/** The longest one check may be. */
export const LEAD_CHECK_MAX = 300;
/** The most context files one conductor may list (FE-96). */
export const LEAD_CONTEXT_FILES_MAX = 20;
/** The most texts a user adds to a conductor's memory (FE-219). */
export const LEAD_NOTES_MAX = 30;
/** The longest one of them, in characters. */
export const LEAD_NOTE_MAX = 500;

/** A lead's `notes`: trimmed, non-empty, distinct, within the limits. */
function leadNotes(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > LEAD_NOTES_MAX)
    fail(`notes must list at most ${LEAD_NOTES_MAX} texts`);
  const out: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string") fail(`Note ${index + 1} must be a string`);
    const text = entry.trim();
    if (text.length > LEAD_NOTE_MAX)
      fail(`Note ${index + 1} is longer than ${LEAD_NOTE_MAX} characters`);
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/**
 * Which parts of its memory a conductor uses (FE-222): its own notes on the
 * project (`remembers`) and what the user added (`added`, the texts and
 * context files). Absent or true: on. Only an off part is kept.
 */
export interface LeadMemory {
  remembers?: false;
  added?: false;
}

/** A lead's `memory`: the parts turned off, or null for all on. */
function leadMemory(value: unknown): LeadMemory | null {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value))
    fail("memory must be an object");
  const out: LeadMemory = {};
  for (const [key, on] of Object.entries(value)) {
    if (key !== "remembers" && key !== "added")
      fail(`memory has no "${key}"; it takes remembers and added`);
    if (typeof on !== "boolean") fail(`memory.${key} must be true or false`);
    if (!on) out[key] = false;
  }
  return Object.keys(out).length ? out : null;
}

/** Whether `lead` uses its own notes on the project (FE-222). */
export function remembersOn(lead: Pick<TeamLead, "memory">): boolean {
  return lead.memory?.remembers !== false;
}

/** Whether `lead` uses what the user added: texts and files (FE-222). */
export function addedOn(lead: Pick<TeamLead, "memory">): boolean {
  return lead.memory?.added !== false;
}
/** The longest one context file's path may be. */
export const LEAD_CONTEXT_PATH_MAX = 1024;
/** The most connector names one conductor may disable (FE-166). */
export const LEAD_CONNECTORS_MAX = 100;
/** The longest one connector name may be. */
export const LEAD_CONNECTOR_NAME_MAX = 100;
/** The longest a worker's role name may be (FE-179). */
export const ROLE_NAME_MAX = 40;
/** The longest a role's inline instructions may be. */
export const ROLE_INSTRUCTIONS_MAX = 8000;
/** The most context files one role may list. */
export const ROLE_CONTEXT_FILES_MAX = 10;
/** The most deny rules one conductor's tool policy may list (FE-179). */
export const LEAD_TOOL_DENY_MAX = 20;
/** The longest one deny rule may be. */
export const LEAD_TOOL_RULE_MAX = 200;

/** Where a team lead comes from. */
export const LEAD_SOURCES = ["personal", "repo"] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

/**
 * The icons a team lead may wear: Hugeicons names the app already draws, so
 * the page maps each to its component without loading any other.
 */
export const LEAD_ICONS = [
  "Robot02Icon",
  "Brain02Icon",
  "Flowchart01Icon",
  "Target02Icon",
  "Shield01Icon",
  "MagicWand01Icon",
  "SparklesIcon",
  "Wrench01Icon",
  "Layers01Icon",
  "Idea01Icon",
  "FlashIcon",
  "AiChipIcon",
] as const;
export type LeadIcon = (typeof LEAD_ICONS)[number];

/** A worker a team lead may hand work to: Claude, Codex or OpenCode (FE-105). */
export interface TeamLeadWorker {
  agent: ConversationAgent;
  model: string;
  /** Jev's tier this worker stands for; null when it stands for none. */
  tier: Tier | null;
  /**
   * The role this worker plays (FE-179): a name sessions_start picks it by,
   * unique across the lead's workers (case-insensitive). Absent, it is a
   * plain worker as before.
   */
  role?: string;
  /** The role's effort; null or absent leaves it to the caller. */
  effort?: Effort | null;
  /** What the role is told before its task; at most {@link ROLE_INSTRUCTIONS_MAX}. */
  instructions?: string;
  /**
   * A project-relative file holding the role's instructions (e.g.
   * `.claude/agents/producer.md`), read at start time. Never with `instructions`.
   */
  instructionsFile?: string;
  /** Files and folders the role reads first, as {@link TeamLead.contextFiles}. */
  contextFiles?: string[];
  /**
   * Whether the role spends paid credits; false when absent. The conductor
   * calls it a specialist that asks the user before starting (FE-223): a
   * session or chain step on it waits on the user's Allow in the chat.
   */
  paid?: boolean;
}

/**
 * Tools a conductor's own process may not use (FE-179), in Claude Code
 * permission-rule syntax: `Read(**\/*.png)`, `Bash(ffmpeg:*)`. Never applied
 * to its sessions or workers: they do that work instead.
 */
export interface LeadToolPolicy {
  deny: string[];
}

export interface TeamLead {
  id: string;
  name: string;
  icon: LeadIcon;
  /**
   * A project-style avatar or a pixel mascot. Absent wears {@link TeamLead.icon}.
   */
  avatar?: ConductorAvatar;
  /**
   * The conductor's own CLI ({@link CONDUCTOR_AGENTS}, OpenCode too since
   * BE-31), model and effort. A run it proposes still needs a run lead.
   */
  lead: TierModel;
  /**
   * The account (harness instance, FE-197) of the lead's CLI its own
   * conversation and its sessions start on; absent: that CLI's default
   * account. Kept only on a personal conductor: a project's file cannot
   * name an account of yours.
   */
  instance?: string;
  /** Told to the lead before the user's request; may be empty. */
  instructions: string;
  /**
   * Files and folders in the project it reads before it answers or plans
   * (FE-96): project-relative, `/`-separated, never absolute or `..`. Only
   * the paths travel; it reads them itself, so it always sees the latest.
   */
  contextFiles: string[];
  /**
   * What the user asked it to remember about this project (FE-219): short
   * texts, sent with its rules. Absent or empty: none.
   */
  notes?: string[];
  /** The parts of its memory turned off (FE-222); absent: all on. */
  memory?: LeadMemory;
  /**
   * BE-38: whether it reports to the project's Assistant: Lanework's note
   * when its turn ends, and its own conversation_message to it. Absent is on;
   * false stops both, except a wait on the user and a failed turn. Ignored
   * on the Assistant itself.
   */
  reportsToAssistant?: boolean;
  /**
   * 0-{@link LEAD_WORKERS_MAX} distinct agent/model pairs. None (FE-95): it
   * picks from every model the app offers, as a run without a lead does, and
   * the Decision judge picks the tier when one is set.
   */
  workers: TeamLeadWorker[];
  /** 1-{@link WORKERS_MAX}. */
  maxWorkers: number;
  /** One line each: what a worker's report must show before it is accepted. */
  checks: string[];
  /**
   * Points that differ from Jev's settings for runs under this lead; null for
   * none. Always null for a `repo` lead (D1).
   */
  jev: Partial<Record<JudgePoint, JudgePointConfig>> | null;
  /**
   * What its own conversation may do without asking (FE-95); null for the
   * composer's default. Always null for a `repo` lead, as `jev` is.
   */
  permission: Permission | null;
  /**
   * Connectors (MCP servers) this conductor may use (FE-220): an allowlist,
   * so every connector of its agent not named here is denied to its process,
   * one added later included. Absent allows none once the project's
   * conductors are marked as moved over (main's lead store); before that a
   * lead with no field still had every connector, and main lists it as an
   * empty denylist until it moves. Lanework's own servers are never listed
   * and always stay on. Allowed on a `repo` conductor too.
   *
   * A lead saved before FE-220 may still hold the old denylist
   * ({@link LegacyLeadConnectors}, `disabled: []` meaning every connector)
   * until main migrates it; read it only through {@link leadConnectorRule}
   * and {@link connectorDenyList}.
   */
  connectors?: LeadConnectors | LegacyLeadConnectors;
  /** Tools denied to the conductor's own process (FE-179). Absent denies none. */
  toolPolicy?: LeadToolPolicy;
  /**
   * Where this conductor's conversation compacts (FE-258/D2), over the app's
   * Settings → Power saver limit. Absent uses the app's. Claude and
   * Antigravity conductors only; read when its process starts.
   */
  compactWindow?: CompactWindow;
  /**
   * The project's Assistant (FE-206): the one conductor the user talks to
   * every day, which directs the others under an autonomy policy
   * (`shared/assistant.ts`). Exactly one per project, provisioned by the
   * app; never created, duplicated or deleted by the user. Only a personal
   * conductor may carry it: a project's file never can. Absent: false.
   */
  assistant?: boolean;
  /**
   * How the Assistant talks (FE-212); absent is the default voice
   * (`shared/assistant.ts`). Ignored on any other conductor.
   */
  voice?: AssistantVoice;
  /**
   * How the Assistant's chat looks (FE-216): the colour of the user's
   * bubbles, as Signal's chat colour. Absent is the default look. Ignored
   * on any other conductor.
   */
  appearance?: AssistantAppearance;
  source: LeadSource;
}

/** The colours the user's bubbles can take in the Assistant's chat (FE-216). */
export const ASSISTANT_BUBBLES = [
  "auto",
  "black",
  "ultramarine",
  "crimson",
  "vermilion",
  "burlap",
  "forest",
  "wintergreen",
  "teal",
  "blue",
  "indigo",
  "violet",
  "plum",
  "taupe",
  "steel",
  "ember",
  "midnight",
  "infrared",
  "lagoon",
  "fluorescent",
  "basil",
] as const;
export type AssistantBubble = (typeof ASSISTANT_BUBBLES)[number];

export interface AssistantAppearance {
  bubble: AssistantBubble;
}

export const DEFAULT_ASSISTANT_APPEARANCE: AssistantAppearance = {
  bubble: "auto",
};

/** The voices the Assistant can talk in (FE-212). */
export const ASSISTANT_VOICES = ["calm", "warm", "cheeky"] as const;
export type AssistantVoice = (typeof ASSISTANT_VOICES)[number];

/**
 * What a new conductor starts with, and keeps: the rail's dialog has no
 * page for them (FE-95). No workers, so it picks from every model and the
 * Decision judge picks the tier; three at once; no required checks.
 */
export const CONDUCTOR_DEFAULTS = {
  workers: [] as readonly TeamLeadWorker[],
  maxWorkers: 3,
  checks: [] as readonly string[],
  // NOTE: no policy (rather than an empty one) so a spread default never
  // shares one mutable deny list between drafts.
  toolPolicy: undefined as LeadToolPolicy | undefined,
} as const;

/**
 * A new conductor's instructions: the sections agent instructions usually
 * have, each with a hint for the person writing them (FE-95). The hints are
 * HTML comments, left out of what the conductor is told
 * (`withoutComments`), so an unfilled section costs nothing.
 */
export const CONDUCTOR_INSTRUCTIONS = `## Role
<!-- What it leads, and what a good outcome looks like. -->

## Approach
<!-- How it splits work, what it does itself, what it hands to workers. -->

## Rules
<!-- Hard limits: files it must not touch, commands it must not run. -->

## Done means
<!-- What must be true before it reports back: checks, tests, a summary. -->
`;

/**
 * `text` without its HTML comments, and without the headings left with
 * nothing under them: an unfilled template reads as no instructions.
 */
export function withoutComments(text: string): string {
  const lines = text.replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const kept = lines.filter((line, index) => {
    if (!/^#{1,6}\s/.test(line)) return true;
    // A heading stays when something other than blank lines comes before the
    // next heading of the same or a higher level, or the end.
    const level = /^#+/.exec(line)?.[0].length ?? 1;
    for (const next of lines.slice(index + 1)) {
      const heading = /^(#{1,6})\s/.exec(next);
      if (heading && (heading[1]?.length ?? 1) <= level) return false;
      if (next.trim() && !heading) return true;
      if (heading) return true;
    }
    return false;
  });
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A team lead as the page saves it: the source is main's to set. */
export type TeamLeadInput = Omit<TeamLead, "source">;

/** The connectors a conductor may use (FE-220): see {@link TeamLead}. */
export interface LeadConnectors {
  enabled: string[];
}

/**
 * The denylist a lead was saved with before FE-220 (FE-166): every
 * connector on except these. Only the migration reads it.
 */
export interface LegacyLeadConnectors {
  disabled: string[];
}

/** Whether `value` is a pre-FE-220 denylist still waiting for its migration. */
export function isLegacyConnectors(
  value: LeadConnectors | LegacyLeadConnectors | undefined,
): value is LegacyLeadConnectors {
  return !!value && "disabled" in value && Array.isArray(value.disabled);
}

/**
 * The rule a conductor's process starts under: its allowlist (none when
 * absent), or its old denylist while the migration waits for an inventory.
 */
export function leadConnectorRule(
  lead: Pick<TeamLead, "connectors">,
): LeadConnectors | LegacyLeadConnectors {
  return lead.connectors ?? { enabled: [] };
}

/**
 * The FE-220 migration of one lead: every connector `inventory` knows minus
 * what the old denylist turned off, so what was on stays on. A name the
 * inventory does not know is not added: it was either off, or is unknown.
 * Pure, so running it twice on the same inventory gives the same list.
 *
 * @param inventory The non-Lanework connector names known for the project.
 */
export function migrateLeadConnectors(
  legacy: LegacyLeadConnectors,
  inventory: readonly string[],
): LeadConnectors {
  const off = new Set(legacy.disabled);
  return {
    enabled: [...new Set(inventory)]
      .filter((name) => !off.has(name))
      .sort()
      .slice(0, LEAD_CONNECTORS_MAX),
  };
}

/**
 * The connectors a process is denied under `rule`, of the ones `inventory`
 * holds for its agent. An allowlist denies every inventory name it does not
 * name; a legacy denylist (migration still waiting) denies just its names,
 * as it always did, so a missing inventory never turns everything off.
 * Lanework's own servers must already be left out of `inventory`.
 */
export function connectorDenyList(
  rule: LeadConnectors | LegacyLeadConnectors,
  inventory: readonly string[],
): string[] {
  if (isLegacyConnectors(rule)) return [...new Set(rule.disabled)];
  const on = new Set(rule.enabled);
  return [...new Set(inventory)].filter((name) => !on.has(name));
}

/** The names of `named` that `rule`, a conductor's, does not let it use. */
export function connectorsNotAllowed(
  rule: LeadConnectors | LegacyLeadConnectors,
  named: readonly string[],
): string[] {
  if (isLegacyConnectors(rule)) {
    const off = new Set(rule.disabled);
    return named.filter((name) => off.has(name));
  }
  const on = new Set(rule.enabled);
  return named.filter((name) => !on.has(name));
}

/**
 * The rule a session a conductor started runs under (FE-227/D1): only the
 * connectors `named` for its task, of those its conductor's `rule` allows;
 * none when it names none.
 */
export function sessionConnectorRule(
  rule: LeadConnectors | LegacyLeadConnectors,
  named: readonly string[],
): LeadConnectors {
  const refused = new Set(connectorsNotAllowed(rule, named));
  return {
    enabled: [...new Set(named)].filter((name) => !refused.has(name)).sort(),
  };
}

/**
 * A `sessions.start` or chain step's `connectors` (FE-227/D1): the names of
 * the conductor's connectors the session may use; absent, none.
 *
 * @throws {ControlInputError} On a bad list.
 */
export function controlConnectors(
  value: unknown,
  label = "connectors",
): string[] {
  if (!Array.isArray(value))
    fail(`${label} must be a list of connector names, such as ["slack"]`);
  if (value.length > LEAD_CONNECTORS_MAX)
    fail(`${label} must list at most ${LEAD_CONNECTORS_MAX} connector names`);
  return [
    ...new Set(
      value.map((entry, index) =>
        oneLine(entry, `${label}[${index}]`, LEAD_CONNECTOR_NAME_MAX),
      ),
    ),
  ];
}

/** Every team lead a project sees, and the repo files that were refused. */
export interface LeadsList {
  leads: TeamLead[];
  /** The one the proposal card starts on; null for none. */
  defaultId: string | null;
  /** `file` is repo-relative. */
  errors: { file: string; error: string }[];
}

/** A lead's name as an id: lower case, accents off, dashes between words. */
export const leadSlug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");

/** The first free `base`, `base-2`, `base-3`… among `taken`. */
export function freeLeadId(base: string, taken: ReadonlySet<string>): string {
  const root = base || "lead";
  if (!taken.has(root)) return root;
  for (let n = 2; ; n++) {
    const id = `${root.slice(0, 44)}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * A team lead's id.
 *
 * @throws {ControlInputError} When it is not a {@link LEAD_ID_PATTERN} slug.
 */
export function leadId(value: unknown, label = "id"): string {
  if (typeof value !== "string" || !LEAD_ID_PATTERN.test(value))
    fail(
      `${label} must be 1-48 lowercase letters, digits or -, starting with a letter or digit`,
    );
  return value;
}

/**
 * A reference to a team lead: a built-in or personal id, or `repo:<stem>`.
 *
 * @throws {ControlInputError} When it is not a {@link LEAD_REF_PATTERN} ref.
 */
export function leadRef(value: unknown, label = "id"): string {
  if (typeof value !== "string" || !LEAD_REF_PATTERN.test(value))
    fail(
      `${label} must be a team lead's id, or repo: and the id of one in .lanework/leads`,
    );
  return value;
}

function oneLine(value: unknown, label: string, max: number): string {
  const line = text(value, label, max);
  if (/[\r\n]/.test(line)) fail(`${label} must be one line`);
  return line;
}

/**
 * One context file's path, as `TeamLead.contextFiles` keeps it: relative to
 * the project, `/` between parts, no `./`, no trailing `/`.
 *
 * @throws {ControlInputError} When it is empty, absolute, or climbs out.
 */
export function contextPath(value: unknown, label = "Context file"): string {
  const raw = oneLine(value, label, LEAD_CONTEXT_PATH_MAX);
  if (raw.includes("\\")) fail(`${label} must use / between folders`);
  if (raw.startsWith("/") || raw.startsWith("~") || /^[A-Za-z]:/.test(raw))
    fail(`${label} must be relative to the project, not absolute`);
  const parts = raw.split("/").filter((part) => part && part !== ".");
  if (!parts.length) fail(`${label} must name a file or folder in the project`);
  if (parts.includes(".."))
    fail(`${label} must stay inside the project: no ..`);
  return parts.join("/");
}

function leadContextFiles(
  value: unknown,
  max = LEAD_CONTEXT_FILES_MAX,
  label = "contextFiles",
  entryLabel = "Context file",
): string[] {
  const list = value ?? [];
  if (!Array.isArray(list) || list.length > max)
    fail(`${label} must list at most ${max} paths`);
  return [
    ...new Set(
      list.map((entry, index) =>
        contextPath(entry, `${entryLabel} ${index + 1}`),
      ),
    ),
  ];
}

/**
 * A worker's role fields (FE-179), only those set: a worker without a role
 * parses to exactly what it did before.
 */
function workerRole(
  input: Record<string, unknown>,
  label: string,
): Omit<TeamLeadWorker, "agent" | "model" | "tier"> {
  const out: Omit<TeamLeadWorker, "agent" | "model" | "tier"> = {};
  if (input.role != null)
    out.role = oneLine(input.role, `${label}'s role`, ROLE_NAME_MAX);
  if (input.effort != null)
    out.effort = effort(input.effort, `${label}'s effort`);
  if (input.instructions != null && input.instructionsFile != null)
    fail(`${label} has both instructions and instructionsFile: keep one`);
  if (input.instructions != null) {
    if (
      typeof input.instructions !== "string" ||
      input.instructions.length > ROLE_INSTRUCTIONS_MAX
    )
      fail(
        `${label}'s instructions must be a string of at most ${ROLE_INSTRUCTIONS_MAX} characters`,
      );
    const instructions = input.instructions.trim();
    if (instructions) out.instructions = instructions;
  }
  if (input.instructionsFile != null)
    out.instructionsFile = contextPath(
      input.instructionsFile,
      `${label}'s instructionsFile`,
    );
  if (input.contextFiles != null) {
    const files = leadContextFiles(
      input.contextFiles,
      ROLE_CONTEXT_FILES_MAX,
      `${label}'s contextFiles`,
      `${label}'s context file`,
    );
    if (files.length) out.contextFiles = files;
  }
  if (input.paid != null) {
    if (typeof input.paid !== "boolean")
      fail(`${label}'s paid must be true or false`);
    if (input.paid) out.paid = true;
  }
  return out;
}

/**
 * A lead's workers with one entry per agent and model: the run and model
 * choices. Several roles may share a model (FE-179); the first one stands.
 */
export function workerModels(
  workers: readonly TeamLeadWorker[],
): TeamLeadWorker[] {
  const seen = new Set<string>();
  return workers.filter((worker) => {
    const key = `${worker.agent}\u0000${worker.model}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function leadWorkers(value: unknown): TeamLeadWorker[] {
  if (!Array.isArray(value) || value.length > LEAD_WORKERS_MAX)
    fail(`workers must list at most ${LEAD_WORKERS_MAX} workers`);
  const workers = value.map((entry, index): TeamLeadWorker => {
    const label = `Worker ${index + 1}`;
    const input = strictObject(
      entry,
      [
        "agent",
        "model",
        "tier",
        "role",
        "effort",
        "instructions",
        "instructionsFile",
        "contextFiles",
        "paid",
      ],
      label,
    );
    const on = agent(input.agent, `${label}'s agent`);
    return {
      agent: on,
      model: model(input.model, `${label}'s model`, on),
      tier:
        input.tier == null ? null : oneOf(input.tier, TIERS, `${label}'s tier`),
      ...workerRole(input, label),
    };
  });
  // NOTE: two roles may share an agent and model (a producer and a critic on
  // the same Opus), so only role-less workers must be distinct pairs.
  const plain = workers.filter((worker) => !worker.role);
  const pairs = new Set(
    plain.map((worker) => `${worker.agent}/${worker.model}`),
  );
  if (pairs.size !== plain.length)
    fail("workers must not list the same agent and model twice");
  const roles = workers.flatMap((worker) =>
    worker.role ? [worker.role.toLowerCase()] : [],
  );
  if (new Set(roles).size !== roles.length)
    fail("workers must not name the same role twice");
  return workers;
}

/** A conductor's tool policy (FE-179); absent when it denies nothing. */
function leadToolPolicy(value: unknown): LeadToolPolicy | undefined {
  if (value == null) return undefined;
  const input = strictObject(value, ["deny"], "toolPolicy");
  const list = input.deny ?? [];
  if (!Array.isArray(list) || list.length > LEAD_TOOL_DENY_MAX)
    fail(`toolPolicy.deny must list at most ${LEAD_TOOL_DENY_MAX} rules`);
  const deny = [
    ...new Set(
      list.map((entry, index) =>
        oneLine(entry, `Deny rule ${index + 1}`, LEAD_TOOL_RULE_MAX),
      ),
    ),
  ];
  return deny.length ? { deny } : undefined;
}

/** A list of connector names, checked and without repeats. */
function connectorNames(value: unknown, field: string): string[] {
  const list = value ?? [];
  if (!Array.isArray(list) || list.length > LEAD_CONNECTORS_MAX)
    fail(`connectors.${field} must list at most ${LEAD_CONNECTORS_MAX} names`);
  return [
    ...new Set(
      list.map((entry, index) =>
        oneLine(entry, `Connector name ${index + 1}`, LEAD_CONNECTOR_NAME_MAX),
      ),
    ),
  ];
}

/**
 * A lead's `connectors`: the allowlist, or a pre-FE-220 denylist kept as it
 * was saved so main can migrate it. An empty denylist is kept: it is a
 * lead that had every connector on and is still waiting to move over.
 */
function leadConnectors(
  value: unknown,
): LeadConnectors | LegacyLeadConnectors | undefined {
  if (value == null) return undefined;
  const input = strictObject(value, ["enabled", "disabled"], "connectors");
  if (input.enabled != null && input.disabled != null)
    fail("connectors takes enabled or disabled, not both");
  if (input.disabled != null) {
    return { disabled: connectorNames(input.disabled, "disabled") };
  }
  return { enabled: connectorNames(input.enabled, "enabled") };
}

function leadJev(
  value: unknown,
): Partial<Record<JudgePoint, JudgePointConfig>> | null {
  if (value == null) return null;
  const input = strictObject(value, JUDGE_POINTS, "jev");
  const out: Partial<Record<JudgePoint, JudgePointConfig>> = {};
  for (const point of JUDGE_POINTS)
    if (input[point] !== undefined)
      out[point] = pointConfig(input[point], `jev's ${point}`);
  return Object.keys(out).length ? out : null;
}

/**
 * Check a team lead from the page, a repo file or the personal store.
 *
 * `source` is the caller's to say: a `source` field in `value` is allowed (a
 * lead read back from `list`) but never trusted.
 *
 * @throws {ControlInputError} On a missing or unknown field, or a bad value.
 */
export function parseTeamLead(value: unknown, source: LeadSource): TeamLead {
  const input = strictObject(
    value,
    [
      "id",
      "name",
      "icon",
      "avatar",
      "lead",
      "instance",
      "instructions",
      "contextFiles",
      "notes",
      "memory",
      "reportsToAssistant",
      "workers",
      "maxWorkers",
      "checks",
      "jev",
      "permission",
      "connectors",
      "toolPolicy",
      "compactWindow",
      "assistant",
      "voice",
      "appearance",
      "source",
    ],
    "The team lead",
  );
  if (
    !Number.isInteger(input.maxWorkers) ||
    (input.maxWorkers as number) < 1 ||
    (input.maxWorkers as number) > WORKERS_MAX
  )
    fail(`maxWorkers must be 1-${WORKERS_MAX}`);
  if (
    typeof input.instructions !== "string" ||
    input.instructions.length > LEAD_INSTRUCTIONS_MAX
  )
    fail(
      `instructions must be a string of at most ${LEAD_INSTRUCTIONS_MAX} characters`,
    );
  const checks = input.checks ?? [];
  if (!Array.isArray(checks) || checks.length > LEAD_CHECKS_MAX)
    fail(`checks must list at most ${LEAD_CHECKS_MAX} lines`);
  // A project's file may not loosen Jev for the person who opens it (D1):
  // only a lead the user wrote, or one shipped with the app, overrides it.
  if (source === "repo" && input.jev != null)
    fail(
      "jev is not allowed in a project's team lead. Set Jev overrides on a personal lead instead",
    );
  // Nor grant its conversation more than the user picks (FE-95).
  if (source === "repo" && input.permission != null)
    fail(
      "permission is not allowed in a project's conductor. Set it on a personal one instead",
    );
  // A repo lead's id is always `repo:<stem>` (D3), whatever the file said.
  const id =
    source === "repo"
      ? `${REPO_LEAD_PREFIX}${leadId(
          typeof input.id === "string" && input.id.startsWith(REPO_LEAD_PREFIX)
            ? input.id.slice(REPO_LEAD_PREFIX.length)
            : input.id,
        )}`
      : leadId(input.id);
  const connectors = leadConnectors(input.connectors);
  const toolPolicy = leadToolPolicy(input.toolPolicy);
  // A project's file may not name one of the user's accounts (FE-197).
  if (source === "repo" && input.instance != null)
    fail(
      "instance is not allowed in a project's conductor. Pick the account on a personal one instead",
    );
  if (
    input.instance != null &&
    (typeof input.instance !== "string" ||
      !/^[A-Za-z0-9._-]{1,200}$/.test(input.instance))
  )
    fail("instance must be an account id");
  // FE-206: only the app makes an Assistant, and only of the user's own.
  if (source === "repo" && input.assistant != null)
    fail(
      "assistant is not allowed in a project's conductor: the app provisions the Assistant",
    );
  if (input.assistant != null && typeof input.assistant !== "boolean")
    fail("assistant must be true or false");
  if (source === "repo" && input.voice != null)
    fail("voice is not allowed in a project's conductor");
  if (source === "repo" && input.appearance != null)
    fail("appearance is not allowed in a project's conductor");
  const avatar =
    input.avatar == null ? null : parseConductorAvatar(input.avatar);
  if (input.avatar != null && !avatar) fail("avatar is not a valid avatar");
  return {
    id,
    name: oneLine(input.name, "name", LEAD_NAME_MAX),
    icon: oneOf(input.icon, LEAD_ICONS, "icon"),
    ...(avatar ? { avatar } : {}),
    lead: tierModel(input.lead, "lead", true),
    ...(typeof input.instance === "string" ? { instance: input.instance } : {}),
    instructions: input.instructions.trim(),
    contextFiles: leadContextFiles(input.contextFiles),
    ...(() => {
      const notes = leadNotes(input.notes);
      return notes.length ? { notes } : {};
    })(),
    ...(() => {
      const memory = leadMemory(input.memory);
      return memory ? { memory } : {};
    })(),
    // NOTE: only a boolean is kept: anything else reads as the default (on).
    ...(typeof input.reportsToAssistant === "boolean"
      ? { reportsToAssistant: input.reportsToAssistant }
      : {}),
    workers: leadWorkers(input.workers),
    maxWorkers: input.maxWorkers as number,
    checks: [
      ...new Set(
        checks.map((check, index) =>
          oneLine(check, `Check ${index + 1}`, LEAD_CHECK_MAX),
        ),
      ),
    ],
    jev: leadJev(input.jev),
    permission:
      input.permission == null
        ? null
        : oneOf(input.permission, PERMISSIONS, "permission"),
    ...(connectors ? { connectors } : {}),
    ...(toolPolicy ? { toolPolicy } : {}),
    // NOTE: never throws (FE-258): a lead that fails to parse is dropped,
    // and the next save deletes it. A value this build does not know reads
    // as absent, the app's limit.
    ...(isCompactWindow(input.compactWindow)
      ? { compactWindow: input.compactWindow }
      : {}),
    ...(input.assistant === true ? { assistant: true } : {}),
    ...(input.voice != null
      ? { voice: oneOf(input.voice, ASSISTANT_VOICES, "voice") }
      : {}),
    ...(input.appearance != null
      ? { appearance: leadAppearance(input.appearance) }
      : {}),
    source: oneOf(source, LEAD_SOURCES, "source"),
  };
}

/** The Assistant's chat look (FE-216), each part checked. */
function leadAppearance(input: unknown): AssistantAppearance {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    fail("appearance must be an object");
  const value = input as Record<string, unknown>;
  return {
    bubble: oneOf(value.bubble, ASSISTANT_BUBBLES, "appearance.bubble"),
  };
}

// ─── IPC ────────────────────────────────────────────────────────────────────

export const orchestrationChannels = {
  /** The project's runs, newest first. */
  runs: "orchestration:runs",
  run: "orchestration:run",
  /** Approve a proposal: the run starts with its tasks queued. */
  approve: "orchestration:approve",
  pause: "orchestration:pause",
  /** Continue a paused run; interrupted workers resume in their worktrees. */
  resume: "orchestration:resume",
  stop: "orchestration:stop",
  /** The user cancels one task from the run's panel. */
  cancelTask: "orchestration:cancel-task",
  /** The user marks a task merged by hand, as `adopt` does (BE-02/D4). */
  adoptTask: "orchestration:adopt-task",
  /** The user retries a task on another agent and model (BE-02/D2). */
  retryTaskOn: "orchestration:retry-task-on",
  /** The user turns a run's auto-resume on or off (BE-02). */
  setAutoResume: "orchestration:set-auto-resume",
  /** The user approves the wider write scopes a queued task waits on (D11). */
  approveScope: "orchestration:approve-scope",
  /** The user lets the lead send a task back once more (BE-64). */
  approveReturn: "orchestration:approve-return",
  /** What a stopped run left behind in git (FE-100/O2). */
  leftovers: "orchestration:leftovers",
  /** Remove what a stopped run left behind, after the user confirmed. */
  cleanUp: "orchestration:clean-up",
  /** The commits a task's worker parked against the rules (FE-233). */
  rogueCommits: "orchestration:rogue-commits",
  /** Delete those parked commits, after the user confirmed (FE-233). */
  dropRogue: "orchestration:drop-rogue",
  /** Main → renderer: a run changed. */
  changed: "orchestration:changed",
} as const;

export const jevChannels = {
  get: "jev:get",
  set: "jev:set",
  /** Keep or forget the provider's API key; main alone holds it. */
  setKey: "jev:set-key",
  /** Ask one question now (Settings → Test connection). */
  test: "jev:test",
  /** The newest log entries, to compare Jev with the lead in shadow. */
  log: "jev:log",
  /** Main → renderer: the config or the key changed. */
  changed: "jev:changed",
} as const;

export const leadsChannels = {
  /** Built-in, personal and the project's repo leads, merged; null: no repo. */
  list: "leads:list",
  /** Add or replace one of the user's own leads, by id. */
  savePersonal: "leads:save-personal",
  removePersonal: "leads:remove-personal",
  /** The lead a new proposal starts on, or null for none. */
  setDefault: "leads:set-default",
  /** Ask the user for context files in the project (FE-96). */
  pickContext: "leads:pick-context",
  /** Whether each context file is a file, a folder, or gone. */
  inspectContext: "leads:inspect-context",
  /** A conductor's memory of a project: ledger and notes (FE-128). */
  memory: "leads:memory",
  /** Replace a conductor's notes for a project, as `memory.write` does. */
  saveMemoryNotes: "leads:save-memory-notes",
  /** The Assistant's profile of the user (FE-218). */
  profile: "leads:profile",
  /** Replace the profile's text; "" clears it. */
  saveProfile: "leads:save-profile",
  /** Turn the profile on or off. */
  setProfileEnabled: "leads:set-profile-enabled",
  /** Main → renderer: the leads changed. */
  changed: "leads:changed",
} as const;

/**
 * Main → renderer, on {@link leadsChannels.changed}: which project's repo
 * leads changed, or null when the personal leads or the default did.
 */
export interface LeadsEvent {
  project: string | null;
}

/** A context file as it stands in the checkout now (FE-96). */
export interface ContextEntry {
  path: string;
  kind: "file" | "folder" | "missing";
}

/** What the user picked for a conductor's context. */
export interface ContextPick {
  /** Project-relative, as {@link contextPath} keeps them. */
  paths: string[];
  /** How many picks were outside the project, and left out. */
  outside: number;
}

/** Main → renderer, on {@link orchestrationChannels.changed}. */
export interface OrchestrationEvent {
  project: string;
  run: OrchestrationRun;
}

/**
 * The orchestration surface in the renderer.
 *
 * Every call names a project slug and ids main minted, never a folder.
 */
export interface DesktopOrchestrationApi {
  runs: (project: string) => Promise<OrchestrationRun[]>;
  run: (project: string, runId: string) => Promise<OrchestrationRun | null>;
  approve: (proposal: OrchestrationProposal) => Promise<OrchestrationRun>;
  pause: (project: string, runId: string) => Promise<OrchestrationRun>;
  resume: (project: string, runId: string) => Promise<OrchestrationRun>;
  stop: (project: string, runId: string) => Promise<OrchestrationRun>;
  cancelTask: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<OrchestrationRun>;
  approveScope: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<OrchestrationRun>;
  /** Send a task back once more, past the lead's own rounds (BE-64). */
  approveReturn: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<OrchestrationRun>;
  /** End a task as merged by hand, with an optional note (BE-02/D4). */
  adoptTask: (
    project: string,
    runId: string,
    taskId: string,
    note?: string,
  ) => Promise<OrchestrationRun>;
  /**
   * Continue a stopped task in its worktree on `agent` and `model`, one of
   * the run's choices (BE-02/D2).
   */
  retryTaskOn: (
    project: string,
    runId: string,
    taskId: string,
    agent: ConversationAgent,
    model: string,
  ) => Promise<OrchestrationRun>;
  /** Store whether limited workers continue by themselves (BE-02). */
  setAutoResume: (
    project: string,
    runId: string,
    on: boolean,
  ) => Promise<OrchestrationRun>;
  leftovers: (project: string, runId: string) => Promise<RunLeftovers>;
  cleanUp: (project: string, runId: string) => Promise<OrchestrationRun>;
  /** The commits a task's worker parked against the rules (FE-233). */
  rogueCommits: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<RogueCommitList>;
  /** Delete a task's parked commits; the task keeps its "Committed" mark. */
  dropRogue: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<OrchestrationRun>;
  onChange: (listener: (event: OrchestrationEvent) => void) => () => void;
}

/** Jev's settings, test and log in the renderer. */
export interface DesktopJevApi {
  get: () => Promise<JevState>;
  set: (config: JevConfig) => Promise<JevState>;
  setKey: (key: string | null) => Promise<JevState>;
  test: (request: JudgeRequest) => Promise<JudgeResult>;
  log: () => Promise<JudgeLogEntry[]>;
  onChange: (listener: (state: JevState) => void) => () => void;
}

/**
 * Team leads in the renderer (FE-88).
 *
 * The page saves and removes only personal leads; built-in ones ship with the
 * app and repo ones are files the project checks in. Every call that changes
 * something answers with the list as it now stands.
 */
export interface DesktopLeadsApi {
  list: (project: string | null) => Promise<LeadsList>;
  /** Conductors are the project's own (FE-95): every write names it. */
  savePersonal: (project: string, lead: TeamLeadInput) => Promise<LeadsList>;
  removePersonal: (project: string, id: string) => Promise<LeadsList>;
  setDefault: (project: string, id: string | null) => Promise<LeadsList>;
  /** The native chooser, opened on the project's folder (FE-96). */
  pickContext: (project: string) => Promise<ContextPick>;
  inspectContext: (project: string, paths: string[]) => Promise<ContextEntry[]>;
  /**
   * What conductor `id` (a lead id, `repo:` ones too) remembers of
   * `project` (FE-128): an empty memory when it has none yet.
   */
  memory: (project: string, id: string) => Promise<ConductorMemory>;
  /**
   * Replace its notes for `project`, trimmed, at most `MEMORY_NOTES_MAX`
   * characters; "" clears them. The ledger is main's and stays.
   *
   * `guard` is `expectedNotesUpdatedAt`, the `notesUpdatedAt` the page loaded:
   * refused, with the current one, when the notes changed since (BE-62).
   * `startOver` replaces a memory file that cannot be read, after copying it
   * aside; refused on a file that reads fine.
   */
  saveMemoryNotes: (
    project: string,
    id: string,
    notes: string,
    guard: { expectedNotesUpdatedAt: number } | { startOver: true },
  ) => Promise<{
    notesLength: number;
    updatedAt: number;
    notesUpdatedAt: number;
  }>;
  /** What the Assistant remembers of the user, in every project (FE-218). */
  profile: () => Promise<AssistantProfile>;
  /** Replace it, trimmed, at most `PROFILE_MAX` characters; "" clears it. */
  saveProfile: (
    text: string,
  ) => Promise<{ profileLength: number; updatedAt: number }>;
  /** Off: kept, but out of the prompt and not added to. */
  setProfileEnabled: (enabled: boolean) => Promise<AssistantProfile>;
  onChange: (listener: (event: LeadsEvent) => void) => () => void;
}

// ─── Main-side seams ────────────────────────────────────────────────────────

/**
 * What the run engine (W1) hands `main/index.ts`: one handler per IPC call
 * and per control action.
 *
 * Arguments reach these already checked: ids are {@link ID_PATTERN}, a
 * proposal went through {@link parseProposedTasks}, a control input through
 * {@link parseControlInput}.
 */
export interface OrchestrationMainHandlers {
  runs: (project: string) => Promise<OrchestrationRun[]>;
  run: (project: string, runId: string) => Promise<OrchestrationRun | null>;
  approve: (proposal: OrchestrationProposal) => Promise<OrchestrationRun>;
  pause: (project: string, runId: string) => Promise<OrchestrationRun>;
  resume: (project: string, runId: string) => Promise<OrchestrationRun>;
  stop: (project: string, runId: string) => Promise<OrchestrationRun>;
  cancelTask: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<OrchestrationRun>;
  /**
   * The user approves the write scopes `taskId` waits on
   * ({@link OrchestrationTask.scopeApproval}); they join the run's approved
   * scopes and the task may start.
   */
  approveScope: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<OrchestrationRun>;
  /**
   * The user allows the round `taskId` waits on
   * ({@link OrchestrationTask.returnAsk}): one, not a new allowance.
   */
  approveReturn: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<OrchestrationRun>;
  /**
   * The user adopts `taskId` (BE-02/D4), as the lead's `adopt` does; `note`
   * went through {@link adoptNote}.
   */
  adoptTask: (
    project: string,
    runId: string,
    taskId: string,
    note: string | null,
  ) => Promise<OrchestrationRun>;
  /** The user retries `taskId` on `agent` and `model` (BE-02/D2). */
  retryTaskOn: (
    project: string,
    runId: string,
    taskId: string,
    agent: ConversationAgent,
    model: string,
  ) => Promise<OrchestrationRun>;
  /** Store the run's auto-resume choice (BE-02). */
  setAutoResume: (
    project: string,
    runId: string,
    on: boolean,
  ) => Promise<OrchestrationRun>;
  /**
   * What a stopped run left behind (FE-100/O2); refused for a run that is
   * not stopped.
   */
  leftovers: (project: string, runId: string) => Promise<RunLeftovers>;
  /**
   * Remove every worktree, branch and ref {@link leftovers} lists, then mark
   * the run cleaned; throws naming what could not be removed.
   */
  cleanUp: (project: string, runId: string) => Promise<OrchestrationRun>;
  /** The commits a task's worker parked (FE-233); the ref comes from the task. */
  rogueCommits: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<RogueCommitList>;
  /** Delete them; a ref already gone is not an error. */
  dropRogue: (
    project: string,
    runId: string,
    taskId: string,
  ) => Promise<OrchestrationRun>;
  /**
   * One control call from a lead, already authenticated: `runId` is the run
   * its token belongs to.
   */
  control: (
    runId: string,
    call: ControlCall,
    requestId: string,
  ) => Promise<unknown>;
}

/**
 * What Jev (W3) hands `main/index.ts`, and the run engine (W1) calls.
 *
 * `ask` is the one way main asks Jev anything: it applies the point's mode
 * and threshold, and writes the log entry. `settle` records what was done in
 * the end, so shadow mode can be compared with the lead.
 */
export interface JevMainHandlers {
  get: () => Promise<JevState>;
  set: (config: JevConfig) => Promise<JevState>;
  setKey: (key: string | null) => Promise<JevState>;
  ask: (request: JudgeRequest) => Promise<JudgeResult>;
  log: () => Promise<JudgeLogEntry[]>;
  settle: (logId: string, outcome: string) => Promise<void>;
}

/**
 * What the team lead store hands `main/index.ts` (FE-88).
 *
 * Arguments reach these already checked: a saved lead went through
 * {@link parseTeamLead} as `personal`, an id through {@link leadId}.
 *
 * NOTE: A personal lead may reuse a built-in id to override it;
 * `removePersonal` refuses an id that is not personal, `setDefault` an id no
 * source holds. `list` answers with
 * only the built-in and personal leads for a null or unknown `project`
 * (Settings has none). The store, not the page, sends
 * {@link leadsChannels.changed}.
 */
export interface LeadsMainHandlers {
  list: (project: string | null) => Promise<LeadsList>;
  savePersonal: (project: string, lead: TeamLead) => Promise<LeadsList>;
  removePersonal: (project: string, id: string) => Promise<LeadsList>;
  setDefault: (project: string, id: string | null) => Promise<LeadsList>;
  pickContext: (project: string) => Promise<ContextPick>;
  inspectContext: (project: string, paths: string[]) => Promise<ContextEntry[]>;
}

/** The loopback control server, as main starts and stops it. */
export interface ControlServer {
  /** `127.0.0.1:<port>`, once listening. */
  endpoint: () => string | null;
  close: () => Promise<void>;
}

/**
 * Start the control server on loopback, routing each authenticated call to
 * `control`. W1 provides it.
 */
export type StartControlServer = (
  control: OrchestrationMainHandlers["control"],
) => Promise<ControlServer>;
