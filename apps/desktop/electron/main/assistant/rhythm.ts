// The project Assistant's day (FE-206): a morning brief and an evening wrap,
// two built-in routines per project.
//
// - Each is a routine of the project (`routines/`), under a fixed id
//   (`assistantRoutineId`): the Routines page lists it, runs it by hand and
//   turns it off, but never deletes it. Its schedule IS the stored rhythm:
//   `getRhythm` reads it back from the routine, `setRhythm` reschedules it.
// - The brief is the morning board report (FE-234/D3c, D10a): a short
//   headless session of its own on Haiku, never a turn in the Assistant's
//   chat. Only its final answer comes back, at most 5 lines, as one entry of
//   the Assistant's activity log (`brief`) that the chat shows, and only when
//   the Assistant has a conversation. It always speaks; an answer of exactly
//   NOTHING_TO_REPORT posts nothing. Notes waiting for the Assistant
//   (`wake.ts`) ride along in its text.
// - The wrap closes the day (BE-37): a session of its own too, on Sonnet
//   medium, read-only like the brief, with the day's activity, what waits on
//   the user, the Assistant's notes and the last handoff in its prompt. It
//   needs no Assistant conversation. Main reads its answer: a
//   `<lanework_facts>` block it appends to the Assistant's notes (the store
//   memory_append writes, D1a), a `<lanework_handoff>` block that closes the
//   day (`assistant_days`, on the Assistant's conversation so the chat draws
//   the divider there), and at most 5 lines posted as a `brief` entry (D2).
//   NOTHING_TO_REPORT writes and posts nothing. Its conversation is always
//   archived: what lasts was taken out of it.
import { randomUUID } from "node:crypto";
import {
  ASSISTANT_RHYTHM_COPY,
  ASSISTANT_RHYTHM_KINDS,
  type AssistantRhythm,
  type AssistantRhythmKind,
  type AssistantRhythmSlot,
  assistantRoutineId,
  assistantRoutineKind,
  DEFAULT_ASSISTANT_RHYTHM,
  parseAssistantRhythm,
  ROUTINE_OUTPUT_RULE,
  ROUTINE_SPEAKS_FOR,
} from "../../../shared/assistant";
import { SESSIONS_TAG } from "../../../shared/conductor-sessions";
import type { ComposerSettings } from "../../../shared/conversation";
import { remembersOn } from "../../../shared/orchestration";
import type {
  Routine,
  RoutineInput,
  RoutineSchedule,
} from "../../../shared/routines";
import { assistantBridge, conductorMemory } from "../conversation";
import { terminalFolder } from "../projects";
import {
  type BuiltinRoutines,
  provideRoutine,
  rescheduleRoutine,
  routineById,
} from "../routines";
import {
  nameConversation,
  registerAgentSession,
  sessionStore,
} from "../terminal";
import { archiveAgentTranscript } from "../terminal/agent-archive";
import { runCodex } from "../terminal/usage";
import { agentHomeDir } from "../test-seams";
import { attentionOf } from "./attention";
import {
  assistantConversationOf,
  assistantLeadOf,
  namesOf,
  type ProjectNames,
} from "./project";
import {
  addDay,
  listActivity,
  listDays,
  recordActivity,
  setStateTime,
  stateOf,
} from "./store";
import { takeNotes } from "./wake";

/** The most a handoff may hold, as the conductor's Wrap up (FE-178). */
const HANDOFF_MAX = 1500;
const HANDOFF_OPEN = "<lanework_handoff>";
const HANDOFF_CLOSE = "</lanework_handoff>";
const FACTS_OPEN = "<lanework_facts>";
const FACTS_CLOSE = "</lanework_facts>";
/** The most lasting facts one wrap adds to the Assistant's notes. */
const FACTS_MAX = 8;
/**
 * How late a missed slot still runs. NOTE: An hour: a later brief is stale,
 * and a wrap past 19:00 is outside the run window anyway (FE-234/D10a).
 */
const GRACE_MINUTES: Record<AssistantRhythmKind, number> = {
  brief: 60,
  wrap: 60,
};
/** What a built-in routine is saved on, never Opus: Sonnet at medium. */
const ROUTINE_SETTINGS: ComposerSettings = {
  model: "claude-sonnet-5-5",
  effort: "medium",
  fast: false,
  permission: "manual",
};
/** The board report's own session runs on Haiku whatever the routine holds. */
const BRIEF_MODEL = "claude-haiku-5-5";
/** The wrap's own session: Sonnet medium whatever the routine holds (D6a). */
const WRAP_MODEL = "claude-sonnet-5-5";
/** The most lines a report posts to the Assistant's chat. */
const REPORT_LINES_MAX = 5;
const TIMEOUT_MINUTES = 30;
/** The most activity and attention lines a brief carries. */
const BRIEF_LINES_MAX = 40;

/** The machine's zone: where "08:30" is read. */
function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function scheduleOf(slot: AssistantRhythmSlot): RoutineSchedule {
  return {
    kind: "preset",
    preset: slot.days === "weekdays" ? "weekdays" : "daily",
    hour: slot.hour,
    minute: slot.minute,
  };
}

function inputOf(
  kind: AssistantRhythmKind,
  slot: AssistantRhythmSlot,
  timezone: string,
): RoutineInput {
  return {
    name: ASSISTANT_RHYTHM_COPY[kind].name,
    prompt: ASSISTANT_RHYTHM_COPY[kind].description,
    agent: "claude",
    settings: ROUTINE_SETTINGS,
    workspace: "current",
    schedule: scheduleOf(slot),
    timezone,
    graceMinutes: GRACE_MINUTES[kind],
    timeoutMinutes: TIMEOUT_MINUTES,
    enabled: slot.enabled,
  };
}

/**
 * Give `names`' project its two built-in routines, unless it has them: what
 * is stored wins (the user's times and their Off).
 */
export function ensureRhythm(names: ProjectNames): void {
  const timezone = localZone();
  for (const kind of ASSISTANT_RHYTHM_KINDS)
    try {
      provideRoutine(
        names.slug,
        assistantRoutineId(kind, names.slug),
        inputOf(kind, DEFAULT_ASSISTANT_RHYTHM[kind], timezone),
      );
    } catch (error) {
      console.warn("Unable to provision the Assistant's routines", error);
    }
}

function slotOf(
  routine: Routine | null,
  fallback: AssistantRhythmSlot,
): AssistantRhythmSlot {
  if (!routine) return { ...fallback };
  const { schedule } = routine;
  // NOTE: Edited on the Routines page to another kind of schedule: the
  // times shown are the defaults until set here again.
  if (
    schedule.kind !== "preset" ||
    (schedule.preset !== "daily" && schedule.preset !== "weekdays")
  )
    return { ...fallback, enabled: routine.enabled };
  return {
    enabled: routine.enabled,
    hour: schedule.hour ?? fallback.hour,
    minute: schedule.minute,
    days: schedule.preset,
  };
}

/** The rhythm as its routines hold it. */
export function getRhythm(names: ProjectNames): AssistantRhythm {
  ensureRhythm(names);
  const brief = routineById(assistantRoutineId("brief", names.slug));
  const wrap = routineById(assistantRoutineId("wrap", names.slug));
  return {
    brief: slotOf(brief, DEFAULT_ASSISTANT_RHYTHM.brief),
    wrap: slotOf(wrap, DEFAULT_ASSISTANT_RHYTHM.wrap),
    timezone: brief?.timezone ?? wrap?.timezone ?? localZone(),
  };
}

/**
 * Store a rhythm from the page: its routines are rescheduled.
 *
 * @throws {AssistantPolicyError} On a field out of range.
 */
export function setRhythm(
  names: ProjectNames,
  value: unknown,
): AssistantRhythm {
  const current = getRhythm(names);
  const next = parseAssistantRhythm(value, current);
  for (const kind of ASSISTANT_RHYTHM_KINDS)
    rescheduleRoutine(assistantRoutineId(kind, names.slug), {
      schedule: scheduleOf(next[kind]),
      timezone: next.timezone,
      enabled: next[kind].enabled,
    });
  return getRhythm(names);
}

function iso(at: number | null): string {
  return at === null ? "never" : new Date(at).toISOString();
}

/** The user's own words for a routine, when they edited its prompt. */
function userNotes(kind: AssistantRhythmKind, routine: Routine): string {
  const prompt = routine.prompt.trim();
  return prompt && prompt !== ASSISTANT_RHYTHM_COPY[kind].description
    ? `\nThe user's own instructions for this routine:\n${prompt}\n`
    : "";
}

async function briefText(
  names: ProjectNames,
  routine: Routine,
): Promise<string> {
  const { briefAt } = stateOf(names.key);
  const done = listActivity(names.key, BRIEF_LINES_MAX).filter(
    (entry) => briefAt === null || entry.at > briefAt,
  );
  const waiting = (await attentionOf(names).catch(() => [])).slice(
    0,
    BRIEF_LINES_MAX,
  );
  const notes = takeNotes(names.key);
  const lines = (items: string[]) =>
    items.length ? items.join("\n") : "- (none)";
  return `<${SESSIONS_TAG}>
Lanework adds this note: the user did not write it. It is this project's scheduled morning board report (a built-in routine), a short session of its own. Your final answer is posted to the user in the Assistant's chat as it stands, so write it for them.
${ROUTINE_OUTPUT_RULE}
This report always speaks, so the user knows the rhythm is alive: never answer NOTHING_TO_REPORT. A line qualifies when ${ROUTINE_SPEAKS_FOR}; never repeat a previous report or restate what a card already says. When nothing qualifies, one line says the board is quiet.
Look at, in this order of weight:
- What waits on the user: the attention list below, most urgent first.
- What finished or changed since the last report (${iso(briefAt)}): what the Assistant did on its own (below), the board's cards (board_summary: cards moved lane, in Review, stale past 2 hours, high-priority To-Do not started) and the project's open pull requests that need the user (gh pr list, read only).
Only read: start no session, chain or message, and change nothing.
What was done on its own since the last report:
${lines(done.map((entry) => `- ${new Date(entry.at).toISOString()} ${entry.kind}: ${entry.summary}`))}
Waiting on the user now:
${lines(waiting.map((item) => `- [${item.kind}] ${item.title}`))}
${notes.length ? `What the other conductors did since the Assistant last heard:\n${notes.join("\n")}\n` : ""}${userNotes("brief", routine)}</${SESSIONS_TAG}>`;
}

async function wrapText(
  names: ProjectNames,
  routine: Routine,
): Promise<string> {
  const { wrapAt } = stateOf(names.key);
  const done = listActivity(names.key, BRIEF_LINES_MAX).filter(
    (entry) => wrapAt === null || entry.at > wrapAt,
  );
  const waiting = (await attentionOf(names).catch(() => [])).slice(
    0,
    BRIEF_LINES_MAX,
  );
  const lead = await assistantLeadOf(names.key).catch(() => null);
  const notes =
    lead && remembersOn(lead)
      ? ((await conductorMemory.read(names.key, lead.id).catch(() => null))
          ?.notes ?? "")
      : "";
  const last = listDays(names.key)[0]?.handoff ?? null;
  const lines = (items: string[]) =>
    items.length ? items.join("\n") : "- (none)";
  return `<${SESSIONS_TAG}>
Lanework adds this note: the user did not write it. It is this project's scheduled evening wrap (a built-in routine), a short session of its own that closes the Assistant's day so tomorrow's conversation stays cheap. Lanework reads your final answer: it saves the facts and the handoff to the Assistant's memory and posts the summary to the user in the Assistant's chat.
Only read: start no session, chain or message, and change nothing. Weigh what was done today (below), what waits on the user (below) and the board (board_summary).
Answer with these three parts and nothing else:
1. ${FACTS_OPEN}...${FACTS_CLOSE}: the durable lessons, decisions, conventions and open threads from today, one per line, at most ${FACTS_MAX} short lines, none the Assistant's notes below already hold. Leave it empty when there is none.
2. ${HANDOFF_OPEN}...${HANDOFF_CLOSE}: at most ${HANDOFF_MAX} characters of plain text (no Markdown): the goals, where each stands, open threads, the next step, and the key files.
3. The summary for the user, after both blocks. ${ROUTINE_OUTPUT_RULE}
When today held nothing that lasts (no decision, lesson, convention or open thread), answer exactly NOTHING_TO_REPORT instead.
What was done since the last wrap (${iso(wrapAt)}):
${lines(done.map((entry) => `- ${new Date(entry.at).toISOString()} ${entry.kind}: ${entry.summary}`))}
Waiting on the user now:
${lines(waiting.map((item) => `- [${item.kind}] ${item.title}`))}
The Assistant's notes now:
${notes.trim() || "(empty)"}
The last handoff:
${last ?? "(none)"}
${userNotes("wrap", routine)}</${SESSIONS_TAG}>`;
}

/** The handoff a wrap's reply holds, trimmed and capped; null for none. */
export function parseHandoff(text: string): string | null {
  const end = text.lastIndexOf(HANDOFF_CLOSE);
  if (end === -1) return null;
  const start = text.lastIndexOf(HANDOFF_OPEN, end);
  if (start === -1) return null;
  const summary = text.slice(start + HANDOFF_OPEN.length, end).trim();
  return summary ? summary.slice(0, HANDOFF_MAX) : null;
}

/**
 * The lasting facts a wrap's answer holds (D1a): one `- ` line each, at most
 * {@link FACTS_MAX}; null for none.
 */
export function parseFacts(text: string): string | null {
  const end = text.lastIndexOf(FACTS_CLOSE);
  if (end === -1) return null;
  const start = text.lastIndexOf(FACTS_OPEN, end);
  if (start === -1) return null;
  const facts = text
    .slice(start + FACTS_OPEN.length, end)
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^[-*•]\s*/, "")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, FACTS_MAX)
    .map((line) => `- ${line}`);
  return facts.length ? facts.join("\n") : null;
}

/** A wrap's answer without its facts and handoff blocks: the summary. */
export function wrapSummary(text: string): string {
  let rest = text;
  for (const [open, close] of [
    [FACTS_OPEN, FACTS_CLOSE],
    [HANDOFF_OPEN, HANDOFF_CLOSE],
  ] as const) {
    const start = rest.indexOf(open);
    const end = start === -1 ? -1 : rest.indexOf(close, start);
    if (end !== -1)
      rest = rest.slice(0, start) + rest.slice(end + close.length);
  }
  return reportLines(rest);
}

/** A report's answer cut to its first {@link REPORT_LINES_MAX} lines. */
export function reportLines(answer: string): string {
  return answer
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim())
    .slice(0, REPORT_LINES_MAX)
    .join("\n");
}

/**
 * A report's own session (the brief on Haiku, the wrap on Sonnet medium),
 * started headless and Supervised.
 */
async function startReport(
  kind: AssistantRhythmKind,
  names: ProjectNames,
  routine: Routine,
  attach: (project: string, conversation: string, folder: string) => void,
) {
  const folder = await terminalFolder(names.key);
  if (!folder) throw new Error("This project has no folder here.");
  const text =
    kind === "brief"
      ? await briefText(names, routine)
      : await wrapText(names, routine);
  const conversation = randomUUID();
  // Heard before it starts: its first events come before start answers.
  attach(names.key, conversation, folder);
  const engine = await assistantBridge().startRun(
    names.key,
    conversation,
    folder,
    text,
    {
      ...ROUTINE_SETTINGS,
      ...(kind === "brief"
        ? { model: BRIEF_MODEL, effort: "low" }
        : { model: WRAP_MODEL, effort: "medium" }),
      // NOTE: Supervised, so every write asks and the routine runner's
      // read-only guard can refuse it (FE-234/D7a); Full access never asks.
      permission: "manual",
    },
  );
  await registerAgentSession(names.key, "claude", conversation, folder).catch(
    () => {},
  );
  await nameConversation(
    "claude",
    conversation,
    `Routine: ${routine.name}`.slice(0, 120).trim(),
  ).catch(() => {});
  return engine;
}

/**
 * After a report: its process ends; a brief that had nothing to say, and
 * every wrap, archives its conversation.
 */
async function tidyReport(
  key: string,
  conversation: string,
  archive: boolean,
): Promise<void> {
  await assistantBridge()
    .closeRun(key, conversation)
    .catch(() => {});
  if (!archive) return;
  const folder = await terminalFolder(key);
  if (!folder) return;
  await archiveAgentTranscript(
    agentHomeDir(),
    folder,
    "claude",
    conversation,
    runCodex,
    sessionStore(),
  ).catch((cause: unknown) =>
    console.warn("Unable to archive a report's conversation", cause),
  );
}

/** The routines' side of the rhythm: the brief's and the wrap's own sessions. */
export const rhythmRoutines: BuiltinRoutines = {
  owns: (routine) => assistantRoutineKind(routine.id) !== null,
  permanent: true,

  async start(routine, _runId, attach) {
    const kind = assistantRoutineKind(routine.id);
    if (!kind) throw new Error("That routine is not the Assistant's.");
    const names = await namesOf(routine.project);
    await assistantLeadOf(names.key);
    return startReport(kind, names, routine, attach);
  },

  notice(routine, answer) {
    return assistantRoutineKind(routine.id) === "wrap"
      ? wrapSummary(answer)
      : answer;
  },

  // NOTE: The run's own conversation is archived when it ends: its
  // notification opens the Assistant's chat, or is not sent without one.
  async noticeTarget(routine) {
    const { key } = await namesOf(routine.project);
    return assistantConversationOf(key);
  },

  ended(routine, run) {
    const kind = assistantRoutineKind(routine.id);
    const key = run.project;
    if (!kind || !key) return;
    const ok = run.status === "succeeded" || run.status === "nothing_to_report";
    const silent = run.status === "nothing_to_report";
    const ref = run.conversation ? { conversation: run.conversation } : null;
    const at = Date.now();
    if (kind === "brief") {
      if (ok) setStateTime(key, "briefAt", at);
      if (run.conversation)
        void tidyReport(key, run.conversation, silent).catch(() => {});
      if (silent) return;
      if (!ok) {
        recordActivity(
          key,
          "brief",
          `The morning brief ${run.status.replace("_", " ")}`,
          ref,
          at,
        );
        return;
      }
      // NOTE: The chat has no path to show a message without a model turn,
      // so the summary is the Assistant's activity entry the chat draws.
      // With no Assistant conversation there is nobody to post to: the
      // summary stays in the run's record and the Inbox notification.
      const summary = reportLines(run.answer);
      void assistantConversationOf(key)
        .then((own) => {
          if (own && summary) recordActivity(key, "brief", summary, ref, at);
        })
        .catch(() => {});
      return;
    }
    if (run.conversation)
      void tidyReport(key, run.conversation, true).catch(() => {});
    // NOTE: A wrap with nothing that lasts answers NOTHING_TO_REPORT: no day
    // is closed and nothing is written or posted.
    if (silent) return;
    if (!ok) {
      recordActivity(
        key,
        "wrap",
        `The evening wrap ${run.status.replace("_", " ")}`,
        ref,
        at,
      );
      return;
    }
    void closeDay(key, run.answer, ref, at).catch((cause: unknown) =>
      console.warn("Unable to close the Assistant's day", cause),
    );
  },
};

/**
 * What a wrap that spoke leaves (BE-37): its facts appended to the
 * Assistant's notes, unless the user turned them off; the handoff as a day
 * marker on the Assistant's conversation; its summary as a `brief` entry,
 * when the Assistant has a conversation to show it in.
 */
async function closeDay(
  key: string,
  answer: string,
  ref: { conversation: string } | null,
  at: number,
): Promise<void> {
  const facts = parseFacts(answer);
  const handoff = parseHandoff(answer);
  const summary = wrapSummary(answer);
  const lead = await assistantLeadOf(key).catch(() => null);
  if (facts && lead && remembersOn(lead))
    await conductorMemory
      .appendNotes(key, lead.id, facts)
      .catch((cause: unknown) => {
        console.warn("The evening wrap could not save to memory", cause);
        recordActivity(
          key,
          "wrap",
          String(cause).includes("more than")
            ? "The evening wrap could not save today's facts: the Assistant's notes are full. Shorten them in its settings."
            : "The evening wrap could not save today's facts to the Assistant's memory.",
          null,
          at,
        );
      });
  if (!facts && !handoff && !summary) {
    recordActivity(
      key,
      "wrap",
      "The evening wrap ended without a handoff",
      null,
      at,
    );
    return;
  }
  const own = await assistantConversationOf(key).catch(() => null);
  addDay(key, { at, conversation: own, handoff });
  if (own && summary) recordActivity(key, "brief", summary, ref, at);
}
