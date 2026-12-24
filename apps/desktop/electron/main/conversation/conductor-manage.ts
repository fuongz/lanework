// The project Assistant's hold on the project's other conductors (BE-21):
// reset one, wrap one up and start it fresh, edit one. Pure on deps, as
// `conductor-stop.ts` is: `index.ts` hands in the engines, the store and
// the leads, and decides who may call (its reach rules).
//
// - Reset: the conductor's conversation moves under its Sessions and its
//   engine ends; nothing starts (its next message starts the next one).
// - Wrap up (D4): the conductor is asked for a handoff in its own
//   conversation, and the turn is waited for. No handoff: refused, the
//   conversation kept. A handoff: reset as above, then the next
//   conversation starts from it on the conductor's own settings.
// - Edit (D17): name, icon, instructions, model, effort and context files
//   freely; permission only lower; connectors only off. A project's
//   conductor (its file in the repo) takes only a connector change, through
//   the user's overlay. Raising either stays the user's.
//
// NOTE: The per-conductor hourly cap (D20) lives here too, so its window is
// checked without Electron.

import { parseHandoff } from "../../../shared/conductor-prompt";
import type {
  ConductorStopRun,
  SessionInputs,
  SessionResults,
} from "../../../shared/conductor-sessions";
import {
  type ConversationAgent,
  PERMISSIONS,
  type Permission,
  type Turn,
} from "../../../shared/conversation";
import {
  ControlInputError,
  isLegacyConnectors,
  type LeadConnectors,
  type LegacyLeadConnectors,
  leadConnectorRule,
  type TeamLead,
  type TeamLeadInput,
} from "../../../shared/orchestration";

/** The most resets, refreshes and edits of one conductor in an hour (D20). */
export const MANAGE_PER_HOUR = 3;
const HOUR_MS = 60 * 60_000;

/**
 * Why a reset or edit was refused, for a caller that answers in codes (the
 * phone, BE-55): `busy` while a turn runs or another change holds the
 * conductor, `capped` for a full hour, `gone` with no conversation, `failed`
 * when a wrap-up ended without a handoff.
 */
export type ManageRefusalKind = "busy" | "capped" | "gone" | "failed";

/** A {@link ControlInputError} that says which refusal it is. */
export class ManageRefusal extends ControlInputError {
  override name = "ManageRefusal";
  constructor(
    message: string,
    readonly kind: ManageRefusalKind,
  ) {
    super(message);
  }
}

/** The refusal told to the caller: retrying the same call cannot help. */
export function refuse(message: string, kind?: ManageRefusalKind): never {
  throw kind
    ? new ManageRefusal(message, kind)
    : new ControlInputError(message);
}

// ─── The hourly cap ─────────────────────────────────────────────────────────

/**
 * At most {@link MANAGE_PER_HOUR} resets, refreshes and edits of one
 * conductor in any hour, as `MESSAGES_PER_HOUR` caps a pair's messages.
 * Kept for the app's run only.
 */
export function createManageCap(
  now: () => number = Date.now,
  max = MANAGE_PER_HOUR,
) {
  const done = new Map<string, number[]>();
  return {
    /**
     * Take one of `conductor`'s slots, before the change is made.
     *
     * @returns Gives the slot back: the change did not happen.
     * @throws {ControlInputError} When its hour is full.
     */
    take(project: string, conductor: string, name: string): () => void {
      const key = `${project}\0${conductor}`;
      const at = now();
      const recent = (done.get(key) ?? []).filter((t) => at - t < HOUR_MS);
      if (recent.length >= max)
        refuse(
          `${name} was reset or edited ${max} times in the last hour already, the most: wait, or ask the user.`,
          "capped",
        );
      recent.push(at);
      done.set(key, recent);
      return () => {
        const left = done.get(key);
        const index = left?.lastIndexOf(at) ?? -1;
        if (!left || index === -1) return;
        left.splice(index, 1);
        if (!left.length) done.delete(key);
      };
    },
  };
}

// ─── Reset, and wrap up then refresh ────────────────────────────────────────

/**
 * The first message of the conversation a handoff starts, as the page's
 * Wrap up sends it (`conversation-view.wrap.tsx`).
 */
export const CONTINUE_REQUEST = "Continue from the handoff.";

/**
 * The text of the assistant turns after the user turn at `at`, joined, and
 * whether one is still being written; null for none. As the page's Wrap up
 * reads its reply.
 */
export function replyAfter(
  turns: readonly Turn[],
  at: number,
): { text: string; open: boolean } | null {
  const parts: string[] = [];
  let open = false;
  let any = false;
  for (const turn of turns.slice(at + 1)) {
    if (turn.role === "user") break;
    if (turn.role !== "assistant") continue;
    any = true;
    if (turn.open) open = true;
    for (const block of turn.blocks)
      if (block.type === "text") parts.push(block.text);
  }
  return any ? { text: parts.join("\n"), open } : null;
}

/**
 * Where a wrap-up turn stands in `turns`: its user turn is the one whose
 * conductor envelope is `envelope` (`isEnvelope`), else the newest user turn
 * whose id is not in `before` (what the conversation held before it was
 * sent). `absent` until that turn shows; `waiting` while no reply follows
 * it; `open` while one is being written; `done` with the reply's text.
 */
export function wrapReplyOf(
  turns: readonly Turn[],
  isEnvelope: (text: string) => boolean,
  before: ReadonlySet<string>,
): { state: "absent" | "waiting" | "open" } | { state: "done"; text: string } {
  let at = turns.findIndex(
    (turn) => turn.role === "user" && isEnvelope(turn.text),
  );
  for (let index = turns.length - 1; at === -1 && index >= 0; index--) {
    const turn = turns[index];
    if (turn?.role === "user" && !before.has(turn.id)) at = index;
  }
  if (at === -1) return { state: "absent" };
  const reply = replyAfter(turns, at);
  if (!reply) return { state: "waiting" };
  if (reply.open) return { state: "open" };
  return { state: "done", text: reply.text };
}

/** What a reset needs of the app. */
export interface ConductorResetDeps {
  /** Its conversation (the thread's head) runs a turn now. */
  working: (project: string, conversation: string) => boolean;
  /** End the conversation's engine, as the rail's Stop of it does. */
  close: (project: string, conversation: string) => Promise<void>;
  /** Let the conversation go from its conductor: it moves under Sessions. */
  release: (project: string, conversation: string) => Promise<void>;
  /** The wrap-up turn for `lead` ({@link wrapUpPrompt}), with its context. */
  wrapUpPrompt: (project: string, lead: TeamLead) => Promise<string>;
  /**
   * Send `text` to the conversation as one turn and wait for that turn to
   * end; its reply's text, or null when it ended with none.
   *
   * @throws When the turn did not start or did not end in time.
   */
  ask: (
    project: string,
    conversation: string,
    text: string,
  ) => Promise<string | null>;
  /**
   * Start `lead`'s next conversation with `handoff` in its first turn, on
   * its own settings and account; the new conversation's id.
   */
  startFresh: (
    project: string,
    lead: TeamLead,
    handoff: string,
  ) => Promise<string>;
}

/**
 * Reset `lead`, whose own conversation is `conversation` (its head; null
 * for none). With `wrapUp`, it is asked for a handoff first and the next
 * conversation starts from it.
 *
 * @throws {ControlInputError} With no conversation, while its turn runs, or
 *   when a wrap-up's reply holds no handoff (the conversation is kept).
 */
export async function resetConductor(
  deps: ConductorResetDeps,
  project: string,
  lead: TeamLead,
  conversation: string | null,
  wrapUp: boolean,
): Promise<SessionResults["conductors.reset"]> {
  if (!conversation)
    refuse(
      `${lead.name} has no conversation to reset: its next message starts a fresh one already.`,
      "gone",
    );
  if (deps.working(project, conversation))
    refuse(
      `${lead.name} is answering now: reset it once its turn ends, or stop it first with conductors_stop.`,
      "busy",
    );
  let handoff: string | null = null;
  if (wrapUp) {
    const prompt = await deps.wrapUpPrompt(project, lead);
    let reply: string | null;
    try {
      reply = await deps.ask(project, conversation, prompt);
    } catch (error) {
      refuse(
        `${lead.name}'s wrap-up did not finish: ${error instanceof Error ? error.message : String(error)} Its conversation is kept.`,
        "failed",
      );
    }
    handoff = reply ? parseHandoff(reply) : null;
    if (!handoff)
      refuse(
        `${lead.name} replied without a handoff, so its conversation is kept. Try again, or reset it without wrapUp.`,
        "failed",
      );
  }
  await deps.close(project, conversation);
  await deps.release(project, conversation);
  if (!handoff)
    return {
      id: lead.id,
      name: lead.name,
      wrapUp: false,
      previous: conversation,
    };
  const next = await deps.startFresh(project, lead, handoff);
  return {
    id: lead.id,
    name: lead.name,
    wrapUp: true,
    previous: conversation,
    conversation: next,
  };
}

// ─── Edit ───────────────────────────────────────────────────────────────────

/** The fields an edit may name, besides the conductor's `id`. */
const UPDATE_FIELDS = [
  "name",
  "icon",
  "instructions",
  "model",
  "effort",
  "contextFiles",
  "permission",
  "disableConnectors",
] as const;

/** What saving an edit takes. */
export type ConductorSave =
  /** A conductor of the user's own, whole. */
  | { kind: "personal"; input: TeamLeadInput }
  /** A project's conductor: the user's connector overlay only (FE-166). */
  | {
      kind: "overlay";
      input: { id: string; connectors: LeadConnectors | LegacyLeadConnectors };
    };

export interface ConductorUpdatePlan {
  /** Null when nothing changes: nothing is saved. */
  save: ConductorSave | null;
  /** The conductor as it stands after the edit. */
  after: TeamLead;
  /** The fields that change, in {@link UPDATE_FIELDS} order. */
  changed: string[];
}

/**
 * `lead` with `input` applied, or the refusal (D17).
 *
 * @param permission The permission its conversation runs with now: its own,
 *   else the composer's last pick. A new one may only be lower.
 * @param agentOf The CLI a model runs on when the app offers it for a
 *   conductor (Claude, Codex, Antigravity or OpenCode: BE-31); null when
 *   it does not.
 * @throws {ControlInputError} On an edit only the user may make.
 */
export function planConductorUpdate(
  lead: TeamLead,
  input: SessionInputs["conductors.update"],
  permission: Permission,
  agentOf: (model: string) => ConversationAgent | null,
): ConductorUpdatePlan {
  const raw = input as Record<string, unknown>;
  // NOTE: The parser refuses any other field; an enable is refused here
  // too, so main never relies on the parser alone.
  for (const key of Object.keys(raw))
    if (key !== "id" && !(UPDATE_FIELDS as readonly string[]).includes(key))
      refuse(
        /connector/i.test(key)
          ? `A connector may only be turned off here ("disableConnectors"). To turn one on, ask the user to set it in the conductor's settings.`
          : `"${key}" cannot be edited here.`,
      );
  const named = UPDATE_FIELDS.filter((field) => raw[field] !== undefined);
  if (!named.length)
    refuse(
      `Name at least one of ${UPDATE_FIELDS.join(", ")} to change on ${lead.name}.`,
    );
  if (lead.assistant)
    refuse(
      "The project's Assistant cannot edit itself: ask the user to change it in its settings.",
    );
  if (lead.source === "repo") {
    const other = named.filter((field) => field !== "disableConnectors");
    if (other.length)
      refuse(
        `${lead.name} is the project's conductor, kept in a file in the repo: only "disableConnectors" changes here, not ${other.join(", ")}. Ask the user to change its file, or to set it in the conductor's settings.`,
      );
  }
  if (
    input.permission !== undefined &&
    PERMISSIONS.indexOf(input.permission) > PERMISSIONS.indexOf(permission)
  )
    refuse(
      `permission "${input.permission}" allows more than ${lead.name}'s own "${permission}": it may only be lowered. To raise it, ask the user to set it in the conductor's settings.`,
    );
  let leadModel = lead.lead;
  if (input.model !== undefined || input.effort !== undefined) {
    const model = input.model ?? lead.lead.model;
    const agent = input.model !== undefined ? agentOf(model) : lead.lead.agent;
    if (!agent)
      refuse(
        `model "${model}" is not a model Lanework offers for a conductor: call models_list for the ids.`,
      );
    leadModel = {
      agent,
      model,
      effort: input.effort !== undefined ? input.effort : lead.lead.effort,
    };
  }
  const rule = leadConnectorRule(lead);
  const off = input.disableConnectors ?? [];
  const connectors: LeadConnectors | LegacyLeadConnectors = !off.length
    ? rule
    : isLegacyConnectors(rule)
      ? { disabled: [...new Set([...rule.disabled, ...off])] }
      : { enabled: rule.enabled.filter((name) => !off.includes(name)) };
  const after: TeamLead = {
    ...lead,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.instructions !== undefined
      ? { instructions: input.instructions }
      : {}),
    ...(input.contextFiles !== undefined
      ? { contextFiles: input.contextFiles }
      : {}),
    ...(input.permission !== undefined ? { permission: input.permission } : {}),
    lead: leadModel,
    ...(off.length ? { connectors } : {}),
  };
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const changed = named.filter((field) => {
    switch (field) {
      case "model":
        return after.lead.model !== lead.lead.model;
      case "effort":
        return after.lead.effort !== lead.lead.effort;
      case "disableConnectors":
        return !same(after.connectors, lead.connectors);
      default:
        return !same(after[field], lead[field]);
    }
  });
  if (!changed.length) return { save: null, after, changed };
  if (lead.source === "repo")
    return {
      save: { kind: "overlay", input: { id: lead.id, connectors } },
      after,
      changed,
    };
  const { source: _source, ...saved } = after;
  return { save: { kind: "personal", input: saved }, after, changed };
}

/** {@link SessionResults} of an edit, from the conductor as it stands. */
export function updateResult(
  plan: ConductorUpdatePlan,
  input: SessionInputs["conductors.update"],
): SessionResults["conductors.update"] {
  const { after } = plan;
  const rule = leadConnectorRule(after);
  const disabledConnectors = isLegacyConnectors(rule)
    ? rule.disabled
    : (input.disableConnectors ?? []).filter(
        (name) => !rule.enabled.includes(name),
      );
  return {
    id: after.id,
    name: after.name,
    icon: after.icon,
    model: after.lead.model,
    effort: after.lead.effort,
    contextFiles: after.contextFiles,
    permission: after.permission,
    disabledConnectors,
    changed: plan.changed,
  };
}

// ─── Stop's runs ────────────────────────────────────────────────────────────

/** What {@link conductorRunsOf} reads of orchestration. */
export interface ConductorRunSource {
  runs: (project: string) => Promise<
    readonly {
      id: string;
      teamLead: string | null;
      status: string;
      drivenBy?: string | null;
      tasks: readonly { status: string }[];
    }[]
  >;
  title: (project: string, runId: string) => Promise<string>;
}

/**
 * The runs `lead` leads in `project` that its Stop ends: active or paused,
 * driven here, newest first. The same as the rail's Stop
 * (`conductorRuns`, `main/index.ts`).
 */
export async function conductorRunsOf(
  source: ConductorRunSource,
  project: string,
  lead: string,
): Promise<ConductorStopRun[]> {
  const runs = (await source.runs(project)).filter(
    (run) =>
      run.teamLead === lead &&
      (run.status === "active" || run.status === "paused") &&
      !run.drivenBy,
  );
  return Promise.all(
    runs.map(async (run) => ({
      id: run.id,
      title: await source.title(project, run.id),
      workers: run.tasks.filter((task) => task.status === "running").length,
    })),
  );
}
