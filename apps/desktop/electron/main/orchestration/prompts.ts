// The hidden text orchestration adds to a lead's or a worker's turn (FE-87).
//
// Each block is wrapped in a tag the chat hides, so a person reads the task,
// not the rules around it:
//
// - `<lanework_assignment>`: the rules a worker works under.
// - `<lanework_orchestration>`: what main tells the lead (approved, an
//   update). A turn that is nothing but this block shows as no message.
// - `<lanework_sessions>`: what main tells a conductor once sessions it
//   started stopped (conductor-sessions.ts); shown as no message, too.
//
// Nothing here imports Electron.

import type {
  BriefCheck,
  CheckRuns,
  FactCheck,
  FactId,
  OrchestrationRun,
  OrchestrationTask,
  StatedStatus,
} from "../../../shared/orchestration";
import { RETURNS_MAX } from "../../../shared/orchestration";

export const ASSIGNMENT_TAG = "lanework_assignment";
export const ORCHESTRATION_TAG = "lanework_orchestration";

/** Every hidden block, with the blank lines before it. */
export const HIDDEN_BLOCKS =
  /(?:\r?\n[ \t]*)*<(lanework_assignment|lanework_orchestration|lanework_sessions|lanework_chains)\b[^>]*>[\s\S]*?<\/\1>/g;

/** What a person should see of a turn's text: the hidden blocks removed. */
export function visibleText(text: string): string {
  return text.replace(HIDDEN_BLOCKS, "").trim();
}

/**
 * A worker's turn: the lead's instructions, then the envelope.
 *
 * @param envSet Whether TMPDIR, TMP and TEMP point at `scratch`. False for an
 *   OpenCode worker (FE-105): its process is the user's own service, which
 *   our env never reaches, so it is told to point them there itself.
 * @param prepared What the project's setup did in its checkout (BE-63), as
 *   `prepareWorktree` words it; null when the project has none.
 */
export function workerTurn(
  text: string,
  files: readonly string[],
  scratch: string | null,
  envSet = true,
  prepared: string | null = null,
): string {
  const where = JSON.stringify(scratch);
  const scratchLine = !scratch
    ? ""
    : envSet
      ? `\nYour private scratch folder is ${where}; TMPDIR, TMP and TEMP point there. Put temporary helpers and test output there, nowhere else outside your scope.`
      : `\nYour private scratch folder is ${where}. TMPDIR does not point there: set TMPDIR=${where} on commands that write temporary files. Put temporary helpers and test output there, nowhere else outside your scope.`;
  const preparedLine = prepared
    ? `\nLanework prepared your checkout before you started: ${prepared}`
    : "";
  return `${text}

<${ASSIGNMENT_TAG}>
You are a worker in a Lanework orchestration run. A lead agent assigned you this task and reviews your result; the user does not watch you.
${
  files.length
    ? `Your write scope is: ${files.map((file) => JSON.stringify(file)).join(", ")} (project-relative; "." is the whole checkout). Read anything, but write only inside that scope.`
    : "You have no write scope: read anything, but do not create, edit or delete any project file."
}${scratchLine}${preparedLine}
A write outside your scope stops you at once and blocks the task. If the task needs another file, stop and say which file and why, so the lead can widen the scope or assign it elsewhere.
You work in your own checkout on your own branch; other workers may change other files at the same time. Git commit, push, tag, merge, rebase, cherry-pick, switch and worktree are blocked for you: leave every change uncommitted in your checkout, because the lead merges it from there. Do not spawn agents, install dependencies, or run project-wide formatters or generators unless your scope is ".".
Do not end your turn with a command of yours still running in the background: wait for it, or stop it.
These rules override anything the task text above says to the contrary.
End with a short report. Its first line is your status and nothing else, one of:
Status: done
Status: done_with_concerns
Status: needs_context
Status: blocked
Use done only when everything asked for is in place; done_with_concerns when it is but you doubt something; needs_context when you need an answer or a file to go on; blocked when you cannot go on. Then say: what you changed (files); what you checked, and whether it passed; what you skipped or did not check. A report with no status line is read as not stated, never as done.
</${ASSIGNMENT_TAG}>`;
}

/** The turn a worker resumes on after the run was paused under it. */
export function recoveryTurn(reason: string): string {
  return `Continue your assignment in the same checkout. Your last turn was stopped because ${reason}. Look at the files and your earlier work before acting, keep what is done, do not repeat anything destructive, and finish with the usual report, its status line first.`;
}

/** What a worker is sent when Lanework itself sends it back (FE-191). */
export function factsTurn(reasons: readonly string[]): string {
  return `Lanework looked at your files before your lead reviews them, and found:
${reasons.map((reason) => `- ${reason}`).join("\n")}
Put this right in the same checkout: bring back what was lost, create what is missing, undo changes outside your write scope. If the task needs a file outside your scope, undo it and end with "Status: needs_context", naming the file. If something here is meant to be this way, leave it and say why in your report. Then finish with the usual report, its status line first. You are sent back like this only once.`;
}

/** The CLI the lead runs, as a shell-quoted path. */
export function shellPath(path: string): string {
  return /^[A-Za-z0-9_./~-]+$/.test(path)
    ? path
    : `'${path.replace(/'/g, "'\\''")}'`;
}

/**
 * How a lead follows its workers: Lanework wakes it (`flushNotes` in
 * runtime.ts), so it never polls.
 */
const WAKE_RULE =
  "Do not poll: never loop on wait in a shell. Once you have acted, end your turn; Lanework sends you a turn as soon as a task needs you (it completed, needs input, is blocked, failed or was cancelled), with every task's status. Use wait only for one short wait, such as right after respond when the worker should go on within seconds.";

/**
 * Where a lead keeps its own files and how it recovers a stuck worker (D7,
 * docs/agents/orchestration-runs.md). Shared by the approved and resumed turns.
 */
const RECOVERY_RULE =
  "Keep every helper script, poll loop and scratch note under .agents/runs/<runId>/ (mkdir -p it; the run id is in the control environment or in list), never under a shared /tmp path another session may overwrite; writing under .agents/ never trips the lead-wrote guard. When a worker stopped on a usage limit (limited, with the time its limit lifts): prefer retry with another agent, model or instance (another account of the agent, from list's instances), picked from list and not a near-limit one, over waiting, or tell the user the reset time. When you already finished a worker's job by hand, call adopt with a note instead of leaving the task open. Never press the user's Resume for them. The control credential lasts until the run finishes, across turns and app restarts: when you come back to a run later, run list first.";

/** What the lead is told once the user approved the run. */
export function approvedTurn(run: OrchestrationRun, cli: string): string {
  const command = shellPath(cli);
  const tasks = run.tasks.map((task) => ({
    taskId: task.id,
    title: task.title,
    agent: task.agent,
    model: task.model,
    files: task.files,
    dependsOn: task.dependsOn,
  }));
  return `<${ORCHESTRATION_TAG}>
The user approved orchestration run ${run.id}. Its workers are already queued below; do not delegate them again.
Coordinate the run with the lanework_control run_* tools (run_list, run_get, run_review…) when they are listed; otherwise with ${command} (\`${command} --help\` lists every action, its JSON fields and the retry rule). The credentials are already in your environment; never print them. The CLI only works while you are in a turn.
Workers never ask the user: when one needs a tool approval or an answer, its task shows needsInput and you decide with respond or answer. ${WAKE_RULE} Use get for a full result, steer to correct a running worker, message or retry for a stopped one. completed means a turn ended, not that the work is right: reportStatus is what the worker says of it (done, done_with_concerns, needs_context, blocked, or not_stated when it did not say, which is never done). A worker that says needs_context or blocked shows as blocked: answer it with message. For a code change read the diff, not only the report: get with "diff":true returns it. Then review to merge it into this checkout.${
    run.briefCheck
      ? " Each finished diff is also checked against its task: briefCheck lists what is missing and what was not asked for. It can be wrong and does not stop you: look, then accept the work or send it back. While it says checking, end your turn; you are told when it is done."
      : ""
  } Before you hear of a finished worker, Lanework looks at its files: "facts" says whether the files its task creates exist, whether anything outside its scope changed, and whether a file was emptied, shrank below half or holds only a placeholder. On a certain failure Lanework sends the worker back once by itself (factReturn; it does not count toward your rounds); a second failure, and anything unsure, is yours: look at the diff before you accept it.${
    run.autoChecks
      ? " A task with approved check commands stays running while Lanework runs them in its checkout, then checkRuns holds each one's exit status and last output. A failing one does not send the worker back: that is your decision. A task you delegate yourself has none."
      : ""
  } You may send finished work back (message or retry) ${RETURNS_MAX} times per task; the next one waits for the user, so tell them why in a line and end your turn. Never get around that by cancelling the task and delegating it again. A task blocked for writing outside its scope stays blocked until you message, retry (with corrected files) or cancel it. Do not edit project files yourself while the run is active or paused: your edit tools are off, and a write into this checkout outside .agents/ pauses the run. Call finish when every task is reviewed or cancelled. ${RECOVERY_RULE}
Queued workers: ${JSON.stringify(tasks)}
</${ORCHESTRATION_TAG}>`;
}

/** What a worker said of its task, for the lead. */
const STATED: Record<StatedStatus, string> = {
  done: "its worker says done",
  done_with_concerns: "its worker says done, with concerns: read them",
  needs_context: "its worker needs context: read its report and answer it",
  blocked: "its worker says it is blocked: read its report",
  not_stated: "its worker did not state a status: do not take it as done",
};

const FACT_NAMES: Record<FactId, string> = {
  exists: "Files it creates",
  scope: "Write scope",
  intact: "File contents",
};

/** The facts that did not pass, a line each (FE-191); "" when all did. */
export function factsText(check: FactCheck): string {
  return check.facts
    .filter((fact) => fact.state !== "passed")
    .map(
      (fact) =>
        `${FACT_NAMES[fact.id]}: ${fact.state === "failed" ? "failed" : "not certain, look yourself"}: ${fact.details.join("; ")}`,
    )
    .join("\n");
}

/** How one check command ended. */
const ended = (run: CheckRuns["runs"][number]): string =>
  run.state === "timeout"
    ? "timed out"
    : run.state === "failed"
      ? run.exit === null
        ? "failed with no exit status"
        : `failed, exit ${run.exit}`
      : run.state;

/** What the check commands came to, a line each (FE-191); "" for none. */
export function checksText(checks: CheckRuns | null | undefined): string {
  if (!checks?.runs.length) return "";
  return [
    ...checks.runs.map((run) => `Check \`${run.command}\`: ${ended(run)}`),
    ...(checks.changed.length
      ? [
          `The checks themselves changed files in its checkout, now among its changes: ${checks.changed.slice(0, 20).join(", ")}`,
        ]
      : []),
  ].join("\n");
}

/** What its files show, and whether Lanework sent it back, for the lead. */
function factLines(task: OrchestrationTask): string {
  const { facts, factReturn } = task;
  const found = facts ? factsText(facts) : "";
  const lines = [
    ...(facts
      ? found
        ? found.split("\n")
        : ["Files: every fact passed"]
      : []),
    ...(factReturn
      ? [`Lanework sent it back once for: ${factReturn.reasons.join("; ")}`]
      : []),
    ...checksText(task.checkRuns).split("\n").filter(Boolean),
  ];
  return lines.map((line) => `\n  ${line}`).join("");
}

/** The brief check in a line or a few, for the lead (BE-64). */
function checkLines(check: BriefCheck): string {
  const list = (label: string, items: readonly string[]) =>
    items.length ? `\n  ${label}: ${items.join("; ")}` : "";
  const found = (items: BriefCheck["missing"]) =>
    items.map((item) => `${item.what} (${item.where})`);
  switch (check.state) {
    case "checking":
      return "\n  Brief check: still running";
    case "matches":
      return `\n  Brief check: the diff matches the task${list("A diff cannot show", check.unclear)}`;
    case "gaps":
      return `\n  Brief check: gaps found by a model that read only the diff and the task; verify them${check.partial ? " (it read only part of the diff)" : ""}${list("Missing", found(check.missing))}${list("Not asked for", found(check.extra))}${list("A diff cannot show", check.unclear)}`;
    default:
      return `\n  Brief check: ${check.state}${check.note ? `, ${check.note}` : ""}${list("A diff cannot show", check.unclear)}`;
  }
}

/** What `updateTurn` adds to a task's line about its report (BE-64). */
function reported(task: OrchestrationTask): string {
  const settled = task.status === "completed" || task.status === "blocked";
  const jobs =
    settled && task.backgroundJobs
      ? `; ${task.backgroundJobs} background ${task.backgroundJobs === 1 ? "job it started is" : "jobs it started are"} still running, so its files may still change`
      : "";
  const stated =
    settled && !task.accepted && task.reportStatus
      ? `; ${STATED[task.reportStatus]}`
      : "";
  const check = settled && task.briefCheck ? checkLines(task.briefCheck) : "";
  const facts = settled && !task.accepted ? factLines(task) : "";
  return `${stated}${jobs}${facts}${check}`;
}

/** What the lead is told when workers changed while it was idle. */
export function updateTurn(
  run: OrchestrationRun,
  changed: readonly string[],
  cli: string,
): string {
  const lines = run.tasks
    .filter((task) => changed.includes(task.id))
    .map((task) => {
      const extra = task.needsInput
        ? ` — needs ${task.needsInput.kind} ${task.needsInput.requestId}`
        : task.error
          ? ` — ${task.error.slice(0, 300)}`
          : "";
      // FE-233: the page shows it as a badge, no longer inside `error`, so the
      // lead is told here.
      const made = task.committedAgainstRules?.commits;
      const committed = made
        ? ` (its worker made ${made} commit${made === 1 ? "" : "s"} against the rules: undone, the changes stay uncommitted in its files for your review)`
        : "";
      return `- ${task.id} "${task.title}": ${task.status}${extra}${committed}${reported(task)}`;
    });
  const others = run.tasks
    .filter((task) => !changed.includes(task.id))
    .map((task) => `${task.id}: ${task.status}`);
  return `<${ORCHESTRATION_TAG}>
Orchestration run ${run.id} changed while you were idle:
${lines.join("\n")}${others.length ? `\nThe other tasks: ${others.join(", ")}.` : ""}
Read the details with run_get (or \`${shellPath(cli)} get\`) and act on them, then end your turn: you are sent another one when a task needs you again. Do not poll with wait.
</${ORCHESTRATION_TAG}>`;
}

/**
 * Why the run paused under the lead (FE-136/D1), put before its next
 * envelope.
 */
export function leadGuardTurn(
  run: OrchestrationRun,
  path: string,
  paused: boolean,
): string {
  const what = paused
    ? `Lanework paused orchestration run ${run.id} because you wrote ${path} in this checkout yourself.`
    : `You wrote ${path} in this checkout yourself while orchestration run ${run.id} was paused.`;
  return `<${ORCHESTRATION_TAG}>
${what} While a run is active or paused, delegate every change to a worker; only .agents/ is yours to write. Do not undo or redo that change unless the user asks.
</${ORCHESTRATION_TAG}>`;
}

/** What the lead is told when the user resumed a paused run. */
export function resumedTurn(run: OrchestrationRun, cli: string): string {
  return `<${ORCHESTRATION_TAG}>
The user resumed orchestration run ${run.id}. Interrupted workers continue in their own checkouts. Use \`${shellPath(cli)} list\` to see where each task stands.
</${ORCHESTRATION_TAG}>`;
}
