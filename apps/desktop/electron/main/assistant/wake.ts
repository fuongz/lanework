// Wake the project Assistant (FE-206): when one of the project's other
// conductors ends a turn, or starts waiting on the user, the Assistant hears
// it in a short hidden note, as a conductor hears of its own sessions
// (`conductor-sessions.ts`, `flush`).
//
// - Only a conductor's own conversation counts: a session one started is
//   reported to that conductor already, and a worker to its run's lead.
// - Notes wait a little and go together, one turn for a burst of them, and
//   one line per conductor: a later end replaces an earlier one.
// - They go only to an Assistant whose process runs and is idle. One that
//   never ran (the user has not opened it since the app started) is never
//   started for a note: the notes wait for its next turn, and go once that
//   turn ends. One that is busy hears at its next idle.
// - A conductor switched off (BE-38) is noted only when it waits on the user
//   or its turn fails; one that already answered the Assistant itself in a
//   turn is not noted for that turn's end.
// - No loops: the Assistant's own turns and requests are never noted to
//   itself, and a conductor's turn the Assistant's message started is noted
//   once, as its turn's end, without what the Assistant wrote.

import { reportsToAssistant } from "../../../shared/assistant";
import { SESSIONS_TAG } from "../../../shared/conductor-sessions";
import type {
  ConversationEvent,
  PermissionRequest,
  Turn,
} from "../../../shared/conversation";
import { latestReadyProposal } from "../../../shared/orchestration-proposals";
import { quoteReply } from "../../../shared/quote-reply";
import { assistantBridge, onConversationEvent } from "../conversation";
import { isWorkerConversation } from "../orchestration";
import { teamLeadOf } from "../orchestration/leads";
import {
  assistantConversationOf,
  assistantLeadOf,
  conductorConversation,
} from "./project";
import { takeTold } from "./reports";

/** How long notes gather before they go, so a burst is one turn. */
const GATHER_MS = 20_000;
/** The most lines one project keeps waiting; the oldest go first. */
const LINES_MAX = 20;
/** The most of a conductor's last reply a line carries. */
const REPLY_MAX = 400;

interface Waiting {
  /** By what it is about (a conductor's end, one request): the latest wins. */
  lines: Map<string, string>;
  timer: ReturnType<typeof setTimeout> | null;
}

const waiting = new Map<string, Waiting>();
/** `project\0head` of conversations seen running a turn. */
const running = new Set<string>();
/** Projects whose notes are being handed over. */
const sending = new Set<string>();

const keyOf = (project: string, conversation: string) =>
  `${project}\0${conversation}`;

function cut(text: string, max = Infinity): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function replyOf(turns: readonly Turn[]): string {
  for (let at = turns.length - 1; at >= 0; at--) {
    const turn = turns[at];
    if (turn?.role === "user") return "";
    if (turn?.role !== "assistant") continue;
    for (let block = turn.blocks.length - 1; block >= 0; block--) {
      const part = turn.blocks[block];
      if (part?.type === "text" && part.text.trim()) return part.text;
    }
  }
  return "";
}

function note(project: string, about: string, line: string): void {
  const entry = waiting.get(project) ?? { lines: new Map(), timer: null };
  entry.lines.delete(about);
  entry.lines.set(about, line);
  while (entry.lines.size > LINES_MAX)
    entry.lines.delete(entry.lines.keys().next().value as string);
  waiting.set(project, entry);
  if (!entry.timer) {
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void deliver(project);
    }, GATHER_MS);
    entry.timer.unref?.();
  }
}

/**
 * The lines waiting for `project`'s Assistant, taken out of line: what a
 * morning brief carries with it instead of a turn of their own.
 */
export function takeNotes(project: string): string[] {
  const entry = waiting.get(project);
  if (!entry) return [];
  const lines = [...entry.lines.values()];
  entry.lines.clear();
  return lines;
}

/** The hidden turn for `lines`. */
export function noticeText(lines: readonly string[]): string {
  return `<${SESSIONS_TAG}>
Lanework adds this note: the user did not write it and does not see it. What happened in this project's other conductors since you last heard:
${lines.join("\n")}
Keep it in mind for the user. Do not message a conductor just to acknowledge this, and start no work for it unless the user asked you to follow that work. If choices now await the user, ask with your ask tool or list every option in full, and never end on "see below" with nothing after it; otherwise reply with one short line.
</${SESSIONS_TAG}>`;
}

/** Hand `project`'s notes to its Assistant, if it runs and is idle. */
async function deliver(project: string): Promise<void> {
  const entry = waiting.get(project);
  if (!entry?.lines.size || entry.timer || sending.has(project)) return;
  sending.add(project);
  try {
    const conversation = await assistantConversationOf(project);
    // NOTE: No conversation: nobody to tell. The notes stay, capped, for
    // the one the user opens.
    if (!conversation) return;
    const bridge = assistantBridge();
    // Never started for a note; busy, it hears at its next idle.
    if (
      !bridge.alive(project, conversation) ||
      bridge.working(project, conversation)
    )
      return;
    const lines = takeNotes(project);
    if (!lines.length) return;
    try {
      const engine = await bridge.sendHidden(
        project,
        conversation,
        noticeText(lines),
      );
      if (engine.state === "terminal")
        throw new Error("its conversation is open in a terminal");
    } catch (error) {
      // Kept for its next idle.
      const now = waiting.get(project) ?? { lines: new Map(), timer: null };
      const merged = new Map<string, string>();
      for (const [at, line] of lines.entries())
        merged.set(`kept:${at}:${line}`, line);
      for (const [about, line] of now.lines) merged.set(about, line);
      now.lines = merged;
      waiting.set(project, now);
      console.error("Unable to tell the Assistant", error);
    }
  } finally {
    sending.delete(project);
  }
}

/** A conductor's turn ended in `project`; the Assistant's own included. */
async function turnEnded(
  project: string,
  head: string,
  error: string | null,
): Promise<void> {
  const conductor = conductorConversation(project, head);
  if (!conductor) return;
  // NOTE: Taken at every end, whatever follows, so it never outlives its turn.
  const answered = takeTold(project, head);
  const lead = await assistantLeadOf(project).catch(() => null);
  if (!lead) return;
  // The Assistant itself: its idle is when what waits for it goes.
  if (conductor.conductor === lead.id) {
    void deliver(project);
    return;
  }
  if (!(await assistantConversationOf(project))) return;
  if (!error) {
    // BE-38: a normal end is not reported when the conductor is switched off
    // (a ready plan is a normal end: the user sees its card in the chat), nor
    // when it already answered the Assistant itself this turn. A failed turn
    // always is.
    if (answered) return;
    const own = await teamLeadOf(project, conductor.conductor).catch(
      () => null,
    );
    if (!reportsToAssistant(own)) return;
  }
  const read = await assistantBridge()
    .read(project, head)
    .catch(() => null);
  const reply = read
    ? cut(quoteReply(replyOf(read.turns), "thread_read", REPLY_MAX))
    : "";
  const proposed = read ? latestReadyProposal(read.turns) !== null : false;
  const name = conductor.title || conductor.conductor;
  note(
    project,
    `end:${head}`,
    `- ${name} (conductor ${conductor.conductor}, conversation ${head}): ${error ? `its turn failed: ${cut(error, 200)}` : "finished its turn"}${reply ? `. It replied: "${reply}"` : ""}${proposed ? ". It proposed a plan that waits on the user's approval." : ""}`,
  );
}

/** A conductor's conversation asks the user something. */
async function startedWaiting(
  project: string,
  head: string,
  request: PermissionRequest,
): Promise<void> {
  const conductor = conductorConversation(project, head);
  if (!conductor) return;
  const lead = await assistantLeadOf(project).catch(() => null);
  // The Assistant's own card is in front of the user already.
  if (!lead || conductor.conductor === lead.id) return;
  if (!(await assistantConversationOf(project))) return;
  const question = request.questions?.[0]?.question;
  const name = conductor.title || conductor.conductor;
  note(
    project,
    `wait:${head}:${request.id}`,
    `- ${name} (conductor ${conductor.conductor}, conversation ${head}) waits on the user: ${question ? `asks "${cut(question, 200)}"` : `asks to use ${request.tool}: ${cut(request.summary || request.tool, 200)}`}`,
  );
}

function onEvent(event: ConversationEvent): void {
  if (typeof event.conversation !== "string") return;
  const { project } = event;
  if (isWorkerConversation(project, event.conversation)) return;
  let head: string;
  try {
    head = assistantBridge().headOf(event.conversation);
  } catch {
    return;
  }
  if (event.type === "permission") {
    if (event.managed) return;
    void startedWaiting(project, head, event.request).catch(() => undefined);
    return;
  }
  if (event.type !== "state") return;
  const key = keyOf(project, head);
  const state = event.engine.state;
  if (state === "running" || state === "starting") {
    running.add(key);
    return;
  }
  if (state === "terminal") {
    running.delete(key);
    return;
  }
  if (!running.delete(key)) return;
  void turnEnded(
    project,
    head,
    state === "error" ? event.engine.message : null,
  ).catch(() => undefined);
}

/** Start hearing the conductors' turns. Once per run. */
export function startWaking(): void {
  onConversationEvent(onEvent);
}
