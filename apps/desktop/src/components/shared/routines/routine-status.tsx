// What a routine and its runs are doing, in one place: the list's rows and
// the detail's header and run history read the same states, words and
// marks, so a routine never says "Failing" in one pane and nothing in the
// other.

import {
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  PauseIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

import type { RoutineRunStatus } from "#/../shared/routines";
import { StatusPing } from "#/components/shared/agents/status-ping";
import type { RoutineState } from "#/components/shared/routines/routine-status.utils";
import { RUN_STATUS_META } from "#/components/shared/routines/routine-status.utils";
import { cn } from "#/lib/utils";

/**
 * A run's status mark in a size-4 box.
 *
 * Running pings, as a working session does in the rail; skipped is a faint
 * dot, since nothing happened. Hidden from assistive tech: the label beside
 * it says the status.
 */
export function RunStatusMark({
  status,
  className,
}: {
  status: RoutineRunStatus;
  className?: string;
}) {
  const { icon, tone } = RUN_STATUS_META[status];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-4 shrink-0 items-center justify-center",
        tone,
        className,
      )}
    >
      {status === "running" ? (
        <StatusPing tone="working" inline />
      ) : icon ? (
        <HugeiconsIcon icon={icon} className="size-4" strokeWidth={1.8} />
      ) : (
        <span className="bg-muted-foreground/40 size-1.5 rounded-full" />
      )}
    </span>
  );
}

/** The word and tone of each state that is worth a mark. */
const STATE_MARK: Partial<
  Record<
    RoutineState,
    { icon: IconSvgElement | null; word: string; tone: string }
  >
> = {
  running: { icon: null, word: "Running", tone: "text-tone-blue" },
  queued: { icon: Clock01Icon, word: "Queued", tone: "text-muted-foreground" },
  paused: { icon: PauseIcon, word: "Paused", tone: "text-muted-foreground" },
  failing: { icon: AlertCircleIcon, word: "Failing", tone: "text-tone-rose" },
  done: {
    icon: CheckmarkCircle02Icon,
    word: "Done",
    tone: "text-muted-foreground",
  },
};

/**
 * The routine's state as a small inline mark: an icon or dot, then a word.
 *
 * Scheduled and unscheduled draw nothing: they are the quiet defaults, and
 * a mark on every row would bury the ones that need a look.
 */
export function RoutineStateMark({
  state,
  className,
}: {
  state: RoutineState;
  className?: string;
}) {
  const mark = STATE_MARK[state];
  if (!mark) return null;
  return (
    <span
      className={cn("flex shrink-0 items-center gap-1", mark.tone, className)}
    >
      {mark.icon ? (
        <HugeiconsIcon
          icon={mark.icon}
          className="size-3"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      ) : (
        <StatusPing tone="working" inline />
      )}
      {mark.word}
    </span>
  );
}
