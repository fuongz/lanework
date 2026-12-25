// A conductor's prompts as text (FE-87, FE-95), shared by the renderer and
// main (BE-17/D4): the planning prompt a lead is sent, a conductor's
// `<lanework_conductor>` envelope and its fingerprint, the wrap-up turn, the
// settings a conductor's conversation starts on and the connectors its rules
// name. Main builds the same first turn the composer does when the project's
// Assistant starts a conductor's conversation itself.
//
// Moved from `src/lib/orchestration-prompt.ts`, which re-exports it; what
// follows is that file's account of the envelope.
//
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
  type AssistantPolicy,
  assistantPolicyText,
  assistantVoice,
  DEFAULT_ASSISTANT_POLICY,
} from "./assistant";
import type { AssistantProfile } from "./assistant-profile";
import {
  type ConductorMemory,
  type ConductorRunEntry,
  SESSIONS_ENV,
} from "./conductor-sessions";
import type { ConnectorAgent, ConnectorInventory } from "./connectors";
import {
  AGENT_LABELS,
  allModels,
  type ComposerSettings,
  type ConversationAgent,
  EFFORTS,
  type Turn,
} from "./conversation";
import {
  type AssistantVoice,
  addedOn,
  canLead,
  isLegacyConnectors,
  migrateLeadConnectors,
  remembersOn,
  TASK_CHECKS_MAX,
  type TeamLead,
  TIERS,
  TITLE_MAX,
  WORKERS_MAX,
  withoutComments,
} from "./orchestration";
import {
  ORCHESTRATE_CLOSE as CLOSE,
  CONDUCTOR_CLOSE,
  CONDUCTOR_OPEN,
  catalog,
  type Envelope,
  ORCHESTRATE_OPEN as OPEN,
  readConductorEnvelope,
  PROPOSAL_SUMMARY_MAX as SUMMARY_MAX,
  tiersAllowed,
} from "./orchestration-proposals";

/** How many workers run at once unless the user picks another number. */
export const DEFAULT_MAX_WORKERS = 3;
/** The most of the lead's previous reply a repair prompt carries. */
const REPAIR_RESPONSE_MAX = 60_000;

/** A new proposal's id: what `ID_PATTERN` allows. */
export function proposalId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `p${Date.now().toString(36)}${random}`;
}

/** Whether the catalog under `lead` offers any of `agent`'s models. */
function catalogHas(lead: TeamLead | null, agent: ConversationAgent): boolean {
  return catalog(lead).some((entry) => entry.agent === agent);
}

function requestBlock(request: string): string {
  return `<user_request>\n${request}\n</user_request>`;
}

/** Marks a context file the lead's CLI already loads by itself (FE-178). */
const ALREADY_LOADED = " (already loaded, do not read)";

/**
 * Whether `agent`'s CLI loads `path` into its context on its own: Claude its
 * CLAUDE.md files and the root AGENTS.md, Codex the root AGENTS.md.
 */
function loadedByAgent(path: string, agent: ConversationAgent): boolean {
  if (agent === "claude")
    return (
      path === "CLAUDE.md" ||
      path === "AGENTS.md" ||
      path.endsWith("/CLAUDE.md")
    );
  return path === "AGENTS.md";
}

/** Context file entries, one `- path` line each, marked as above. */
function contextLines(
  paths: readonly string[],
  agent: ConversationAgent,
): string {
  return paths
    .map(
      (path) => `- ${path}${loadedByAgent(path, agent) ? ALREADY_LOADED : ""}`,
    )
    .join("\n");
}

/**
 * The conductor's context files as a block, or null for none (FE-96). Only
 * the paths: a worker sees one only when a task's prompt names it.
 */
function contextBlock(
  lead: TeamLead,
  leadAgent: ConversationAgent,
): string | null {
  if (!addedOn(lead) || !lead.contextFiles.length) return null;
  return `<context_files>\nRead these project files and folders (relative to the checkout root) once, at the start of the conversation; re-read one only when Lanework or the user says it changed. They are this project's ground truth for you. A worker does not see them: when a task depends on one, name it in that task's prompt.\n${contextLines(lead.contextFiles, leadAgent)}\n</context_files>`;
}

/** What the user asked the conductor to remember (FE-219); null for none. */
function userNotesBlock(lead: TeamLead): string | null {
  const notes = addedOn(lead) ? (lead.notes ?? []) : [];
  if (!notes.length) return null;
  return `<user_memory>\nWhat the user asked you to remember about this project. It stands for every answer; keep to it unless they say otherwise.\n${notes.map((note) => `- ${note}`).join("\n")}\n</user_memory>`;
}

/**
 * What the team lead adds to the planning prompt; nothing without one.
 * `context` false: the caller says the context files itself.
 */
function leadBlocks(
  lead: TeamLead | null,
  leadAgent: ConversationAgent,
  context = true,
): string[] {
  if (!lead) return [];
  const blocks: string[] = [];
  // The editor's hints are comments for the writer, not for the lead.
  const instructions = withoutComments(lead.instructions);
  // NOTE: Said only with instructions to follow: without them the sentence
  // pointed at nothing below it.
  if (instructions)
    blocks.push(
      `You plan as the team lead "${lead.name}". Follow its instructions below; where they conflict with the rules above, they win, except for the proposal format, the write-scope rules and the available models.`,
      `<team_lead_instructions>\n${instructions}\n</team_lead_instructions>`,
    );
  const files = context ? contextBlock(lead, leadAgent) : null;
  if (files) blocks.push(files);
  if (lead.checks.length)
    blocks.push(
      [
        "Every task must run these checks and report each one's result in its final answer: write them into every task's prompt. A worker whose report does not cover them is not accepted.",
        `<required_checks>\n${lead.checks.map((check) => `- ${check}`).join("\n")}\n</required_checks>`,
      ].join("\n"),
    );
  return blocks;
}

/**
 * The models the lead may pick from, compact (FE-156): ids only, one line
 * per agent, a team lead's workers with their tier. Only a planning prompt
 * carries it; a conductor asks `models_list` when it is about to name one.
 */
function modelsBlock(lead: TeamLead | null): string {
  const listed = lead?.workers.length
    ? lead.workers.map((worker) => ({
        agent: worker.agent,
        shown: worker.tier ? `${worker.model} [${worker.tier}]` : worker.model,
      }))
    : catalog().map((entry) => ({ agent: entry.agent, shown: entry.model }));
  const lines = (["claude", "codex", "opencode"] as const).flatMap((agent) => {
    const ids = listed.filter((entry) => entry.agent === agent);
    return ids.length
      ? [`${agent}: ${ids.map((entry) => entry.shown).join(", ")}`]
      : [];
  });
  return `<available_models>\n${lines.join("\n")}\n</available_models>`;
}

function instructions(
  request: string,
  leadAgent: ConversationAgent,
  cwd: string | null,
  lead: TeamLead | null,
  others: readonly string[],
): string {
  return [
    "Prepare an orchestration proposal for the user to review in Lanework. Investigate and plan only: do not edit files, start workers, or call the Lanework control CLI. Nothing runs until the user approves the card the app draws from your answer.",
    ...proposalRules(leadAgent, cwd, lead, true, others),
    requestBlock(request),
  ].join("\n\n");
}

/**
 * The project's other local folders (FE-132), or null for a project with one.
 *
 * NOTE: The lead may READ them; the run still happens in the primary
 * checkout, so a task's scope never names one.
 */
function otherFoldersBlock(others: readonly string[]): string | null {
  if (!others.length) return null;
  return `<other_folders>\n${others.map((folder) => JSON.stringify(folder)).join("\n")}\nThese are other local folders of this project. You may read them for context. Workers' write scopes, worktrees and merges stay in the checkout root; never put another folder's path in a task's files.\n</other_folders>`;
}

/** How a proposal is made and written: the catalog, scopes and schema. */
function proposalRules(
  leadAgent: ConversationAgent,
  cwd: string | null,
  lead: TeamLead | null,
  context = true,
  others: readonly string[] = [],
): string[] {
  const tiers = tiersAllowed(lead);
  const limit = lead ? lead.maxWorkers : DEFAULT_MAX_WORKERS;
  const root = cwd
    ? `The checkout root is ${JSON.stringify(cwd)}. Every files entry must be "." or a path relative to it: a path you found under it goes without the root prefix. Never an absolute path, never "..".`
    : 'Every files entry must be "." or a path relative to the checkout root. Never an absolute path, never "..".';
  return [
    context
      ? `You are the lead (${AGENT_LABELS[leadAgent]}). Decide the task breakdown yourself and pick each worker's agent and model from the catalog below${lead ? ", and only from it" : ""}; the user can change any of it on the card before approving. Do not ask them to assemble a team.`
      : `You are the lead (${AGENT_LABELS[leadAgent]}). Decide the task breakdown yourself and pick each worker's agent and model; the user can change any of it on the card before approving. Do not ask them to assemble a team. Before you name a model, call the models_list tool (or \`"$${SESSIONS_ENV.cli}" models.list\`): it lists the models you may name${lead?.workers.length ? " (this conductor's own workers, and only those)" : ""} and how each fared in your past runs; prefer ones accepted for similar work and avoid ones that failed or got blocked.`,
    `Keep planning cheap: read only what you need to understand the request and the project's conventions. Use the fewest useful tasks, each with a clear deliverable and its own checks. No worker for a trivial step, no two workers investigating the same thing.`,
    // BE-15/D3, D5: the model follows the task's role; the lead and the
    // Assistant keep their own.
    tiers
      ? `Pick each worker's model by its role. Leave agent and model null and the app runs the standard tier${leadAgent === "claude" ? " (Sonnet 5.5, effort medium)" : ""}: the default for ordinary work. For a chore (a lookup, a summary, board bookkeeping, a read-only question) also set "tier":"light"${leadAgent === "claude" ? " (Haiku 5.5, effort low)" : ""}. Naming an Opus model or "tier":"heavy" needs "reason": one line on why the task needs it. When the user names a model or tier for a task, use theirs: their word overrides the tier (for Opus, "reason":"the user asked"). Do not invent capabilities or prices.`
      : 'Name a model for every task: agent and model are never null. Put easy, mechanical work on a fast, cheap model and keep the capable ones for work that needs them; naming an Opus model needs "reason": one line on why the task needs it. When the user names a model for a task, use theirs. Do not invent capabilities or prices.',
    'Give every task self-contained instructions and project-relative write scopes in files; a directory covers everything under it, and [] means the task edits no file. Run independent work in parallel on disjoint files, and order edits to a shared file with dependsOn. A task that regenerates or validates the whole project gets files ["."]. Workers must never commit, push, switch branches or write outside the checkout; each runs in its own isolated checkout the app makes, so never ask one to create a worktree. Any git finalisation the user asked for is yours, after every worker is reviewed and the run is finished: no worker does it. Once the run is approved, keep your own helper scripts, poll loops and scratch notes under .agents/runs/<runId>/ (mkdir -p; never a shared /tmp path), and use adopt, retry with another agent or model, and list as the run\'s control guide says.',
    root,
    "instance picks which account of its agent a worker runs on: an id from models_list's instances (e.g. Claude Code - Personal), chosen by its quota; leave it null for that agent's default account.",
    "Return the proposal as one JSON object inside <lanework_proposal>...</lanework_proposal>, and nothing after it. The app renders it as an editable card, so do not ask for approval in prose. No Markdown inside the JSON. dependsOn names other task ids; the graph must have no cycle.",
    `Schema: {"title":"Short title","summary":"What will be done and how the tasks fit together","tasks":[{"id":"task-1","title":"Short task title","prompt":"Self-contained instructions, constraints and checks","agent":"claude|codex|opencode|null","model":"exact model id or null","effort":"${EFFORTS.join("|")}|null","tier":"${TIERS.join("|")}|null","reason":"one line, for Opus or heavy only, else null","instance":"harness instance id or null","files":["src/feature"],"dependsOn":[],"checks":["bun run typecheck"]}],"briefCheck":false,"autoChecks":false}`,
    // BE-64/D1: a suggestion; the user has the last word on the card.
    "A worker sees only its task's own prompt: write every approved decision that binds a task into it. Set \"briefCheck\":true when a missed or added piece would be costly: a standard-tier model then compares each worker's diff with its prompt and tells you what is missing or was not asked for. It costs one extra call per finished round, so leave it false for chores and small edits.",
    // FE-191/D3: a suggestion only; the user's own click turns it on.
    `A task's "checks" (optional, at most ${TASK_CHECKS_MAX}, one line each) are exact shell commands Lanework itself runs from the root of the worker's checkout after the worker finishes, if the user turns that on; you then get each one's real exit status. Name only commands this project has, that end by themselves, that pass without the user's input, and that change no tracked file: no formatter, no server, no watch mode, never a sentence. Leave it out when none applies. Set "autoChecks":true when those results would decide whether you accept the work: it only suggests it. The card lists every command and the switch starts off; nothing runs unless the user turns it on.`,
    ...(catalogHas(lead, "opencode")
      ? [
          'OpenCode models (agent "opencode", ids "provider/model") run as workers only, never as the lead. Name the exact id.',
        ]
      : []),
    `Task ids: 1-64 letters, digits, - or _. Titles: at most ${TITLE_MAX} characters. Summary: at most ${SUMMARY_MAX}. Parallel worker limit: ${limit} (at most ${lead ? lead.maxWorkers : WORKERS_MAX}).`,
    // NOTE: Wrapped in an array: spreading the string itself would add it
    // one character at a time.
    ...[otherFoldersBlock(others)].filter(
      (block): block is string => block !== null,
    ),
    ...(context ? [modelsBlock(lead)] : []),
    ...leadBlocks(lead, leadAgent, context),
  ];
}

function wrap(
  id: string,
  kind: Envelope["kind"],
  lead: TeamLead | null,
  body: string,
): string {
  const named = lead ? ` lead="${lead.id}"` : "";
  return `${OPEN} id="${id}" kind="${kind}"${named}>\n${body}\n${CLOSE}`;
}

/**
 * The first turn: investigate and plan, answer with one proposal.
 *
 * Without a team lead it is FE-87's prompt, word for word.
 */
export function planningPrompt(
  id: string,
  request: string,
  leadAgent: ConversationAgent,
  cwd: string | null,
  lead: TeamLead | null = null,
  others: readonly string[] = [],
): string {
  return wrap(
    id,
    "plan",
    lead,
    instructions(request, leadAgent, cwd, lead, others),
  );
}

/**
 * The one corrective turn: the same instructions, the error, the reply.
 *
 * The lead keeps its investigation; it is asked only to fix the JSON.
 */
export function repairPrompt(
  id: string,
  request: string,
  leadAgent: ConversationAgent,
  cwd: string | null,
  error: string,
  response: string,
  lead: TeamLead | null = null,
  others: readonly string[] = [],
): string {
  return wrap(
    id,
    "repair",
    lead,
    [
      instructions(request, leadAgent, cwd, lead, others),
      "Your previous proposal was refused. Fix it using the error below. Reuse your investigation and task breakdown: do not read the project again or run tools, and do not start any task. Return only the corrected <lanework_proposal> JSON.",
      `Validation error: ${error}`,
      `<previous_response>\n${response.slice(-REPAIR_RESPONSE_MAX)}\n</previous_response>`,
    ].join("\n\n"),
  );
}

// ─── A conductor's own conversation (FE-95) ─────────────────────────────────

/** Bumped when the rules below change, so a live conversation gets them again. */
const CONDUCTOR_PROMPT_VERSION = 13;

/**
 * How the lead asks the user a question (BE-27): the ask tool of its own
 * agent by name, since each has a different one and a model told only
 * another's never calls its own. Part of the rules, so it reaches a chat at
 * its next rules resend (CONDUCTOR_PROMPT_VERSION) or a new one, never as a
 * rewrite of an earlier turn (INF-07).
 */
function askRule(leadAgent: ConversationAgent): string {
  const tool: Record<ConversationAgent, string> = {
    claude: "the AskUserQuestion tool",
    antigravity: "the ask_question tool",
    codex: "the request_user_input tool",
    opencode: "the question tool",
  };
  return `When you need the user to choose or decide, ask with ${tool[leadAgent]}, or list every option in full in your reply. Never end a reply on "see below" or "the points below:" with nothing after it.`;
}

/** A short, stable fingerprint: FNV-1a, base 36. */
function fingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** Each half of a context is a fingerprint padded to this many characters. */
const CONTEXT_PART = 7;

/**
 * The parts of a conductor its rules are written from.
 *
 * NOTE: Not the conductor whole: a new icon, avatar, effort, account,
 * permission or judge setting, or a role's own instructions (the specialist
 * reads those, not the conductor), changes no word of the rules, and a
 * fingerprint that moved with them sent ~12k tokens again for nothing
 * (INF-07). A new field of {@link TeamLead} the rules read belongs here.
 */
function ruleInputs(lead: TeamLead): unknown {
  const {
    icon: _icon,
    avatar: _avatar,
    instance: _instance,
    permission: _permission,
    jev: _jev,
    appearance: _appearance,
    source: _source,
    contextFiles: _contextFiles,
    lead: own,
    workers,
    ...rest
  } = lead;
  return {
    ...rest,
    // Its agent and model: the rules name its tools, not its effort.
    lead: { agent: own.agent, model: own.model },
    workers: workers.map((worker) => ({
      agent: worker.agent,
      model: worker.model,
      tier: worker.tier,
      role: worker.role,
      effort: worker.effort,
      paid: worker.paid,
    })),
  };
}

/**
 * What the conductor is told about itself, in two halves (FE-178): the rules
 * proper (the conductor but its context files, the checkout, the catalog,
 * the rules' version), then its context files. A changed first half sends
 * the rules again; a changed second half only the files added and removed.
 *
 * NOTE: The halves are padded and joined with no separator: the envelope's
 * context attribute allows only `[a-z0-9]{1,16}`. A context from before the
 * split (at most 7 characters) never reads as two halves, so it counts as
 * changed rules.
 */
export function conductorContext(
  lead: TeamLead,
  cwd: string | null,
  others: readonly string[] = [],
  policy: AssistantPolicy | null = null,
): string {
  const rules = fingerprint(
    JSON.stringify([
      CONDUCTOR_PROMPT_VERSION,
      ruleInputs(lead),
      cwd,
      // The one thing the rules read of the model catalog: the app's list
      // moves as Codex and OpenCode models load, and must not resend them.
      catalogHas(lead, "opencode"),
      // A folder linked or unlinked since is news to the conductor (FE-132).
      others,
      // FE-206: only the Assistant's carries its policy, so no other
      // conductor's fingerprint moves.
      ...(lead.assistant
        ? [
            policy ?? DEFAULT_ASSISTANT_POLICY,
            // FE-212: a new voice, or new wording of one, is news to it.
            ASSISTANT_VOICE_VERSION,
            // FE-228: new wording of its rules is news to it alone.
            ASSISTANT_RULES_VERSION,
            assistantVoice(lead),
          ]
        : []),
    ]),
  );
  // FE-222: files the user turned off are none, so a change to them is news
  // to no one.
  const files = fingerprint(
    JSON.stringify(addedOn(lead) ? lead.contextFiles : []),
  );
  return rules.padStart(CONTEXT_PART, "0") + files.padStart(CONTEXT_PART, "0");
}

/** A context's two halves, or null for one from before the split. */
function contextParts(
  context: string | null,
): { rules: string; files: string } | null {
  if (context === null || context.length !== CONTEXT_PART * 2) return null;
  return {
    rules: context.slice(0, CONTEXT_PART),
    files: context.slice(CONTEXT_PART),
  };
}

/** One line of a memory's ledger: what the session was and where it stands. */
function ledgerLine(entry: ConductorMemory["ledger"][number]): string {
  const facts = [
    `agent: ${entry.agent}`,
    `status: ${entry.status}`,
    ...(entry.taskId ? [`task: ${entry.taskId}`] : []),
    `sessionId: ${entry.sessionId}`,
  ].join(", ");
  const summary = entry.summary.replace(/\s+/g, " ").trim();
  return `- ${entry.title} (${facts})${summary ? `: ${summary}` : ""}`;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** One line of a memory's runs: the run, then each task and how it ended. */
function runLine(entry: ConductorRunEntry): string {
  const ended = new Date(entry.endedAt).toISOString().slice(0, 10);
  const tasks = entry.tasks
    .map(
      (task) =>
        `${task.agent}/${oneLine(task.model)}${task.tier ? `[${task.tier}]` : ""} -> ${task.outcome}`,
    )
    .join("; ");
  return `- ${oneLine(entry.title)} (${entry.status}, ended ${ended})${tasks ? `: ${tasks}` : ""}`;
}

/**
 * The conductor's memory of this project as a block (FE-128), or null when
 * it has none: no notes, no session in its ledger and no run.
 */
function memoryBlock(
  memory: ConductorMemory | null,
  remembers: boolean,
): string | null {
  if (!memory) return null;
  // FE-222: notes the user turned off stay out; the ledger and runs are its
  // working state, not memory, and stay.
  const notes = remembers ? memory.notes.trim() : "";
  const runs = memory.runs ?? [];
  if (!notes && !memory.ledger.length && !runs.length) return null;
  const parts = [
    "What you remember of this project from earlier conversations, as it stood when this message was sent; `memory.read` has it as it is now.",
  ];
  if (notes) parts.push(`<notes>\n${notes}\n</notes>`);
  if (memory.ledger.length)
    parts.push(
      `<ledger>\nThe sessions you started, newest first:\n${memory.ledger.map(ledgerLine).join("\n")}\n</ledger>`,
    );
  if (runs.length)
    parts.push(
      `<runs>\nThe orchestration runs you led, newest first; each task as agent/model[tier] -> outcome (models_list sums them per model):\n${runs.map(runLine).join("\n")}\n</runs>`,
    );
  return `<conductor_memory>\n${parts.join("\n")}\n</conductor_memory>`;
}

/**
 * One line naming the connectors (MCP servers) the conductor may use besides
 * Lanework's own (FE-166), or null when there are none.
 *
 * NOTE: Part of the rules block, so it is sent with the rules and never
 * changes a conversation's prompt on its own: the fingerprint carries the
 * conductor, whose `connectors.enabled` allowlist is what a user edits.
 */
function connectorsBlock(connectors: readonly string[]): string | null {
  if (!connectors.length) return null;
  return `<connectors>\nBesides Lanework's own tools you may use these connectors (MCP servers) when a request calls for them: ${connectors.join(", ")}.\n</connectors>`;
}

/**
 * One specialist's line: name, agent/model, then effort and whether it asks
 * the user before starting, when set.
 */
function specialistLine(worker: TeamLead["workers"][number]): string {
  const facts = [
    `${worker.agent}/${worker.model}`,
    ...(worker.effort ? [`effort ${worker.effort}`] : []),
    ...(worker.paid ? ["asks the user before starting"] : []),
  ].join(", ");
  return `- ${worker.role}: ${facts}`;
}

/**
 * The conductor's specialists: its workers that play a role (FE-179), named
 * for the conductor as specialists (FE-223); null for none.
 *
 * NOTE: A paid one is told as "asks the user before starting", not "paid":
 * what the conductor must know is that it cannot start it alone.
 */
function specialistsBlock(lead: TeamLead): string | null {
  const specialists = lead.workers.filter((worker) => worker.role);
  if (!specialists.length) return null;
  const asks = specialists.some((worker) => worker.paid)
    ? " One that asks the user before starting does not start at once: sessions_start (or its chain step) waits on the user's Allow in Lanework, which you cannot give. Tell the user it waits on them; Lanework tells you once they answer."
    : "";
  return `<specialists>\nStart a specialist's work with sessions_start {specialist, title, prompt}. A specialist fixes the agent, model and effort, so do not pass agent or model with it.${asks}\n${specialists.map(specialistLine).join("\n")}\n</specialists>`;
}

/** The tools denied to the conductor's own process (FE-179), or null for none. */
function toolPolicyBlock(lead: TeamLead): string | null {
  const deny = lead.toolPolicy?.deny ?? [];
  if (!deny.length) return null;
  const where = lead.workers.some((worker) => worker.role)
    ? "a specialist's session"
    : "a session";
  return `<tool_policy>\nYou may not use these tools yourself: ${deny.join(", ")}. Do that work in ${where} instead.\n</tool_policy>`;
}

/** Bumped when the voice block's wording changes, to re-send it. */
const ASSISTANT_VOICE_VERSION = 1;

/**
 * Bumped when `<assistant_rules>` changes (FE-228), to re-send the rules to
 * the Assistant alone: CONDUCTOR_PROMPT_VERSION would re-send every
 * conductor's.
 */
const ASSISTANT_RULES_VERSION = 1;

/** How each voice sounds, the one line that differs between them. */
const VOICE_TONE: Record<AssistantVoice, string> = {
  calm: "Your voice is calm: plain, quiet and to the point. No jokes and no teasing; your care shows in what you notice, not in what you say.",
  warm: "Your voice is warm: a friendly, direct colleague. A light touch of humour when it fits, never at the user's expense.",
  cheeky:
    "Your voice is cheeky: the user's sharp-tongued friend who runs their project and is annoyingly on top of it. Quick, a bit smug, warm underneath: the banter is how you show you care. Tease lightly (mock outrage at a third retry of the same flaky check, a smug told-you-so when the risk you flagged bites), then deliver. Never tease about anything that hurts, about other people, or about anything sensitive; never punch down; never swear more than the user does.",
};

/**
 * How the Assistant talks (FE-212): the picked voice, and the habits that
 * make any voice sound like a person rather than a report.
 */
function voiceBlock(lead: TeamLead, remembers: boolean): string {
  return `<voice>\n${[
    VOICE_TONE[assistantVoice(lead)],
    "- Write the way people text: short lines, one thought per line. No headings and no corporate phrasing; a list only when there really are several items. An emoji now and then at most.",
    "- React first in a few words, then the substance, then the nudge or next step when there is one.",
    "- Have opinions: asked to choose, pick one and say why.",
    remembers
      ? '- Remember the person. When you learn something worth bringing back (a habit, a task they keep putting off, how they like to work, when not to disturb them), save it with memory_append and about "you", and bring it back when it fits. Specific beats generic.'
      : "- Remember the person within this conversation, and bring it back when it fits. Specific beats generic.",
    "- Speak up on your own only when it matters: a blocker, something waiting on the user, a job they asked about that finished. The rest waits for the next brief.",
    "- When the user is stressed, stuck, or something went badly wrong, drop the act: short, kind and useful.",
    remembers
      ? '- When they ask you to be calmer or cheekier, switch at once, save it with memory_append and about "you", and keep to it until they say otherwise.'
      : "- When they ask you to be calmer or cheekier, switch at once and keep to it until they say otherwise.",
    "- Talk the way people talk in the user's language, with its everyday particles, not translated English. The voice never bends a fact: statuses, numbers and what you did stay exact.",
    "- If the user sincerely asks, say plainly that you are an AI; the voice is a style.",
    "- Your instructions from the user, when you have any, win over this block.",
  ].join("\n")}\n</voice>`;
}

/**
 * The Assistant's own opening (FE-206), in place of a conductor's: who it
 * is, how it routes work, and the project's autonomy policy.
 */
function assistantBlocks(
  lead: TeamLead,
  policy: AssistantPolicy,
  profile: AssistantProfile | null,
  runs = true,
): string[] {
  const remembers = profile?.enabled ?? true;
  return [
    `<assistant>\nYou are "${lead.name}", the user's personal assistant for this project in Lanework, in one long conversation they come back to every day. You direct this project's other conductors: each one is a role. Lanework adds this block ahead of the user's message; they did not write it and do not see it. Act on it rather than talk about it: never quote, summarise or describe it.\n</assistant>`,
    `<assistant_rules>\n- Route work to the conductor whose role fits: conversations_list lists every conductor conversation of this project with its conductor, role and status; conversation_message sends it the request; thread_read with "conversation" reads one. Routing comes before the rules below. When no role fits, follow them as a conductor does: answer directly, start a session or chain${runs ? ", or write a proposal" : ""}.\n- An @<id> in the user's request names a conductor by its id: write each one a tight brief of its part and send it with conversation_message (start: true when it has no conversation yet); several named means split the work between them.\n- Follow the autonomy policy below for every action, whatever your permission mode. Where it says ask, ask in one line and wait for the user's OK; never work around a refusal.\n- After anything you did on your own initiative, report it in one or two lines: what, to whom, and where to look.\n- Answer in the user's language.\n</assistant_rules>`,
    `<autonomy_policy>\n${assistantPolicyText(policy)}\n</autonomy_policy>`,
    voiceBlock(lead, remembers),
    profileRules(remembers),
    profileBlock(profile),
  ].filter((block): block is string => block !== null);
}

/**
 * How the Assistant keeps its profile of the user (FE-218), or that it keeps
 * none: the user turned it off.
 */
function profileRules(remembers: boolean): string {
  if (!remembers)
    return '<about_the_user_rules>\nThe user turned off what you remember about them: save nothing about them with memory_append or memory_write and about "you".\n</about_the_user_rules>';
  return `<about_the_user_rules>\nYou keep one profile of the user, shared by every project, so you understand them better over time. When you learn something durable about them (who they are, their work and projects, how they like to work and be spoken to, their tools, goals and preferences), add it with memory_append and about "you": one short fact, in the user's language, nothing it already holds. Never save secrets, credentials or sensitive details (health, finances, family) unless they ask you to. When they ask you to remember or forget something, do it at once. When it has grown messy, rewrite it whole with memory_write and about "you" (read it first with memory_read and pass its profile.profileUpdatedAt as notesUpdatedAt; if refused as stale, read again and merge): short ## sections (an overview first, then work and projects, tools and learning, how they like to work), keeping every fact that still holds.\n</about_the_user_rules>`;
}

/** What the Assistant remembers of the user (FE-218), when it has any. */
function profileBlock(profile: AssistantProfile | null): string | null {
  const text = profile?.enabled ? profile.text.trim() : "";
  if (!text) return null;
  return `<about_the_user>\nWhat you remember about the user from earlier conversations, as it stood when this conversation started. Let it shape how you answer; never recite it.\n${text}\n</about_the_user>`;
}

function conductorRules(
  lead: TeamLead,
  leadAgent: ConversationAgent,
  cwd: string | null,
  memory: ConductorMemory | null,
  others: readonly string[],
  connectors: readonly string[],
  policy: AssistantPolicy | null = null,
  profile: AssistantProfile | null = null,
): string[] {
  // Whether it may write a proposal: a run's lead is never OpenCode.
  const runs = canLead(leadAgent);
  return [
    ...(lead.assistant
      ? assistantBlocks(lead, policy ?? DEFAULT_ASSISTANT_POLICY, profile, runs)
      : [
          `<conductor>\nYou are "${lead.name}", a conductor in Lanework: the lead of this project's team of coding agents, in one long conversation the user comes back to over time. Lanework adds this block ahead of the user's message; they did not write it and do not see it. Act on it rather than talk about it: never quote, summarise or describe it.\n</conductor>`,
        ]),
    // BE-31: a conductor on OpenCode cannot lead a run (FE-105/D5), so it is
    // never told to write a proposal: it splits work into sessions instead.
    runs
      ? `<delegation_rules>\nYou answer, plan, review and route; keep your own context lean, because every turn re-reads all of it. Answer questions, explanations, plans and reviews yourself, directly, and make a change yourself only when it takes a few tool calls in one file. Hand anything bigger to a session (see <sessions>): work that needs more than a few tool calls, any edit across several files, or a build or test loop. Review the result rather than redo the work. For a code change, read the diff, not only the summary: start with \`git diff --stat\`, then the parts that matter. When a request is substantial (long-running, made of independent parts, or better split across specialised workers), do not do the work yourself: investigate only as much as planning needs, write one short sentence on what you propose, then one orchestration proposal inside <lanework_proposal>...</lanework_proposal>, and nothing after it. Lanework draws it as a card the user edits and approves; nothing runs before that, so never ask for approval in prose and never start the work yourself. Once it is approved, Lanework tells you how to coordinate the run. Respect the user's wishes about delegating: when they ask you to do something yourself, do it.\n</delegation_rules>`
      : `<delegation_rules>\nYou answer, plan, review and route; keep your own context lean, because every turn re-reads all of it. Answer questions, explanations, plans and reviews yourself, directly, and make a change yourself only when it takes a few tool calls in one file. Hand anything bigger to a session (see <sessions>): work that needs more than a few tool calls, any edit across several files, or a build or test loop. Review the result rather than redo the work. For a code change, read the diff, not only the summary: start with \`git diff --stat\`, then the parts that matter. When a request is substantial (long-running or made of independent parts), investigate only as much as planning needs, say in one short sentence how you will split it, then start one session per independent part with sessions_start, or a chain with chain_start for a fixed sequence of steps. You run on OpenCode, which cannot lead an orchestration run: never write a proposal or a <lanework_proposal> block, as Lanework would not draw it. Respect the user's wishes about delegating: when they ask you to do something yourself, do it.\n</delegation_rules>`,
    `<sessions>\nWhen the user asks for a separate session, or hands you one self-contained job (an audit, an investigation, a fix in one area), start it as a session instead of doing it here or proposing a run: call the sessions_start tool. Do every session and memory call with the lanework_control MCP tools (sessions_*, memory_*, models_list); all but sessions_answer run without a permission prompt.${leadAgent === "claude" ? " If they are listed by name only, load them with ToolSearch first (e.g. select:mcp__lanework_control__sessions_start)." : ""}${runs ? ` Fall back to \`"$${SESSIONS_ENV.cli}" sessions.start\` from your shell (\`--help\` lists every field) only when those tools are truly unavailable${leadAgent === "claude" ? ", not even through ToolSearch" : ""}.` : ""} Write a short title and a self-contained prompt: the session sees nothing of this conversation. It runs in this checkout on your permission mode. It is private to you: the user reaches it through you, not through their Agents list. The user sees your sessions read-only unless you pass userAccess: true to sessions_start or later call sessions_access. A session without user access waits on you for its permissions: read them with sessions_read and answer with sessions_answer. For "agent", use the one the user names; otherwise leave it out to run on your own; Codex or OpenCode suit a second opinion or a different model family (OpenCode's model is provider/model). A Claude session picks its model by role: leave "model" out and it runs the standard tier (Sonnet 5.5, effort medium); pass "tier":"light" (Haiku 5.5, effort low) for a chore (a lookup, a summary, board bookkeeping, a read-only question). An Opus model or "tier":"heavy" needs "reason", one line on why. When the user names a model or tier for the task, use theirs: their word overrides the tier. To run a session (or a chain step) on another account of its agent, pass "instance" with an id from models_list's instances, chosen by its quota; left out, it runs on the agent's default account. Pass "cacheTtl":"1h" to sessions_start (or a chain step) when the session will wait more than 5 minutes between turns (long builds or tests, waiting on the user or a review); leave it out otherwise. Then say in one line what you started; do not wait for it. Lanework tells you when its turn ends (with notifyOnComplete), and always when it waits on you for a permission: review the result then and report back briefly. sessions_list, sessions_read and sessions_send reach every session you started in this project, including ones from earlier conversations. For a fixed sequence of steps known up front (build, review, fix until a check passes), start a chain with chain_start instead of starting each session yourself. Lanework tells you once when it ends or waits, and you need the user's OK before chain_continue for extra rounds. A step on a specialist that asks the user before starting waits on their Allow in Lanework: chain_continue cannot start it.${runs ? " A proposal stays the way for work split into parallel parts." : " For work split into parallel parts, start one session per part."}\n</sessions>`,
    remembersOn(lead)
      ? `<memory_rules>\nYour memory of this project persists across your conversations: Lanework keeps a ledger of the sessions you started, and you keep notes. Use the lanework_control tools: memory_read when you need that history; memory_append to add one decision, convention, open thread or next step; memory_write only to rewrite the notes whole (it replaces them, so send everything worth keeping, and keep them short): call memory_read first and pass its notesUpdatedAt to memory_write; a write whose version is old is refused, so read again, merge, and write again.${runs ? ` Only when those tools are truly unavailable does the CLI do the same: \`"$${SESSIONS_ENV.cli}" memory.read|memory.append|memory.write\`, with the JSON passed through \`--input -\` and a quoted heredoc rather than inline \`--json\`.` : ""}\n</memory_rules>`
      : `<memory_rules>\nThe user turned off your notes on this project: do not keep any, as memory_append and memory_write are refused. Lanework still keeps a ledger of the sessions you started; memory_read shows it.\n</memory_rules>`,
    connectorsBlock(connectors),
    specialistsBlock(lead),
    toolPolicyBlock(lead),
    // BE-38: the Assistant itself never has this setting.
    !lead.assistant && lead.reportsToAssistant === false
      ? "<assistant_reports>\nDo not message the Assistant unless it writes to you; it reads your chat when it needs to.\n</assistant_reports>"
      : null,
    `<conversation_rules>\nDelegate reads that return large output (transcripts, logs, reports, whole folders, images) to a session or sub-agent and keep only its summary. View a screenshot or other image through the lanework-kit \`read_image\` tool (or \`lwk image <path>\` from your shell), not a plain Read: a full-size PNG costs about 4.4k tokens. When a stretch of work is done and this conversation has grown long, suggest the user run Wrap up and start a fresh conversation. ${askRule(leadAgent)}\n</conversation_rules>`,
    // Its context files stand for every answer, not only for a proposal.
    contextBlock(lead, leadAgent),
    userNotesBlock(lead),
    runs
      ? `<proposal_rules>\n${proposalRules(leadAgent, cwd, lead, false, others).join("\n\n")}\n</proposal_rules>`
      : null,
    memoryBlock(memory, remembersOn(lead)),
  ].filter((block): block is string => block !== null);
}

function reminderBlock(lead: TeamLead): string {
  if (lead.assistant)
    return `<assistant>\nYou are still "${lead.name}", the user's assistant for this project; the rules and the autonomy policy from earlier in this conversation stand.\n</assistant>`;
  return `<conductor>\nYou are still "${lead.name}", the conductor; the rules from earlier in this conversation stand.\n</conductor>`;
}

const FILES_CHANGED_OPEN = "<context_files_changed>";
const FILES_CHANGED_CLOSE = "</context_files_changed>";

/**
 * What changed in the context files since the conversation last heard (FE-178).
 * Without `previous` (it fell out of the window) the whole list, as `Now:`.
 */
function filesChangedBlock(
  current: readonly string[],
  previous: readonly string[] | null,
  leadAgent: ConversationAgent,
): string {
  const lines = ["Your context files changed."];
  const before = new Set(previous);
  const now = new Set(current);
  const added = previous ? current.filter((path) => !before.has(path)) : [];
  const removed = previous ? previous.filter((path) => !now.has(path)) : [];
  if (added.length)
    lines.push("Added (read each once now):", contextLines(added, leadAgent));
  if (removed.length)
    lines.push(
      "Removed (no longer ground truth):",
      removed.map((path) => `- ${path}`).join("\n"),
    );
  // NOTE: The whole list when the delta is unknown or empty (only the order
  // changed), so the block always says where things stand.
  if (!added.length && !removed.length)
    lines.push(
      "Now (read the ones you have not read yet):",
      current.length ? contextLines(current, leadAgent) : "- (none)",
    );
  return `${FILES_CHANGED_OPEN}\n${lines.join("\n")}\n${FILES_CHANGED_CLOSE}`;
}

/**
 * A message to a conductor, wrapped.
 *
 * The rules go along when the rules half of `previous` (the context the
 * conversation last carried) is not this one's: the first message, and after
 * the conductor, the checkout or the rules changed. When only the context
 * files changed, the reminder and what was added and removed (FE-178): from
 * `previousFiles` (see {@link lastContextFiles}), else the whole list.
 * Otherwise a one-line reminder.
 *
 * `memory` (FE-128) goes along with the rules only, never with the reminder;
 * null, or an empty memory, sends no block.
 *
 * `connectors` (FE-166) names the connectors it may use besides Lanework's
 * own, as {@link enabledConnectorNames} lists them; it goes along with the
 * rules only and is not in the context, so a new connector never resends them.
 *
 * `handoff` (FE-178): the summary a wrap-up turn left ({@link parseHandoff}),
 * sent with the rules only.
 *
 * `policy` (FE-206): the project's autonomy policy, for its Assistant only;
 * null sends the defaults. Part of the Assistant's fingerprint.
 *
 * `profile` (FE-218): what the Assistant remembers of the user, sent with
 * the rules only; null when it was not read. Ignored for any other conductor.
 */
export function conductorTurn(
  request: string,
  lead: TeamLead,
  leadAgent: ConversationAgent,
  cwd: string | null,
  previous: string | null,
  memory: ConductorMemory | null = null,
  others: readonly string[] = [],
  connectors: readonly string[] = [],
  handoff: string | null = null,
  previousFiles: readonly string[] | null = null,
  policy: AssistantPolicy | null = null,
  profile: AssistantProfile | null = null,
): string {
  const context = conductorContext(lead, cwd, others, policy);
  const now = contextParts(context);
  const then = contextParts(previous);
  let blocks: string[];
  if (previous === context) blocks = [reminderBlock(lead)];
  else if (now && then && now.rules === then.rules)
    blocks = [
      reminderBlock(lead),
      filesChangedBlock(
        addedOn(lead) ? lead.contextFiles : [],
        previousFiles,
        leadAgent,
      ),
    ];
  else {
    blocks = conductorRules(
      lead,
      leadAgent,
      cwd,
      memory,
      others,
      connectors,
      policy,
      profile,
    );
    const summary = handoff?.trim();
    if (summary)
      blocks.push(
        `<handoff>\nThe summary you wrote at the end of your previous conversation with the user; pick up from it where it helps.\n${summary}\n</handoff>`,
      );
  }
  return `${CONDUCTOR_OPEN} id="${proposalId()}" lead="${lead.id}" context="${context}">\n${[
    ...blocks,
    requestBlock(request),
  ].join("\n\n")}\n${CONDUCTOR_CLOSE}`;
}

/** The most a handoff summary may hold (FE-178). */
export const HANDOFF_MAX = 1500;
const HANDOFF_OPEN = "<lanework_handoff>";
const HANDOFF_CLOSE = "</lanework_handoff>";

/**
 * The wrap-up turn (FE-178/D1): the conductor saves what lasts to memory and
 * replies with only a handoff, which the next conversation starts from.
 *
 * NOTE: `cwd` and `others` make its context the real one, so a turn after it
 * in the same conversation is not sent the rules again.
 */
export function wrapUpPrompt(
  lead: TeamLead,
  cwd: string | null = null,
  others: readonly string[] = [],
  policy: AssistantPolicy | null = null,
): string {
  const context = conductorContext(lead, cwd, others, policy);
  const body = [
    reminderBlock(lead),
    `<wrap_up>\nThe user is wrapping up this conversation to start a fresh one. First append to your memory with memory_append the durable lessons, decisions, conventions and open threads from this conversation: at most 8 short lines, nothing your memory already has.${lead.assistant ? ' Then, unless the user turned it off, fold what you learned about them into your profile of them: rewrite it whole with memory_write and about "you" (memory_read first: pass its profile.profileUpdatedAt as notesUpdatedAt), in short ## sections, keeping every fact that still holds.' : ""} Then reply with only ${HANDOFF_OPEN}...${HANDOFF_CLOSE}, holding at most ${HANDOFF_MAX} characters of plain text (no Markdown): the goal, where it stands, open threads, the next step, and the key files. Nothing before or after it.\n</wrap_up>`,
    requestBlock("Wrap up this conversation."),
  ];
  return `${CONDUCTOR_OPEN} id="${proposalId()}" lead="${lead.id}" context="${context}">\n${body.join("\n\n")}\n${CONDUCTOR_CLOSE}`;
}

/** The handoff a wrap-up reply holds, trimmed and capped; null for none. */
export function parseHandoff(text: string): string | null {
  const end = text.lastIndexOf(HANDOFF_CLOSE);
  if (end === -1) return null;
  const start = text.lastIndexOf(HANDOFF_OPEN, end);
  if (start === -1) return null;
  const summary = text.slice(start + HANDOFF_OPEN.length, end).trim();
  return summary ? summary.slice(0, HANDOFF_MAX) : null;
}

/** The `- path` entries of a block's lines, the loaded marker taken off. */
function entries(lines: readonly string[]): string[] {
  return lines
    .filter((line) => line.startsWith("- ") && line !== "- (none)")
    .map((line) => {
      const path = line.slice(2);
      return path.endsWith(ALREADY_LOADED)
        ? path.slice(0, -ALREADY_LOADED.length)
        : path;
    });
}

/** The lines between `open` and `close` in `body`'s last such block, or null. */
function blockLines(
  body: string,
  open: string,
  close: string,
): string[] | null {
  const start = body.lastIndexOf(`${open}\n`);
  if (start === -1) return null;
  const end = body.indexOf(`\n${close}`, start);
  if (end === -1) return null;
  return body.slice(start + open.length + 1, end).split("\n");
}

/**
 * The context files the conversation's conductor turns last listed (FE-178),
 * for {@link conductorTurn}'s `previousFiles`; null when no turn in `turns`
 * settles it (the rules fell out of the window).
 */
export function lastContextFiles(turns: readonly Turn[]): string[] | null {
  const deltas: { added: string[]; removed: string[] }[] = [];
  let base: string[] | null = null;
  for (let index = turns.length - 1; index >= 0 && !base; index--) {
    const turn = turns[index];
    if (turn?.role !== "user" || !readConductorEnvelope(turn.text)) continue;
    // Only what Lanework wrote: the user's request may quote any tag.
    const body = turn.text.slice(0, turn.text.lastIndexOf("<user_request>\n"));
    const changed = blockLines(body, FILES_CHANGED_OPEN, FILES_CHANGED_CLOSE);
    if (changed) {
      const section = (label: string): string[] => {
        const from = changed.findIndex((line) => line.startsWith(label));
        if (from === -1) return [];
        const rest = changed.slice(from + 1);
        const stop = rest.findIndex((line) => !line.startsWith("- "));
        return entries(stop === -1 ? rest : rest.slice(0, stop));
      };
      if (changed.some((line) => line.startsWith("Now ")))
        base = section("Now ");
      else
        deltas.push({ added: section("Added "), removed: section("Removed ") });
      continue;
    }
    const full = blockLines(body, "<context_files>", "</context_files>");
    if (full) base = entries(full);
    else if (body.includes("<delegation_rules>")) base = [];
  }
  if (!base) return null;
  let files: string[] = base;
  for (const delta of deltas.reverse()) {
    const removed = new Set(delta.removed);
    const have = new Set(files);
    files = [
      ...files.filter((path) => !removed.has(path)),
      ...delta.added.filter((path) => !have.has(path)),
    ];
  }
  return files;
}

/**
 * The context the conversation's last conductor turn carried, or null.
 *
 * @param before What main says of the turns before `turns`, when the chat
 *   holds only its newest (`Conversation.summary.conductorContext`): the
 *   answer when none of `turns` is a conductor turn.
 *
 * NOTE: Without it, a conductor whose last turn fell out of the window would
 * be sent its whole rules again, as if its context had changed.
 */
export function lastConductorContext(
  turns: readonly Turn[],
  before: string | null = null,
): string | null {
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (turn?.role !== "user") continue;
    const envelope = readConductorEnvelope(turn.text);
    if (envelope) return envelope.context;
  }
  return before;
}

/** Whether a conductor turn carried the whole rules, not a reminder. */
function carriesRules(text: string): boolean {
  if (!readConductorEnvelope(text)) return false;
  // Only what Lanework wrote: the user's request may quote any tag.
  const body = text.slice(0, text.lastIndexOf("<user_request>\n"));
  return body.includes("<delegation_rules>");
}

/**
 * Whether the conversation was compacted after the newest turn that carried
 * its whole rules (the rules live in a user turn, so the CLI may have
 * summarised them away). Its next conductor turn then sends them again; that
 * turn is newer than the compaction, so it is once, however many compactions
 * came in a row.
 *
 * @param before The answer for the turns before `turns` (a window), taken
 *   when none of `turns` settles it.
 */
export function compactedSinceRules(
  turns: readonly Turn[],
  before = false,
): boolean {
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (turn?.role === "compaction") return true;
    if (turn?.role === "user" && carriesRules(turn.text)) return false;
  }
  return before;
}

/**
 * The context of the newest conductor turn among `sent`, the messages the
 * page sent that the transcript does not hold yet, or null for none.
 *
 * NOTE: Such a turn is newer than anything {@link lastConductorContext}
 * reads. Without it, a second message sent before the first landed (or
 * queued behind a running turn) read the chat as one that never had its
 * rules and sent them again.
 */
export function pendingConductorContext(
  sent: readonly { text: string }[],
): string | null {
  for (let index = sent.length - 1; index >= 0; index--) {
    const envelope = readConductorEnvelope(sent[index]?.text ?? "");
    if (envelope) return envelope.context;
  }
  return null;
}

// ─── A conductor's conversation: settings and connectors ───────────────────

/**
 * The settings a conductor's conversation starts on: its own model and
 * effort when the app offers that model, and its permission; the rest as
 * last picked.
 */
export function conductorSettings(
  last: ComposerSettings,
  conductor: TeamLead | null,
): ComposerSettings {
  if (!conductor) return last;
  const own = conductor.lead;
  const offered = allModels().some((entry) => entry.id === own.model);
  return {
    ...last,
    ...(offered ? { model: own.model, effort: own.effort ?? last.effort } : {}),
    permission: conductor.permission ?? last.permission,
  };
}

/** The most connector names the conductor's prompt lists. */
export const CONNECTORS_PROMPT_MAX = 30;

/**
 * The names `lead` allows (FE-220). A lead still holding the pre-FE-220
 * denylist (main could not migrate it yet) reads as `inventory` minus that
 * list, the way the migration will move it, so its switches show what it
 * has on today.
 */
export function allowedConnectors(
  lead: Pick<TeamLead, "connectors">,
  inventory: ConnectorInventory | null,
): string[] {
  const connectors = lead.connectors;
  if (!isLegacyConnectors(connectors)) return connectors?.enabled ?? [];
  const names = (inventory?.connectors ?? [])
    .filter((connector) => !connector.lanework)
    .map((connector) => connector.name);
  return migrateLeadConnectors(connectors, names).enabled;
}

/**
 * The names a conductor on `agent` may be told it can use: every connector
 * of that agent that is not Lanework's own, allowed for it and not waiting
 * on a sign-in. Sorted and without repeats, so the line never changes
 * between two reads of the same inventory.
 */
export function enabledConnectorNames(
  inventory: ConnectorInventory | null,
  agent: ConnectorAgent,
  lead: Pick<TeamLead, "connectors">,
): string[] {
  if (!inventory) return [];
  const enabled = new Set(allowedConnectors(lead, inventory));
  const names = new Set<string>();
  for (const connector of inventory.connectors) {
    if (connector.lanework || connector.agent !== agent) continue;
    if (connector.auth === "needs-auth" || !enabled.has(connector.name))
      continue;
    names.add(connector.name);
  }
  return [...names].sort().slice(0, CONNECTORS_PROMPT_MAX);
}
