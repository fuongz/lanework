import { Alert02Icon, PauseIcon, PlayIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { assistantRoutineKind } from "#/../shared/assistant";
import type { ConversationAgent } from "#/../shared/conversation";
import {
  quotaPauseText,
  ROUTINE_CAPS,
  type Routine,
} from "#/../shared/routines";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useRoutines } from "#/stores/routines";
import { errorText, fullTime } from "./routine-format";

/** What counts toward the cap: the Assistant's built-in routines do not. */
export function capCount(routines: readonly Routine[] | null): number {
  return (routines ?? []).filter(
    (routine) => assistantRoutineKind(routine.id) === null,
  ).length;
}

/**
 * Why routines are paused, in words; null when they are not (FE-234). With
 * `agent`, only what holds a routine running on it (BE-68); null is one with
 * no agent yet.
 */
export function pauseReason(
  pause: ReturnType<typeof useRoutines.getState>["pause"],
  agent?: ConversationAgent | null,
): string | null {
  if (pause?.pausedAll) return "Paused by you in every project";
  const held = (pause?.quota ?? []).filter(
    (quota) => agent === undefined || quota.agent === agent,
  );
  if (!held.length) return null;
  return held
    .map((quota) => {
      const base = `Paused: ${quotaPauseText(quota)} (${quota.usedPercent}%)`;
      return quota.resumesAt
        ? `${base}, resumes ${fullTime(quota.resumesAt)}.`
        : `${base}.`;
    })
    .join(" ");
}

/** From this many routines the count is worth a warning (FE-234). */
export const CAPS_WARN_AT = 7;

/**
 * Pause all, or Resume all when the person paused: a quiet icon in the
 * list's title bar, so it is there whatever the banners show.
 */
export function PauseAllButton() {
  const pausedAll = useRoutines((state) => state.pause?.pausedAll === true);
  const setPausedAll = useRoutines((state) => state.setPausedAll);
  const [busy, setBusy] = useState(false);
  const label = pausedAll ? "Resume all routines" : "Pause all routines";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-pressed={pausedAll}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void setPausedAll(!pausedAll).finally(() => setBusy(false));
            }}
            className="hover:bg-foreground/[0.06] flex size-7 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-50"
          />
        }
      >
        <HugeiconsIcon
          icon={pausedAll ? PlayIcon : PauseIcon}
          className="text-muted-foreground size-3.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>
        {pausedAll
          ? "Resume all: each routine goes back to its own on or off."
          : "Pause all: stops every project's routines until you resume. Each keeps its own on or off."}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Under the list's title, only when there is something to say (FE-234):
 * an amber note when routines are paused or the project nears its cap, a
 * red one when it is at the cap. Nothing at all otherwise.
 */
export function RoutinesCaps() {
  const count = capCount(useRoutines((state) => state.routines));
  const pause = useRoutines((state) => state.pause);
  const setPausedAll = useRoutines((state) => state.setPausedAll);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = pauseReason(pause);
  const full = count >= ROUTINE_CAPS.perProject;
  const near = !full && count >= CAPS_WARN_AT;
  if (!reason && !near && !full && !error) return null;

  return (
    <div className="flex flex-col gap-2 px-2 pb-2">
      {(reason || near) && (
        <div
          role="status"
          className="bg-tone-amber/10 text-tone-amber flex items-start gap-2 rounded-lg px-3 py-2 text-xs/relaxed"
        >
          <HugeiconsIcon
            icon={reason ? PauseIcon : Alert02Icon}
            className="mt-0.5 size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="flex min-w-0 flex-1 flex-col">
            {reason && <span>{reason}</span>}
            {near && (
              <span>
                <span className="font-semibold tabular-nums">
                  {count} of {ROUTINE_CAPS.perProject}
                </span>{" "}
                routines, near the most a project can have.
              </span>
            )}
          </span>
          {/* The quota pause lifts by itself; only the person's can be undone. */}
          {pause?.pausedAll && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void setPausedAll(false)
                  .then((result) =>
                    setError(result.error ? errorText(result.error) : null),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              <HugeiconsIcon
                icon={PlayIcon}
                strokeWidth={2}
                data-icon="inline-start"
              />
              Resume all
            </Button>
          )}
        </div>
      )}
      {full && (
        <div
          role="status"
          className="bg-destructive/10 text-destructive flex items-start gap-2 rounded-lg px-3 py-2 text-xs/relaxed"
        >
          <HugeiconsIcon
            icon={Alert02Icon}
            className="mt-0.5 size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1">
            <span className="font-semibold tabular-nums">
              {count} of {ROUTINE_CAPS.perProject}
            </span>{" "}
            routines, the most a project can have. Delete one to add another.
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive text-xs/relaxed">
          {error}
        </p>
      )}
    </div>
  );
}
