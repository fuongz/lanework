// The project Assistant's attention list (FE-206): everything in a project
// that waits on the user, and their answer to one item.
//
// Read fresh on every ask from where each kind already lives; nothing is
// copied or kept here but when a proposal was first seen:
// - permission and question cards: the chat's awaiting ledger (a session a
//   conductor manages is its conductor's, so it is left out; the Assistant
//   chat's own asks stay in, and the page tells them by `source.conversation`);
// - proposals awaiting approval: what the pages last sent
//   (`notifications/attention.ts`);
// - chains waiting on a paid step, a check's approval or more rounds, and a
//   conductor's `sessions.start` waiting on the user's Allow (FE-223);
// - pull requests new to the user or asking their review;
// - unread Inbox entries of the project (FE-200), but those that only
//   repeat a card or a pull request listed here already.
//
// Each item carries its strip group and `askedAt` (`attention-group.ts`).
//
// An answer goes through the very call the page's own control makes:
// `answerPermission`, `orchestration.approve`, `chain:approve-check`,
// `chain:stop`, the paid start's Allow, the Inbox's mark-read. See
// `resolveAttention`.
import {
  ASSISTANT_ACTION_RULES,
  ASSISTANT_ACTIONS,
  type AssistantAction,
  type AttentionItem,
  type AttentionResolution,
  actionOfRule,
} from "../../../shared/assistant";
import type { ChainInfo } from "../../../shared/conductor-chains";
import type { PaidStartInfo } from "../../../shared/conductor-sessions";
import type { PermissionAnswer } from "../../../shared/conversation";
import { parseProposal, WORKERS_MAX } from "../../../shared/orchestration";
import { deriveProposals } from "../../../shared/orchestration-proposals";
import { toolDisplayName } from "../../../shared/tool-names";
import { redact } from "../../hook/redact";
import { assistantBridge } from "../conversation";
import {
  dismissProposal,
  isDismissedProposal,
  pendingProposals,
} from "../notifications/attention";
import {
  listNotifications,
  markNotificationsRead,
} from "../notifications/history";
import { markPullSeen, pullsNeedingYou } from "../notifications/unseen-pulls";
import { orchestrationMain } from "../orchestration";
import { leadsMain } from "../orchestration/leads";
import { conductorConversationsIn, sessionTitleOf } from "../terminal";
import { withGroup } from "./attention-group";
import { conductorConversation, type ProjectNames } from "./project";

/** The longest tool input an item carries. */
const INPUT_MAX = 2000;
/** The most Inbox entries listed. */
const NOTIFICATIONS_MAX = 20;
/**
 * Inbox kinds another item already stands for: a card waiting (`input`) and
 * a new pull request (`pulls`).
 */
const REPEATS = new Set(["input", "pulls"]);
/**
 * A proposal's worker cap when its card was never edited: the card's own
 * default (`DEFAULT_MAX_WORKERS` in `src/lib/orchestration-prompt.ts`).
 */
const CARD_MAX_WORKERS = 3;

/** When each proposal was first listed, by id: its `createdAt`. */
const firstSeen = new Map<string, number>();

function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * The policy row a tool call falls under (FE-206), or null: its name as a
 * rule, else a Bash command a `Bash(<prefix>…)` rule names.
 */
export function actionOfTool(
  tool: string,
  input: string,
): AssistantAction | null {
  const named = actionOfRule(tool);
  if (named) return named;
  if (tool !== "Bash") return null;
  let command = "";
  try {
    const raw = JSON.parse(input) as { command?: unknown };
    if (typeof raw?.command === "string") command = raw.command.trim();
  } catch {
    return null;
  }
  if (!command) return null;
  for (const action of ASSISTANT_ACTIONS)
    for (const rule of ASSISTANT_ACTION_RULES[action]) {
      const match = /^Bash\((.+?)(?::\*|\*)\)$/.exec(rule);
      if (match?.[1] && command.startsWith(match[1])) return action;
    }
  return null;
}

/** The Assistant's conductor tools (BE-21), by MCP name: what each asks. */
const MANAGE_TOOLS: Record<string, (input: Record<string, unknown>) => string> =
  {
    mcp__lanework_control__conductors_reset: (input) =>
      input.wrapUp === true ? "wrap up and refresh" : "reset",
    mcp__lanework_control__conductors_stop: (input) =>
      typeof input.session === "string" ? "stop a session of" : "stop",
    mcp__lanework_control__conductors_update: () => "edit",
  };

/**
 * A permission card's title for one of the Assistant's conductor tools
 * (BE-21): what it asks to do and to whom; null for any other tool.
 */
function manageTitle(
  name: string,
  tool: string,
  input: string,
  leads: readonly { id: string; name: string }[],
  key: string,
): string | null {
  const verb = MANAGE_TOOLS[tool];
  if (!verb) return null;
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(input) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      raw = parsed as Record<string, unknown>;
  } catch {
    // Not JSON: the target goes unnamed.
  }
  const to = typeof raw.to === "string" ? raw.to : raw.id;
  const id =
    typeof to === "string"
      ? (conductorConversation(key, to)?.conductor ?? to)
      : null;
  const target =
    (id && leads.find((lead) => lead.id === id)?.name) || "a conductor";
  return `${name} asks to ${verb(raw)} ${target}`;
}

/** What one conversation is called on the list. */
function nameOf(key: string, head: string): string {
  const conductor = conductorConversation(key, head);
  return (
    conductor?.title ||
    sessionTitleOf(head) ||
    `Conversation ${head.slice(0, 8)}`
  );
}

const CHAIN_REASON = {
  "paid-step": "paid_step",
  "check-approval": "check",
  "round-cap": "rounds",
  "repeated-failure": "repeated",
} as const;

function chainItem(key: string, chain: ChainInfo): AttentionItem | null {
  const wait =
    chain.status === "capped"
      ? chain.waiting?.reason === "repeated-failure"
        ? "repeated-failure"
        : "round-cap"
      : chain.waiting && chain.waiting.reason !== "permission"
        ? chain.waiting.reason
        : null;
  if (!wait) return null;
  const reason = CHAIN_REASON[wait];
  const index = chain.waiting?.step;
  const step = index !== undefined ? (chain.steps[index]?.title ?? null) : null;
  const title =
    reason === "paid_step"
      ? `Chain "${chain.title}" waits to start a paid step${step ? `: ${step}` : ""}`
      : reason === "check"
        ? `Chain "${chain.title}" asks to run its check: ${cut(chain.checkCommand ?? "", 80)}`
        : reason === "repeated"
          ? `Chain "${chain.title}" stopped: its check fails as often as before${chain.reason ? ` (${cut(chain.reason, 120)})` : ""}. Run one more round?`
          : `Chain "${chain.title}" used its ${chain.maxRounds ?? chain.round} rounds: run one more?`;
  return {
    id: `chain:${chain.chainId}:${reason}:${chain.round}:${index ?? ""}`,
    kind: "chain_wait",
    project: key,
    source: { conversation: chain.conductorConversation, session: null },
    title,
    createdAt: chain.updatedAt,
    payload: {
      kind: "chain_wait",
      conductorConversation: chain.conductorConversation,
      chainId: chain.chainId,
      reason,
      step,
    },
  };
}

/** A paid start's id prefix, as `ConductorSessions` mints it (FE-223). */
const PAID_START_PREFIX = "ps_";

/**
 * A conductor's `sessions.start` waiting on the user's Allow (FE-223).
 *
 * NOTE: Listed as a chain wait on a paid step, `chainId` holding its
 * approval id: the page already shows and answers that kind, and
 * {@link resolveAttention} tells the two apart by the id's prefix.
 */
function paidStartItem(key: string, start: PaidStartInfo): AttentionItem {
  return {
    id: `paid-start:${start.approvalId}`,
    kind: "chain_wait",
    project: key,
    source: { conversation: start.conductorConversation, session: null },
    title: `Specialist "${start.specialist}" waits to start "${start.title}", which spends paid credits`,
    createdAt: start.createdAt,
    payload: {
      kind: "chain_wait",
      conductorConversation: start.conductorConversation,
      chainId: start.approvalId,
      reason: "paid_step",
      step: start.title,
    },
  };
}

/** Everything in the project that waits on the user, oldest first. */
export async function attentionOf(
  names: ProjectNames,
): Promise<AttentionItem[]> {
  const { key, slug } = names;
  const bridge = assistantBridge();
  const items: AttentionItem[] = [];

  // Permission and question cards.
  let named: readonly { id: string; name: string }[] | null = null;
  for (const entry of bridge.awaiting(key)) {
    if (entry.managed) continue;
    const head = entry.conversation;
    const conductor = conductorConversation(key, head);
    const source = conductor
      ? { conversation: head, session: null }
      : { conversation: null, session: head };
    const name = nameOf(key, head);
    for (const request of entry.requests) {
      const question = request.questions?.[0]?.question;
      if (question !== undefined) {
        items.push({
          id: `ask:${head}:${request.id}`,
          kind: "session_waiting",
          project: key,
          source,
          title: `${name} asks: ${cut(question, 160)}`,
          createdAt: entry.since,
          payload: {
            kind: "session_waiting",
            conversation: head,
            conductor: conductor?.conductor ?? null,
            requestId: request.id,
            question,
          },
        });
        continue;
      }
      // BE-21: the Assistant's conductor tools say what and whom.
      if (MANAGE_TOOLS[request.tool] && !named)
        named = (await leadsMain.list(key).catch(() => ({ leads: [] }))).leads;
      items.push({
        id: `perm:${head}:${request.id}`,
        kind: "permission",
        project: key,
        source,
        title:
          manageTitle(name, request.tool, request.input, named ?? [], key) ??
          `${name} asks to use ${toolDisplayName(request.tool)}`,
        createdAt: entry.since,
        payload: {
          kind: "permission",
          conversation: head,
          requestId: request.id,
          tool: request.tool,
          summary: cut(request.summary || request.tool, 300),
          input: redact(request.input).slice(0, INPUT_MAX),
          action: actionOfTool(request.tool, request.input),
        },
      });
    }
  }

  // Proposals awaiting approval: each conductor conversation's latest ready
  // proposal, read from its transcript (the rail's dot reads the same), and
  // any a page reported. One the user already answered is followed by a turn
  // of theirs (the approval notice, or what they said next), so it is left
  // out; one denied here stays out through `dismissProposal`.
  const now = Date.now();
  const proposals = new Map<
    string,
    { id: string; conversation: string; title: string }
  >();
  for (const proposal of pendingProposals())
    if (proposal.project === key || proposal.project === slug)
      proposals.set(proposal.id, proposal);
  const { leads } = await leadsMain.list(key).catch(() => ({ leads: [] }));
  for (const entry of conductorConversationsIn(key)) {
    const read = await bridge.read(key, entry.id).catch(() => null);
    if (!read || read.working) continue;
    const last = deriveProposals(read.turns, false, leads).at(-1);
    if (last?.status !== "ready" || isDismissedProposal(last.id)) continue;
    const at = read.turns.findIndex((turn) => turn.id === last.afterTurn);
    if (at < 0 || read.turns.slice(at + 1).some((turn) => turn.role === "user"))
      continue;
    proposals.set(last.id, {
      id: last.id,
      conversation: entry.id,
      title: last.title,
    });
  }
  for (const proposal of proposals.values()) {
    if (!firstSeen.has(proposal.id)) firstSeen.set(proposal.id, now);
    items.push({
      id: `prop:${proposal.conversation}:${proposal.id}`,
      kind: "proposal",
      project: key,
      source: { conversation: proposal.conversation, session: null },
      title: `Approve ${proposal.title || "a plan"}`,
      createdAt: firstSeen.get(proposal.id) ?? now,
      payload: {
        kind: "proposal",
        conversation: proposal.conversation,
        proposalId: proposal.id,
        summary: proposal.title,
      },
    });
  }

  // Chains waiting on the user.
  for (const chain of await bridge.chainsWaiting(key).catch(() => [])) {
    const item = chainItem(key, chain);
    if (item) items.push(item);
  }
  for (const start of bridge.paidStartsWaiting(key))
    items.push(paidStartItem(key, start));

  // Pull requests.
  for (const pull of await pullsNeedingYou(slug).catch(() => [])) {
    items.push({
      id: `pr:${pull.repo}#${pull.number}`,
      kind: "pull_request",
      project: key,
      source: { conversation: null, session: null },
      title:
        pull.why === "review"
          ? `Review asked: #${pull.number} ${cut(pull.title, 120)}`
          : `New pull request: #${pull.number} ${cut(pull.title, 120)}`,
      createdAt: pull.createdAt,
      payload: {
        kind: "pull_request",
        url: pull.url,
        repo: pull.repo,
        number: pull.number,
      },
    });
  }

  // Unread Inbox entries.
  let notes: ReturnType<typeof listNotifications> = [];
  try {
    notes = listNotifications({
      projectSlug: slug,
      includeAppWide: false,
      limit: 100,
    });
  } catch {
    notes = [];
  }
  for (const note of notes
    .filter((entry) => !entry.read && !REPEATS.has(entry.kind))
    .slice(0, NOTIFICATIONS_MAX))
    items.push({
      id: `note:${note.id}`,
      kind: "notification",
      project: key,
      source: { conversation: null, session: null },
      title: cut(
        note.description ? `${note.title}: ${note.description}` : note.title,
        200,
      ),
      createdAt: note.updatedAt,
      payload: {
        kind: "notification",
        notificationId: note.id,
        about: note.kind,
        route: note.route,
      },
    });

  return items.map(withGroup).sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Approve proposal `id` of conductor conversation `conversation` as its
 * card's Approve does: read from the transcript, checked by
 * `parseProposal`, started by `orchestration.approve`.
 */
async function approveProposal(
  key: string,
  conversation: string,
  id: string,
): Promise<void> {
  const read = await assistantBridge().read(key, conversation);
  const { leads } = await leadsMain.list(key);
  const derived = deriveProposals(read.turns, read.working, leads).find(
    (proposal) => proposal.id === id,
  );
  if (derived?.status !== "ready")
    throw new Error("That proposal can no longer be approved here.");
  const teamLead = derived.teamLead
    ? (leads.find((lead) => lead.id === derived.teamLead) ?? null)
    : null;
  const proposal = parseProposal({
    version: 1,
    id: derived.id,
    project: key,
    lead: conversation,
    leadAgent: read.agent,
    teamLead: derived.teamLead,
    request: derived.request,
    status: "ready",
    title: derived.title,
    summary: derived.summary,
    maxWorkers: Math.min(
      teamLead?.maxWorkers ?? CARD_MAX_WORKERS,
      teamLead?.maxWorkers ?? WORKERS_MAX,
    ),
    briefCheck: derived.briefCheck === true,
    // NOTE: Only the switch on the proposal's card turns it on: the commands
    // are shown there alone, and none may run that the user did not see
    // (FE-191).
    autoChecks: false,
    tasks: derived.tasks,
    error: null,
  });
  await orchestrationMain.approve(proposal);
  dismissProposal(id);
}

/**
 * The user's answer to one item, through the call the page's own control
 * makes for it.
 *
 * @returns The item answered, for the activity log.
 * @throws When the item no longer waits, or its own call refuses.
 */
export async function resolveAttention(
  names: ProjectNames,
  resolution: AttentionResolution,
): Promise<AttentionItem> {
  const item = (await attentionOf(names)).find(
    (entry) => entry.id === resolution.id,
  );
  if (!item) throw new Error("That item is no longer waiting.");
  const approve = resolution.decision === "approve";
  const note = resolution.note?.trim() || undefined;
  const bridge = assistantBridge();
  const { key, slug } = names;
  const payload = item.payload;
  switch (payload.kind) {
    case "permission": {
      const answer: PermissionAnswer = approve
        ? { behavior: "allow" }
        : { behavior: "deny", ...(note ? { message: note } : {}) };
      await bridge.answer(key, payload.conversation, payload.requestId, answer);
      break;
    }
    case "session_waiting": {
      if (!payload.requestId || payload.question === undefined)
        throw new Error("Open the conversation to answer it.");
      if (approve && !note)
        throw new Error("Write an answer to the question to send it.");
      const answer: PermissionAnswer = approve
        ? { behavior: "allow", answers: { [payload.question]: note as string } }
        : { behavior: "deny", ...(note ? { message: note } : {}) };
      await bridge.answer(key, payload.conversation, payload.requestId, answer);
      break;
    }
    case "proposal":
      if (approve)
        await approveProposal(key, payload.conversation, payload.proposalId);
      else dismissProposal(payload.proposalId);
      break;
    case "chain_wait":
      if (payload.chainId.startsWith(PAID_START_PREFIX))
        await bridge.answerPaidStart(key, payload.chainId, approve);
      else if (payload.reason === "check")
        await bridge.approveCheck(key, payload.chainId, approve);
      else if (approve) await bridge.continueChain(key, payload.chainId);
      else await bridge.stopChain(key, payload.chainId);
      break;
    case "pull_request":
      await markPullSeen(slug, payload.number);
      break;
    case "notification":
      markNotificationsRead([payload.notificationId]);
      break;
  }
  return item;
}
