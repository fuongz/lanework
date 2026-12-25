import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Delete02Icon,
  Folder01Icon,
  GitCommitIcon,
  PlayIcon,
  RefreshIcon,
  Target02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { EFFORT_LABELS, modelName } from "#/../shared/conversation";
import type {
  BriefCheck,
  CheckRun,
  CheckRuns,
  FactCheck,
  NeedsInput,
  OrchestrationRun,
  OrchestrationTask,
  RunLeftovers,
  RunStatus,
  TaskStatus,
  WorkerChoice,
} from "#/../shared/orchestration";
import {
  checkRunsFailed,
  holdsSavedWork,
  RETURNS_MAX,
} from "#/../shared/orchestration";
import {
  committedTip,
  ParkedCommits,
} from "#/components/features/orchestration/parked-commits";
import { StepGlyph } from "#/components/features/orchestration/run-steps";
import { taskWaves } from "#/components/features/orchestration/run-steps.utils";
import { SavedWorkRow } from "#/components/features/orchestration/saved-work";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { durationText } from "#/components/shared/agents/facts.utils";
import { FileBadge } from "#/components/shared/common/markdown-body";
import { StopGlyph } from "#/components/shared/common/stop-glyph";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  ReadOnlyBadge,
  StatusPill,
  TaskBadge,
  TaskRow,
} from "#/components/shared/orchestration/task-row";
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
import { ButtonGroup, ButtonGroupText } from "#/components/ui/button-group";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Switch } from "#/components/ui/switch";
import { Textarea } from "#/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { ipcMessage } from "#/lib/ipc-error";
import {
  canAdopt,
  canRetryOn,
  checkBadge,
  commandsBadge,
  FACT_LABELS,
  factsBadge,
  type ResultBadge,
  resumeTimeText,
  retryChoices,
  runOverall,
  shownStatus,
  statedBadge,
  TONE_TEXT,
  taskHint,
  taskLabel,
  usageHint,
} from "#/lib/orchestration-status";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useSidePane } from "#/stores/side-pane";
import { useProposalEdits } from "./orchestration-panel.store";
import { RunReportSummary } from "./run-report-summary";

/**
 * A tooltip on `children` (FE-137): the app's own, never a bare `title`.
 * `children` becomes the trigger, so it keeps its own element and props.
 */
function Tip({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent className="max-w-sm">{label}</TooltipContent>
    </Tooltip>
  );
}

const RUN_LABELS: Record<RunStatus, string> = {
  active: "Running",
  paused: "Paused",
  stopped: "Stopped",
  finished: "Finished",
};

/** A task the user may still cancel from the panel. */
const CANCELLABLE: readonly TaskStatus[] = [
  "queued",
  "running",
  "blocked",
  "interrupted",
];

/** An error longer than this, or on several lines, folds behind "Show all". */
const ERROR_FOLD = 160;

/** Draw again every second while `on`, so the clocks move (FE-137). */
function useTicking(on: boolean): number {
  const [, redraw] = useReducer((tick: number) => tick + 1, 0);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(redraw, 1000);
    return () => clearInterval(timer);
  }, [on]);
  return Date.now();
}

/**
 * How long the run has gone (FE-137): to now while it runs, else to when it
 * last changed (a paused run holds its clock, a settled one keeps its total).
 */
function runTime(run: OrchestrationRun, now: number): string | null {
  const end =
    run.status === "active"
      ? now
      : (run.report?.finishedAt ?? 0) || run.updatedAt;
  return durationText(end - run.createdAt);
}

/** How long a worker ran (FE-137); null before it started. */
function taskTime(
  task: OrchestrationTask,
  run: OrchestrationRun,
  now: number,
): string | null {
  if (!task.startedAt) return null;
  const end = task.endedAt ?? (run.status === "active" ? now : run.updatedAt);
  return durationText(end - task.startedAt);
}

/** What a worker waits on, in one line: the lead answers it, not the user. */
function needsInputText(needs: NeedsInput): string {
  if (needs.kind === "permission")
    return `Waiting for the lead to allow ${needs.tool}${needs.summary ? `: ${needs.summary}` : ""}`;
  const first = needs.questions[0];
  return `Waiting for the lead to answer${first ? `: ${first.question}` : ""}`;
}

/** What about a worker is worth saying aloud when it changes. */
function signal(task: OrchestrationTask): string {
  return `${task.status}:${task.needsInput?.requestId ?? ""}:${task.returnAsk?.at ?? ""}`;
}

/**
 * What changed for the worse since the last read, as one sentence for the
 * live region (FE-91): a worker failed, was blocked, or waits on the lead.
 */
function changes(
  before: Map<string, string>,
  run: OrchestrationRun,
  status: RunStatus | null,
): string {
  const lines: string[] = [];
  for (const task of run.tasks) {
    const was = before.get(task.id);
    if (was === signal(task)) continue;
    const wasStatus = was?.split(":")[0];
    if (task.status === "failed" && wasStatus !== "failed")
      lines.push(`${task.title} failed.`);
    else if (task.status === "blocked" && wasStatus !== "blocked")
      lines.push(`${task.title} is blocked.`);
    else if (task.returnAsk) lines.push(`${task.title} is waiting for you.`);
    else if (task.needsInput && was !== signal(task))
      lines.push(`${task.title} is waiting for the lead.`);
  }
  if (status !== null && status !== run.status) {
    if (run.status === "stopped") lines.push("The run stopped.");
    else if (run.status === "finished") lines.push("The run finished.");
    else if (run.status === "paused") lines.push("The run paused.");
  }
  return lines.join(" ");
}

/** A fact about a worker's result beside its title (BE-64). */
function FactBadge({ badge }: { badge: ResultBadge }) {
  return (
    <Tip label={badge.tip}>
      <span className="inline-flex">
        <TaskBadge tone={TONE_TEXT[badge.tone]}>{badge.label}</TaskBadge>
      </span>
    </Tip>
  );
}

const FACT_STATES = {
  passed: { label: "Passed", tone: TONE_TEXT.emerald },
  failed: { label: "Failed", tone: TONE_TEXT.rose },
  unsure: { label: "Not certain", tone: TONE_TEXT.amber },
} as const;

/** What a finished worker's files show (FE-191): each fact, then why. */
function FileFacts({ check }: { check: FactCheck }) {
  return (
    <ul className="flex min-w-0 flex-col gap-1 text-[length:calc(11px*var(--lw-font-scale,1))] select-text">
      {check.facts.map((fact) => (
        <li key={fact.id} className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0">{FACT_LABELS[fact.id]}</span>
            <span className={cn("shrink-0", FACT_STATES[fact.state].tone)}>
              {FACT_STATES[fact.state].label}
            </span>
          </span>
          {fact.details.map((detail) => (
            <span
              key={detail}
              className="text-muted-foreground min-w-0 break-words"
            >
              {detail}
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** How a check command stands, in words, with its colour. */
function commandState(run: CheckRun): { label: string; tone: string } {
  switch (run.state) {
    case "waiting":
      return { label: "Waiting", tone: TONE_TEXT.neutral };
    case "running":
      return { label: "Running", tone: TONE_TEXT.sky };
    case "passed":
      return { label: "Passed", tone: TONE_TEXT.emerald };
    case "timeout":
      return { label: "Timed out", tone: TONE_TEXT.rose };
    case "stopped":
      return { label: "Stopped", tone: TONE_TEXT.neutral };
    default:
      return {
        label: run.exit === null ? "Failed" : `Failed, exit ${run.exit}`,
        tone: TONE_TEXT.rose,
      };
  }
}

/** Each check command the user approved, and what it came to (FE-191). */
function CommandResults({ checks }: { checks: CheckRuns }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[length:calc(11px*var(--lw-font-scale,1))] select-text">
      <ul className="flex min-w-0 flex-col gap-1">
        {checks.runs.map((run, at) => {
          const { label, tone } = commandState(run);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, and a command may be in it twice.
            <li key={at} className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 items-baseline gap-2">
                <code className="min-w-0 font-mono break-all">
                  {run.command}
                </code>
                <span className={cn("shrink-0", tone)}>{label}</span>
              </span>
              {run.output &&
                (run.state === "failed" || run.state === "timeout") && (
                  <pre className="text-muted-foreground max-h-40 overflow-y-auto font-mono break-words whitespace-pre-wrap">
                    {run.output}
                  </pre>
                )}
            </li>
          );
        })}
      </ul>
      {checks.changed.length > 0 && (
        <p className="text-tone-amber break-words">
          The checks changed files in its checkout: {checks.changed.join(", ")}
        </p>
      )}
    </div>
  );
}

/** What the brief check found (BE-64), one short list per kind. */
function BriefFindings({ check }: { check: BriefCheck }) {
  const groups = [
    { label: "Missing", items: check.missing },
    { label: "Not asked for", items: check.extra },
    {
      label: "A diff cannot show",
      items: check.unclear.map((what) => ({ what, where: "" })),
    },
  ].filter((group) => group.items.length > 0);
  if (!groups.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] select-text">
      {groups.map((group) => (
        <section key={group.label} className="flex min-w-0 flex-col gap-0.5">
          <h4 className="font-medium">{group.label}</h4>
          <ul className="flex min-w-0 flex-col gap-0.5">
            {group.items.map((item) => (
              <li
                key={`${item.what}\n${item.where}`}
                className="text-muted-foreground min-w-0 break-words"
              >
                {item.what}
                {item.where && (
                  <span className="text-muted-foreground/70 block">
                    {item.where}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {check.partial && (
        <p className="text-muted-foreground">
          Only part of the diff could be read.
        </p>
      )}
    </div>
  );
}

/** A worker's error: three lines, and the rest behind a toggle (FE-91). */
function WorkerError({ id, error }: { id: string; error: string }) {
  const [open, setOpen] = useState(false);
  const long = error.length > ERROR_FOLD || error.includes("\n");
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <p
        id={id}
        className={cn(
          "text-destructive min-w-0 text-[length:calc(11px*var(--lw-font-scale,1))] break-words whitespace-pre-wrap select-text",
          !open && "line-clamp-3",
        )}
      >
        {error}
      </p>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-[length:calc(11px*var(--lw-font-scale,1))]"
        >
          <HugeiconsIcon
            icon={open ? ArrowDown01Icon : ArrowRight01Icon}
            className="size-3"
            strokeWidth={2}
            aria-hidden="true"
          />
          {open ? "Show less" : "Show the whole error"}
        </button>
      )}
    </div>
  );
}

/** What a run left behind, as the cleanup dialog lists it. */
function LeftoverList({ left }: { left: RunLeftovers }) {
  const empty =
    !left.worktrees.length && !left.branches.length && !left.refs.length;
  if (empty)
    return (
      <p className="text-muted-foreground text-[length:calc(12px*var(--lw-font-scale,1))]">
        Nothing is left in git: no checkout, branch or ref.
      </p>
    );
  const groups: {
    label: string;
    items: { key: string; text: string; note?: string }[];
  }[] = [
    {
      label: "Checkouts",
      items: left.worktrees.map((tree) => ({
        key: tree.path,
        text: tree.title ? `${tree.title}: ${tree.path}` : tree.path,
      })),
    },
    {
      label: "Branches",
      items: left.branches.map((branch) => ({ key: branch, text: branch })),
    },
    {
      label: "Lanework refs",
      items: left.refs.map((ref) => {
        const at = left.savedAt?.[ref];
        return {
          key: ref,
          text: ref,
          note: at
            ? `Unmerged work, saved ${relativeTime(new Date(at).toISOString(), Date.now())}`
            : undefined,
        };
      }),
    },
  ];
  return (
    <div className="flex max-h-64 min-w-0 flex-col gap-2.5 overflow-y-auto">
      {groups.map((group) =>
        group.items.length ? (
          <section key={group.label} className="flex min-w-0 flex-col gap-1">
            <h3 className="text-[length:calc(12px*var(--lw-font-scale,1))] font-medium">
              {group.label}{" "}
              <span className="text-muted-foreground tabular-nums">
                {group.items.length}
              </span>
            </h3>
            <ul className="flex min-w-0 flex-col gap-0.5">
              {group.items.map((item) => (
                <li
                  key={item.key}
                  className="text-muted-foreground font-mono text-[length:calc(11px*var(--lw-font-scale,1))] break-all select-text"
                >
                  {item.text}
                  {item.note && (
                    <span className="block font-sans break-normal">
                      {item.note}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : null,
      )}
    </div>
  );
}

/**
 * A worker's status as one square glyph the height of its title (see
 * `StepGlyph`), with what it means as its tooltip.
 */
function StepMark({
  task,
  number,
}: {
  task: OrchestrationTask;
  number: number;
}) {
  return (
    <Tip label={taskHint(task)}>
      <span className="flex shrink-0">
        <StepGlyph task={task} size="size-4" number={number} />
      </span>
    </Tip>
  );
}

/** Whether a write scope names a folder: the checkout, or no extension. */
function isFolderScope(scope: string): boolean {
  if (scope === "." || scope.endsWith("/")) return true;
  const name = scope.split("/").pop() ?? scope;
  return !/\.[A-Za-z0-9]+$/.test(name);
}

/**
 * One write scope as the chat's badge (FE-137). A file is the chat's own
 * file badge: click opens it in Files, right-click offers Finder and its
 * paths. A folder gets a folder icon; click reveals it in Finder, and
 * right-click offers its paths.
 */
function ScopeBadge({ slug, scope }: { slug: string; scope: string }) {
  if (!isFolderScope(scope))
    return <FileBadge value={scope} path={scope} chat />;
  const shown =
    scope === "." ? "Whole checkout" : `${scope.replace(/\/+$/, "")}/`;
  const badge =
    "bg-foreground/[0.07] inline-flex max-w-full items-start gap-[0.3em] rounded-[0.85em] py-0.5 pr-1.5 pl-1 text-left align-middle font-mono text-[0.82em] leading-[1.25]";
  const body = (
    <>
      <HugeiconsIcon
        icon={Folder01Icon}
        strokeWidth={1.8}
        aria-hidden="true"
        className="text-muted-foreground mt-[0.125em] size-[1em] shrink-0"
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">{shown}</span>
    </>
  );
  const surface = window.desktop?.worktree;
  if (!surface || scope === ".") return <code className={badge}>{body}</code>;
  const path = scope.replace(/\/+$/, "");
  // NOTE: Straight to the worktree surface: the chat's file actions look a
  // path up as a file, and a folder is not one.
  const reveal = () =>
    void surface
      .reveal(slug, path)
      .catch((error: unknown) => console.warn(error));
  const copy = (text: Promise<string>) =>
    void text
      .then((value) => navigator.clipboard.writeText(value))
      .catch((error: unknown) => console.warn(error));
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <button
            type="button"
            onClick={reveal}
            className={cn(
              badge,
              "hover:bg-foreground/[0.12] focus-visible:ring-ring/40 cursor-pointer transition-colors outline-none focus-visible:ring-2",
            )}
          >
            {body}
          </button>
        }
      />
      <ContextMenuContent>
        <ContextMenuItem onClick={reveal}>Reveal in Finder</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onClick={() =>
            copy(
              surface
                .dir(slug, path)
                .then(({ root }) => `${root.replace(/\/+$/, "")}/${path}`),
            )
          }
        >
          Copy Path
        </ContextMenuItem>
        <ContextMenuItem onClick={() => copy(Promise.resolve(path))}>
          Copy Relative Path
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * "Retry on…" (BE-02/D2): the run's choices, the task's own agent's other
 * models first, then the other agents'. Each row says how much of its
 * account's quota is used, and tags one close to its cap.
 */
function RetryMenu({
  task,
  choices,
  busy,
  working,
  onPick,
}: {
  task: OrchestrationTask;
  choices: WorkerChoice[];
  busy: boolean;
  working: boolean;
  onPick: (choice: WorkerChoice) => void;
}) {
  const { same, other } = retryChoices(choices, task);
  if (same.length + other.length === 0) return null;
  const rows = (list: WorkerChoice[]) =>
    list.map((choice) => {
      const hint = usageHint(choice);
      return (
        <DropdownMenuItem
          key={`${choice.agent}/${choice.model}`}
          onClick={() => onPick(choice)}
          className="flex-col items-start gap-0.5"
        >
          <span className="flex items-center gap-1.5">
            <AgentMark kind={choice.agent} className="size-3.5" />
            {choice.label}
            {choice.nearLimit && (
              <span className="bg-muted text-muted-foreground rounded-md px-1.5 py-px text-[length:calc(11px*var(--lw-font-scale,1))] font-normal">
                near limit
              </span>
            )}
          </span>
          {hint && (
            <span className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
              {hint}
            </span>
          )}
        </DropdownMenuItem>
      );
    });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            aria-label={`Retry ${task.title} on another model`}
            disabled={busy}
          >
            <HugeiconsIcon
              icon={RefreshIcon}
              strokeWidth={2}
              data-icon="inline-start"
              aria-hidden="true"
            />
            {working ? "Retrying…" : "Retry on…"}
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="w-max min-w-44 max-w-72">
        {same.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Same agent</DropdownMenuLabel>
            {rows(same)}
          </DropdownMenuGroup>
        )}
        {other.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Other agents</DropdownMenuLabel>
            {rows(other)}
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One worker of the run (FE-137): a checklist row that opens and folds, its
 * status as a square, its id in a column of its own so every title starts at
 * the same x, and its facts and actions hooked under the square. A worker
 * that waits on the lead or went wrong starts open; one that only runs
 * starts folded.
 */
function WorkerRow({
  slug,
  id,
  task,
  number,
  last,
  time,
  wider,
  waitingFor,
  busy,
  onOpen,
  onCancel,
  onAllow,
  onSendBack,
  retry,
  onAdopt,
  parked,
  autoResume,
}: {
  slug: string;
  id: string;
  task: OrchestrationTask;
  /** Its place in the run, 1-based. */
  number: number;
  /** The last row of its step: no line runs down from its mark. */
  last: boolean;
  time: string | null;
  wider: string[] | null;
  waitingFor: string | null;
  busy: string | null;
  onOpen: (() => void) | null;
  onCancel: (() => void) | null;
  onAllow: (() => void) | null;
  /** Let the lead send it back once more (BE-64); null when it may not. */
  onSendBack: (() => void) | null;
  /** Continue on another model (BE-02/D2); null when it may not. */
  retry: {
    choices: WorkerChoice[];
    onPick: (choice: WorkerChoice) => void;
  } | null;
  /** Ask to mark it done by hand (BE-02/D4); null when it may not. */
  onAdopt: (() => void) | null;
  /** What the parked-commits row needs (FE-233); null when this window is not driving the run. */
  parked: { project: string; runId: string; onDiscard: () => void } | null;
  /** The run's automatic resume at a limit's reset (BE-02/D3a). */
  autoResume: { on: boolean; onChange: (on: boolean) => void } | null;
}) {
  // Its lead sent it back too often: the next round is the user's to allow.
  const ask = task.returnAsk && !task.accepted ? task.returnAsk : null;
  const check = task.briefCheck ?? null;
  const facts = task.accepted
    ? []
    : [
        statedBadge(task),
        factsBadge(task),
        commandsBadge(task),
        checkBadge(task),
      ].filter((badge): badge is ResultBadge => badge !== null);
  const jobs = task.backgroundJobs ?? 0;
  const fileFacts = task.accepted ? null : (task.facts ?? null);
  const commands = task.accepted ? null : (task.checkRuns ?? null);
  const found = fileFacts?.facts.find((fact) => fact.state === "failed");
  const attention = Boolean(
    task.needsInput ||
      task.error ||
      wider ||
      ask ||
      found?.state === "failed" ||
      checkRunsFailed(commands) ||
      check?.state === "gaps",
  );
  const [chosen, setChosen] = useState<boolean | null>(null);
  // Anything to show under the row? A finished read-only worker has
  // nothing, so it gets no chevron and never opens on an empty body.
  const hasBody = Boolean(
    task.files.length ||
      waitingFor ||
      task.needsInput ||
      wider ||
      task.error ||
      task.limited ||
      task.adoptedNote ||
      retry ||
      onAdopt ||
      onCancel ||
      ask ||
      jobs ||
      task.returns ||
      fileFacts ||
      commands ||
      task.factReturn ||
      check?.unclear.length ||
      check?.state === "gaps" ||
      task.savedWork ||
      task.committedAgainstRules,
  );
  const open = hasBody && (chosen ?? attention);
  const bodyId = `${id}-body`;
  return (
    <TaskRow
      expandable={hasBody}
      id={`${id}-row`}
      mark={<StepMark task={task} number={number} />}
      title={task.title}
      tip={`${task.title} (${task.id})`}
      badge={
        (task.files.length === 0 ||
          facts.length > 0 ||
          task.adoptedNote ||
          task.committedAgainstRules) && (
          <>
            {task.files.length === 0 && <ReadOnlyBadge />}
            {facts.map((badge) => (
              <FactBadge key={badge.label} badge={badge} />
            ))}
            {/* FE-233: it stays, even once its parked commits are discarded. */}
            {task.committedAgainstRules && (
              <Tip label={committedTip(task.committedAgainstRules)}>
                <span className="inline-flex">
                  <TaskBadge
                    tone="text-tone-amber"
                    icon={
                      <HugeiconsIcon
                        icon={GitCommitIcon}
                        className="size-3"
                        strokeWidth={2.2}
                        aria-hidden="true"
                      />
                    }
                  >
                    Committed
                  </TaskBadge>
                </span>
              </Tip>
            )}
            {/* Seen on the folded row too: why it is done without a merge. */}
            {task.adoptedNote && (
              <Tip label={`Marked done by hand: ${task.adoptedNote}`}>
                <span className="inline-flex">
                  <TaskBadge
                    tone="text-muted-foreground"
                    icon={
                      <HugeiconsIcon
                        icon={CheckmarkCircle02Icon}
                        className="size-3"
                        strokeWidth={2.2}
                        aria-hidden="true"
                      />
                    }
                  >
                    By hand
                  </TaskBadge>
                </span>
              </Tip>
            )}
          </>
        )
      }
      trailing={
        <>
          {/* Model and effort as one outlined pill, as the proposal card's.
              When the card is narrow, shrink to the agent mark only so the
              title keeps room. */}
          <Tip
            label={`${modelName(task.model) ?? task.model}${task.effort ? `, ${EFFORT_LABELS[task.effort]} effort` : ""}${task.tier ? `, ${task.tier} tier` : ""}`}
          >
            <span className="border-border bg-background text-muted-foreground flex size-7 shrink-0 items-center justify-center gap-1.5 rounded-full border text-[length:calc(11.5px*var(--lw-font-scale,1))] @[440px]:w-auto @[440px]:px-2.5">
              <AgentMark kind={task.agent} className="size-3.5 shrink-0" />
              <span className="hidden @[440px]:inline">
                {modelName(task.model) ?? task.model}
              </span>
              {(task.effort || task.tier) && (
                <span className="text-muted-foreground/70 hidden @[440px]:inline">
                  {task.effort ? EFFORT_LABELS[task.effort] : task.tier}
                </span>
              )}
            </span>
          </Tip>
          {time && (
            <span className="text-muted-foreground min-w-10 shrink-0 text-right text-[length:calc(11.5px*var(--lw-font-scale,1))] whitespace-nowrap tabular-nums">
              {time}
            </span>
          )}
        </>
      }
      onOpen={onOpen ?? undefined}
      open={open}
      onToggle={() => setChosen(!open)}
      label={`${taskLabel(task)}: ${task.title}`}
      last={last}
      done={task.status === "completed"}
    >
      <div id={bodyId} className="contents">
        {/* The files and folders it may change, with no label (FE-137):
              the chat's own badges, click to open, right-click for more.
              Read only says so beside the title instead. */}
        {task.files.length > 0 && (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[length:calc(11px*var(--lw-font-scale,1))]">
            {task.files.map((file) => (
              <ScopeBadge key={file} slug={slug} scope={file} />
            ))}
          </div>
        )}
        {waitingFor && (
          <Tip label={waitingFor}>
            <p
              className={cn(
                "line-clamp-2 text-[length:calc(11px*var(--lw-font-scale,1))] break-words",
                task.cancelledDependency
                  ? "text-tone-amber"
                  : "text-muted-foreground",
              )}
            >
              {waitingFor}
            </p>
          </Tip>
        )}
        {task.needsInput && (
          <p className="text-tone-amber line-clamp-2 text-[length:calc(11px*var(--lw-font-scale,1))]">
            {needsInputText(task.needsInput)}
          </p>
        )}
        {task.needsInput?.kind === "permission" && task.needsInput.input && (
          <Tip label={task.needsInput.input}>
            <span className="text-muted-foreground line-clamp-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] break-all whitespace-pre-wrap">
              {task.needsInput.input}
            </span>
          </Tip>
        )}
        {wider && (
          <span className="text-tone-amber text-[length:calc(11px*var(--lw-font-scale,1))] break-words">
            The lead wants it to write beyond what you approved:{" "}
            <span className="font-mono">{wider.join(", ")}</span>
          </span>
        )}
        {task.error && <WorkerError id={`${id}-error`} error={task.error} />}
        {jobs > 0 && (
          <p className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))]">
            {jobs === 1
              ? "1 background job it started is still running"
              : `${jobs} background jobs it started are still running`}
          </p>
        )}
        {fileFacts && <FileFacts check={fileFacts} />}
        {commands && <CommandResults checks={commands} />}
        {task.factReturn && !task.accepted && (
          <p className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] break-words">
            Lanework sent this back once: {task.factReturn.reasons.join("; ")}
          </p>
        )}
        {check && <BriefFindings check={check} />}
        {ask ? (
          <div className="flex min-w-0 flex-col gap-0.5 text-[length:calc(11px*var(--lw-font-scale,1))]">
            <p className="text-tone-amber">
              The lead sent this back {task.returns} times and wants to send it
              back once more:
            </p>
            <p className="text-muted-foreground max-h-40 overflow-y-auto break-words whitespace-pre-wrap select-text">
              {ask.text}
            </p>
          </div>
        ) : (
          Boolean(task.returns) && (
            <p className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
              {(task.returns ?? 0) <= RETURNS_MAX
                ? `Sent back ${task.returns} of ${RETURNS_MAX}`
                : `Sent back ${task.returns} times`}
            </p>
          )
        )}
        {parked && (
          <ParkedCommits
            task={task}
            project={parked.project}
            runId={parked.runId}
            busy={busy !== null}
            onDiscard={parked.onDiscard}
          />
        )}
        {task.savedWork && <SavedWorkRow saved={task.savedWork} />}
        {task.limited && (
          <p className="text-tone-amber text-[length:calc(11px*var(--lw-font-scale,1))]">
            {task.resumeAt
              ? `Resume at ${resumeTimeText(task.resumeAt)}`
              : "Limit reached"}
          </p>
        )}
        {task.limited && task.resumeAt && autoResume && (
          <div className="flex w-fit items-center gap-2 text-[length:calc(12px*var(--lw-font-scale,1))]">
            <Switch
              id={`${id}-auto`}
              size="sm"
              checked={autoResume.on}
              disabled={busy !== null}
              onCheckedChange={autoResume.onChange}
            />
            <label htmlFor={`${id}-auto`}>Resume automatically at reset</label>
          </div>
        )}
        {task.adoptedNote && (
          <p className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] break-words whitespace-pre-wrap select-text">
            Marked done by hand: {task.adoptedNote}
          </p>
        )}
        {/* Open chat is the row's hover action now. */}
        {(onAllow || onSendBack || onCancel || retry || onAdopt) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {onSendBack && (
              <Tip label="Allow one more round: the worker starts on the lead's message">
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Send ${task.title} back again`}
                  disabled={busy !== null}
                  onClick={onSendBack}
                >
                  {busy === `return:${task.id}`
                    ? "Sending back…"
                    : "Send back again"}
                </Button>
              </Tip>
            )}
            {retry && (
              <RetryMenu
                task={task}
                choices={retry.choices}
                busy={busy !== null}
                working={busy === `retry:${task.id}`}
                onPick={retry.onPick}
              />
            )}
            {onAdopt && (
              <Tip label="Use this when you merged its work by hand">
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Mark ${task.title} done`}
                  disabled={busy !== null}
                  onClick={onAdopt}
                >
                  <HugeiconsIcon
                    icon={CheckmarkCircle02Icon}
                    strokeWidth={2}
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                  {busy === `adopt:${task.id}` ? "Marking done…" : "Mark done"}
                </Button>
              </Tip>
            )}
            {onAllow && wider && (
              <Tip label="Allow these write scopes, then the worker starts">
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Allow ${task.title} to write ${wider.join(", ")}`}
                  disabled={busy !== null}
                  onClick={onAllow}
                >
                  {busy === `scope:${task.id}` ? "Allowing…" : "Allow"}
                </Button>
              </Tip>
            )}
            {onCancel && (
              <Button
                size="sm"
                variant="outline"
                aria-label={`Cancel ${task.title}`}
                disabled={busy !== null}
                onClick={onCancel}
                className="text-destructive hover:text-destructive"
              >
                <HugeiconsIcon
                  icon={Cancel01Icon}
                  strokeWidth={2}
                  data-icon="inline-start"
                  aria-hidden="true"
                />
                {busy === `cancel:${task.id}` ? "Cancelling…" : "Cancel"}
              </Button>
            )}
          </div>
        )}
      </div>
    </TaskRow>
  );
}

/**
 * A run's workers (FE-87): each one's status, what it waits on, and the
 * controls the user has over the run. A worker opens its transcript,
 * read-only. A task the lead gave wider write scopes than the user approved
 * waits here for Allow, or the cancel button (FE-89/D11).
 *
 * Pause sits in the header; Stop, which cannot be undone, sits apart at the
 * foot and asks first (FE-91). A stopped run offers to remove the checkouts,
 * branches and refs it left, after listing them (FE-100/O2). A queued task
 * says what it waits on (FE-100/O5). A polite live region says when a worker
 * fails, is blocked, or waits on the lead.
 *
 * The workers read as a checklist in dependency waves: "Step 1" holds those
 * that wait on nothing, each later step those whose dependencies all sit in
 * the steps above. A run of one wave draws no step heading.
 */
export function RunPanel({
  slug,
  project,
  run,
  title,
  focusKey = null,
  onRun,
}: {
  slug: string;
  project: string;
  run: OrchestrationRun;
  /** The approved proposal's title; null for a run no card points to. */
  title: string | null;
  /** The proposal it came from: just approved, the panel takes the focus. */
  focusKey?: string | null;
  onRun: (run: OrchestrationRun) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [confirmClean, setConfirmClean] = useState(false);
  /** The task the Mark done dialog asks about, and the note typed for it. */
  const [adopting, setAdopting] = useState<OrchestrationTask | null>(null);
  const [adoptNote, setAdoptNote] = useState("");
  /** The task whose parked commits the Discard dialog asks about (FE-233). */
  const [discarding, setDiscarding] = useState<OrchestrationTask | null>(null);
  /** What the stopped run left, read when the cleanup dialog opens. */
  const [left, setLeft] = useState<RunLeftovers | null>(null);
  const [leftError, setLeftError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const base = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusRequested = useProposalEdits(
    (state) => focusKey !== null && state.focus === focusKey,
  );
  const setFocus = useProposalEdits((state) => state.setFocus);

  // The card it replaces had the focus (its Approve button): it lands here,
  // not on the page.
  useEffect(() => {
    if (!focusRequested) return;
    setFocus(null);
    headingRef.current?.focus();
  }, [focusRequested, setFocus]);

  // Each read compared with the last; the first one only sets the baseline,
  // so opening a run does not read out what was already so.
  const seen = useRef<{ tasks: Map<string, string>; status: RunStatus } | null>(
    null,
  );
  useEffect(() => {
    const before = seen.current;
    seen.current = {
      tasks: new Map(run.tasks.map((task) => [task.id, signal(task)])),
      status: run.status,
    };
    if (!before) return;
    const said = changes(before.tasks, run, before.status);
    if (said) setAnnouncement(said);
  }, [run]);

  const act = async (
    key: string,
    action: () => Promise<OrchestrationRun> | undefined,
    fallback: string,
  ) => {
    setBusy(key);
    setError(null);
    try {
      const next = await action();
      if (next) onRun(next);
    } catch (caught) {
      setError(ipcMessage(caught, fallback));
    } finally {
      setBusy(null);
    }
  };
  // Driven by another Lanework (FE-138): shown, never acted on from here.
  const surface = run.drivenBy ? undefined : window.desktop?.orchestration;

  // Read again each time the cleanup dialog opens: the list it confirms is
  // what is there now (FE-100/O2).
  useEffect(() => {
    if (!confirmClean || !surface) return;
    let gone = false;
    setLeft(null);
    setLeftError(null);
    surface
      .leftovers(project, run.id)
      .then((found) => {
        if (!gone) setLeft(found);
      })
      .catch((caught: unknown) => {
        if (!gone)
          setLeftError(ipcMessage(caught, "Could not read what is left."));
      });
    return () => {
      gone = true;
    };
  }, [confirmClean, surface, project, run.id]);

  const accepted = run.tasks.filter((task) => task.accepted).length;
  const running = run.tasks.filter((task) => task.status === "running").length;
  const waiting = run.tasks.filter((task) => task.needsInput).length;
  const yours = run.tasks.filter(
    (task) =>
      (task.status === "queued" && task.scopeApproval?.length) ||
      (task.returnAsk && !task.accepted),
  ).length;
  const queued = run.tasks.filter((task) => task.status === "queued").length;
  const live = run.status === "active" || run.status === "paused";
  // A stopped run keeps unreviewed checkouts, a finished one only what could
  // not be merged (BE-60); the user removes them here.
  const cleanable =
    !run.cleanedAt &&
    (run.status === "stopped" ||
      (run.status === "finished" && holdsSavedWork(run)));
  // Read when the Stop dialog closes, after the stop's answer has landed;
  // written once the render commits.
  const liveRef = useRef(live);
  useLayoutEffect(() => {
    liveRef.current = live;
  });
  const heading = title ?? "Orchestration run";
  const done = run.tasks.filter((task) => task.status === "completed").length;
  // Only a running run's clocks move; a paused or settled one holds still.
  const now = useTicking(run.status === "active");
  const total = runTime(run, now);
  const overall = runOverall(run);

  // The run's dependency waves.
  const waves = taskWaves(run.tasks);

  // One worker's row, wherever its wave puts it.
  const workerRow = (task: OrchestrationTask, last: boolean) => {
    // The lead asked for more than the user approved (FE-89/D11).
    const wider =
      live && task.status === "queued" && task.scopeApproval?.length
        ? task.scopeApproval
        : null;
    // Why it has not started (FE-100/O5); a wider scope says so
    // itself, below.
    // A paused or stopped run says so in its header; the line would
    // only repeat it (FE-137).
    const waitingFor =
      run.status === "active" &&
      task.status === "queued" &&
      !wider &&
      task.waitingFor
        ? task.waitingFor
        : null;
    return (
      <WorkerRow
        key={task.id}
        slug={slug}
        id={`${base}-${task.id}`}
        task={task}
        number={run.tasks.indexOf(task) + 1}
        last={last}
        time={taskTime(task, run, now)}
        wider={wider}
        waitingFor={waitingFor}
        busy={busy}
        onOpen={
          task.conversation
            ? () =>
                useSidePane.getState().openConversation({
                  slug,
                  id: task.conversation ?? "",
                  title: task.title,
                })
            : null
        }
        onCancel={
          live &&
          surface &&
          (CANCELLABLE.includes(task.status) || task.returnAsk) &&
          !task.accepted
            ? () =>
                void act(
                  `cancel:${task.id}`,
                  () => surface.cancelTask(project, run.id, task.id),
                  "Could not cancel the worker.",
                )
            : null
        }
        retry={
          live && surface && canRetryOn(task) && run.choices.length > 0
            ? {
                choices: run.choices,
                onPick: (choice) =>
                  void act(
                    `retry:${task.id}`,
                    () =>
                      surface.retryTaskOn(
                        project,
                        run.id,
                        task.id,
                        choice.agent,
                        choice.model,
                      ),
                    "Could not retry the worker.",
                  ),
              }
            : null
        }
        onAdopt={
          live && surface && canAdopt(task)
            ? () => {
                setAdoptNote("");
                setAdopting(task);
              }
            : null
        }
        parked={
          surface && task.committedAgainstRules
            ? {
                project,
                runId: run.id,
                onDiscard: () => setDiscarding(task),
              }
            : null
        }
        autoResume={
          live && surface
            ? {
                on: run.autoResume,
                onChange: (on) =>
                  void act(
                    "autoresume",
                    () => surface.setAutoResume(project, run.id, on),
                    "Could not change automatic resume.",
                  ),
              }
            : null
        }
        onSendBack={
          live && surface && task.returnAsk && !task.accepted
            ? () =>
                void act(
                  `return:${task.id}`,
                  () => surface.approveReturn(project, run.id, task.id),
                  "Could not send the task back.",
                )
            : null
        }
        onAllow={
          wider && surface
            ? () =>
                void act(
                  `scope:${task.id}`,
                  () => surface.approveScope(project, run.id, task.id),
                  "Could not approve the write scope.",
                )
            : null
        }
      />
    );
  };

  return (
    <article
      aria-label={`Orchestration run: ${heading}`}
      // A soft lift off the chat, as the reference card has (FE-137).
      // The proposal card's shape: a white card on a muted shell that shows
      // only below it, as an ear for the footer.
      className="@container bg-muted/60 border-border overflow-hidden rounded-2xl border shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-8px_rgb(0_0_0/0.12)]"
    >
      <div className="bg-card border-border -m-px overflow-hidden rounded-2xl border">
        {/* Said aloud, never drawn: what went wrong since the last read. */}
        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>
        <header className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2 px-4 pt-3 pb-2 @[560px]:flex-nowrap">
          {/* Narrow: line 1 = icon, title, status pill; line 2 = counts left,
              clock + action right. Wide: one row. */}
          <div className="order-1 flex min-w-0 flex-1 items-center gap-2 @[560px]:flex-initial">
            <HugeiconsIcon
              icon={Target02Icon}
              strokeWidth={2}
              aria-hidden="true"
              className="text-muted-foreground size-3.5 shrink-0"
            />
            <Tip label={heading}>
              <h2
                ref={headingRef}
                // Not in the tab order: the focus is only moved here, from the
                // card an approval replaced.
                tabIndex={-1}
                className="focus-visible:ring-ring/30 min-w-0 truncate rounded-sm text-[length:calc(14px*var(--lw-font-scale,1))] leading-5 font-medium outline-none focus-visible:ring-2"
              >
                {heading}
                <span className="sr-only">, {RUN_LABELS[run.status]}</span>
              </h2>
            </Tip>
          </div>
          {(done > accepted || running > 0 || waiting > 0 || yours > 0) && (
            <span className="text-muted-foreground order-3 flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[length:calc(12px*var(--lw-font-scale,1))] tabular-nums @[560px]:order-2 @[560px]:flex-initial @[560px]:shrink-0">
              {done > accepted && <span>{done - accepted} in review</span>}
              {running > 0 && <span>{running} working</span>}
              {waiting > 0 && (
                <span className="text-tone-amber">
                  {waiting} waiting for the lead
                </span>
              )}
              {yours > 0 && (
                <span className="text-tone-amber">{yours} waiting for you</span>
              )}
            </span>
          )}
          {/* Status and clock, then the one action the run allows now:
            Run while it is paused, Stop while it runs (FE-137). */}
          {/* The run's one status, from its tasks; why it paused or
              stopped on hover (FE-137). */}
          <span className="order-2 shrink-0 @[560px]:order-3 @[560px]:ml-auto">
            {run.reason ? (
              <Tip label={run.reason}>
                <span className="flex">
                  <StatusPill
                    tone={TONE_TEXT[overall.tone]}
                    live={overall.live}
                  >
                    {overall.label}
                  </StatusPill>
                </span>
              </Tip>
            ) : (
              <StatusPill tone={TONE_TEXT[overall.tone]} live={overall.live}>
                {overall.label}
              </StatusPill>
            )}
          </span>
          <span
            aria-hidden="true"
            className="order-2 h-0 basis-full @[560px]:hidden"
          />
          <ButtonGroup className="order-4 ml-auto shrink-0 @[560px]:ml-0">
            {total && (
              <ButtonGroupText
                aria-hidden="true"
                className="bg-muted text-muted-foreground h-6 px-2 font-normal tabular-nums"
              >
                {total}
              </ButtonGroupText>
            )}
            {total && <span className="sr-only">Running time {total}</span>}
            {run.drivenBy && (
              <Tip
                label={`${run.drivenBy} drives this run. This window follows it live; pause, stop or review it there.`}
              >
                <ButtonGroupText className="text-muted-foreground h-6 px-2 font-normal">
                  Running in {run.drivenBy}
                </ButtonGroupText>
              </Tip>
            )}
            {live && surface && run.status === "paused" && (
              <Tip label="Resume the run: interrupted workers continue">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() =>
                    void act(
                      "resume",
                      () => surface.resume(project, run.id),
                      "Could not resume the run.",
                    )
                  }
                >
                  <HugeiconsIcon
                    icon={PlayIcon}
                    strokeWidth={2}
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                  {busy === "resume" ? "Running…" : "Run"}
                </Button>
              </Tip>
            )}
            {live && surface && (
              <Tip label="Stop the run for good">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => setConfirmStop(true)}
                  aria-label="Stop run"
                  className="text-destructive hover:text-destructive"
                >
                  <StopGlyph data-icon="inline-start" />
                  {busy === "stop" ? "Stopping…" : "Stop run"}
                </Button>
              </Tip>
            )}
          </ButtonGroup>
        </header>

        {run.report && (
          <RunReportSummary
            project={project}
            runId={run.id}
            report={run.report}
            leadGuard={run.leadGuard}
            tasks={run.tasks}
            onJump={(task) => {
              const row = document.getElementById(`${base}-${task.id}-row`);
              row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
              row?.querySelector("button")?.focus({ preventScroll: true });
            }}
          />
        )}

        {run.tasks.length > 0 && (
          <div className="px-2 pb-2">
            {waves.map((wave, index) => {
              const stepId = `${base}-step-${index + 1}`;
              const stepped = waves.length > 1;
              return (
                // Each step set off from the one above by a hairline the
                // panel's width.
                <section
                  key={stepId}
                  aria-labelledby={stepped ? stepId : undefined}
                  className={cn(
                    index > 0 && "border-border mt-1 border-t pt-1",
                  )}
                >
                  {stepped && (
                    // As the proposal card heads a step: its name, then a
                    // soft badge with how many of it are done.
                    <h3
                      id={stepId}
                      className="flex items-center gap-2 px-2 pt-2 pb-1 text-[length:calc(13px*var(--lw-font-scale,1))] font-medium"
                    >
                      Step {index + 1}
                      <span className="bg-muted text-muted-foreground rounded-md px-1.5 py-px text-[length:calc(11px*var(--lw-font-scale,1))] font-normal tabular-nums">
                        {
                          wave.filter(
                            (task) => shownStatus(task) === "completed",
                          ).length
                        }
                        /{wave.length}
                      </span>
                    </h3>
                  )}
                  <ul
                    aria-label={
                      stepped ? `Workers, step ${index + 1}` : "Workers"
                    }
                  >
                    {wave.map((task, at) =>
                      workerRow(task, at === wave.length - 1),
                    )}
                  </ul>
                </section>
              );
            })}
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="text-destructive border-border border-t px-3 py-2 text-[length:calc(12px*var(--lw-font-scale,1))]"
          >
            {error}
          </p>
        )}
      </div>

      {cleanable && surface && (
        <footer className="flex min-w-0 items-center justify-end px-4 py-2">
          <Tip label="Remove the checkouts, branches and refs this run left">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => setConfirmClean(true)}
            >
              <HugeiconsIcon
                icon={Delete02Icon}
                strokeWidth={2}
                data-icon="inline-start"
                aria-hidden="true"
              />
              {busy === "clean" ? "Cleaning up…" : "Clean up leftovers"}
            </Button>
          </Tip>
        </footer>
      )}

      {surface && (
        <AlertDialog open={confirmStop} onOpenChange={setConfirmStop}>
          <AlertDialogContent
            // Kept running: back to Stop run. Stopped: that button is gone,
            // so the title takes the focus rather than the page.
            finalFocus={() => (liveRef.current ? true : headingRef.current)}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Stop this run?</AlertDialogTitle>
              <AlertDialogDescription>
                {running > 0
                  ? `${running} running ${running === 1 ? "worker is" : "workers are"} cancelled`
                  : "No worker is running now"}
                {queued > 0
                  ? `, and ${queued} queued ${queued === 1 ? "worker never starts" : "workers never start"}.`
                  : "."}{" "}
                The lead's turn stops too. Their worktrees are kept so you can
                review the work, and the run ends as stopped. A stopped run
                cannot be resumed;{" "}
                {run.status === "paused"
                  ? "leave it paused to come back to it later."
                  : "to hold it for a while, pause it instead."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy === "stop"}>
                {run.status === "paused" ? "Keep paused" : "Keep running"}
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                // `border-0`: without it the popup shows through as a 1px
                // ring (see account-section.tsx).
                className="border-0"
                disabled={busy === "stop"}
                onClick={async () => {
                  await act(
                    "stop",
                    () => surface.stop(project, run.id),
                    "Could not stop the run.",
                  );
                  setConfirmStop(false);
                }}
              >
                {busy === "stop" ? "Stopping…" : "Stop run"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {surface && (
        <AlertDialog
          open={discarding !== null}
          onOpenChange={(open) => {
            if (!open) setDiscarding(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Discard the commits of {discarding?.title ?? "this worker"}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                This deletes the commits its worker made against the rules. Its
                changes are not touched: they stay in its files for the merge.
                The task keeps its Committed mark.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy?.startsWith("discard:")}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={busy !== null}
                onClick={async () => {
                  if (!discarding) return;
                  await act(
                    `discard:${discarding.id}`,
                    () => surface.dropRogue(project, run.id, discarding.id),
                    "Could not discard the commits.",
                  );
                  setDiscarding(null);
                }}
              >
                {busy?.startsWith("discard:") ? "Discarding…" : "Discard"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {surface && (
        <AlertDialog
          open={adopting !== null}
          onOpenChange={(open) => {
            if (!open) setAdopting(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Mark {adopting?.title ?? "this worker"} done?
              </AlertDialogTitle>
              <AlertDialogDescription>
                Use this when you merged its work by hand. It ends as accepted
                without merging its worktree.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <Textarea
              aria-label="Note, optional"
              placeholder="Note (optional)"
              value={adoptNote}
              onChange={(event) => setAdoptNote(event.target.value)}
              rows={3}
            />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy?.startsWith("adopt:")}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                disabled={busy !== null}
                onClick={async () => {
                  if (!adopting) return;
                  const note = adoptNote.trim();
                  await act(
                    `adopt:${adopting.id}`,
                    () =>
                      surface.adoptTask(
                        project,
                        run.id,
                        adopting.id,
                        note || undefined,
                      ),
                    "Could not mark the worker done.",
                  );
                  setAdopting(null);
                }}
              >
                {busy?.startsWith("adopt:") ? "Marking done…" : "Mark done"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {surface && cleanable && (
        <AlertDialog open={confirmClean} onOpenChange={setConfirmClean}>
          <AlertDialogContent
            // Cleaned, that button is gone: the title takes the focus.
            finalFocus={() => headingRef.current}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Clean up this run?</AlertDialogTitle>
              <AlertDialogDescription>
                This removes what the run left in the project's git. Work in
                these checkouts and saved refs that was never merged is lost.
                The workers' conversations stay readable.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {leftError ? (
              <p
                role="alert"
                className="text-destructive text-[length:calc(12px*var(--lw-font-scale,1))]"
              >
                {leftError}
              </p>
            ) : left ? (
              <LeftoverList left={left} />
            ) : (
              <ListSkeleton
                label="Reading what the run left"
                rows={3}
                className="rounded-lg"
              />
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy === "clean"}>
                Keep them
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                // `border-0`: see the Stop dialog above.
                className="border-0"
                disabled={busy === "clean" || left === null}
                onClick={async () => {
                  await act(
                    "clean",
                    () => surface.cleanUp(project, run.id),
                    "Could not clean up the run.",
                  );
                  setConfirmClean(false);
                }}
              >
                {busy === "clean" ? "Removing…" : "Remove all"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </article>
  );
}
