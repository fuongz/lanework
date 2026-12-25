// How a worker's status reads wherever it is drawn (FE-87): its label and its
// colour, the same in the lead's run panel and in the rail.
import type {
  ChoiceUsage,
  FactId,
  OrchestrationRun,
  OrchestrationTask,
  StatedStatus,
  TaskStatus,
  WorkerChoice,
} from "#/../shared/orchestration";
import { checkRunsFailed, SETTLED_STATUSES } from "#/../shared/orchestration";

export const TASK_LABELS: Record<TaskStatus, string> = {
  queued: "Queued",
  running: "Working",
  cancelling: "Stopping",
  // Finished by its worker, not yet taken by the lead: under review. Once
  // the lead accepts it, it is Done (see `taskLabel`).
  completed: "Review",
  failed: "Failed",
  blocked: "Blocked",
  interrupted: "Interrupted",
  cancelled: "Cancelled",
};

/**
 * The status a task is drawn with. A queued task whose dependency was
 * cancelled never starts by itself: it reads as blocked (FE-100/O5).
 */
export const shownStatus = (task: OrchestrationTask): TaskStatus =>
  task.status === "queued" && task.cancelledDependency
    ? "blocked"
    : task.status;

/**
 * A task's label. Its worker finished: Review, while the lead reviews it;
 * Done once the lead accepted it. Working > Review > Done.
 */
export const taskLabel = (task: OrchestrationTask): string =>
  task.status === "completed" && task.accepted
    ? "Done"
    : TASK_LABELS[shownStatus(task)];

/**
 * The one colour a task is drawn in, wherever it is drawn: its mark, its
 * badge, its segment of the run's bar, the rail and the run's summary.
 *
 * - neutral: not started, interrupted or cancelled; nothing went wrong.
 * - amber: someone has to answer (the lead, or you), or it is blocked.
 * - sky: a worker is at it.
 * - emerald: done; accepted is the same green, filled.
 * - rose: it failed, or is being stopped.
 */
export type TaskToneName = "neutral" | "amber" | "sky" | "emerald" | "rose";

export function taskToneName(task: OrchestrationTask): TaskToneName {
  const status = shownStatus(task);
  if (task.returnAsk && !task.accepted) return "amber";
  if (status === "completed") return "emerald";
  if (status === "failed" || status === "cancelling") return "rose";
  if (status === "blocked") return "amber";
  if (task.needsInput) return "amber";
  if (status === "queued" && task.scopeApproval?.length) return "amber";
  if (status === "running") return "sky";
  return "neutral";
}

/** Each tone as a text colour: a mark, a badge, a summary line. */
export const TONE_TEXT: Record<TaskToneName, string> = {
  neutral: "text-muted-foreground",
  amber: "text-tone-amber",
  sky: "text-tone-sky",
  emerald: "text-tone-emerald",
  rose: "text-tone-rose",
};

/** A task's colour class, for its mark and its label alike. */
export const taskTone = (task: OrchestrationTask): string =>
  TONE_TEXT[taskToneName(task)];

/**
 * What a task's badge says: its status, or, while someone has to answer,
 * who: the lead (Waiting) or you (Needs you).
 */
export const taskBadge = (task: OrchestrationTask): string =>
  task.needsInput && task.status === "running"
    ? "Waiting"
    : (task.status === "queued" && task.scopeApproval?.length) ||
        (task.returnAsk && !task.accepted)
      ? "Needs you"
      : taskLabel(task);

/** A fact about a task's result, as a small badge with its explanation. */
export interface ResultBadge {
  label: string;
  tip: string;
  tone: TaskToneName;
}

const STATED_BADGES: Record<StatedStatus, ResultBadge | null> = {
  // The mark says it already.
  done: null,
  done_with_concerns: {
    label: "Concerns",
    tip: "The worker says it is done, with concerns: open its chat to read them",
    tone: "amber",
  },
  needs_context: {
    label: "Needs context",
    tip: "The worker needs an answer from the lead to go on",
    tone: "amber",
  },
  blocked: {
    label: "Says blocked",
    tip: "The worker says it cannot go on",
    tone: "amber",
  },
  not_stated: {
    label: "Not stated",
    tip: "The worker did not say whether the task is done, so it does not count as done",
    tone: "neutral",
  },
};

/** What a task's worker says of it (BE-64); null when it is plainly done. */
export function statedBadge(task: OrchestrationTask): ResultBadge | null {
  return task.reportStatus ? STATED_BADGES[task.reportStatus] : null;
}

/** What a task's files show (FE-191); null when every fact passed. */
export function factsBadge(task: OrchestrationTask): ResultBadge | null {
  const states = task.facts?.facts.map((fact) => fact.state) ?? [];
  if (states.includes("failed"))
    return {
      label: "Files failed",
      tip: "Its files do not hold what they should: open the row to see what was found",
      tone: "rose",
    };
  if (states.includes("unsure"))
    return {
      label: "Look at files",
      tip: "Something in its files may be a mistake: open the row to see what was found",
      tone: "amber",
    };
  return null;
}

/** What a task's check commands came to (FE-191); null when none ran. */
export function commandsBadge(task: OrchestrationTask): ResultBadge | null {
  const runs = task.checkRuns?.runs ?? [];
  if (!runs.length) return null;
  if (runs.some((run) => run.state === "waiting" || run.state === "running"))
    return {
      label: "Running checks",
      tip: "Lanework runs the commands you approved in the worker's checkout",
      tone: "sky",
    };
  return checkRunsFailed(task.checkRuns)
    ? {
        label: "Checks failed",
        tip: "A command you approved did not pass: open the row to see which",
        tone: "rose",
      }
    : {
        label: "Checks passed",
        tip: "Every command you approved exited with 0",
        tone: "emerald",
      };
}

/** Each fact of a task's files, as it reads when it passed or did not. */
export const FACT_LABELS: Record<FactId, string> = {
  exists: "Files it creates exist",
  scope: "Only files in its scope changed",
  intact: "No file emptied or cut below half",
};

/** Where a task's brief check stands (BE-64); null when it has none. */
export function checkBadge(task: OrchestrationTask): ResultBadge | null {
  const check = task.briefCheck;
  if (!check) return null;
  const gaps = check.missing.length + check.extra.length;
  switch (check.state) {
    case "checking":
      return {
        label: "Checking",
        tip: "Its diff is being compared with its task",
        tone: "sky",
      };
    case "matches":
      return {
        label: "Matches brief",
        tip: "A model compared the diff with the task and found nothing missing or extra",
        tone: "emerald",
      };
    case "gaps":
      return {
        label: gaps === 1 ? "1 gap" : `${gaps} gaps`,
        tip: "A model compared the diff with the task: open the row to see what it found",
        tone: "amber",
      };
    default:
      return {
        label: check.state === "skipped" ? "Not checked" : "Check failed",
        tip: `Its diff was not compared with its task${check.note ? `: ${check.note}` : ""}`,
        tone: "neutral",
      };
  }
}

/** A task's segment of the run's progress bar (FE-137), as its colour. */
export const taskBar = (task: OrchestrationTask): string => {
  const tone = taskToneName(task);
  if (tone === "neutral")
    // Not started is the track itself; stopped without an error, a step
    // darker.
    return shownStatus(task) === "queued"
      ? "bg-foreground/10"
      : "bg-foreground/25";
  if (tone === "sky") return "bg-tone-sky motion-safe:animate-pulse";
  return {
    amber: "bg-tone-amber",
    emerald: "bg-tone-emerald",
    rose: "bg-tone-rose",
  }[tone];
};

/** What each label means, for its tooltip. */
export const taskHint = (task: OrchestrationTask): string =>
  task.status === "completed"
    ? task.accepted
      ? "Done: the lead reviewed the result and took it"
      : "Review: the worker finished; the lead reviews it"
    : taskLabel(task);

/**
 * A run's one status, from its tasks (the pill at the top of its card):
 * what the reader most needs to know about the whole of it, in this order.
 *
 * Stopped or paused by someone; a task failed; a task waits on someone (the
 * lead or you); a worker is at it; every task is done; nothing started yet.
 */
export function runOverall(run: OrchestrationRun): {
  label: string;
  tone: TaskToneName;
  /** Still moving: its dot pulses. */
  live: boolean;
} {
  const tones = run.tasks.map(taskToneName);
  if (run.status === "stopped")
    return { label: "Stopped", tone: "neutral", live: false };
  if (run.status === "paused")
    return { label: "Paused", tone: "neutral", live: false };
  if (run.tasks.some((task) => task.status === "failed"))
    return { label: "Failed", tone: "rose", live: false };
  if (tones.includes("amber"))
    return { label: "Needs you", tone: "amber", live: true };
  if (tones.includes("sky"))
    return { label: "In progress", tone: "sky", live: true };
  if (run.tasks.length > 0 && tones.every((tone) => tone === "emerald"))
    return {
      label: run.tasks.every((task) => task.accepted) ? "Done" : "In review",
      tone: "emerald",
      live: false,
    };
  if (run.status === "finished")
    return { label: "Finished", tone: "neutral", live: false };
  return { label: "Queued", tone: "neutral", live: run.status === "active" };
}

/** A stopped task the user may end as accepted: its work was merged by hand. */
export const canAdopt = (task: OrchestrationTask): boolean =>
  !task.accepted && SETTLED_STATUSES.includes(task.status);

/** A task that stopped on a usage limit or failed may continue elsewhere. */
export const canRetryOn = (task: OrchestrationTask): boolean =>
  !task.accepted &&
  SETTLED_STATUSES.includes(task.status) &&
  (task.limited || task.status === "failed");

/** A usage window's length as words: "5 h", "7 days". */
function windowText(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? "24 h" : `${days} days`;
  }
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

/**
 * A choice's quota in one phrase, from its fullest window: "82% of 5 h used".
 * Null when its account's usage is unknown.
 */
export function usageHint(choice: WorkerChoice): string | null {
  const windows: ChoiceUsage[] = choice.usage ?? [];
  if (windows.length === 0) return null;
  const fullest = windows.reduce((a, b) =>
    b.usedPercent > a.usedPercent ? b : a,
  );
  return `${Math.round(fullest.usedPercent)}% of ${windowText(fullest.windowMinutes)} used`;
}

/**
 * The models a stopped task may continue on: the run's choices other than the
 * one it ran on, its own agent's models first, then the other agents'.
 */
export function retryChoices(
  choices: readonly WorkerChoice[],
  task: OrchestrationTask,
): { same: WorkerChoice[]; other: WorkerChoice[] } {
  const rest = choices.filter(
    (choice) => !(choice.agent === task.agent && choice.model === task.model),
  );
  return {
    same: rest.filter((choice) => choice.agent === task.agent),
    other: rest.filter((choice) => choice.agent !== task.agent),
  };
}

/** When a limit lifts, in the user's locale: "2:20 PM", or with the day. */
export function resumeTimeText(at: number, now: number = Date.now()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return date.toDateString() === new Date(now).toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}
