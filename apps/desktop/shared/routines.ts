// Routines (FE-99): an agent run on a schedule. Main keeps the
// routines and their runs in the session store (`lw.db`), ticks a
// scheduler, and starts each run as a fresh headless conversation; the page
// at `/w/$slug/routines` lists, edits and runs them by hand.

import {
  ANTIGRAVITY_MODEL_PREFIX,
  type ComposerSettings,
  type ConversationAgent,
  checkSettings,
} from "./conversation";
import { LEAD_REF_PATTERN } from "./orchestration";

/**
 * The agents a routine can run: the ones with a headless engine. Antigravity
 * (BE-56) runs through its named engine, like a conductor's agy turn.
 */
export const ROUTINE_AGENTS = ["claude", "codex", "antigravity"] as const;
export type RoutineAgent = (typeof ROUTINE_AGENTS)[number];

/**
 * Where a run works. `current`: the project's own folder. `worktree`: a
 * fresh git worktree made for the run, removed after it unless the agent
 * changed something there: then it is kept, branch and all, for review.
 */
export const ROUTINE_WORKSPACES = ["current", "worktree"] as const;
export type RoutineWorkspace = (typeof ROUTINE_WORKSPACES)[number];

export const ROUTINE_PRESETS = [
  "hourly",
  "daily",
  "weekdays",
  "weekly",
] as const;
export type RoutinePreset = (typeof ROUTINE_PRESETS)[number];

/**
 * When a routine runs (FE-99/D7), read in its `timezone`.
 *
 * - `preset`: `hourly` at `minute` past every hour; `daily` and `weekdays`
 *   (Mon–Fri) at `hour:minute`; `weekly` on `weekday` (0 Sunday … 6
 *   Saturday) at `hour:minute`.
 * - `cron`: a five-field cron expression.
 * - `once`: one run at `at`, an ISO date-time with its offset.
 * - `loop`: self-paced (FE-172): the run's agent says when the next one is
 *   with `schedule_next` (lanework-control), or ends the loop with
 *   `schedule_stop`; without a word the next is `minutes` after this one.
 */
export type RoutineSchedule =
  | {
      kind: "preset";
      preset: RoutinePreset;
      minute: number;
      hour?: number;
      weekday?: number;
    }
  | { kind: "cron"; expr: string }
  | { kind: "once"; at: string }
  | { kind: "loop"; minutes: number };

/**
 * A self-paced loop's bounds, in minutes (FE-172, decided 2026-11-25): what
 * `schedule_next` may ask (`@lanework/contracts` LOOP_MINUTES_MIN/MAX) and
 * what a loop's default may be.
 */
export const LOOP_MINUTES_MIN = 5;
export const LOOP_MINUTES_MAX = 1440;

/** `minutes` held to the loop's bounds, rounded. */
export function clampLoopMinutes(minutes: number): number {
  return Math.min(
    LOOP_MINUTES_MAX,
    Math.max(LOOP_MINUTES_MIN, Math.round(minutes)),
  );
}

/** What the person sets: everything a routine has but its bookkeeping. */
export interface RoutineInput {
  name: string;
  prompt: string;
  agent: RoutineAgent;
  settings: ComposerSettings;
  workspace: RoutineWorkspace;
  schedule: RoutineSchedule;
  /** IANA zone, e.g. `Asia/Ho_Chi_Minh`. */
  timezone: string;
  /**
   * How late a missed slot may still run, in minutes. Only the latest
   * missed slot inside it runs, once (FE-99/D9); older ones are `skipped`.
   */
  graceMinutes: number;
  /** A run still going after this is stopped and `timed_out`. */
  timeoutMinutes: number;
  enabled: boolean;
  /**
   * Whether an unattended run may use write tools (FE-234/D7a). Absent or
   * false: read-only (board, git and PRs read). Commit, push, release and
   * moving a card to done always ask, even when true.
   */
  allowWrites?: boolean;
  /**
   * Bash commands an unattended run may use without asking (BE-53/D3), in
   * Claude Code's rule syntax: `Bash(<prefix>:*)` for a prefix, `Bash(<command>)`
   * for one exact command. At most {@link ROUTINE_ALLOW_COMMANDS_MAX}. They
   * stay with this routine (D6): no Claude settings file is written. Absent
   * or empty: none; on an edit, absent keeps them and [] clears them.
   */
  allowCommands?: string[];
  /**
   * The conductor (a team lead, by id) it is the routine of (FE-211): a run
   * is a hidden turn in that conductor's own chat, which says what it runs
   * on, rather than a fresh conversation. Absent or null for a project's
   * routine; null on an edit makes it the project's again.
   */
  conductor?: string | null;
}

export interface Routine extends RoutineInput {
  /**
   * Runs that failed or timed out in a row (BE-68); a success, or turning
   * it on, resets it. Absent: 0.
   */
  failures?: number;
  /** Its first skip outside the window was told (BE-68). Absent: no. */
  skipNotified?: boolean;
  /**
   * Where a one-off picked up after the window closed was moved to, ISO
   * (BE-68/D4). Kept across Off/On and an edit that leaves its time as it
   * was. Absent: not moved.
   */
  movedTo?: string | null;
  id: string;
  /** The project's slug. */
  project: string;
  /** The next slot, ISO; null when disabled or a `once` that has run. */
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Why a run started. */
export const ROUTINE_TRIGGERS = ["schedule", "catch_up", "manual"] as const;
export type RoutineTrigger = (typeof ROUTINE_TRIGGERS)[number];

/**
 * - `queued`: due, waiting for a free slot (at most two run at once).
 * - `nothing_to_report`: the agent's last answer was exactly
 *   {@link NOTHING_TO_REPORT}; its conversation is archived, no notification.
 * - `skipped`: not started; `skipReason` says why (FE-234).
 */
export const ROUTINE_RUN_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "timed_out",
  "skipped",
  "nothing_to_report",
] as const;
export type RoutineRunStatus = (typeof ROUTINE_RUN_STATUSES)[number];

export interface RoutineRun {
  id: string;
  routineId: string;
  trigger: RoutineTrigger;
  /** The slot it was for, ISO; for a manual run, when it was asked for. */
  scheduledFor: string;
  startedAt: string | null;
  endedAt: string | null;
  status: RoutineRunStatus;
  agent: RoutineAgent;
  /** The conversation it ran in, once started. */
  conversation: string | null;
  /** The worktree's path, for a `worktree` run. */
  worktree: string | null;
  error: string | null;
  /** Why a `skipped` run did not start (FE-234); null otherwise. */
  skipReason: RoutineSkipReason | null;
  /**
   * While a running run waits on an approval nobody answered: when it
   * expires, ISO; else null. At that moment the run fails with an error
   * starting {@link ROUTINE_ERROR_CODES} `approvalExpired`.
   */
  approvalExpiresAt: string | null;
  /**
   * What a self-paced run said of its pace (FE-172): `schedule_next`'s or
   * `schedule_stop`'s reason, or null.
   */
  note: string | null;
  /**
   * The tokens its turns used (FE-177), summed; null when the CLI said none
   * (a run that never started, or one from before they were kept).
   */
  tokens: RoutineTokens | null;
  /**
   * What it cost in USD as the CLI prices it (FE-177): Claude's
   * API-equivalent price, not what a subscription is billed. Null for Codex.
   */
  costUSD: number | null;
}

/** A run's tokens (FE-177): uncached input, output, and cache reads. */
export interface RoutineTokens {
  input: number;
  output: number;
  cached: number;
}

/** The answer that means "nothing happened worth telling". */
export const NOTHING_TO_REPORT = "NOTHING_TO_REPORT";

/**
 * What a run sends: the person's prompt, then the one line that tells the
 * agent how to stay quiet (FE-99, decided 2026-11-25).
 *
 * NOTE: Added by main on every run, not written into the saved prompt, so
 * the person never has to remember it and editing the prompt cannot drop it.
 */
export function runPrompt(prompt: string): string {
  return `${prompt.trimEnd()}\n\nIf there is nothing worth reporting, reply with exactly ${NOTHING_TO_REPORT} and nothing else.`;
}

/**
 * The line a self-paced run's prompt gets (FE-172): how to set the loop's
 * pace with the lanework-control tools.
 *
 * NOTE: Fixed text, never the routine's own minutes, so editing the
 * default does not change what the agent reads.
 */
export const LOOP_RUN_LINE = `This routine paces itself: near the end of this run, call the schedule_next tool (lanework_control) once with the minutes until the next run (${LOOP_MINUTES_MIN} to ${LOOP_MINUTES_MAX}: sooner while work is in flight, later when nothing moves) and a short reason, or call schedule_stop with a reason when the work it watches is done.`;

/**
 * What a run of `routine` sends: {@link runPrompt}, with
 * {@link LOOP_RUN_LINE} before its last line for a `loop` schedule.
 */
export function routineRunPrompt(
  routine: Pick<RoutineInput, "prompt" | "schedule">,
): string {
  return runPrompt(
    routine.schedule.kind === "loop"
      ? `${routine.prompt.trimEnd()}\n\n${LOOP_RUN_LINE}`
      : routine.prompt,
  );
}

/** Runs kept per routine; older ones are deleted. */
export const ROUTINE_RUNS_KEPT = 100;

/** Runs going at once across the app (FE-99/D13). */
export const ROUTINE_MAX_CONCURRENT = 2;

/**
 * Hard caps (FE-234/D4a). Main enforces them: `perProject` and
 * `minIntervalMinutes` when a routine is saved (create or update throws a
 * short message), `runsPerHour` when a run is planned (the slot is skipped
 * with `hourly_cap`, never retried).
 */
export const ROUTINE_CAPS = {
  perProject: 10,
  /** Runs started in any rolling 60 minutes, across the app. */
  runsPerHour: 6,
  /** The shortest gap a cron, preset or loop may have between runs. */
  minIntervalMinutes: 30,
  concurrent: ROUTINE_MAX_CONCURRENT,
} as const;

/**
 * When a scheduled run may start (FE-234/D2a): Monday to Friday, from
 * `startHour`:00 up to `endHour`:00, read in the routine's own zone. A slot
 * outside is skipped with `outside_hours`, not queued. A manual run (Test)
 * is not held to it.
 */
export const ROUTINE_RUN_WINDOW = {
  startHour: 8,
  endHour: 19,
  /** 0 Sunday … 6 Saturday. */
  weekdays: [1, 2, 3, 4, 5],
} as const;

const QUARTER_MS = 15 * 60_000;

/**
 * Whether `at` is inside {@link ROUTINE_RUN_WINDOW} (Mon to Fri, 08:00 up to
 * 19:00) read in `timezone` (FE-234/D2a).
 *
 * @throws When the zone is not one the runtime knows.
 */
export function inRunWindow(at: Date, timezone: string): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(at);
  const weekday = parts.find((part) => part.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    weekday,
  );
  return (
    (ROUTINE_RUN_WINDOW.weekdays as readonly number[]).includes(day) &&
    hour >= ROUTINE_RUN_WINDOW.startHour &&
    hour < ROUTINE_RUN_WINDOW.endHour
  );
}

/**
 * `at` when it is inside the run window, else when the window next opens
 * (BE-68/D4); null when none is found within a week.
 *
 * NOTE: Stepped on quarter hours: every zone's offset is a multiple of 15
 * minutes, so the opening is hit exactly.
 *
 * @throws When the zone is not one the runtime knows.
 */
export function windowStart(at: Date, timezone: string): Date | null {
  if (inRunWindow(at, timezone)) return at;
  let time = Math.ceil(at.getTime() / QUARTER_MS) * QUARTER_MS;
  for (let step = 0; step <= 8 * 96; step += 1, time += QUARTER_MS)
    if (inRunWindow(new Date(time), timezone)) return new Date(time);
  return null;
}

/** A usage window a quota pause is read from (BE-68/D1). */
export type RoutineQuotaWindow = "five-hour" | "weekly";

/** An agent whose routines are paused near a usage limit (BE-68/D1). */
export interface RoutineQuotaPause {
  agent: RoutineAgent;
  window: RoutineQuotaWindow;
  usedPercent: number;
  /** The window's reset, ISO, or null when unknown. */
  resumesAt: string | null;
}

/** The windows a quota pause reads, by their minutes. */
export const ROUTINE_QUOTA_WINDOWS: Record<RoutineQuotaWindow, number> = {
  "five-hour": 300,
  weekly: 10080,
};

/** Agents with a usage reading to pause on; the others never pause on quota. */
export const ROUTINE_QUOTA_AGENTS: readonly RoutineAgent[] = [
  "claude",
  "codex",
];

const QUOTA_AGENT_NAMES: Record<RoutineAgent, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
};

/** "Claude's 5-hour window is near its limit". */
export function quotaPauseText(
  pause: Pick<RoutineQuotaPause, "agent" | "window">,
): string {
  const window = pause.window === "weekly" ? "weekly" : "5-hour";
  return `${QUOTA_AGENT_NAMES[pause.agent]}'s ${window} window is near its limit`;
}

/**
 * The pause `agent`'s usage `windows` call for: a live 5-hour or weekly
 * window at `limit` percent or more, the one that resets last when both are;
 * else null.
 */
export function quotaPauseOf(
  agent: RoutineAgent,
  windows: readonly {
    windowMinutes: number | null;
    usedPercent: number;
    resetsAt: number | null;
  }[],
  now: number,
  limit: number,
): RoutineQuotaPause | null {
  let found: RoutineQuotaPause | null = null;
  let until = 0;
  for (const window of ["five-hour", "weekly"] as const) {
    const reading = windows.find(
      (entry) => entry.windowMinutes === ROUTINE_QUOTA_WINDOWS[window],
    );
    // A reading whose window reset since says nothing of this one.
    if (!reading || reading.usedPercent < limit) continue;
    if (reading.resetsAt !== null && reading.resetsAt <= now) continue;
    const reset = reading.resetsAt ?? Number.POSITIVE_INFINITY;
    if (found && reset < until) continue;
    until = reset;
    found = {
      agent,
      window,
      usedPercent: Math.round(reading.usedPercent),
      resumesAt:
        reading.resetsAt === null
          ? null
          : new Date(reading.resetsAt).toISOString(),
    };
  }
  return found;
}

/**
 * The agent a run of `routine` actually runs on (BE-68/D1): a conductor's
 * routine runs in that conductor's chat, on the chat's agent, whatever the
 * routine saved; null while it has no chat (its run fails for that).
 *
 * @param sessions The project's listed conversations.
 */
export function routineRunAgent(
  routine: Pick<Routine, "agent" | "conductor">,
  sessions: readonly {
    conductor?: string | null;
    agent: ConversationAgent;
  }[],
): ConversationAgent | null {
  if (typeof routine.conductor !== "string") return routine.agent;
  return (
    sessions.find((session) => session.conductor === routine.conductor)
      ?.agent ?? null
  );
}

/** Why a routine running on `agent` may not start now, or null. */
export function routinePausedReason(
  agent: ConversationAgent | null,
  pausedAll: boolean,
  quota: readonly RoutineQuotaPause[],
): "paused_all" | "quota_paused" | null {
  if (pausedAll) return "paused_all";
  return quota.some((pause) => pause.agent === agent) ? "quota_paused" : null;
}

/** Failures in a row that turn a routine off (BE-68/D9). */
export const ROUTINE_FAILURE_LIMIT = 3;

/** What is said of a routine turned off for failing (BE-68/D11). */
export const ROUTINE_FAILURE_PAUSE_TEXT = `Paused after ${ROUTINE_FAILURE_LIMIT} failures in a row`;

/** Whether `routine` was turned off for failing, and not turned on since. */
export function pausedForFailures(
  routine: Pick<Routine, "enabled" | "failures">,
): boolean {
  return !routine.enabled && (routine.failures ?? 0) >= ROUTINE_FAILURE_LIMIT;
}

/**
 * What a run ending as `status` does to its routine (BE-68/D9, D11): the new
 * count, whether to turn it off, and what to notify: the run's own end, the
 * pause, or nothing. A failed manual Test of a routine that is off leaves the
 * count alone, so one the user turned off is never said to be paused for
 * failing.
 */
export function afterRoutineRun(
  routine: Pick<Routine, "enabled" | "failures">,
  status: RoutineRunStatus,
): { failures: number; pause: boolean; notice: "end" | "paused" | "none" } {
  const before = routine.failures ?? 0;
  if (status === "succeeded")
    return { failures: 0, pause: false, notice: "end" };
  if (status === "nothing_to_report")
    return { failures: 0, pause: false, notice: "none" };
  if (status !== "failed" && status !== "timed_out")
    return { failures: before, pause: false, notice: "none" };
  const failures = routine.enabled ? before + 1 : before;
  if (failures >= ROUTINE_FAILURE_LIMIT && routine.enabled)
    return { failures, pause: true, notice: "paused" };
  return {
    failures,
    pause: false,
    notice: before >= ROUTINE_FAILURE_LIMIT ? "none" : "end",
  };
}

/** Whether a skip for `reason` is the one to tell: the first (BE-68/D7). */
export function tellsSkip(
  routine: Pick<Routine, "skipNotified">,
  reason: RoutineSkipReason,
): boolean {
  return reason === "outside_hours" && !routine.skipNotified;
}

/** An unattended approval nobody answers fails the run after this. */
export const ROUTINE_APPROVAL_EXPIRY_MINUTES = 30;

/**
 * The prefixes main puts before a refusal's or a failure's short reason, so
 * the renderer can tell them apart; the text after `: ` is shown as is.
 *
 * - `routineCap`: create refused, the project has {@link ROUTINE_CAPS}
 *   `perProject` routines already.
 * - `intervalMin`: create or update refused, the schedule runs more often
 *   than `minIntervalMinutes`.
 * - `hourlyCap`, `paused`: runNow refused (the hourly cap, or Pause all or
 *   the quota pause is on).
 * - `approvalExpired`: a run's `error` when an approval expired.
 */
export const ROUTINE_ERROR_CODES = {
  routineCap: "routine_cap",
  intervalMin: "interval_min",
  hourlyCap: "hourly_cap",
  paused: "paused",
  approvalExpired: "approval_expired",
} as const;
export type RoutineErrorCode =
  (typeof ROUTINE_ERROR_CODES)[keyof typeof ROUTINE_ERROR_CODES];

/** `code: reason`, the message main throws or records. */
export function routineError(code: RoutineErrorCode, reason: string): string {
  return `${code}: ${reason}`;
}

/** The code a message starts with, or null. */
export function routineErrorCode(message: string): RoutineErrorCode | null {
  const code = message.split(":", 1)[0] ?? "";
  return (Object.values(ROUTINE_ERROR_CODES) as string[]).includes(code)
    ? (code as RoutineErrorCode)
    : null;
}

/**
 * Why a run was skipped (FE-234).
 *
 * - `missed`: a missed slot older than the one caught up, or past grace.
 * - `hourly_cap`: {@link ROUTINE_CAPS} `runsPerHour` already reached.
 * - `outside_hours`: outside {@link ROUTINE_RUN_WINDOW}.
 * - `quota_paused`: its agent's routines are paused near a usage limit.
 * - `paused_all`: the person switched Pause all on.
 */
export const ROUTINE_SKIP_REASONS = [
  "missed",
  "hourly_cap",
  "outside_hours",
  "quota_paused",
  "paused_all",
] as const;
export type RoutineSkipReason = (typeof ROUTINE_SKIP_REASONS)[number];

/**
 * Whether routines may run now, app-wide (FE-234/D5a).
 *
 * Pause all never touches a routine's own `enabled`, so Resume brings each
 * back as it was. A quota pause starts when an agent's 5-hour or weekly window
 * reaches `NEAR_LIMIT_PERCENT` (90), holds that agent's routines only, and
 * lifts by itself at `resumesAt` (BE-68/D1).
 */
export interface RoutinesPauseState {
  /** The person's Pause all switch. */
  pausedAll: boolean;
  /** The agents paused for quota; empty when none. */
  quota: RoutineQuotaPause[];
  /** Runs started in the last 60 minutes, out of `ROUTINE_CAPS.runsPerHour`. */
  runsLastHour: number;
}

export const ROUTINE_DEFAULTS = {
  graceMinutes: 60,
  timeoutMinutes: 60,
} as const;

/**
 * The cron expression a recurring schedule fires on, or null for `once`.
 *
 * NOTE: Presets become cron here so main computes every recurring slot one
 * way (croner, in the routine's zone).
 */
export function scheduleCron(schedule: RoutineSchedule): string | null {
  switch (schedule.kind) {
    case "cron":
      return schedule.expr.trim();
    case "once":
    case "loop":
      return null;
    case "preset": {
      const minute = schedule.minute;
      const hour = schedule.hour ?? 0;
      switch (schedule.preset) {
        case "hourly":
          return `${minute} * * * *`;
        case "daily":
          return `${minute} ${hour} * * *`;
        case "weekdays":
          return `${minute} ${hour} * * 1-5`;
        case "weekly":
          return `${minute} ${hour} * * ${schedule.weekday ?? 1}`;
      }
    }
  }
}

function isInt(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function checkSchedule(value: unknown): RoutineSchedule | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.kind === "cron") {
    return typeof v.expr === "string" && v.expr.trim().split(/\s+/).length === 5
      ? { kind: "cron", expr: v.expr.trim() }
      : null;
  }
  if (v.kind === "once") {
    return typeof v.at === "string" && !Number.isNaN(Date.parse(v.at))
      ? { kind: "once", at: v.at }
      : null;
  }
  if (v.kind === "loop")
    return isInt(v.minutes, LOOP_MINUTES_MIN, LOOP_MINUTES_MAX)
      ? { kind: "loop", minutes: v.minutes }
      : null;
  if (v.kind !== "preset") return null;
  if (!ROUTINE_PRESETS.includes(v.preset as RoutinePreset)) return null;
  if (!isInt(v.minute, 0, 59)) return null;
  const preset = v.preset as RoutinePreset;
  if (preset === "hourly") return { kind: "preset", preset, minute: v.minute };
  if (!isInt(v.hour, 0, 23)) return null;
  if (preset !== "weekly")
    return { kind: "preset", preset, minute: v.minute, hour: v.hour };
  if (!isInt(v.weekday, 0, 6)) return null;
  return {
    kind: "preset",
    preset,
    minute: v.minute,
    hour: v.hour,
    weekday: v.weekday,
  };
}

/** Whether `zone` is an IANA zone this runtime knows. */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** How many allowed commands a routine may carry (BE-53/D3). */
export const ROUTINE_ALLOW_COMMANDS_MAX = 5;

/** One allowed command, read: a prefix rule or one exact command. */
export interface AllowedCommand {
  /** The command text, single spaces. */
  command: string;
  /** `Bash(<command>:*)`: the command, then anything after a space. */
  prefix: boolean;
}

/** Characters that chain, redirect, substitute or expand: never in a rule. */
const RULE_UNSAFE = /[;&|<>`$\\\n\r(){}*]/;

/**
 * `rule` read as a Claude Code Bash rule, `Bash(<command>:*)` or
 * `Bash(<command>)`; null when it is not one, or its command could chain,
 * redirect or expand (BE-53/D3).
 */
export function parseAllowCommand(rule: unknown): AllowedCommand | null {
  if (typeof rule !== "string" || rule.length > 300) return null;
  const match = /^Bash\((.*)\)$/.exec(rule.trim());
  if (!match) return null;
  let body = match[1] ?? "";
  const prefix = body.endsWith(":*");
  if (prefix) body = body.slice(0, -2);
  const command = body.trim().split(/\s+/).filter(Boolean).join(" ");
  if (!command || RULE_UNSAFE.test(command)) return null;
  return { command, prefix };
}

/** Why `value` is not a list of allowed commands, or null when it is. */
export function allowCommandsError(value: unknown): string | null {
  if (!Array.isArray(value)) return "allowCommands must be a list of rules";
  if (value.length > ROUTINE_ALLOW_COMMANDS_MAX)
    return `allowCommands takes at most ${ROUTINE_ALLOW_COMMANDS_MAX} rules`;
  for (const rule of value)
    if (!parseAllowCommand(rule))
      return `${typeof rule === "string" ? rule.slice(0, 120) : "A rule"} is not a Bash prefix rule such as Bash(python3 -I tool.py scan:*); no ; & | < > $ \` ( ) or * inside`;
  return null;
}

/**
 * An input from the page, checked field by field.
 *
 * NOTE: A cron expression is only checked for five fields here; main parses
 * it with croner and refuses what croner refuses.
 *
 * @returns null when any field is missing or out of range.
 */
export function checkRoutineInput(value: unknown): RoutineInput | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const settings = checkSettings(v.settings);
  const schedule = checkSchedule(v.schedule);
  if (
    typeof v.name !== "string" ||
    !v.name.trim() ||
    v.name.length > 200 ||
    typeof v.prompt !== "string" ||
    !v.prompt.trim() ||
    v.prompt.length > 20_000 ||
    !ROUTINE_AGENTS.includes(v.agent as RoutineAgent) ||
    !settings ||
    // BE-56: an `agy:` model runs only on Antigravity, and Antigravity only
    // on one: the engine is picked by the agent, not by the model.
    (v.agent === "antigravity") !==
      settings.model.startsWith(ANTIGRAVITY_MODEL_PREFIX) ||
    !ROUTINE_WORKSPACES.includes(v.workspace as RoutineWorkspace) ||
    !schedule ||
    !isTimeZone(v.timezone) ||
    !isInt(v.graceMinutes, 0, 7 * 24 * 60) ||
    !isInt(v.timeoutMinutes, 1, 24 * 60) ||
    typeof v.enabled !== "boolean" ||
    (v.allowWrites !== undefined && typeof v.allowWrites !== "boolean") ||
    (v.allowCommands !== undefined && allowCommandsError(v.allowCommands)) ||
    (v.conductor !== undefined &&
      v.conductor !== null &&
      (typeof v.conductor !== "string" || !LEAD_REF_PATTERN.test(v.conductor)))
  )
    return null;
  return {
    name: v.name.trim(),
    prompt: v.prompt,
    agent: v.agent as RoutineAgent,
    settings,
    workspace: v.workspace as RoutineWorkspace,
    schedule,
    timezone: v.timezone,
    graceMinutes: v.graceMinutes,
    timeoutMinutes: v.timeoutMinutes,
    enabled: v.enabled,
    ...(typeof v.allowWrites === "boolean"
      ? { allowWrites: v.allowWrites }
      : {}),
    // Kept when empty: [] on an edit clears them, absent keeps them.
    ...(Array.isArray(v.allowCommands)
      ? {
          allowCommands: (v.allowCommands as string[]).map((rule) =>
            rule.trim(),
          ),
        }
      : {}),
    ...(typeof v.conductor === "string" || v.conductor === null
      ? { conductor: v.conductor }
      : {}),
  };
}

/** What changed, pushed to every window. */
export interface RoutinesChange {
  project: string;
  /** The routine whose row or runs changed. */
  routineId: string;
}

export const routinesChannels = {
  list: "routines:list",
  create: "routines:create",
  update: "routines:update",
  remove: "routines:remove",
  setEnabled: "routines:set-enabled",
  runNow: "routines:run-now",
  runs: "routines:runs",
  pauseState: "routines:pause-state",
  setPausedAll: "routines:set-paused-all",
  /** Main → renderer: a routine or its runs changed. */
  changed: "routines:changed",
  /** Main → renderer: the {@link RoutinesPauseState} changed. */
  pauseChanged: "routines:pause-changed",
} as const;

export interface DesktopRoutinesApi {
  /** A project's routines, by name. */
  list: (project: string) => Promise<Routine[]>;
  /** @throws When the input does not check, or the cron does not parse. */
  create: (project: string, input: RoutineInput) => Promise<Routine>;
  /** @throws As create, or when there is no such routine. */
  update: (id: string, input: RoutineInput) => Promise<Routine>;
  /** Deletes it and its runs; a run going on is stopped. */
  remove: (id: string) => Promise<void>;
  setEnabled: (id: string, enabled: boolean) => Promise<Routine>;
  /**
   * Start a run now (`manual`), or queue it behind the running ones.
   *
   * @throws When one of this routine's runs is already going.
   */
  runNow: (id: string) => Promise<RoutineRun>;
  /** Its runs, newest first. */
  runs: (routineId: string, limit?: number) => Promise<RoutineRun[]>;
  pauseState: () => Promise<RoutinesPauseState>;
  /** Pause all on or off; each routine keeps its own `enabled`. */
  setPausedAll: (paused: boolean) => Promise<RoutinesPauseState>;
  onChanged: (listener: (change: RoutinesChange) => void) => () => void;
  onPauseChanged: (listener: (state: RoutinesPauseState) => void) => () => void;
}
