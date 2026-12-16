// A phone's message to a conductor's conversation, wrapped in main (BE-42
// slice 6). The page wraps its own sends in the renderer
// (`conversation-view.tsx` `send`); a phone sends bare text, so main builds
// the same `conductorTurn` for it.
//
// NOTE: Nothing here imports Electron. The caller reads the parts (lead,
// memory, roots, connectors, profile) and the thread's turns; this decides
// the previous context, wraps, and remembers what it sent.
//
// NOTE: Main has no page `sent` queue. `createPhoneTurns` keeps its role: the
// context the last phone-sent turn of a conversation carried, until the
// transcript holds that turn (matched by its envelope id). A second message
// sent before the first landed then sends the reminder, never the rules
// again. The page's own sends are not seen here: they land in the
// transcript, which the next read finds.
//
// NOTE: A phone never writes an envelope. `isEnvelope` is the one test, used
// by the gateway (which refuses with `invalid`) and by the chat's bridge
// (which will not hand such text to a conversation).
import type { AssistantProfile } from "../../../shared/assistant-profile";
import {
  compactedSinceRules,
  conductorTurn,
  lastConductorContext,
  lastContextFiles,
} from "../../../shared/conductor-prompt";
import type { ConductorMemory } from "../../../shared/conductor-sessions";
import type { ConversationAgent, Turn } from "../../../shared/conversation";
import type { TeamLead } from "../../../shared/orchestration";
import {
  CONDUCTOR_OPEN,
  readConductorEnvelope,
  readEnvelope,
} from "../../../shared/orchestration-proposals";

/** Whether `text` is already a Lanework envelope: a phone may not send one. */
export function isEnvelope(text: string): boolean {
  // NOTE: The readers want an exact shape; an almost one is refused too, so a
  // phone cannot probe for the shape that slips by.
  const head = text.trimStart();
  return (
    head.startsWith(CONDUCTOR_OPEN) ||
    head.startsWith("<lanework_orchestrate") ||
    readEnvelope(text) !== null ||
    readConductorEnvelope(text) !== null
  );
}

/** What one wrap is built from. */
export interface PhoneTurnInput {
  typed: string;
  /** The conductor, its context files as they are now. */
  lead: TeamLead;
  agent: ConversationAgent;
  cwd: string | null;
  others: readonly string[];
  memory: ConductorMemory | null;
  connectors: readonly string[];
  profile: AssistantProfile | null;
  /** The whole thread's turns: what the transcript holds now. */
  turns: readonly Turn[];
}

export interface PhoneTurns {
  /**
   * `input.typed` as a conductor's turn, and how to forget it when the send
   * fails (a send that did not go carried no rules).
   */
  wrap(key: string, input: PhoneTurnInput): { text: string; undo: () => void };
  /** Run `work` after the earlier ones of `key`, so the memo is read in order. */
  serial<T>(key: string, work: () => Promise<T>): Promise<T>;
}

export function createPhoneTurns(max = 64): PhoneTurns {
  const memo = new Map<string, { id: string; context: string }>();
  const chain = new Map<string, Promise<unknown>>();
  return {
    wrap(key, input) {
      if (isEnvelope(input.typed))
        throw new Error("A phone sends plain text only.");
      let pending = memo.get(key);
      // The transcript holds it now: the turns settle the context.
      if (
        pending &&
        input.turns.some(
          (turn) =>
            turn.role === "user" &&
            readConductorEnvelope(turn.text)?.id === pending?.id,
        )
      ) {
        memo.delete(key);
        pending = undefined;
      }
      const text = conductorTurn(
        input.typed,
        input.lead,
        input.agent,
        input.cwd,
        pending?.context ??
          // A compaction since the rules went in may have summarised them
          // away: no context sends them again, once.
          (compactedSinceRules(input.turns)
            ? null
            : lastConductorContext(input.turns)),
        input.memory,
        input.others,
        input.connectors,
        null,
        lastContextFiles(input.turns),
        null,
        input.profile,
      );
      const sent = readConductorEnvelope(text);
      const before = pending;
      if (sent) {
        memo.delete(key);
        memo.set(key, { id: sent.id, context: sent.context });
        if (memo.size > max) memo.delete(memo.keys().next().value as string);
      }
      return {
        text,
        undo: () => {
          if (!sent || memo.get(key)?.id !== sent.id) return;
          if (before) memo.set(key, before);
          else memo.delete(key);
        },
      };
    },
    serial(key, work) {
      const turn = (chain.get(key) ?? Promise.resolve()).then(work, work);
      const tail = turn.then(
        () => undefined,
        () => undefined,
      );
      chain.set(key, tail);
      void tail.then(() => {
        if (chain.get(key) === tail) chain.delete(key);
      });
      return turn;
    },
  };
}
