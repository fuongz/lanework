import type { Routine } from "#/../shared/routines";
import { untilTime } from "./routine-format";

/** When it runs next, in words; or why it does not. */
export function nextRunText(routine: Routine, now: number): string {
  if (!routine.enabled) return "Paused";
  if (!routine.nextRunAt)
    return routine.schedule.kind === "once" ? "Done" : "Not scheduled";
  return `Next ${untilTime(routine.nextRunAt, now)}`;
}
