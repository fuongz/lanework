import {
  ArrowLeft01Icon,
  ArrowUpRight01Icon,
  Clock01Icon,
  Copy01Icon,
  Delete02Icon,
  Folder01Icon,
  GitBranchIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PlayIcon,
  SecurityCheckIcon,
  Tick02Icon,
  TimeScheduleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { assistantRoutineKind } from "#/../shared/assistant";
import {
  EFFORT_LABELS,
  modelEfforts,
  modelName,
  PERMISSION_COPY,
} from "#/../shared/conversation";
import type { TeamLead } from "#/../shared/orchestration";
import {
  pausedForFailures,
  ROUTINE_FAILURE_PAUSE_TEXT,
  type Routine,
  type RoutineRun,
  routineRunAgent,
} from "#/../shared/routines";
import { costText, tokenText } from "#/components/shared/agents/facts.utils";
import {
  ModelFace,
  PermissionIcon,
} from "#/components/shared/conversation/composer.menus";
import {
  DocumentSkeleton,
  ListSkeleton,
} from "#/components/shared/loading/skeletons";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import {
  describeSchedule,
  duration,
  errorText,
  fullTime,
  runDetail,
  STATUS_LABELS,
  TRIGGER_LABELS,
  untilTime,
} from "#/components/shared/routines/routine-format";
import {
  RoutineOwner,
  routineOwner,
  runsInConductor,
  useRoutineLeads,
} from "#/components/shared/routines/routine-owner";
import {
  RoutineStateMark,
  RunStatusMark,
} from "#/components/shared/routines/routine-status";
import {
  agentModel,
  RUN_STATUS_META,
  routineState,
} from "#/components/shared/routines/routine-status.utils";
import {
  type FolderTrustState,
  RoutineTrust,
  useFolderTrust,
} from "#/components/shared/routines/routine-trust";
import { pauseReason } from "#/components/shared/routines/routines-caps";
import {
  EnabledSwitch,
  useNow,
} from "#/components/shared/routines/routines-list";
import { nextRunText } from "#/components/shared/routines/routines-list.utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Skeleton } from "#/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useProjectKey } from "#/hooks/use-project-key";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useRoutines } from "#/stores/routines";

/** What a cost is (FE-177/D3): the CLI's price, not a bill. */
const COST_HINT =
  "Estimated by Claude Code at API prices. On a Claude subscription this is not what you are billed.";

/** How far back the runs header's spend reaches (FE-177/D5). */
const SPEND_DAYS = 7;

/** A run's tokens, read in and written out, short; null when untold. */
function tokensText(run: RoutineRun): string | null {
  if (!run.tokens) return null;
  const read = run.tokens.input + run.tokens.cached;
  return `${tokenText(read)} in, ${tokenText(run.tokens.output)} out`;
}

/** A run's tokens in full, for its tooltip. */
function tokensTitle(run: RoutineRun): string | undefined {
  if (!run.tokens) return undefined;
  const { input, cached, output } = run.tokens;
  return `${input.toLocaleString()} input, ${cached.toLocaleString()} from cache, ${output.toLocaleString()} output`;
}

/**
 * The runs of the last {@link SPEND_DAYS} days, summed (FE-177/D5): what
 * they cost when any said, else the tokens they used. Null with neither.
 */
function spendOf(
  runs: readonly RoutineRun[],
  now: number,
): { text: string; priced: boolean } | null {
  const since = now - SPEND_DAYS * 24 * 3600_000;
  const recent = runs.filter((run) => {
    const at = Date.parse(run.startedAt ?? run.scheduledFor);
    return Number.isFinite(at) && at >= since;
  });
  const costs = recent.flatMap((run) =>
    run.costUSD === null ? [] : [run.costUSD],
  );
  const count = `${recent.length} ${recent.length === 1 ? "run" : "runs"}`;
  if (costs.length)
    return {
      text: `${costText(costs.reduce((sum, cost) => sum + cost, 0))} over ${count}`,
      priced: true,
    };
  const tokens = recent.reduce(
    (sum, run) =>
      sum +
      (run.tokens
        ? run.tokens.input + run.tokens.cached + run.tokens.output
        : 0),
    0,
  );
  return tokens
    ? { text: `${tokenText(tokens)} tokens over ${count}`, priced: false }
    : null;
}

/**
 * One cell of the summary strip, as the pull request summary draws its
 * facts: each cell has its own background and the grid gap draws the
 * hairlines between them.
 */
function Fact({
  label,
  icon,
  tone,
  title,
  className,
  children,
}: {
  label: string;
  icon?: IconSvgElement;
  tone?: string;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "bg-background flex min-w-0 flex-col gap-1 px-4 py-3",
        className,
      )}
    >
      <dt className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
        {label}
      </dt>
      <dd
        className={cn(
          "flex min-w-0 items-center gap-1.5 text-[length:calc(13px*var(--lw-font-scale,1))] font-medium",
          tone,
        )}
      >
        {icon && (
          <HugeiconsIcon
            icon={icon}
            className="size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        )}
        {/* One line: marks and words side by side (a harness's mark, the
            model, its effort), plain text cut with an ellipsis. */}
        <span
          className="flex min-w-0 items-center gap-1.5 whitespace-nowrap"
          title={title}
        >
          {typeof children === "string" ? (
            <span className="min-w-0 truncate">{children}</span>
          ) : (
            children
          )}
        </span>
      </dd>
    </div>
  );
}

/** The project folder's trust, as the summary's cell says it. */
function FolderFact({ trust }: { trust: FolderTrustState }) {
  if (trust.trusted === true && trust.folder)
    return (
      <Fact
        label="Project folder"
        icon={SecurityCheckIcon}
        tone="text-tone-emerald"
        title={trust.folder}
      >
        <span className="font-mono text-[length:calc(12.5px*var(--lw-font-scale,1))]">
          {trust.folder}
        </span>
      </Fact>
    );
  if (trust.trusted === false)
    return (
      <Fact
        label="Project folder"
        icon={SecurityCheckIcon}
        tone="text-tone-amber"
        title={trust.folder ?? undefined}
      >
        Not trusted
      </Fact>
    );
  // Unread, failed to read, or a project with no folder on this Mac.
  return (
    <Fact
      label="Project folder"
      icon={SecurityCheckIcon}
      tone="text-muted-foreground"
    >
      Unknown
    </Fact>
  );
}

function Summary({
  routine,
  now,
  trust,
  owner,
}: {
  routine: Routine;
  now: number;
  trust: FolderTrustState;
  /** The conductor it runs in (FE-211); null for a new chat per run. */
  owner: TeamLead | null;
}) {
  // A conductor's routine runs in that conductor's chat, on its agent,
  // settings and folder: the facts of a run of its own do not apply.
  const inConductor = runsInConductor(routine);
  const worktree = routine.workspace === "worktree";
  const schedule = describeSchedule(routine.schedule, routine.timezone);
  const works = worktree ? "New worktree per run" : "Project folder";
  const limits = `Starts up to ${routine.graceMinutes} min late, stops after ${routine.timeoutMinutes} min`;
  // Cells truncate in a narrow pane, so the long ones carry their full text
  // as a title.
  return (
    <div className="@container overflow-hidden rounded-xl border">
      <dl className="bg-border grid grid-cols-2 gap-px @2xl:grid-cols-4">
        <Fact
          label="Schedule"
          icon={TimeScheduleIcon}
          title={`${schedule}, read in ${routine.timezone}`}
        >
          {schedule}
        </Fact>
        <Fact
          label="Next run"
          tone={routine.enabled ? undefined : "text-muted-foreground"}
          title={fullTime(routine.nextRunAt) || undefined}
        >
          {nextRunText(routine, now)}
        </Fact>
        <Fact
          label="Runs in"
          title={owner ? `${owner.name}'s chat` : undefined}
        >
          {owner ? (
            <RoutineOwner lead={owner} />
          ) : inConductor ? (
            "A conductor that is gone"
          ) : (
            "A new chat each run"
          )}
        </Fact>
        {!inConductor && (
          <>
            {/* As the composer's pills draw them: the harness's mark, the
                model and its effort, then the permission's mark. */}
            <Fact label="Agent" title={agentModel(routine)}>
              <ModelFace
                kind={routine.agent}
                name={modelName(routine.settings.model) || agentModel(routine)}
                effort={
                  modelEfforts(routine.settings.model).includes(
                    routine.settings.effort,
                  )
                    ? EFFORT_LABELS[routine.settings.effort]
                    : null
                }
                effortClassName="text-muted-foreground font-normal"
              />
            </Fact>
            <Fact label="Permissions">
              <PermissionIcon
                permission={routine.settings.permission}
                className="size-3.5"
              />
              <span className="min-w-0 truncate">
                {PERMISSION_COPY[routine.settings.permission].label}
              </span>
            </Fact>
            <Fact
              label="Works in"
              icon={worktree ? GitBranchIcon : Folder01Icon}
              title={works}
            >
              {works}
            </Fact>
            <FolderFact trust={trust} />
          </>
        )}
        <Fact label="Time zone">{routine.timezone}</Fact>
        {/* Last and alone on its row (9 cells, or 5 for a conductor's):
            it takes the whole row, so no empty cell shows the grid's gap
            colour. */}
        <Fact label="Limits" title={limits} className="col-span-full">
          {limits}
        </Fact>
        {/* BE-53: what a run may use without asking, one rule a line. */}
        {!!routine.allowCommands?.length && (
          <Fact label="Allowed commands" className="col-span-full">
            <span className="flex min-w-0 flex-col items-start gap-1">
              {routine.allowCommands.map((rule) => (
                <code
                  key={rule}
                  className="max-w-full truncate font-mono text-xs font-normal"
                >
                  {rule}
                </code>
              ))}
            </span>
          </Fact>
        )}
      </dl>
    </div>
  );
}

/**
 * The prompt exactly as the agent receives it: plain text, not Markdown.
 * A long one is clamped until "Show all".
 */
function PromptSection({ prompt }: { prompt: string }) {
  const body = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [copied, setCopied] = useState(false);

  // Measured while clamped, and again when the pane resizes: a narrower
  // pane wraps more lines, so a prompt that fit may no longer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: an edited prompt changes the text, not the clamped box, so the observer would miss it
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || expanded) return;
    const measure = () =>
      setOverflowing(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [prompt, expanded]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <section aria-labelledby="routine-prompt" className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2
          id="routine-prompt"
          className="text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold"
        >
          Prompt
        </h2>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={copied ? "Copied" : "Copy prompt"}
          title={copied ? "Copied" : "Copy"}
          onClick={() =>
            void navigator.clipboard
              .writeText(prompt)
              .then(() => setCopied(true))
          }
        >
          <HugeiconsIcon
            icon={copied ? Tick02Icon : Copy01Icon}
            className={cn(copied && "text-tone-emerald")}
            strokeWidth={1.8}
          />
        </Button>
      </div>
      <div className="relative rounded-xl border px-4 py-3">
        <p
          ref={body}
          className={cn(
            "text-[length:calc(13px*var(--lw-font-scale,1))]/relaxed break-words whitespace-pre-wrap",
            !expanded && "max-h-60 overflow-hidden",
          )}
        >
          {prompt}
        </p>
        {overflowing && !expanded && (
          // Fades the cut line, so the clamp reads as more to come.
          <div
            aria-hidden="true"
            className="from-background pointer-events-none absolute inset-x-0 bottom-9 h-10 bg-gradient-to-t"
          />
        )}
        {overflowing && (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground mt-2 text-xs"
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? "Show less" : "Show all"}
          </button>
        )}
      </div>
    </section>
  );
}

/** Statuses whose label takes their tone; the rest leave it to the icon. */
const TONED_LABELS = new Set(["running", "failed", "timed_out"]);

/** One run as a row; with a conversation, the whole row opens it. */
function RunRow({
  run,
  slug,
  now,
}: {
  run: RoutineRun;
  slug: string;
  now: number;
}) {
  const at = run.startedAt ?? run.scheduledFor;
  const took = duration(run.startedAt, run.endedAt, now);
  const tokens = tokensText(run);
  const cost = run.costUSD === null ? null : costText(run.costUSD);
  const detail = runDetail(run);
  const content = (
    <>
      <span className="flex h-5 shrink-0 items-center">
        <RunStatusMark status={run.status} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            className={cn(
              "text-[length:calc(13px*var(--lw-font-scale,1))]/5 font-medium",
              TONED_LABELS.has(run.status) && RUN_STATUS_META[run.status].tone,
            )}
          >
            {STATUS_LABELS[run.status]}
          </span>
          <span className="text-muted-foreground truncate text-xs">
            {TRIGGER_LABELS[run.trigger]}
          </span>
          <time
            dateTime={at}
            title={fullTime(at)}
            className="text-muted-foreground/80 ml-auto shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums"
          >
            {relativeTime(at, now)}
          </time>
        </span>
        {(took || tokens || cost) && (
          <span className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums">
            {took && (
              <span className="flex items-center gap-1">
                <HugeiconsIcon
                  icon={Clock01Icon}
                  className="size-3"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
                {took}
              </span>
            )}
            {tokens && <span title={tokensTitle(run)}>{tokens}</span>}
            {cost && <span title={COST_HINT}>{cost}</span>}
          </span>
        )}
        {detail && (
          <Tooltip>
            <TooltipTrigger
              render={
                <p
                  className={cn(
                    "truncate text-xs",
                    detail.tone === "error"
                      ? "text-tone-rose"
                      : "text-muted-foreground",
                  )}
                />
              }
            >
              {detail.text}
            </TooltipTrigger>
            <TooltipContent>{detail.text}</TooltipContent>
          </Tooltip>
        )}
        {run.note && (
          // What a self-paced run said of its pace (FE-172).
          <p
            className="text-muted-foreground truncate text-xs"
            title={run.note}
          >
            {run.note}
          </p>
        )}
      </span>
    </>
  );
  // A queued or skipped run has no conversation, so nothing to open.
  if (!run.conversation)
    return (
      <li className="flex w-full min-w-0 items-start gap-3 px-4 py-3">
        {content}
      </li>
    );
  return (
    <li>
      <Link
        to="/w/$slug/agents/chat/$conversation"
        params={{ slug, conversation: run.conversation }}
        aria-label={`${STATUS_LABELS[run.status]} run, ${fullTime(at)}, open its conversation`}
        className="hover:bg-foreground/[0.03] focus-visible:outline-ring flex w-full min-w-0 items-start gap-3 px-4 py-3 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2"
      >
        {content}
        <HugeiconsIcon
          icon={ArrowUpRight01Icon}
          className="text-muted-foreground size-3.5 shrink-0 self-center"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </Link>
    </li>
  );
}

function RunsSection({
  routine,
  slug,
  now,
}: {
  routine: Routine;
  slug: string;
  now: number;
}) {
  const runs = useRoutines((state) => state.runs[routine.id]);
  const error = useRoutines((state) => state.runsError[routine.id]);
  const loadRuns = useRoutines((state) => state.loadRuns);
  const spend = runs ? spendOf(runs, now) : null;
  const first =
    routine.enabled && routine.nextRunAt
      ? untilTime(routine.nextRunAt, now)
      : "";
  return (
    <section aria-labelledby="routine-runs" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2
          id="routine-runs"
          className="flex items-center gap-1.5 text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold"
        >
          Runs
          {runs?.length ? (
            <span className="bg-foreground/[0.06] text-muted-foreground rounded-full px-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tabular-nums">
              {runs.length}
            </span>
          ) : null}
        </h2>
        {spend && (
          <span
            className="text-muted-foreground text-xs tabular-nums"
            title={spend.priced ? COST_HINT : undefined}
          >
            {spend.text} in the last {SPEND_DAYS} days
          </span>
        )}
      </div>
      {error ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3">
          <p role="alert" className="text-destructive text-xs/relaxed">
            {error}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void loadRuns(routine.id)}
          >
            Try again
          </Button>
        </div>
      ) : !runs ? (
        <ListSkeleton label="Reading the runs" lines={2} rows={3} />
      ) : runs.length === 0 ? (
        <div className="text-muted-foreground rounded-xl border border-dashed px-4 py-6 text-center text-xs/relaxed">
          No runs yet. Test starts one.
          {first && ` The first scheduled run is ${first}.`}
        </div>
      ) : (
        <ul className="divide-border divide-y overflow-hidden rounded-xl border">
          {runs.map((run) => (
            <RunRow key={run.id} run={run} slug={slug} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DeleteDialog({
  routine,
  open,
  onOpenChange,
  onDeleted,
}: {
  routine: Routine;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const remove = useRoutines((state) => state.remove);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {routine.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {error ??
              "Its schedule and run history go. A run still going is stopped. Its conversations stay in Sessions."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="border-0"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void remove(routine.id)
                .then(onDeleted)
                .catch((failure: unknown) =>
                  setError(
                    failure instanceof Error
                      ? failure.message
                      : "Could not delete the routine.",
                  ),
                )
                .finally(() => setBusy(false));
            }}
          >
            {busy ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** One routine: what it does, when, Test, and its runs. */
export function RoutineDetail() {
  const { slug, id } = useParams({ from: "/_app/w/$slug/routines/$id" });
  const navigate = useNavigate();
  const routines = useRoutines((state) => state.routines);
  const routine = routines?.find((entry) => entry.id === id);
  const runs = useRoutines((state) => state.runs[id]);
  const loadRuns = useRoutines((state) => state.loadRuns);
  const runNow = useRoutines((state) => state.runNow);
  const openEditor = useRoutines((state) => state.openEditor);
  const leads = useRoutineLeads(slug);
  const running = useRoutines((state) =>
    (state.runs[id] ?? []).some(
      (run) => run.status === "running" || run.status === "queued",
    ),
  );
  // BE-68: the pause that holds this routine is its run's agent's.
  const projectKey = useProjectKey(slug);
  const sessions = useAgentSessions((state) =>
    projectKey ? state.byProject[projectKey] : undefined,
  );
  const paused = pauseReason(
    useRoutines((state) => state.pause),
    routine ? routineRunAgent(routine, sessions ?? []) : null,
  );
  const [starting, setStarting] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // One read for the notice and the summary's folder cell.
  const trust = useFolderTrust(slug, routine?.agent ?? "claude");
  // Each second while a run is going, so its duration counts.
  const now = useNow(running ? 1000 : 30_000);

  // A refusal that Pause all caused goes when the pause does.
  useEffect(() => {
    if (!paused) setAlert(null);
  }, [paused]);

  useEffect(() => {
    setAlert(null);
    void loadRuns(id);
  }, [id, loadRuns]);

  if (!routines)
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        <WindowTitlebar>
          <Skeleton className="h-4 w-40" />
        </WindowTitlebar>
        <DocumentSkeleton label="Reading the routine" />
      </div>
    );

  if (!routine)
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        <WindowTitlebar>
          <h1 className={WINDOW_TITLE}>Routines</h1>
        </WindowTitlebar>
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Empty className="py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={TimeScheduleIcon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>Routine not found</EmptyTitle>
              <EmptyDescription>It may have been deleted.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void navigate({ to: "/w/$slug/routines", params: { slug } })
                }
              >
                <HugeiconsIcon
                  icon={ArrowLeft01Icon}
                  strokeWidth={1.8}
                  data-icon="inline-start"
                  aria-hidden="true"
                />
                Back to routines
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      </div>
    );

  const state = routineState(routine, runs);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <WindowTitlebar className="justify-between">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h1 className={WINDOW_TITLE} title={routine.name}>
            {routine.name}
          </h1>
          <RoutineStateMark state={state} className="text-xs" />
        </div>
        <div className="window-no-drag flex shrink-0 items-center gap-1">
          <EnabledSwitch routine={routine} labelled onError={setAlert} />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Edit routine"
                  onClick={() => openEditor({ kind: "edit", id: routine.id })}
                />
              }
            >
              <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={1.8} />
            </TooltipTrigger>
            <TooltipContent>Edit</TooltipContent>
          </Tooltip>
          {/* The Assistant's brief and wrap (FE-206) are built in: turn them off, never delete them. */}
          {assistantRoutineKind(routine.id) === null && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="More actions"
                  />
                }
              >
                <HugeiconsIcon icon={MoreHorizontalIcon} strokeWidth={1.8} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setDeleting(true)}
                >
                  <HugeiconsIcon icon={Delete02Icon} strokeWidth={1.8} />
                  Delete routine…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="sm"
                  disabled={starting || running || Boolean(paused)}
                  onClick={() => {
                    setStarting(true);
                    void runNow(routine.id)
                      .then((result) =>
                        setAlert(result.error ? errorText(result.error) : null),
                      )
                      .finally(() => setStarting(false));
                  }}
                />
              }
            >
              <HugeiconsIcon
                icon={PlayIcon}
                strokeWidth={2}
                data-icon="inline-start"
              />
              {starting ? "Starting…" : running ? "Running" : "Test"}
            </TooltipTrigger>
            <TooltipContent>
              {running
                ? "A run is already going"
                : paused
                  ? "Routines are paused; resume them to test"
                  : "Run it once now, whatever the hour"}
            </TooltipContent>
          </Tooltip>
        </div>
      </WindowTitlebar>
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-8 pt-4 pb-10">
          {alert && (
            <p role="alert" className="text-destructive text-xs/relaxed">
              {alert}
            </p>
          )}
          {paused && (
            <p role="status" className="text-tone-amber text-xs/relaxed">
              {paused}. Scheduled runs wait, and Test is off.
            </p>
          )}
          {pausedForFailures(routine) && (
            <p role="status" className="text-tone-rose text-xs/relaxed">
              {ROUTINE_FAILURE_PAUSE_TEXT}. Turn it on to try again.
            </p>
          )}
          {/* First: it explains why runs may hang. */}
          <RoutineTrust slug={slug} agent={routine.agent} trust={trust} />
          <Summary
            routine={routine}
            now={now}
            trust={trust}
            owner={routineOwner(routine, leads)}
          />
          <PromptSection key={routine.id} prompt={routine.prompt} />
          <RunsSection routine={routine} slug={slug} now={now} />
        </div>
      </ScrollArea>
      <DeleteDialog
        routine={routine}
        open={deleting}
        onOpenChange={setDeleting}
        onDeleted={() => {
          setDeleting(false);
          void navigate({ to: "/w/$slug/routines", params: { slug } });
        }}
      />
    </div>
  );
}
