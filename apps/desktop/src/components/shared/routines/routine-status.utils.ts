import {
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import { AGENT_LABELS, modelName } from "#/../shared/conversation";
import type {
  Routine,
  RoutineRun,
  RoutineRunStatus,
} from "#/../shared/routines";

/** What a routine is doing, as a row and the detail header say it. */
export type RoutineState =
  | "running"
  | "queued"
  | "paused"
  | "failing"
  | "done"
  | "scheduled"
  | "unscheduled";

/** Statuses of a run that started and ended, so it says how it went. */
const FINISHED: ReadonlySet<RoutineRunStatus> = new Set([
  "succeeded",
  "failed",
  "timed_out",
  "nothing_to_report",
]);

/**
 * What `routine` is doing, from itself and its runs.
 *
 * Checked in this order: running > queued > paused > failing > done >
 * scheduled > unscheduled. A run in flight outranks paused because pausing
 * does not stop it, and the row must not hide it.
 *
 * @param runs Newest first, as the store keeps them; undefined while unread.
 */
export function routineState(
  routine: Routine,
  runs: readonly RoutineRun[] | undefined,
): RoutineState {
  if (runs?.some((run) => run.status === "running")) return "running";
  if (runs?.some((run) => run.status === "queued")) return "queued";
  if (!routine.enabled) return "paused";
  // Skipped slots never ran, so they say nothing about whether it works.
  const latest = runs?.find((run) => FINISHED.has(run.status));
  if (latest?.status === "failed" || latest?.status === "timed_out")
    return "failing";
  if (routine.nextRunAt) return "scheduled";
  return routine.schedule.kind === "once" ? "done" : "unscheduled";
}

/**
 * The newest run that started: not queued, `startedAt` set.
 *
 * Skipped runs never start, so they are excluded.
 */
export function lastRun(
  runs: readonly RoutineRun[] | undefined,
): RoutineRun | null {
  return (
    runs?.find((run) => run.status !== "queued" && run.startedAt !== null) ??
    null
  );
}

/**
 * A short time to come, for a row: "in 12m", "in 3h", "in 2d".
 *
 * Under a minute, and past it (the scheduler has not picked it up yet), it
 * is "soon": a countdown to zero or below would read as a fault.
 *
 * @returns Empty for null or an invalid date.
 */
export function shortUntil(iso: string | null, now: number): string {
  if (!iso) return "";
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return "";
  const minutes = Math.floor((at - now) / 60_000);
  if (minutes < 1) return "soon";
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.floor(hours / 24)}d`;
}

/**
 * The agent and its model as one name: "Claude Opus 5.5".
 *
 * Model labels often start with their agent's name already ("Claude Opus
 * 5.5"), and "Claude Claude Opus 5.5" would stutter.
 */
export function agentModel(routine: Routine): string {
  const agent = AGENT_LABELS[routine.agent];
  const model = modelName(routine.settings.model);
  if (!model) return agent;
  return model.toLowerCase().startsWith(agent.toLowerCase())
    ? model
    : `${agent} ${model}`;
}

/** How a run status is drawn; `icon` null means a dot is drawn instead. */
export const RUN_STATUS_META: Record<
  RoutineRunStatus,
  { icon: IconSvgElement | null; tone: string }
> = {
  queued: { icon: Clock01Icon, tone: "text-muted-foreground" },
  running: { icon: null, tone: "text-tone-blue" },
  succeeded: { icon: CheckmarkCircle02Icon, tone: "text-tone-emerald" },
  failed: { icon: AlertCircleIcon, tone: "text-tone-rose" },
  timed_out: { icon: Clock01Icon, tone: "text-tone-rose" },
  skipped: { icon: null, tone: "text-muted-foreground" },
  nothing_to_report: {
    icon: CheckmarkCircle02Icon,
    tone: "text-muted-foreground",
  },
};
