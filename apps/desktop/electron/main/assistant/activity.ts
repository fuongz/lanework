// What the project Assistant does on its own, as it happens (FE-206): the
// activity log's writers.
//
// - Its control calls that start or hand off work (`onConductorCall`):
//   sessions and chains started, conductors messaged, requests answered,
//   paid steps continued; conductors reset, refreshed, stopped or edited
//   (BE-21).
// - Its own tool calls that the policy gates (commit, push, release, a card
//   moved to done), once each finished without an error.
// - A proposal it made, once its turn ends with one ready.
// - A change of its policy.
// The answers given through its page and its daily rhythm are recorded
// where they happen (`index.ts`, `rhythm.ts`).
import {
  type ActivityKind,
  type AssistantEvent,
  assistantChannels,
  isDoneStatus,
  SET_STATUS_TOOL,
} from "../../../shared/assistant";
import type { SessionResults } from "../../../shared/conductor-sessions";
import type { ConversationEvent, ToolCall } from "../../../shared/conversation";
import { latestReadyProposal } from "../../../shared/orchestration-proposals";
import {
  assistantBridge,
  type ConductorCallDone,
  onConductorCall,
  onConversationEvent,
} from "../conversation";
import { onBroadcast } from "../ipc";
import { actionOfTool } from "./attention";
import { isAssistantConversation, namesOf } from "./project";
import { recordActivity } from "./store";

/** Tool calls already recorded, by id; the oldest go first. */
const seenCalls = new Set<string>();
const SEEN_MAX = 1000;
/** The last proposal recorded per project, by id. */
const lastProposal = new Map<string, string>();
/** `project\0head` of the Assistant's conversation seen running a turn. */
const running = new Set<string>();

function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Record one of the Assistant's control calls, when it is worth a line. */
async function onCall(done: ConductorCallDone): Promise<void> {
  const { project, conversation, call, result } = done;
  if (!conversation) return;
  const head = assistantBridge().headOf(conversation);
  if (!(await isAssistantConversation(project, head))) return;
  const ref = { conversation: head };
  switch (call.action) {
    case "sessions.start": {
      const out = result as { sessionId: string; title: string };
      recordActivity(
        project,
        "session_started",
        `Started a session: ${out.title}`,
        {
          ...ref,
          session: out.sessionId,
        },
      );
      return;
    }
    case "sessions.send": {
      const input = call.input as { sessionId: string };
      recordActivity(project, "message", "Sent a session a follow-up", {
        ...ref,
        session: input.sessionId,
      });
      return;
    }
    case "sessions.answer": {
      const out = result as {
        sessionId: string;
        title: string;
        allow: boolean;
      };
      recordActivity(
        project,
        out.allow ? "approved" : "denied",
        `${out.allow ? "Allowed" : "Denied"} a request of ${out.title}`,
        { ...ref, session: out.sessionId },
      );
      return;
    }
    case "chain.start": {
      const input = call.input as { title: string };
      const out = result as { chainId: string };
      recordActivity(
        project,
        "chain_started",
        `Started a chain: ${input.title}`,
        {
          ...ref,
          chainId: out.chainId,
        },
      );
      return;
    }
    case "chain.continue": {
      const out = result as { chainId: string; title: string };
      recordActivity(project, "approved", `Continued the chain ${out.title}`, {
        ...ref,
        chainId: out.chainId,
      });
      return;
    }
    case "conversations.message": {
      const input = call.input as { text: string; summary?: string };
      const out = result as {
        name: string;
        to: string;
        started?: true;
        conversation?: string;
      };
      // BE-17/D9: a conductor the Assistant started itself says so, with
      // the new conversation as its link.
      recordActivity(
        project,
        "delegated",
        `${out.started ? `Started ${out.name} and messaged it` : `Messaged ${out.name}`}: ${cut(input.summary || input.text, 160)}`,
        { conversation: out.conversation ?? out.to },
      );
      return;
    }
    // BE-21: the Assistant managing a conductor, one line per call.
    case "conductors.reset": {
      const out = result as SessionResults["conductors.reset"];
      if (out.wrapUp && out.conversation)
        recordActivity(
          project,
          "refresh",
          `Wrapped up ${out.name} and started fresh`,
          { conversation: out.conversation },
        );
      else
        recordActivity(
          project,
          "reset",
          `Reset ${out.name}`,
          out.previous ? { conversation: out.previous } : ref,
        );
      return;
    }
    case "conductors.stop": {
      const out = result as SessionResults["conductors.stop"];
      recordActivity(
        project,
        "stop",
        out.session
          ? `Stopped a session of ${out.name}`
          : `Stopped ${out.name}`,
        out.session ? { ...ref, session: out.session } : ref,
      );
      return;
    }
    case "conductors.update": {
      const out = result as SessionResults["conductors.update"];
      recordActivity(
        project,
        "edit",
        `Edited ${out.name}: ${out.changed.length ? out.changed.join(", ") : "nothing changed"}`,
        ref,
      );
      return;
    }
    default:
      return;
  }
}

/** A finished Bash or board call the policy gates, as an activity kind. */
function gatedKind(call: ToolCall): ActivityKind | null {
  if (call.tool === SET_STATUS_TOOL) {
    try {
      const input = JSON.parse(call.input) as { status?: unknown };
      return isDoneStatus(input.status) ? "card_moved" : null;
    } catch {
      return null;
    }
  }
  switch (actionOfTool(call.tool, call.input)) {
    case "commit":
      return "commit";
    case "push":
      return "push";
    case "release":
      return "release";
    default:
      return null;
  }
}

/** A card's task id from a `set_status` input, when it names one. */
function cardOf(input: string): string | undefined {
  try {
    const raw = JSON.parse(input) as Record<string, unknown>;
    for (const key of ["task_id", "taskId", "card", "id", "review_id"])
      if (typeof raw[key] === "string") return raw[key] as string;
  } catch {
    // Not JSON: no card named.
  }
  return undefined;
}

async function onTurn(
  project: string,
  head: string,
  calls: ToolCall[],
): Promise<void> {
  const fresh = calls.filter(
    (call) => call.output !== null && !call.error && !seenCalls.has(call.id),
  );
  if (!fresh.length) return;
  if (!(await isAssistantConversation(project, head))) return;
  for (const call of fresh) {
    seenCalls.add(call.id);
    if (seenCalls.size > SEEN_MAX)
      seenCalls.delete(seenCalls.values().next().value as string);
    const kind = gatedKind(call);
    if (!kind) continue;
    const card = kind === "card_moved" ? cardOf(call.input) : undefined;
    recordActivity(project, kind, cut(call.summary || call.tool, 200), {
      conversation: head,
      ...(card ? { card } : {}),
    });
  }
}

/** The Assistant's turn ended: a proposal it made now is recorded once. */
async function onTurnEnd(project: string, head: string): Promise<void> {
  if (!(await isAssistantConversation(project, head))) return;
  const read = await assistantBridge()
    .read(project, head)
    .catch(() => null);
  if (!read) return;
  const id = latestReadyProposal(read.turns);
  if (!id || lastProposal.get(project) === id) return;
  lastProposal.set(project, id);
  recordActivity(project, "proposal", "Proposed a plan for several workers", {
    conversation: head,
    runId: id,
  });
}

function onEvent(event: ConversationEvent): void {
  if (typeof event.conversation !== "string") return;
  let head: string;
  try {
    head = assistantBridge().headOf(event.conversation);
  } catch {
    return;
  }
  if (event.type === "turn" && event.turn.role === "assistant") {
    const calls = event.turn.blocks.flatMap((block) =>
      block.type === "tools" ? block.calls : [],
    );
    if (calls.length)
      void onTurn(event.project, head, calls).catch(() => undefined);
    return;
  }
  if (event.type !== "state") return;
  const key = `${event.project}\0${head}`;
  const state = event.engine.state;
  if (state === "running" || state === "starting") running.add(key);
  else if (state === "idle" && running.delete(key))
    void onTurnEnd(event.project, head).catch(() => undefined);
  else if (state !== "idle") running.delete(key);
}

/** Start recording. Once per run. */
export function startActivity(): void {
  onConductorCall((done) => void onCall(done).catch(() => undefined));
  onConversationEvent(onEvent);
  onBroadcast((channel, payload) => {
    if (channel !== assistantChannels.changed) return;
    const event = payload as AssistantEvent;
    // NOTE: The policy is named by the project's slug; the log by its key.
    if (event?.what === "policy")
      void namesOf(event.project)
        .then(({ key }) =>
          recordActivity(key, "policy_changed", "The autonomy policy changed"),
        )
        .catch(() => undefined);
  });
}
