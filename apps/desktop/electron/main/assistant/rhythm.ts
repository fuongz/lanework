// The project Assistant's day (FE-206): a morning brief and an evening wrap,
// two built-in routines per project.
//
// - Each is a routine of the project (`routines/`), under a fixed id
//   (`assistantRoutineId`): the Routines page lists it, runs it by hand and
//   turns it off, but never deletes it. Its schedule IS the stored rhythm:
//   `getRhythm` reads it back from the routine, `setRhythm` reschedules it.
// - A run goes into the Assistant's own conversation as a hidden turn, not
//   a fresh one; with no conversation yet (never opened) the run fails and
//   says so. Notes waiting for the Assistant (`wake.ts`) ride along.
// - The brief asks for: what finished since the last brief, the attention
//   list, high-priority To-Do cards, pull requests, account quota and three
//   tasks proposed for today.
// - The wrap is the conductor's Wrap up (FE-178/D1), same contract: the
//   Assistant appends to its memory with memory_append, then replies with
//   only a `<lanework_handoff>` block. Its end closes the day: a marker with
//   the handoff (`assistant_days`), and a `wrap` activity entry naming the
//   conversation, which the chat draws as a day divider.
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
} from "../../../shared/assistant";
import { SESSIONS_TAG } from "../../../shared/conductor-sessions";
import { DEFAULT_SETTINGS } from "../../../shared/conversation";
import type {
  Routine,
  RoutineInput,
  RoutineSchedule,
} from "../../../shared/routines";
import { assistantBridge } from "../conversation";
import { terminalFolder } from "../projects";
import {
  type BuiltinRoutines,
  provideRoutine,
  rescheduleRoutine,
  routineById,
} from "../routines";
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
  recordActivity,
  setStateTime,
  stateOf,
} from "./store";
import { takeNotes } from "./wake";

/** The most a handoff may hold, as the conductor's Wrap up (FE-178). */
const HANDOFF_MAX = 1500;
const HANDOFF_OPEN = "<lanework_handoff>";
const HANDOFF_CLOSE = "</lanework_handoff>";
/** How late a missed slot still runs: a laptop opened at 10 still briefs. */
const GRACE_MINUTES: Record<AssistantRhythmKind, number> = {
  brief: 180,
  wrap: 240,
};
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
    settings: DEFAULT_SETTINGS,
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
Lanework adds this note: the user did not write it. It is this project's scheduled morning brief (a built-in routine). Text the user their brief now, in your voice, the way a friend who runs their project would: an opener of a few words, then three to five short lines on what matters most, then one nudge (the one thing to do first, and why). No headings and no numbered sections; a short list only when there really are several items. Skip whatever has nothing worth saying, and say so in a few words when the whole day is quiet.
Look at, in this order of weight:
- What waits on the user: the attention list below, most urgent first.
- What finished since the last brief (${iso(briefAt)}): what the project's conductors and their sessions did (conversations_list, thread_read, sessions_list, memory_read), and what you did on your own (below).
- The high-priority To-Do cards not started (board_summary).
- Open pull requests that need the user, from the list below and the board.
- Accounts near their quota (models_list).
- What you would do today: at most three things, each with why. Your memory of the user (memory_read) makes the best nudges: a task they keep putting off, a habit you know.
Only read for this brief: start no session, chain or message.
What you did on your own since the last brief:
${lines(done.map((entry) => `- ${new Date(entry.at).toISOString()} ${entry.kind}: ${entry.summary}`))}
Waiting on the user now:
${lines(waiting.map((item) => `- [${item.kind}] ${item.title}`))}
${notes.length ? `What the other conductors did since you last heard:\n${notes.join("\n")}\n` : ""}${userNotes("brief", routine)}</${SESSIONS_TAG}>`;
}

function wrapText(routine: Routine): string {
  return `<${SESSIONS_TAG}>
Lanework adds this note: the user did not write it. It is this project's scheduled evening wrap (a built-in routine): close the day so tomorrow's conversation stays cheap.
First append to your memory with memory_append the durable lessons, decisions, conventions and open threads from today: at most 8 short lines, nothing your memory already has. Then reply with only ${HANDOFF_OPEN}...${HANDOFF_CLOSE}, holding at most ${HANDOFF_MAX} characters of plain text (no Markdown): the goals, where each stands, open threads, the next step, and the key files. Nothing before or after it.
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

/** The routines' side of the rhythm: run in the Assistant's conversation. */
export const rhythmRoutines: BuiltinRoutines = {
  owns: (routine) => assistantRoutineKind(routine.id) !== null,
  permanent: true,

  async start(routine, _runId, attach) {
    const kind = assistantRoutineKind(routine.id);
    if (!kind) throw new Error("That routine is not the Assistant's.");
    const names = await namesOf(routine.project);
    await assistantLeadOf(names.key);
    const conversation = await assistantConversationOf(names.key);
    if (!conversation)
      throw new Error(
        "The Assistant has no conversation yet. Open it once; its routines run there.",
      );
    const folder = await terminalFolder(names.key);
    if (!folder) throw new Error("This project has no folder here.");
    const text =
      kind === "brief" ? await briefText(names, routine) : wrapText(routine);
    attach(names.key, conversation, folder);
    return assistantBridge().sendHidden(names.key, conversation, text);
  },

  ended(routine, run) {
    const kind = assistantRoutineKind(routine.id);
    const key = run.project;
    if (!kind || !key) return;
    const ok = run.status === "succeeded" || run.status === "nothing_to_report";
    const ref = run.conversation ? { conversation: run.conversation } : null;
    const at = Date.now();
    if (kind === "brief") {
      if (ok) setStateTime(key, "briefAt", at);
      recordActivity(
        key,
        "brief",
        ok
          ? "Wrote the morning brief"
          : `The morning brief ${run.status.replace("_", " ")}`,
        ref,
        at,
      );
      return;
    }
    const handoff = ok ? parseHandoff(run.answer) : null;
    if (handoff) {
      addDay(key, { at, conversation: run.conversation, handoff });
      // NOTE: The day divider the chat draws: kind `wrap`, the conversation
      // in `ref`, `at` the time the day closed.
      recordActivity(
        key,
        "wrap",
        "Closed the day: memory saved, handoff written",
        ref,
        at,
      );
    } else
      recordActivity(
        key,
        "wrap",
        ok
          ? "The evening wrap ended without a handoff"
          : `The evening wrap ${run.status.replace("_", " ")}`,
        null,
        at,
      );
  },
};
