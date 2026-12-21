// The project's Assistant (FE-206): one conductor per project, flagged
// `assistant: true` on its TeamLead, that the user talks to every day. It
// routes work to the project's other conductors and follows an autonomy
// policy: for each kind of action, whether it acts on its own, acts and
// reports, or asks first.
//
// - The policy is stored per project beside the autonomy dial (PD-08), in
//   the same `autonomy.json`, and enforced when the Assistant's own CLI
//   process starts (main maps `ask` and `always_ask` rows to permission
//   rules, see {@link assistantAskRules}).
// - The attention queue and the activity log are what the Assistant's page
//   shows: what waits on the user, and what was done on its own.
//
// NOTE: Contracts, constants and pure functions only (shared/).

import {
  type AssistantVoice,
  type TeamLead,
  withoutComments,
} from "./orchestration";

// ─── Autonomy policy ────────────────────────────────────────────────────────

/** The kinds of action the policy sets a level for. */
export const ASSISTANT_ACTIONS = [
  "read_investigate",
  "delegate_conductor",
  "start_edit_session",
  "manage_conductor",
  "stop_conductor",
  "manage_routine",
  "proposal_multi_worker",
  "paid_step",
  "commit",
  "push",
  "release",
  "card_done",
] as const;
export type AssistantAction = (typeof ASSISTANT_ACTIONS)[number];

/**
 * - `auto`: does it, says nothing unless asked.
 * - `auto_report`: does it, then tells the user what it did.
 * - `ask`: asks the user first; a project permission rule that allows the
 *   exact call may answer for them.
 * - `always_ask`: asks the user every time; no rule answers for them.
 */
export const ASSISTANT_LEVELS = [
  "auto",
  "auto_report",
  "ask",
  "always_ask",
] as const;
export type AssistantLevel = (typeof ASSISTANT_LEVELS)[number];

/** One level per action. */
export type AssistantPolicy = Record<AssistantAction, AssistantLevel>;

/** Rows the user can never loosen: always `always_ask`. */
export const LOCKED_ACTIONS: readonly AssistantAction[] = [
  // NOTE: FE-234: saving or turning on a scheduled routine is never done on
  // the Assistant's say-so; its approval prompt is the user's own consent.
  "manage_routine",
  "commit",
  "push",
  "release",
  "card_done",
];

export function isLockedAction(action: AssistantAction): boolean {
  return LOCKED_ACTIONS.includes(action);
}

export const DEFAULT_ASSISTANT_POLICY: Readonly<AssistantPolicy> =
  Object.freeze({
    read_investigate: "auto",
    delegate_conductor: "auto_report",
    start_edit_session: "auto_report",
    manage_conductor: "ask",
    stop_conductor: "auto_report",
    manage_routine: "always_ask",
    proposal_multi_worker: "ask",
    paid_step: "ask",
    commit: "always_ask",
    push: "always_ask",
    release: "always_ask",
    card_done: "always_ask",
  });

/** What the settings page and the Assistant's prompt call each row. */
export const ASSISTANT_ACTION_COPY: Record<
  AssistantAction,
  { label: string; description: string }
> = {
  read_investigate: {
    label: "Read and investigate",
    description: "Read files, search the code and the web, read conversations.",
  },
  delegate_conductor: {
    label: "Hand work to a conductor",
    description: "Message one of this project's conductors with a request.",
  },
  start_edit_session: {
    label: "Start an editing session",
    description: "Start a session or a chain that edits the checkout.",
  },
  manage_conductor: {
    label: "Manage a conductor",
    description:
      "Reset a conductor (with or without a wrap-up) or edit its name, instructions, model or permission.",
  },
  stop_conductor: {
    label: "Stop a conductor",
    description: "Stop a conductor's turns, sessions and run, or one session.",
  },
  manage_routine: {
    label: "Manage a routine",
    description: "Save or edit a scheduled routine, or turn one on or off.",
  },
  proposal_multi_worker: {
    label: "Run several workers",
    description: "Propose an orchestration run with parallel workers.",
  },
  paid_step: {
    label: "Paid step",
    description: "Continue a chain step, or start a role, that spends credits.",
  },
  commit: {
    label: "Commit",
    description: "Create commits: commit, merge, rebase, cherry-pick.",
  },
  push: {
    label: "Push",
    description: "Push to a remote, open or merge a pull request.",
  },
  release: {
    label: "Release",
    description: "Tag, publish a package or run a release script.",
  },
  card_done: {
    label: "Move a card to done",
    description: "Move a board card to its done lane.",
  },
};

export const ASSISTANT_LEVEL_COPY: Record<AssistantLevel, string> = {
  auto: "Do it",
  auto_report: "Do it and tell me",
  ask: "Ask me",
  always_ask: "Always ask me",
};

export class AssistantPolicyError extends Error {}

/**
 * A policy from the page, checked: every key a known action, every value a
 * known level. A missing row takes its default; a locked row may only be
 * `always_ask`.
 *
 * @throws {AssistantPolicyError} On an unknown key or level, or a locked row
 *   set to anything but `always_ask`.
 */
export function parseAssistantPolicy(value: unknown): AssistantPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AssistantPolicyError("The policy must be an object");
  const out: AssistantPolicy = { ...DEFAULT_ASSISTANT_POLICY };
  for (const [key, level] of Object.entries(value as Record<string, unknown>)) {
    if (!ASSISTANT_ACTIONS.includes(key as AssistantAction))
      throw new AssistantPolicyError(`${key} is not an action of the policy`);
    if (!ASSISTANT_LEVELS.includes(level as AssistantLevel))
      throw new AssistantPolicyError(
        `${key} must be one of ${ASSISTANT_LEVELS.join(", ")}`,
      );
    const action = key as AssistantAction;
    if (isLockedAction(action) && level !== "always_ask")
      throw new AssistantPolicyError(`${key} is always_ask and cannot change`);
    out[action] = level as AssistantLevel;
  }
  return out;
}

/**
 * A policy as stored, read leniently: a bad row takes its default, never a
 * guess, and a locked row is always `always_ask` whatever the file says.
 */
export function readAssistantPolicy(value: unknown): AssistantPolicy {
  const out: AssistantPolicy = { ...DEFAULT_ASSISTANT_POLICY };
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const raw = value as Record<string, unknown>;
  for (const action of ASSISTANT_ACTIONS) {
    const level = raw[action];
    if (
      !isLockedAction(action) &&
      ASSISTANT_LEVELS.includes(level as AssistantLevel)
    )
      out[action] = level as AssistantLevel;
  }
  return out;
}

/** The rows that differ from the defaults: what the file keeps. */
export function policyOverrides(
  policy: AssistantPolicy,
): Partial<AssistantPolicy> {
  const out: Partial<AssistantPolicy> = {};
  for (const action of ASSISTANT_ACTIONS)
    if (policy[action] !== DEFAULT_ASSISTANT_POLICY[action])
      out[action] = policy[action];
  return out;
}

/** The policy as the Assistant is told it: one line per row. */
export function assistantPolicyText(policy: AssistantPolicy): string {
  const meaning: Record<AssistantLevel, string> = {
    auto: "do it",
    auto_report: "do it, then tell the user in one line",
    ask: "ask the user first and wait for their OK",
    always_ask: "always ask the user first, every time",
  };
  return ASSISTANT_ACTIONS.map(
    (action) =>
      `- ${ASSISTANT_ACTION_COPY[action].label} (${ASSISTANT_ACTION_COPY[action].description.replace(/\.$/, "")}): ${meaning[policy[action]]}.`,
  ).join("\n");
}

// ─── Enforcement ────────────────────────────────────────────────────────────

/** The control server's MCP name, as `mcp-args.ts` registers it. */
const CONTROL = "mcp__lanework_control__";

/**
 * Claude Code permission rules each action falls under: what an `ask` or
 * `always_ask` row turns into `permissions.ask` rules on the Assistant's own
 * process, so the CLI asks even in a mode that would not.
 *
 * NOTE: `proposal_multi_worker` has none: a proposal is a card the user
 * approves before anything runs, which is the ask. `card_done` asks on every
 * `set_status`; main answers the ones that do not reach a done lane
 * ({@link isDoneStatus}), so only a move to done reaches the user.
 */
export const ASSISTANT_ACTION_RULES: Record<
  AssistantAction,
  readonly string[]
> = {
  read_investigate: [
    "Read",
    "Grep",
    "Glob",
    "WebFetch",
    "WebSearch",
    `${CONTROL}thread_read`,
    `${CONTROL}sessions_read`,
  ],
  delegate_conductor: [`${CONTROL}conversation_message`],
  start_edit_session: [`${CONTROL}sessions_start`, `${CONTROL}chain_start`],
  manage_conductor: [
    `${CONTROL}conductors_reset`,
    `${CONTROL}conductors_update`,
  ],
  stop_conductor: [`${CONTROL}conductors_stop`],
  manage_routine: [
    `${CONTROL}routines_create`,
    `${CONTROL}routines_update`,
    `${CONTROL}routines_set_enabled`,
  ],
  proposal_multi_worker: [],
  paid_step: [`${CONTROL}chain_continue`],
  commit: [
    "Bash(git commit:*)",
    "Bash(git merge:*)",
    "Bash(git rebase:*)",
    "Bash(git cherry-pick:*)",
    "Bash(git revert:*)",
    "Bash(git am:*)",
  ],
  push: ["Bash(git push:*)", "Bash(gh pr create:*)", "Bash(gh pr merge:*)"],
  release: [
    "Bash(git tag:*)",
    "Bash(gh release:*)",
    "Bash(npm publish:*)",
    "Bash(bun publish:*)",
    "Bash(pnpm publish:*)",
    "Bash(yarn publish:*)",
    "Bash(mise run release*)",
    "Bash(bun run release*)",
    "Bash(npm run release*)",
    "Bash(pnpm run release*)",
  ],
  card_done: ["mcp__lanework__set_status"],
};

/** The rows of `policy` that must reach the user before they run. */
export function askingActions(policy: AssistantPolicy): AssistantAction[] {
  return ASSISTANT_ACTIONS.filter(
    (action) => policy[action] === "ask" || policy[action] === "always_ask",
  );
}

/** The `permissions.ask` rules for the Assistant's own Claude process. */
export function assistantAskRules(policy: AssistantPolicy): string[] {
  return [
    ...new Set(
      askingActions(policy).flatMap((action) => ASSISTANT_ACTION_RULES[action]),
    ),
  ];
}

/** What the Assistant's own process starts with (FE-206). */
export interface AssistantAskPlan {
  /** Claude Code `permissions.ask` rules: every `ask` and `always_ask` row. */
  ask: string[];
  /** The rules of `always_ask` rows: no project permission rule answers them. */
  always: string[];
  /** The control tools (bare names) that must not be approved up front. */
  controlTools: string[];
}

/** {@link AssistantAskPlan} for `policy`. */
export function assistantAskPlan(policy: AssistantPolicy): AssistantAskPlan {
  const ask = assistantAskRules(policy);
  const always = [
    ...new Set(
      ASSISTANT_ACTIONS.filter(
        (action) => policy[action] === "always_ask",
      ).flatMap((action) => ASSISTANT_ACTION_RULES[action]),
    ),
  ];
  return {
    ask,
    always,
    controlTools: ask
      .filter((rule) => rule.startsWith(CONTROL))
      .map((rule) => rule.slice(CONTROL.length)),
  };
}

/** The policy row a permission rule belongs to, or null. */
export function actionOfRule(rule: string): AssistantAction | null {
  return (
    ASSISTANT_ACTIONS.find((action) =>
      ASSISTANT_ACTION_RULES[action].includes(rule),
    ) ?? null
  );
}

/** The `set_status` tool's name on the board server, as Claude sees it. */
export const SET_STATUS_TOOL = "mcp__lanework__set_status";

/** Lane keys that are plainly not done: a move there needs no one. */
const NOT_DONE = new Set([
  "backlog",
  "todo",
  "to-do",
  "to_do",
  "ready",
  "processing",
  "in-progress",
  "in_progress",
  "inprogress",
  "doing",
  "blocked",
  "review",
  "in-review",
  "in_review",
  "reviewing",
]);

/**
 * Whether a `set_status` to `status` must reach the user: a done lane, or a
 * lane this list does not know (it may be a board's own done lane).
 */
export function isDoneStatus(status: unknown): boolean {
  if (typeof status !== "string") return true;
  return !NOT_DONE.has(status.trim().toLowerCase());
}

// ─── The Assistant conductor ────────────────────────────────────────────────

/** Its name when the app provisions it. */
export const ASSISTANT_DEFAULT_NAME = "Assistant";
/** Its id when that is free in the project. */
export const ASSISTANT_DEFAULT_ID = "assistant";

/**
 * BE-38: whether `lead` reports to the project's Assistant. Absent is on; the
 * Assistant itself is never switched off.
 */
export function reportsToAssistant(
  lead: Pick<TeamLead, "assistant" | "reportsToAssistant"> | null | undefined,
): boolean {
  return lead?.assistant === true || lead?.reportsToAssistant !== false;
}

/** Whether `lead` is its project's Assistant. */
export function isAssistantLead(
  lead: Pick<TeamLead, "assistant"> | null | undefined,
): boolean {
  return lead?.assistant === true;
}

/** How the Assistant talks when the user picked no voice (FE-212). */
export const DEFAULT_ASSISTANT_VOICE: AssistantVoice = "cheeky";

/** The Assistant's voice: its own pick, else the default. */
export function assistantVoice(lead: Pick<TeamLead, "voice">): AssistantVoice {
  return lead.voice ?? DEFAULT_ASSISTANT_VOICE;
}

/** Each voice in Settings: its name and what it sounds like. */
export const ASSISTANT_VOICE_COPY: Record<
  AssistantVoice,
  { label: string; description: string }
> = {
  calm: {
    label: "Calm",
    description: "Plain and to the point. No jokes.",
  },
  warm: {
    label: "Warm",
    description: "Friendly and direct, with a light touch of humour.",
  },
  cheeky: {
    label: "Cheeky",
    description: "Teases you like a friend who is annoyingly on top of things.",
  },
};

/** The longest a conductor's role line may be. */
export const CONDUCTOR_ROLE_MAX = 200;

/**
 * What a conductor does, in one line, for the Assistant's list (D3: the
 * project's conductors are roles under it): its instructions' `## Role`
 * section, else their first line; empty when they say nothing.
 */
export function conductorRole(lead: Pick<TeamLead, "instructions">): string {
  const lines = withoutComments(lead.instructions).split("\n");
  const heading = (line: string) => /^#{1,6}\s/.test(line);
  const at = lines.findIndex((line) => /^#{1,6}\s+role\s*$/i.test(line));
  let body: string[];
  if (at === -1) {
    const first = lines.find((line) => line.trim() && !heading(line));
    body = first ? [first] : [];
  } else {
    const rest = lines.slice(at + 1);
    const next = rest.findIndex(heading);
    body = next === -1 ? rest : rest.slice(0, next);
  }
  const text = body.join(" ").replace(/\s+/g, " ").trim();
  return text.length > CONDUCTOR_ROLE_MAX
    ? `${text.slice(0, CONDUCTOR_ROLE_MAX - 1)}…`
    : text;
}

// ─── Attention and activity ─────────────────────────────────────────────────

export const ATTENTION_KINDS = [
  "permission",
  "proposal",
  "chain_wait",
  "card_review",
  "pull_request",
  "session_waiting",
  "notification",
] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];

/**
 * The rows of the Assistant chat's "Waiting on you" strip (FE-244), in the
 * order they show: questions to answer, permissions to allow, cards to
 * review, and what ships (a commit, push or release prompt, or a card in the
 * review lane waiting for its move to done).
 */
export const ATTENTION_GROUPS = [
  "question",
  "permission",
  "review",
  "ship",
] as const;
export type AttentionGroup = (typeof ATTENTION_GROUPS)[number];

/** What the page needs to approve or deny each kind of item. */
export type AttentionPayload =
  | {
      kind: "permission";
      /** The conversation whose engine waits. */
      conversation: string;
      /** The engine's request id, as `conversation.answer` takes it. */
      requestId: string;
      tool: string;
      summary: string;
      /** The tool's input, redacted and cut. */
      input: string;
      /** The policy row it falls under; null for none. */
      action: AssistantAction | null;
    }
  | {
      kind: "proposal";
      conversation: string;
      /** The proposal's id in that conversation's transcript. */
      proposalId: string;
      summary: string;
    }
  | {
      kind: "chain_wait";
      conductorConversation: string;
      chainId: string;
      /** What it waits on. */
      reason: "paid_step" | "check" | "rounds" | "repeated";
      step: string | null;
    }
  | {
      kind: "card_review";
      boardId: string;
      /** The card's task id, e.g. `FE-206`. */
      card: string;
      lane: string;
    }
  | {
      kind: "pull_request";
      url: string;
      repo: string;
      number: number;
    }
  | {
      kind: "session_waiting";
      conversation: string;
      /** The conductor whose session it is; null for none. */
      conductor: string | null;
      /**
       * The question card it waits on (`AskUserQuestion`), when it is one:
       * approve with a `note` answers its first question with the note;
       * deny refuses it.
       */
      requestId?: string;
      question?: string;
    }
  | {
      kind: "notification";
      /** The Inbox entry (FE-200); approve or deny both mark it read. */
      notificationId: string;
      /** What it is about: a `NotificationKind` or a toast's own name. */
      about: string;
      /** The router path it opens; null for none. */
      route: string | null;
    };

/** One thing waiting on the user in a project. */
export interface AttentionItem {
  /** Stable while the item stands, unique in the project. */
  id: string;
  kind: AttentionKind;
  project: string;
  /** Where it comes from: a conductor's conversation, or a session. */
  source: { conversation: string | null; session: string | null };
  title: string;
  /** Epoch ms. */
  createdAt: number;
  payload: AttentionPayload;
  /**
   * The strip row it counts in (FE-244). Main sets it on every item; absent
   * only from an older main, which the strip reads by `kind`.
   */
  group?: AttentionGroup;
  /**
   * When the question or prompt was put to the user, epoch ms; a docked
   * question counts "left long" from it (FE-244/D11). Absent: `createdAt`.
   */
  askedAt?: number;
}

/** The user's answer to one item. */
export interface AttentionResolution {
  id: string;
  decision: "approve" | "deny";
  /** Said back to the agent with a deny, when it takes one. */
  note?: string;
}

export const ACTIVITY_KINDS = [
  "delegated",
  "session_started",
  "chain_started",
  "proposal",
  "commit",
  "push",
  "release",
  "card_moved",
  "message",
  "approved",
  "denied",
  "policy_changed",
  /** The morning brief was asked of it (its built-in routine). */
  "brief",
  /** The evening wrap: memory saved, a handoff written, a day closed. */
  "wrap",
  /** A conductor was reset, with no handoff (BE-21). */
  "reset",
  /** A conductor was reset after a wrap-up handoff (BE-21). */
  "refresh",
  /** A conductor, or one of its sessions, was stopped (BE-21). */
  "stop",
  /** A conductor was edited (BE-21). */
  "edit",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** What an activity entry points at, for the page to open. */
export interface ActivityRef {
  conversation?: string;
  session?: string;
  chainId?: string;
  runId?: string;
  card?: string;
  url?: string;
}

/** One thing the Assistant (or a conductor under it) did. */
export interface ActivityEntry {
  /** Epoch ms. */
  at: number;
  kind: ActivityKind;
  summary: string;
  ref: ActivityRef | null;
}

/** The most activity entries one list returns. */
export const ACTIVITY_LIST_MAX = 200;
/** What one list returns when it names no limit. */
export const ACTIVITY_LIST_DEFAULT = 50;

/**
 * What was done on its own since the user last opened the Assistant
 * ({@link DesktopAssistantApi.markSeen}): what its page leads with.
 */
export interface ActivitySince {
  /** When the user last opened it, epoch ms; null for never. */
  since: number | null;
  /** Newest first, at most {@link ACTIVITY_LIST_MAX}. */
  entries: ActivityEntry[];
  /** More than `entries` holds happened since. */
  more: boolean;
}

// ─── Routine tools (FE-234/D8a) ─────────────────────────────────────────────

/**
 * What the Assistant's `routines_create` and `routines_update` send. The
 * schedule is a loose object: main checks it with the routine's own parser.
 */
export interface RoutineToolFields {
  name?: string;
  prompt?: string;
  schedule?: Record<string, unknown>;
  timezone?: string;
  allowWrites?: boolean;
  /** The agent it runs on (BE-56): Claude unless named. */
  agent?: "claude" | "antigravity";
  /**
   * A model models_list offers for `agent`: for Claude never Opus or Fable
   * (BE-53/D1), for Antigravity any `agy:` model (BE-56/D1).
   */
  model?: string;
  /** low, medium or high. */
  effort?: string;
  /** Bash prefix rules (BE-53/D3); [] on an update clears them. */
  allowCommands?: string[];
  /** Refused on create: a new routine is always Off. */
  enabled?: boolean;
}

/** One routine as the Assistant reads it back. */
export interface RoutineToolView {
  id: string;
  name: string;
  schedule: string;
  timezone: string;
  enabled: boolean;
  allowWrites: boolean;
  agent: string;
  model: string;
  effort: string;
  allowCommands: string[];
  /** The next slot, ISO; null when Off. */
  nextRunAt: string | null;
}

/** The Output rule (FE-234) a routine's brief ends with. */
export const ROUTINE_OUTPUT_RULE =
  "Report in at most 5 lines, the most important first. Each line is a fact or an action with a link to the card, PR or session. No headings, no log dump, no middots as separators.";

/**
 * The Silence rule (FE-234/D9a) a routine's brief carries: it speaks only for
 * one of these ({@link ROUTINE_SPEAKS_FOR}), else it answers exactly
 * `NOTHING_TO_REPORT`.
 */
export const ROUTINE_SPEAKS_FOR =
  "something waits on the user (a question, an approval, a card in Review, a failed release or check), something changed state since the last run that the chat did not show already (a card moved lane, a PR merged or failed, a session ended with an error), or a threshold was crossed (weekly quota past 80%, a card stale past 2 hours)";

export const ROUTINE_SILENCE_RULE = `Speak only when ${ROUTINE_SPEAKS_FOR}. Otherwise answer exactly NOTHING_TO_REPORT. Never say that nothing happened, repeat your previous report or restate what a card already says.`;

// ─── Daily rhythm ───────────────────────────────────────────────────────────

/** The two built-in routines each project's Assistant comes with. */
export const ASSISTANT_RHYTHM_KINDS = ["brief", "wrap"] as const;
export type AssistantRhythmKind = (typeof ASSISTANT_RHYTHM_KINDS)[number];

/** The days a rhythm slot runs on. */
export const ASSISTANT_RHYTHM_DAYS = ["weekdays", "daily"] as const;
export type AssistantRhythmDays = (typeof ASSISTANT_RHYTHM_DAYS)[number];

/** When one of the two runs, in the user's local time. */
export interface AssistantRhythmSlot {
  /** Off: the routine stays, disabled; it is never deleted. */
  enabled: boolean;
  /** 0-23. */
  hour: number;
  /** 0-59. */
  minute: number;
  days: AssistantRhythmDays;
}

/**
 * The Assistant's day (FE-206): a morning brief and an evening wrap, each a
 * built-in routine of the project (visible on the Routines page, which may
 * turn it off but never delete it). The routines are where it is stored.
 */
export interface AssistantRhythm {
  brief: AssistantRhythmSlot;
  wrap: AssistantRhythmSlot;
  /** IANA zone the times are read in; the machine's when set from the page. */
  timezone: string;
}

export const DEFAULT_ASSISTANT_RHYTHM: Readonly<
  Omit<AssistantRhythm, "timezone">
> = Object.freeze({
  brief: Object.freeze({
    enabled: false,
    hour: 8,
    minute: 30,
    days: "weekdays" as const,
  }),
  wrap: Object.freeze({
    enabled: false,
    hour: 18,
    minute: 30,
    days: "weekdays" as const,
  }),
});

export const ASSISTANT_RHYTHM_COPY: Record<
  AssistantRhythmKind,
  { name: string; description: string }
> = {
  brief: {
    name: "Morning brief",
    description:
      "What finished since the last brief, what waits on you, the high-priority To-Do cards, pull requests, account quota and three tasks proposed for today.",
  },
  wrap: {
    name: "Evening wrap",
    description:
      "The Assistant saves what lasts to its memory and writes a handoff, so the long conversation stays cheap tomorrow.",
  },
};

/**
 * The id of a project's built-in rhythm routine: fixed, so the app finds it
 * again and the Routines page can tell it is not to be deleted.
 */
export function assistantRoutineId(
  kind: AssistantRhythmKind,
  projectSlug: string,
): string {
  return `assistant-${kind}:${projectSlug}`;
}

/** The kind of built-in rhythm routine `id` is, or null for any other. */
export function assistantRoutineKind(id: string): AssistantRhythmKind | null {
  const match = /^assistant-(brief|wrap):./.exec(id);
  return match ? (match[1] as AssistantRhythmKind) : null;
}

function rhythmSlot(
  value: unknown,
  fallback: AssistantRhythmSlot,
  strict: boolean,
): AssistantRhythmSlot {
  if (value === undefined) return { ...fallback };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    if (strict) throw new AssistantPolicyError("A rhythm slot is an object");
    return { ...fallback };
  }
  const raw = value as Record<string, unknown>;
  const out = { ...fallback };
  const int = (key: "hour" | "minute", max: number) => {
    const v = raw[key];
    if (v === undefined) return;
    if (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max)
      out[key] = v as number;
    else if (strict) throw new AssistantPolicyError(`${key} must be 0-${max}`);
  };
  int("hour", 23);
  int("minute", 59);
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
    else if (strict)
      throw new AssistantPolicyError("enabled must be a boolean");
  }
  if (raw.days !== undefined) {
    if (ASSISTANT_RHYTHM_DAYS.includes(raw.days as AssistantRhythmDays))
      out.days = raw.days as AssistantRhythmDays;
    else if (strict)
      throw new AssistantPolicyError(
        `days must be one of ${ASSISTANT_RHYTHM_DAYS.join(", ")}`,
      );
  }
  return out;
}

/**
 * A rhythm from the page, checked: each slot's fields are optional and keep
 * `current`'s when left out.
 *
 * @throws {AssistantPolicyError} On a field out of range or of a wrong type.
 */
export function parseAssistantRhythm(
  value: unknown,
  current: AssistantRhythm,
): AssistantRhythm {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AssistantPolicyError("The rhythm must be an object");
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw))
    if (key !== "brief" && key !== "wrap" && key !== "timezone")
      throw new AssistantPolicyError(`${key} is not part of the rhythm`);
  const timezone = raw.timezone;
  if (
    timezone !== undefined &&
    (typeof timezone !== "string" || !timezone.trim() || timezone.length > 100)
  )
    throw new AssistantPolicyError("timezone must be an IANA zone");
  return {
    brief: rhythmSlot(raw.brief, current.brief, true),
    wrap: rhythmSlot(raw.wrap, current.wrap, true),
    timezone: (timezone as string | undefined) ?? current.timezone,
  };
}

/**
 * Where a day of the Assistant's conversation ended (FE-206): the evening
 * wrap closed it. The conversation draws a divider there.
 */
export interface AssistantDayMarker {
  /** Epoch ms the wrap finished. */
  at: number;
  /** The Assistant's conversation it was written in; null if unknown. */
  conversation: string | null;
  /** The handoff the wrap wrote, for the next conversation; null for none. */
  handoff: string | null;
}

/** The most day markers one list returns. */
export const DAY_MARKERS_MAX = 60;

// ─── IPC ────────────────────────────────────────────────────────────────────

export const assistantChannels = {
  attentionList: "attention:list",
  attentionResolve: "attention:resolve",
  activityList: "activity:list",
  /** What was done since the user last opened the Assistant. */
  activitySince: "activity:since",
  /** The user opened the Assistant: what was done until now is seen. */
  activitySeen: "activity:seen",
  rhythmGet: "assistant:rhythm-get",
  rhythmSet: "assistant:rhythm-set",
  /** The day dividers the evening wrap left, newest first. */
  days: "assistant:days",
  policyGet: "policy:get",
  policySet: "policy:set",
  /** The project's Assistant, provisioned on first ask. */
  get: "assistant:get",
  /** Main → renderer: something of a project's Assistant changed. */
  changed: "assistant:changed",
} as const;

/** Main → renderer, on {@link assistantChannels.changed}. */
export interface AssistantEvent {
  project: string;
  what: "attention" | "activity" | "policy" | "assistant" | "rhythm";
}

export interface DesktopAssistantApi {
  /** The project's Assistant; the app provisions it on the first ask. */
  get: (project: string) => Promise<TeamLead>;
  /** The project's policy; the defaults when none is stored. */
  getPolicy: (project: string) => Promise<AssistantPolicy>;
  /**
   * Store the project's policy. Locked rows must be `always_ask`.
   *
   * @returns What was stored, every row filled in.
   */
  setPolicy: (
    project: string,
    policy: Partial<AssistantPolicy>,
  ) => Promise<AssistantPolicy>;
  /** What waits on the user in the project, oldest first. */
  attention: (project: string) => Promise<AttentionItem[]>;
  /** Approve or deny one item. */
  resolveAttention: (
    project: string,
    resolution: AttentionResolution,
  ) => Promise<void>;
  /**
   * What was done on its own, newest first, at most `limit`
   * ({@link ACTIVITY_LIST_DEFAULT} when left out). `before` (epoch ms) pages:
   * pass the last entry's `at` for the next page.
   */
  activity: (
    project: string,
    limit?: number,
    before?: number,
  ) => Promise<ActivityEntry[]>;
  /** What was done since the user last opened the Assistant. */
  activitySince: (project: string) => Promise<ActivitySince>;
  /** The user opened the Assistant: everything done until now is seen. */
  markSeen: (project: string) => Promise<void>;
  /** The morning brief's and evening wrap's times. */
  getRhythm: (project: string) => Promise<AssistantRhythm>;
  /**
   * Change them; a field left out keeps its value.
   *
   * @returns The rhythm as stored.
   */
  setRhythm: (
    project: string,
    rhythm: Partial<{
      brief: Partial<AssistantRhythmSlot>;
      wrap: Partial<AssistantRhythmSlot>;
      timezone: string;
    }>,
  ) => Promise<AssistantRhythm>;
  /** Where the evening wrap closed a day, newest first. */
  days: (project: string) => Promise<AssistantDayMarker[]>;
  onChanged: (listener: (event: AssistantEvent) => void) => () => void;
}
