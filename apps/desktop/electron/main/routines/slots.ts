// When a routine runs (FE-99): its slots, read with croner in the
// routine's own zone, and what to do with the ones that came due.
//
// Pure: no Electron, no store, no clock of its own. The scheduler passes the
// time; a script can call `planSlots` with any dates (V3).

import { Cron } from "croner";
import {
  inRunWindow,
  ROUTINE_RUNS_KEPT,
  type Routine,
  type RoutineTrigger,
  scheduleCron,
  windowStart,
} from "../../../shared/routines";

export { inRunWindow };

/**
 * What the slots depend on; `movedTo` (or a later `nextRunAt`) is where a
 * one-off picked up late was moved to (BE-68).
 */
export type SlotRoutine = Pick<
  Routine,
  "schedule" | "timezone" | "graceMinutes"
> & { nextRunAt?: string | null; movedTo?: string | null };

/**
 * How late a slot may start and still count as on time (`schedule`), not
 * caught up: the tick runs every 30 s, so a due slot is seen well inside it.
 */
export const ON_TIME_MS = 2 * 60_000;

/** What {@link planSlots} decided. */
export interface SlotPlan {
  /** The one slot to run now, or null. */
  run: { slot: string; trigger: Exclude<RoutineTrigger, "manual"> } | null;
  /**
   * Slots that came due and will not run, oldest first, ISO. Capped at
   * {@link ROUTINE_RUNS_KEPT}: the history keeps no more.
   */
  skipped: string[];
  /** The next slot after `now`, ISO; null when there is none. */
  next: string | null;
}

/**
 * The croner job for a recurring schedule, or null for `once`.
 *
 * NOTE: Paused and without a callback: it only computes dates, never fires.
 *
 * @throws When croner refuses the expression or the zone.
 */
export function cronOf(routine: SlotRoutine): Cron | null {
  const expr = scheduleCron(routine.schedule);
  if (expr === null) return null;
  return new Cron(expr, { timezone: routine.timezone, paused: true });
}

/**
 * Whether croner accepts `routine`'s schedule.
 *
 * @returns null when it does, else croner's reason.
 */
export function scheduleError(routine: SlotRoutine): string | null {
  try {
    cronOf(routine);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * When a one-off set for `at` runs: then, or when the run window next opens
 * (BE-68/D4).
 */
function onceSlot(at: string, timezone: string): Date | null {
  const time = Date.parse(at);
  return Number.isNaN(time) ? null : windowStart(new Date(time), timezone);
}

/**
 * A one-off's slot: {@link onceSlot} of its time, or of the later time it
 * was moved to by {@link deferredOnce} (`movedTo`, or a later `nextRunAt`).
 */
function dueOnce(routine: SlotRoutine, at: string): Date | null {
  const set = onceSlot(at, routine.timezone);
  const moved = Math.max(
    ...[routine.movedTo, routine.nextRunAt].map((time) =>
      time ? Date.parse(time) : Number.NEGATIVE_INFINITY,
    ),
  );
  return set && moved > set.getTime()
    ? windowStart(new Date(moved), routine.timezone)
    : set;
}

/**
 * What an edit or Off/On keeps of `before`'s moved time (BE-68/D4): all of
 * it while the one-off's set time stays as it was, nothing once the edit
 * sets another time. The form writes the time in its own way, so the moments
 * are compared, not the text.
 */
export function keptMove(
  before: Pick<Routine, "schedule" | "movedTo">,
  schedule: Routine["schedule"],
): string | null {
  return before.movedTo &&
    before.schedule.kind === "once" &&
    schedule.kind === "once" &&
    Date.parse(schedule.at) === Date.parse(before.schedule.at)
    ? before.movedTo
    : null;
}

/**
 * Where a one-off due inside the window but picked up at `now`, outside it,
 * moves to: the next opening (BE-68/D4), as it has no later slot. Null for a
 * recurring schedule. Past its grace it is never asked: {@link planSlots}
 * skips it as missed.
 */
export function deferredOnce(routine: SlotRoutine, now: Date): string | null {
  if (routine.schedule.kind !== "once") return null;
  return windowStart(now, routine.timezone)?.toISOString() ?? null;
}

/**
 * The first slot strictly after `now`, ISO, or null. A `loop` has no slots:
 * its default minutes after `now`.
 */
export function nextSlot(routine: SlotRoutine, now: Date): string | null {
  // FE-172: a self-paced loop's first run, or its next without a word from
  // the agent, is its own default after `now`.
  if (routine.schedule.kind === "loop")
    return new Date(
      now.getTime() + routine.schedule.minutes * 60_000,
    ).toISOString();
  if (routine.schedule.kind === "once") {
    // A moved one-off counts its moved time, not its stored next run.
    const slot = dueOnce({ ...routine, nextRunAt: null }, routine.schedule.at);
    return slot && slot.getTime() > now.getTime() ? slot.toISOString() : null;
  }
  return cronOf(routine)?.nextRun(now)?.toISOString() ?? null;
}

/**
 * The slots in `(since, now]`, newest first, at most `max`.
 *
 * NOTE: Walked back from `now` (croner's `previousRuns`), not forward from
 * `since`: a minutely cron after a week asleep would be ten thousand steps,
 * and only the newest ones are ever recorded.
 */
function dueSlots(
  routine: SlotRoutine,
  since: Date,
  now: Date,
  max: number,
): Date[] {
  if (routine.schedule.kind === "once") {
    const slot = dueOnce(routine, routine.schedule.at);
    return slot &&
      slot.getTime() > since.getTime() &&
      slot.getTime() <= now.getTime()
      ? [slot]
      : [];
  }
  const cron = cronOf(routine);
  if (!cron) return [];
  // `previousRuns` is exclusive of its reference: one ms on takes in `now`.
  return cron
    .previousRuns(max, new Date(now.getTime() + 1))
    .filter((slot) => slot.getTime() > since.getTime());
}

/**
 * What to do with the slots that came due between `since` and `now`
 * (FE-99/D9).
 *
 * Only the latest due slot can run, and only when it is at most
 * `graceMinutes` old; it is `schedule` when it is on time
 * ({@link ON_TIME_MS}), else `catch_up`. Every other due slot is skipped:
 * a Mac that slept through three slots runs once when it wakes.
 *
 * @param since The last time the slots were looked at, exclusive. The
 *   scheduler passes just before the stored `nextRunAt`.
 * @param now Inclusive: a slot at `now` is due.
 * @throws When croner refuses the schedule.
 */
export function planSlots(
  routine: SlotRoutine,
  since: Date,
  now: Date,
): SlotPlan {
  const due = dueSlots(routine, since, now, ROUTINE_RUNS_KEPT + 1);
  const next = nextSlot(routine, now);
  const [latest, ...older] = due;
  if (!latest) return { run: null, skipped: [], next };
  const late = now.getTime() - latest.getTime();
  const inGrace = late <= routine.graceMinutes * 60_000;
  const skipped = (inGrace ? older : due)
    .slice(0, ROUTINE_RUNS_KEPT)
    .reverse()
    .map((slot) => slot.toISOString());
  return {
    run: inGrace
      ? {
          slot: latest.toISOString(),
          trigger: late <= ON_TIME_MS ? "schedule" : "catch_up",
        }
      : null,
    skipped,
    next,
  };
}

/**
 * The first slot after `now` that is inside the run window, ISO, or null.
 * Lets a slot skipped for `outside_hours` move `nextRunAt` past the whole
 * night or weekend instead of recording every slot in it (the history keeps
 * only {@link ROUTINE_RUNS_KEPT}).
 *
 * NOTE: A loop has no slots: the first quarter hour inside the window.
 */
export function nextSlotInWindow(
  routine: SlotRoutine,
  now: Date,
): string | null {
  // A one-off's slot is already moved inside the window (BE-68/D4).
  if (routine.schedule.kind === "once") return nextSlot(routine, now);
  if (routine.schedule.kind === "loop") {
    let at = now.getTime();
    for (let step = 0; step < 7 * 96; step += 1) {
      at += 15 * 60_000;
      if (inRunWindow(new Date(at), routine.timezone))
        return new Date(at).toISOString();
    }
    return null;
  }
  const cron = cronOf(routine);
  let from = now;
  for (let step = 0; step < 1000; step += 1) {
    const slot = cron?.nextRun(from) ?? null;
    if (!slot) return null;
    if (inRunWindow(slot, routine.timezone)) return slot.toISOString();
    from = slot;
  }
  return null;
}

/**
 * The shortest gap, in minutes, between two consecutive runs of `routine`
 * (FE-234/D4a): a loop's minutes; a cron or preset's smallest gap over the
 * next {@link GAP_SLOTS} slots after `now`. Null for a `once`, or a schedule
 * with fewer than two slots.
 *
 * @throws When croner refuses the schedule.
 */
export function minGapMinutes(routine: SlotRoutine, now: Date): number | null {
  if (routine.schedule.kind === "loop") return routine.schedule.minutes;
  if (routine.schedule.kind === "once") return null;
  const slots = cronOf(routine)?.nextRuns(GAP_SLOTS, now) ?? [];
  let gap: number | null = null;
  for (let at = 1; at < slots.length; at += 1) {
    const step =
      ((slots[at] as Date).getTime() - (slots[at - 1] as Date).getTime()) /
      60_000;
    gap = gap === null ? step : Math.min(gap, step);
  }
  return gap;
}

/** How many slots {@link minGapMinutes} looks at. */
const GAP_SLOTS = 24;
