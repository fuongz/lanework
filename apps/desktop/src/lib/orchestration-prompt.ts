// `/orchestrate` as text (FE-87): the planning prompt the lead is sent, the
// envelope that marks it in the transcript, and the lead's proposal read back
// out of its reply.
//
// NOTE: The proposal is never kept anywhere but the transcript. The card is
// derived from the planning turn and the reply after it, so a reload, a
// second window or a restart all draw the same card, and a half-written reply
// never becomes a run (it stays `planning` until the turn closes).
//
// A team lead (FE-88) is named in the envelope by id, so a reload knows
// which preset planned it; an envelope without one is FE-87's, unchanged.
//
// A conductor's own conversation (FE-95) wraps every message the user sends
// in `<lanework_conductor>`: who it is and when to delegate, the first time
// and again whenever that changes. It answers small things itself; for
// substantial work it replies with a proposal, read here the same way.
//
// A conductor's context files (FE-96) go along as a list of paths, never
// their contents: it reads them itself, so it sees them as they are now. The
// caller drops the ones that are gone (`withLiveContext`) and marks folders
// with a trailing `/`. The list has its own half of the fingerprint (FE-178):
// a changed list sends only what was added and removed, not the rules.
//
// A conductor's memory of the project (FE-128) goes along with the rules,
// never with the one-line reminder: its notes, the ledger of the sessions
// it started and the runs it led (FE-131). It is not in the fingerprint, or
// every ledger write would send the rules again; the conductor reads it fresh
// with `memory.read`.
//
// The project's Assistant (FE-206) is a conductor with its own opening
// rules: the user's personal assistant, which routes work to the conductor
// whose role fits and follows the project's autonomy policy, sent as text
// with the rules. The policy is in the fingerprint, so a change resends them.
//
// OpenCode (FE-105/D5) may be a task's worker, never the lead: its models are
// in the catalog as `provider/model` ids, and one the page has not listed yet

import {
  AiChipIcon,
  Brain02Icon,
  FlashIcon,
  Flowchart01Icon,
  Idea01Icon,
  Layers01Icon,
  MagicWand01Icon,
  Robot02Icon,
  Shield01Icon,
  SparklesIcon,
  Target02Icon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";
import type { Turn } from "#/../shared/conversation";
import {
  LEAD_REF_PATTERN,
  type LeadIcon,
  type TeamLead,
} from "#/../shared/orchestration";
import {
  PROPOSAL_OPEN,
  PROPOSAL_TAG,
  readConductorEnvelope,
  readEnvelope,
} from "#/../shared/orchestration-proposals";

// NOTE: The prompts themselves live in shared/ (BE-17/D4), so main builds a
// conductor's first turn the same way when the Assistant starts it; the
// page's callers keep importing them from here.
export {
  compactedSinceRules,
  conductorContext,
  conductorTurn,
  DEFAULT_MAX_WORKERS,
  HANDOFF_MAX,
  lastConductorContext,
  lastContextFiles,
  parseHandoff,
  pendingConductorContext,
  planningPrompt,
  proposalId,
  repairPrompt,
  wrapUpPrompt,
} from "#/../shared/conductor-prompt";

// NOTE: Reading a proposal back out of a transcript lives in shared/, so
// main answers the rail's dot with the same reading the card uses; the
// page's callers keep importing it from here.
export {
  type CatalogEntry,
  type ConductorEnvelope,
  catalog,
  type DerivedProposal,
  deriveProposals,
  type Envelope,
  type ReadProposal,
  readConductorEnvelope,
  readEnvelope,
  readProposal,
  replyText,
  tiersAllowed,
} from "#/../shared/orchestration-proposals";

/** Each {@link LeadIcon}'s drawing, for the composer and the card. */
const LEAD_ICON_DATA = {
  Robot02Icon,
  Brain02Icon,
  Flowchart01Icon,
  Target02Icon,
  Shield01Icon,
  MagicWand01Icon,
  SparklesIcon,
  Wrench01Icon,
  Layers01Icon,
  Idea01Icon,
  FlashIcon,
  AiChipIcon,
} satisfies Record<LeadIcon, unknown>;

/** A team lead's icon, as `HugeiconsIcon` draws it. */
export function leadIcon(icon: LeadIcon | null | undefined) {
  return (icon && LEAD_ICON_DATA[icon]) || Robot02Icon;
}

/** Where a team lead comes from, as the composer and the card say it. */
export const LEAD_SOURCE_LABELS: Record<TeamLead["source"], string> = {
  personal: "Yours",
  repo: "This repo",
};

/**
 * `/orchestrate [@lead] <request>`, split.
 *
 * `lead` is the first token's id when it is `@` and a slug (`repo:<slug>`
 * for a project's own); the request is what follows. A first token that is `@` and no slug (`@src/app.tsx`) is
 * the request's, not a lead.
 */
export function splitLead(request: string): {
  lead: string | null;
  request: string;
} {
  const match = /^@(\S+)(?:\s+([\s\S]*))?$/.exec(request.trim());
  if (!match || !LEAD_REF_PATTERN.test(match[1] ?? ""))
    return { lead: null, request: request.trim() };
  return { lead: match[1] ?? null, request: (match[2] ?? "").trim() };
}

/**
 * `text` as the chat shows it: a planning prompt as the user's request, and
 * a reply's proposal JSON taken out, since the card below draws it.
 */
/**
 * What main adds around a turn and the chat never shows: a worker's rules
 * (`<lanework_assignment>`), main's notes to the lead
 * (`<lanework_orchestration>`) and to a conductor about its sessions
 * (`<lanework_sessions>`) and its chains (`<lanework_chains>`). Mirrors `HIDDEN_BLOCKS` in
 * `electron/main/orchestration/prompts.ts`.
 */
const RUNTIME_BLOCKS =
  /(?:\r?\n[ \t]*)*<(lanework_assignment|lanework_orchestration|lanework_sessions|lanework_chains)\b[^>]*>[\s\S]*?<\/\1>/g;

/**
 * What the user wrote, then the `@path` mentions of the files they attached,
 * as main writes them after an envelope: the chat draws each as a file badge,
 * as it does in a message with no envelope.
 */
function withAttached(request: string, attached: string): string {
  return [request.trim(), attached.trim()].filter(Boolean).join("\n\n");
}

export function visibleText(raw: string): string {
  const text = raw.includes("<lanework_")
    ? raw.replace(RUNTIME_BLOCKS, "").trim()
    : raw;
  const envelope = readEnvelope(text);
  if (envelope)
    return envelope.kind === "plan"
      ? withAttached(
          `/orchestrate ${envelope.lead ? `@${envelope.lead} ` : ""}${envelope.request}`,
          envelope.attached,
        )
      : "Asked the lead to fix its proposal.";
  const conductor = readConductorEnvelope(text);
  if (conductor) return withAttached(conductor.request, conductor.attached);
  if (!text.includes("<lanework_proposal>")) return text;
  return text.replace(PROPOSAL_TAG, "").replace(PROPOSAL_OPEN, "").trimEnd();
}

/** `turns` as the chat shows them (see {@link visibleText}). */
export function visibleTurns(turns: Turn[]): Turn[] {
  let changed = false;
  const next = turns.flatMap((turn): Turn[] => {
    if (turn.role === "user") {
      const text = visibleText(turn.text);
      // A turn that was only main's note to the lead shows as no message.
      // Antigravity logs such a note already stripped (empty text), as no
      // one can send an empty turn without an attachment (FE-229).
      if (!text.trim() && !turn.attachments.length) {
        changed = true;
        return [];
      }
      if (text === turn.text) return [turn];
      changed = true;
      return [{ ...turn, text }];
    }
    if (
      turn.role === "compaction" ||
      turn.role === "handoff" ||
      turn.role === "peer"
    )
      return [turn];
    if (
      !turn.blocks.some(
        (block) =>
          block.type === "text" && block.text.includes("<lanework_proposal>"),
      )
    )
      return [turn];
    changed = true;
    return [
      {
        ...turn,
        blocks: turn.blocks.map((block) =>
          block.type === "text"
            ? { ...block, text: visibleText(block.text) }
            : block,
        ),
      },
    ];
  });
  return changed ? next : turns;
}
