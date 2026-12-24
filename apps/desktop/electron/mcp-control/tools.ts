// The lanework-control tools this app serves (FE-197/D7): the contract's
// `CONTROL_TOOLS` with the desktop's harness instances added, until
// `@lanework/contracts` names them itself.
//
// - sessions_start, each chain_start step, run_delegate and run_retry take
//   an optional `instance`: the harness instance (one account of Claude
//   Code or Codex) the session or worker runs on.
// - sessions_start and each chain_start step take an optional `specialist`:
//   one of the conductor's named workers (`role` is its older name) (FE-223),
//   and optional `connectors`: the conductor's connectors the session may
//   use, none when left out (FE-227).
// - run_list and models_list say they list those instances with their quota.
// - thread_read takes an optional `conversation`, and conversations_list and
//   conversation_message say what the project's Assistant reaches (FE-206);
//   conversation_message takes an optional `start`: the Assistant starts a
//   conductor's conversation itself (BE-17).
// - conductors_stop, conductors_reset and conductors_update (BE-21) are the
//   contract's, served to the project's Assistant (`assistant` role) as is.
// - routines_list, routines_create, routines_update and routines_set_enabled
//   (FE-234) are the desktop's own, served to the project's Assistant only.
// - memory_append and memory_write take an optional `about: "you"`: the
//   project's Assistant keeps its profile of the user with them (FE-218).
// - memory_write's `notesUpdatedAt` (BE-62) is the contract's since
//   `@lanework/contracts` 0.13.0, required there; only the Assistant's
//   profile wording ("With \"you\"", ABOUT_YOU) is the app's own.
//
// NOTE: Literals only: every description sits in the agent's cached prompt
// prefix. `scripts/mcp-parity.mjs` checks the server against this list, so
// the two cannot drift. Imports nothing but the contract, so Bun runs it
// from the parity script as is.
import {
  type ControlToolContract,
  controlToolsFor,
  type ToolParam,
} from "@lanework/contracts";

const INSTANCE: ToolParam = {
  type: "string",
  maxLength: 64,
  description:
    "A harness instance id from run_list's instances (one account, e.g. Claude Code - Personal). Left out: its agent's default instance. Named without agent, the agent is the instance's",
};

const SESSION_INSTANCE: ToolParam = {
  type: "string",
  maxLength: 64,
  description:
    "A harness instance id from models_list's instances (one account, e.g. Claude Code - Personal); it must be the agent's, and may go with a specialist. Left out: the agent's default instance",
};

// NOTE: 40 is the specialist name's maximum length, written as a literal
// because this file imports nothing but the contract.
const SPECIALIST: ToolParam = {
  type: "string",
  maxLength: 40,
  description:
    "One of your specialists by name: it fixes the agent, model and effort, so leave those out. A specialist that asks the user before starting waits on their Allow in Lanework. role is the older name for the same field.",
};

// FE-227/D1: a session starts without its conductor's connectors.
const CONNECTORS: ToolParam = {
  type: "string[]",
  description:
    "The connectors (MCP servers) of yours this session may use, by name. Left out, it gets none: name only those its task needs",
};

// BE-26: a session's prompt-cache TTL; 5m unless the user may work in it.
const CACHE_TTL: ToolParam = {
  type: "string",
  enum: ["5m", "1h"],
  description:
    'Pass "1h" when the session will wait more than 5 minutes between turns (long builds or tests, waiting on the user or a review); left out, it is 5m, or 1h when the user has access',
};

// BE-25: Antigravity runs sessions, chain steps and workers, and leads
// conductors, but the contract's enums stop at OpenCode. BE-31: a conductor
// may run on OpenCode too. Literals: the app's `SESSION_AGENTS`,
// `WORKER_AGENTS` and `CONDUCTOR_AGENTS`.
const AGENTS = ["claude", "codex", "opencode", "antigravity"];
const AGENT: ToolParam = { type: "string", enum: AGENTS };
const SESSION_AGENT: ToolParam = {
  ...AGENT,
  description: "The CLI it runs on (Antigravity's models are agy:<id>)",
};
const LEAD_AGENT: ToolParam = {
  type: "string",
  enum: ["claude", "codex", "antigravity", "opencode"],
  description: "The CLI it runs on (OpenCode's models are provider/model)",
};

const ABOUT_YOU: ToolParam = {
  type: "string",
  enum: ["you"],
  description:
    'The project\'s Assistant only: "you" for what it remembers about the user (every project), left out for its notes on this project. With "you", notesUpdatedAt is the profile.profileUpdatedAt memory_read gave you',
};

/**
 * What each tool changes: new parameters, new parameters of an object[]
 * parameter's items (`items`), and a sentence after its description.
 */
const OVERLAY: Record<
  string,
  {
    properties?: Record<string, ToolParam>;
    items?: Record<string, Record<string, ToolParam>>;
    describe?: string;
  }
> = {
  // BE-15: with no model named, the tier picks a Claude session's model.
  sessions_start: {
    properties: {
      agent: SESSION_AGENT,
      instance: SESSION_INSTANCE,
      specialist: SPECIALIST,
      connectors: CONNECTORS,
      cacheTtl: CACHE_TTL,
      tier: {
        type: "string",
        enum: ["light", "standard", "heavy"],
        description:
          'With no model, specialist or instance, the tier picks a Claude session\'s model: "standard" (Sonnet, effort medium) when left out, "light" (Haiku, effort low) for a chore, "heavy" (Opus) only with reason',
      },
      reason: {
        type: "string",
        maxLength: 200,
        description:
          'Why it needs Opus or "tier": "heavy": one line, required for those',
      },
    },
  },
  chain_start: {
    items: {
      steps: {
        agent: {
          ...AGENT,
          description:
            "The CLI it runs on, without a role (Antigravity's models are agy:<id>)",
        },
        instance: SESSION_INSTANCE,
        specialist: SPECIALIST,
        connectors: CONNECTORS,
        cacheTtl: CACHE_TTL,
      },
    },
  },
  conductors_create: { properties: { agent: LEAD_AGENT } },
  run_delegate: { properties: { agent: AGENT, instance: INSTANCE } },
  // BE-64: the worker's status, its diff, and the cap on returned rounds.
  run_get: {
    properties: {
      diff: {
        type: "boolean",
        description:
          "Also return what the worker changed, once it stopped: read it before run_review of a code change",
      },
    },
    describe:
      "reportStatus is what the worker says of its task; not_stated is never done. briefCheck, when the run asks for it, lists what the diff misses or adds against the task. facts is what its files show: failed needs a fix, unsure a look. checkRuns is each approved check command with its real exit status and last output.",
  },
  run_message: {
    describe:
      "Finished work may be sent back 3 times per task; the next one is held until the user allows it, and the answer then holds askedUser.",
  },
  run_retry: {
    properties: { agent: AGENT, instance: INSTANCE },
    describe:
      "instance (optional) moves it to another account of its agent the same way. It counts as sending the work back, as run_message does.",
  },
  run_list: {
    describe:
      "run.instances lists every harness instance (one account of Claude Code or Codex) with its display name and its own quota, also as quota lines; run_delegate and run_retry may name one as instance.",
  },
  // FE-206: the project's Assistant reaches every conductor conversation.
  thread_read: {
    properties: {
      conversation: {
        type: "string",
        maxLength: 64,
        description:
          "The project's Assistant only: another conductor conversation's id (to, from conversations_list) to read instead of your own thread",
      },
    },
  },
  conversations_list: {
    describe:
      'The project\'s Assistant gets every conductor conversation of its project, each with its conductor, role and status (idle, running, waiting). It also gets each conductor with no conversation yet, status "unopened" and to its conductor id: message it with conversation_message and start: true to start its conversation.',
  },
  // BE-17: the project's Assistant starts a conductor's conversation itself.
  conversation_message: {
    properties: {
      start: {
        type: "boolean",
        description:
          "The project's Assistant only: with a conductor's id as to, start that conductor's conversation when it has none, this message its first turn. At most 3 you started run at once. One that has a conversation is only messaged",
      },
    },
    describe:
      "The project's Assistant may name any conductor conversation by its to id, or a conductor's id for its newest one.",
  },
  // FE-218: the project's Assistant keeps a profile of the user.
  memory_read: {
    describe:
      "The answer carries notesUpdatedAt, the version memory_write needs. The project's Assistant also gets profile: {text, profileUpdatedAt}, what it remembers about the user.",
  },
  memory_append: {
    properties: { about: ABOUT_YOU },
    describe:
      'The project\'s Assistant only: with about "you", add one fact about the user to what it remembers of them in every project instead.',
  },
  memory_write: {
    properties: { about: ABOUT_YOU },
    describe:
      "Call memory_read first and pass its notesUpdatedAt: a write without it, or after your notes changed, is refused. The project's Assistant only: with about \"you\", rewrite the whole of what it remembers about the user instead, as short ## sections in the user's language; the version is then memory_read's profile.profileUpdatedAt.",
  },
  models_list: {
    properties: {
      agent: { ...AGENT, description: "Only this agent's models" },
    },
    describe:
      "instances lists, per agent, every account a task may run on (its instance id and display name) with that account's own quota.",
  },
};

// FE-234/D8a: the Assistant's routine tools. Literals, as the rest: they sit
// in its cached prompt prefix. The action is the desktop's own, so it is cast
// to the contract's union.
const ROUTINE_ID: ToolParam = {
  type: "string",
  maxLength: 128,
  description: "A routine's id from routines_list",
};

const ROUTINE_SCHEDULE: ToolParam = {
  type: "object",
  description:
    'When it runs, read in timezone. kind "preset": preset hourly (minute), daily or weekdays (hour, minute), weekly (weekday 0 Sunday to 6, hour, minute); kind "cron": expr, five fields; kind "once": at, ISO date-time with offset. Runs are held to 08:00-19:00 Mon-Fri and at least 30 minutes apart',
  properties: {
    kind: { type: "string", enum: ["preset", "cron", "once"] },
    preset: {
      type: "string",
      enum: ["hourly", "daily", "weekdays", "weekly"],
    },
    hour: { type: "integer", minimum: 0, maximum: 23 },
    minute: { type: "integer", minimum: 0, maximum: 59 },
    weekday: { type: "integer", minimum: 0, maximum: 6 },
    expr: { type: "string", maxLength: 200 },
    at: { type: "string", maxLength: 64 },
  },
  required: ["kind"],
};

const ROUTINE_FIELDS: Record<string, ToolParam> = {
  name: { type: "string", maxLength: 200, description: "One line" },
  prompt: {
    type: "string",
    maxLength: 20000,
    description:
      "What the routine checks and what a good report holds, in the user's words. Lanework adds the 5-line output rule and the silence rule",
  },
  schedule: ROUTINE_SCHEDULE,
  timezone: {
    type: "string",
    maxLength: 64,
    description:
      "IANA zone, e.g. Asia/Ho_Chi_Minh; left out, the profile's or the machine's",
  },
  allowWrites: {
    type: "boolean",
    description:
      "Only when the user named write kinds it may use; left out, read-only. Commit, push, release and moving a card to done always ask",
  },
  agent: {
    type: "string",
    enum: ["claude", "antigravity"],
    description:
      "The agent it runs on, only when the user named Antigravity; left out, claude. Changing it on an update resets the model to that agent's default unless model is sent",
  },
  model: {
    type: "string",
    maxLength: 100,
    description:
      "A model id models_list offers for the agent: for claude never Opus or Fable, left out claude-sonnet-5-5; for antigravity an agy: id, left out agy's preferred one",
  },
  effort: {
    type: "string",
    enum: ["low", "medium", "high"],
    description: "Left out, medium",
  },
  allowCommands: {
    type: "string[]",
    description:
      "At most 5 Bash rules a run may use without asking, e.g. Bash(python3 -I .claude/tools/x/main.py scan:*) for that command and its arguments; only commands the user named. Never chained, redirected or substituted; [] on an update clears them",
  },
};

const ROUTINE_TOOLS: ControlToolContract[] = [
  {
    name: "routines_list" as ControlToolContract["name"],
    action: "routines.list" as ControlToolContract["action"],
    role: "assistant",
    description:
      "This project's routines: id, name, schedule, zone, on or off, allowWrites, agent, model, effort, allowCommands and next run.",
    readOnly: true,
    properties: {},
  },
  {
    name: "routines_create" as ControlToolContract["name"],
    action: "routines.create" as ControlToolContract["action"],
    role: "assistant",
    description:
      "Save a scheduled routine, always Off; the user approves the call. First ask, in one message, only what is still missing of: schedule and zone, the source (board, PRs, a session), the result a good report holds, the approval boundary (read-only unless writes are named), what to do when a source is missing. Show a one-line summary, then call. It first runs at its first slot, never at once. Turn it on only with routines_set_enabled, and only when the user asked for that.",
    readOnly: false,
    properties: ROUTINE_FIELDS,
    required: ["name", "prompt", "schedule"],
  },
  {
    name: "routines_update" as ControlToolContract["name"],
    action: "routines.update" as ControlToolContract["action"],
    role: "assistant",
    description:
      "Edit a routine of this project; send only what changes. The user approves the call. It never turns a routine on or off.",
    readOnly: false,
    properties: { id: ROUTINE_ID, ...ROUTINE_FIELDS },
    required: ["id"],
  },
  {
    name: "routines_set_enabled" as ControlToolContract["name"],
    action: "routines.set_enabled" as ControlToolContract["action"],
    role: "assistant",
    description:
      "Turn a routine on or off, only when the user asked for that in this chat; the user approves the call. When it turns on, tell them in one line that it is on and when it first runs (nextRunAt).",
    readOnly: false,
    properties: {
      id: ROUTINE_ID,
      enabled: { type: "boolean" },
    },
    required: ["id", "enabled"],
  },
];

function withOverlay(tool: ControlToolContract): ControlToolContract {
  const change = OVERLAY[tool.name];
  if (!change) return tool;
  const properties = { ...tool.properties, ...change.properties };
  for (const [name, extra] of Object.entries(change.items ?? {})) {
    const param = properties[name];
    if (param?.type !== "object[]") continue;
    properties[name] = {
      ...param,
      properties: { ...param.properties, ...extra },
    };
  }
  return {
    ...tool,
    description: change.describe
      ? `${tool.description} ${change.describe}`
      : tool.description,
    properties,
  };
}

const cache = new Map<string, ControlToolContract>();

/** One tool as this app serves it; the same object on every call. */
function served(tool: ControlToolContract): ControlToolContract {
  let out = cache.get(tool.name);
  if (!out) {
    out = withOverlay(tool);
    cache.set(tool.name, out);
  }
  return out;
}

/** {@link controlToolsFor}, as this app serves each tool. */
export function desktopControlToolsFor(
  roles: Parameters<typeof controlToolsFor>[0],
): ControlToolContract[] {
  return [
    ...controlToolsFor(roles).map(served),
    ...(roles.assistant === true ? ROUTINE_TOOLS : []),
  ];
}

/** One tool by its MCP name, as this app serves it; undefined when none. */
export function desktopControlTool(
  name: string,
): ControlToolContract | undefined {
  return desktopControlToolsFor({
    conductor: true,
    lead: true,
    routine: true,
    assistant: true,
  }).find((tool) => tool.name === name);
}
