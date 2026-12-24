import { PlusSignIcon, Refresh01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { modelName } from "#/../shared/conversation";
import type { TeamLead } from "#/../shared/orchestration";
import {
  pausedForFailures,
  ROUTINE_CAPS,
  ROUTINE_FAILURE_PAUSE_TEXT,
  type Routine,
} from "#/../shared/routines";
import { ErrorState } from "#/components/shared/common/error-state";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { RAIL_ROW, RailHover } from "#/components/shared/navigation/rail-hover";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import { Button } from "#/components/ui/button";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Switch } from "#/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useRoutines } from "#/stores/routines";
import {
  CAPS_TEXT,
  describeSchedule,
  duration,
  fullTime,
} from "./routine-format";
import {
  RoutineOwner,
  routineOwner,
  runsInConductor,
  useRoutineLeads,
} from "./routine-owner";
import { RoutineStateMark } from "./routine-status";
import { lastRun, routineState, shortUntil } from "./routine-status.utils";
import { capCount, PauseAllButton, RoutinesCaps } from "./routines-caps";

/** Re-draws every half minute, so "in 3 minutes" counts down. */
export function useNow(every = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(timer);
  }, [every]);
  return now;
}

/**
 * The enabled switch, on a row and on the detail's header. `labelled` adds
 * On/Off beside it; `onError` lets the header show a refusal as its alert.
 */
export function EnabledSwitch({
  routine,
  labelled = false,
  onError,
}: {
  routine: Routine;
  labelled?: boolean;
  onError?: (error: string | null) => void;
}) {
  const setEnabled = useRoutines((state) => state.setEnabled);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const toggle = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Switch
            aria-label={`${routine.enabled ? "Pause" : "Resume"} ${routine.name}`}
            checked={routine.enabled}
            disabled={saving}
            onCheckedChange={(enabled) => {
              setSaving(true);
              void setEnabled(routine.id, enabled)
                .then((result) => {
                  setError(result.error ?? null);
                  onError?.(result.error ?? null);
                })
                .finally(() => setSaving(false));
            }}
          />
        }
      />
      <TooltipContent>
        {error ??
          (routine.enabled
            ? "On. It runs on its schedule."
            : pausedForFailures(routine)
              ? `${ROUTINE_FAILURE_PAUSE_TEXT}. Turn it on to try again.`
              : "Off. Scheduled runs skip it.")}
      </TooltipContent>
    </Tooltip>
  );
  if (!labelled) return toggle;
  return (
    <span className="me-1.5 flex items-center gap-1.5 text-xs">
      <span aria-hidden="true" className="text-muted-foreground w-5 text-end">
        {routine.enabled ? "On" : "Off"}
      </span>
      {toggle}
    </span>
  );
}

/** One routine: its name and when, its state, schedule and model, its switch. */
function Row({
  routine,
  slug,
  now,
  owner,
}: {
  routine: Routine;
  slug: string;
  now: number;
  /** The conductor it runs in (FE-211); null for a new chat per run. */
  owner: TeamLead | null;
}) {
  const runs = useRoutines((state) => state.runs[routine.id]);
  const state = routineState(routine, runs);
  const running = runs?.find((run) => run.status === "running");
  const last = lastRun(runs);
  // `shortAge` says "now" under a minute, and "now ago" would not read.
  const age = last?.startedAt ? shortAge(last.startedAt, now) : "";
  // One time per row, the one that matters now: how long the run has been
  // going, else when the next starts, else how long ago the last did.
  const when = running?.startedAt
    ? {
        text: duration(running.startedAt, null, now),
        title: `Started ${fullTime(running.startedAt)}`,
        tone: "text-tone-blue",
      }
    : routine.enabled && routine.nextRunAt
      ? {
          text: shortUntil(routine.nextRunAt, now),
          title: `Next run ${fullTime(routine.nextRunAt)}`,
        }
      : last?.startedAt
        ? {
            text: age === "now" ? "just now" : `${age} ago`,
            title: `Last run ${fullTime(last.startedAt)}`,
          }
        : null;
  const model = modelName(routine.settings.model);

  return (
    <li className="relative">
      <Link
        to="/w/$slug/routines/$id"
        params={{ slug, id: routine.id }}
        className={`${RAIL_ROW} focus-visible:ring-accent-brand flex flex-col gap-1 rounded-lg py-2 ps-2.5 pe-12 outline-none focus-visible:ring-2`}
        activeProps={{ className: "bg-foreground/[0.06]" }}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[length:calc(13px*var(--lw-font-scale,1))]/5 font-medium",
              state === "paused" && "text-muted-foreground",
            )}
          >
            {routine.name}
          </span>
          {when?.text && (
            <span
              className={cn(
                "text-muted-foreground/80 shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums",
                when.tone,
              )}
              title={when.title}
            >
              {when.text}
            </span>
          )}
        </span>
        {/* One line of facts, set apart by space rather than "·". A fact
            that does not fit wraps onto a clipped second line and drops
            whole, as the Issues rows do, rather than cutting mid-word. */}
        <span className="text-muted-foreground flex h-4 min-w-0 flex-wrap content-start items-center gap-x-2 overflow-hidden text-[length:calc(11.5px*var(--lw-font-scale,1))] leading-4">
          <RoutineStateMark state={state} />
          {pausedForFailures(routine) && (
            <span className="text-tone-rose shrink-0">
              {ROUTINE_FAILURE_PAUSE_TEXT}
            </span>
          )}
          {/* Whose chat it runs in; a project's runs in a new one. */}
          {owner && <RoutineOwner lead={owner} className="shrink-0" />}
          <span className="min-w-0 truncate">
            {describeSchedule(routine.schedule, routine.timezone)}
          </span>
          {/* The model only: the detail names the agent beside it. A
              conductor's routine runs on the conductor's. */}
          {model && !runsInConductor(routine) && (
            <span className="shrink-0">{model}</span>
          )}
        </span>
      </Link>
      {/* Beside the link, not in it: flipping it must not open the row.
          10px in, so it sits 18px from the column edge as the text does. */}
      <span className="absolute inset-y-0 end-2.5 flex items-center">
        <EnabledSwitch routine={routine} />
      </span>
    </li>
  );
}

/** The left pane: a project's routines, by name. */
export function RoutinesList() {
  const { slug } = useParams({ from: "/_app/w/$slug/routines" });
  const routines = useRoutines((state) => state.routines);
  const error = useRoutines((state) => state.error);
  const loading = useRoutines((state) => state.loading);
  const refresh = useRoutines((state) => state.refresh);
  const openEditor = useRoutines((state) => state.openEditor);
  const now = useNow();
  const leads = useRoutineLeads(slug);
  const count = capCount(routines);
  const full = count >= ROUTINE_CAPS.perProject;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* The list column's own insets, as Issues and Inbox have them: the
          title on the rows' text (8px column + 10px row), the buttons 8px
          from the edge. */}
      <WindowTitlebar className="justify-between ps-4.5 pe-2">
        <h1 className={WINDOW_TITLE}>Routines</h1>
        <span className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void refresh()}
            aria-label="Refresh routines"
            title="Refresh"
            className="hover:bg-foreground/[0.06] flex size-7 shrink-0 items-center justify-center rounded-md transition-colors"
          >
            <HugeiconsIcon
              icon={Refresh01Icon}
              className={cn(
                "text-muted-foreground size-3.5",
                loading && "animate-spin",
              )}
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </button>
          <PauseAllButton />
          <Tooltip>
            <TooltipTrigger
              render={
                // A disabled button takes no hover, so the span carries it.
                <span />
              }
            >
              <Button
                size="sm"
                variant="outline"
                disabled={full}
                onClick={() => openEditor({ kind: "new" })}
              >
                <HugeiconsIcon
                  icon={PlusSignIcon}
                  strokeWidth={2}
                  data-icon="inline-start"
                />
                New
              </Button>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
              {full
                ? `This project has ${ROUTINE_CAPS.perProject} routines, the most it can have. Delete one to add another.`
                : `${count} of ${ROUTINE_CAPS.perProject} routines. ${CAPS_TEXT}`}
            </TooltipContent>
          </Tooltip>
        </span>
      </WindowTitlebar>
      <RoutinesCaps />
      <ScrollArea className="flex-1">
        {!routines &&
          (error ? (
            // Nothing loaded, so the failure is the column.
            <ErrorState
              title="Couldn't read routines"
              message={error}
              onRetry={() => void refresh()}
            />
          ) : (
            <ListSkeleton label="Reading the routines" lines={2} rows={4} />
          ))}
        {/* A later refresh failed: the rows read before still hold. */}
        {routines && error && (
          <p
            role="alert"
            className="text-destructive px-4.5 pb-2 text-xs/relaxed"
          >
            {error}
          </p>
        )}
        {/* The right pane carries the empty state and its button; one
            line here, so the screen does not say it twice. */}
        {routines && routines.length === 0 && (
          <p className="text-muted-foreground px-4.5 py-2 text-xs/relaxed">
            No routines yet.
          </p>
        )}
        {routines && routines.length > 0 && (
          <RailHover backgroundClassName="rounded-lg bg-foreground/[0.03]">
            <ul className="flex flex-col gap-0.5 px-2 pb-2">
              {routines.map((routine) => (
                <Row
                  key={routine.id}
                  routine={routine}
                  slug={slug}
                  now={now}
                  owner={routineOwner(routine, leads)}
                />
              ))}
            </ul>
          </RailHover>
        )}
      </ScrollArea>
    </div>
  );
}
