import {
  ComputerTerminal01Icon,
  Flowchart01Icon,
  Radar01Icon,
  Robot02Icon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import type {
  AgentSession,
  BackgroundTask,
  BackgroundTaskKind,
  WorkflowRun,
} from "#/../shared/terminal";

/**
 * Whether the app can stop `task`.
 *
 * A running shell, or a running monitor whose one process was found
 * (FE-56/D1). Never an agent.
 */
export function canStop(task: BackgroundTask): boolean {
  return (
    task.status === "running" &&
    (task.kind === "shell" || (task.kind === "monitor" && task.pid !== null))
  );
}

/** `pid 59852`, for a running task whose process is known. */
export function pidText(task: BackgroundTask): string | null {
  return task.status === "running" && task.pid !== null
    ? `pid ${task.pid}`
    : null;
}

/** Each kind's icon, wherever a task is listed. */
export const TASK_KIND_ICONS: Record<BackgroundTaskKind, IconSvgElement> = {
  shell: ComputerTerminal01Icon,
  agent: Robot02Icon,
  monitor: Radar01Icon,
  workflow: Flowchart01Icon,
};

/** Where a finished task ended, as a person reads it: `failed, exit 1`. */
export function taskStatusText(task: BackgroundTask): string {
  if (task.status === "lost") return "lost";
  return task.exitCode !== null && task.status !== "running"
    ? `${task.status}, exit ${task.exitCode}`
    : task.status;
}

/** A task's name in a list: a workflow's script name, else what it was for. */
export function taskLabel(task: BackgroundTask): string {
  return task.workflow?.name || task.description || task.command || task.id;
}

/** How many of a workflow run's agents are still working, of how many. */
export function workflowCounts(workflow: WorkflowRun): {
  working: number;
  total: number;
} {
  const agents = workflow.phases.flatMap((phase) => phase.agents);
  return {
    working: agents.filter((agent) => agent.working).length,
    total: agents.length,
  };
}

/** The cue to read a conversation's tasks again: its listing moved on. */
export function backgroundCue(session: AgentSession | undefined): string {
  return session
    ? `${session.updatedAt}:${session.background.running}:${session.background.total}`
    : "";
}
