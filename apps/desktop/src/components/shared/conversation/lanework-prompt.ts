// FE-237: the permission prompt of one of Lanework's own tools, readable. It
// reads a call's INPUT through the FE-236 summariser (`boardRow`/`controlRow`
// in lanework-tools.ts), so a tool has one parser. Display only: every input
// key is either shown or listed in HIDDEN (ids and revisions that carry no
// meaning for a person); the raw JSON stays in the card's Input row.
import {
  boardRow,
  controlRow,
  field,
  type Json,
  type LaneworkField,
  type LaneworkSegment,
  obj,
  parse,
  shortId,
  str,
  TOOL,
} from "./lanework-tools";

/** One checklist line of a card about to be written. */
export interface PromptItem {
  text: string;
  /** A pick-ONE group's name, when the option belongs to one. */
  group: string | null;
  recommended: boolean;
  stream: string | null;
  checked: boolean;
}

export interface PromptChecklist {
  decisions: PromptItem[];
  verify: PromptItem[];
}

export interface LanePrompt {
  /** The header: a plain verb phrase ("Create card"). */
  title: string;
  /** A quiet warning for a call that cannot be undone, or null. */
  warning: "deletes card" | "moves repo link" | "replaces notes" | null;
  /** What leads the body, e.g. `FE-235 → review`. */
  lead: LaneworkSegment[];
  /** The headline of a card: its title. */
  headline: string;
  /** Quiet badges: category, priority, tags, type, lane. */
  chips: string[];
  /** A long text clamped to a few lines (a card's body). */
  prose: string;
  checklist: PromptChecklist | null;
  /** A message to someone: who, then every character of it. */
  message: { to: string; text: string } | null;
  fields: LaneworkField[];
}

/** Keys that mean nothing to a person; they stay in the raw Input. */
const HIDDEN = new Set(["board_id", "expected_revision"]);

const BOARD_TOOLS: Record<string, (input: Json) => string> = {
  create_review: () => "Create card",
  update_review: () => "Update card",
  review_card: () => "Record review",
  set_status: (input) => `Move card to ${str(input.status)}`,
  toggle_item: (input) =>
    input.checked === true
      ? "Tick item"
      : input.checked === false
        ? "Untick item"
        : "Update item",
  checkpoint: () => "Save checkpoint",
  delete_review: () => "Delete card",
  create_board: () => "Create board",
  link_repo: (input) =>
    input.replace === true ? "Move repo link" : "Link repo",
};

const CONTROL_TOOLS: Record<string, (input: Json) => string> = {
  conversation_message: (input) => `Message ${str(input.to)}`,
  sessions_start: () => "Start session",
  sessions_send: () => "Message session",
  sessions_answer: (input) =>
    input.allow === true
      ? "Allow a session's request"
      : "Deny a session's request",
  sessions_access: (input) =>
    input.userAccess === true ? "Give you access" : "Take back access",
  memory_append: () => "Remember",
  memory_write: () => "Replace notes",
  routines_create: () => "Save routine",
  routines_update: () => "Update routine",
  routines_set_enabled: (input) =>
    `Turn routine ${input.enabled === true ? "on" : "off"}`,
  conductors_create: () => "Create conductor",
  conductors_update: () => "Update conductor",
  conductors_stop: () => "Stop conductor",
  conductors_reset: () => "Reset conductor",
  chain_start: () => "Start chain",
  chain_continue: () => "Continue chain",
  chain_stop: () => "Stop chain",
};

/** The input keys a tool's own layout (or the summariser's fields) shows. */
const SHOWN: Record<string, string[]> = {
  create_review: [
    "title",
    "body",
    "category",
    "priority",
    "tags",
    "type",
    "column",
    "checklist",
  ],
  update_review: [
    "card",
    "title",
    "body",
    "category",
    "priority",
    "tags",
    "type",
    "column",
    "checklist",
  ],
  review_card: ["card"],
  set_status: ["card", "status", "reason"],
  toggle_item: ["card", "key", "checked", "note", "evidence"],
  checkpoint: ["card", "summary", "next_step", "request", "commands", "files"],
  delete_review: ["card"],
  create_board: ["name", "slug", "repo"],
  link_repo: ["repo", "replace"],
  conversation_message: ["to", "text", "summary"],
  sessions_send: ["sessionId", "prompt", "summary"],
  sessions_start: [
    "title",
    "prompt",
    "agent",
    "model",
    "effort",
    "specialist",
    "role",
    "taskId",
  ],
  sessions_answer: ["sessionId", "allow", "message", "requestId"],
  sessions_access: ["sessionId", "userAccess"],
  memory_append: ["text", "about"],
  memory_write: ["notes", "about"],
  routines_create: [
    "name",
    "prompt",
    "schedule",
    "timezone",
    "allowWrites",
    "model",
    "effort",
    "allowCommands",
    "enabled",
  ],
  routines_update: [
    "id",
    "name",
    "prompt",
    "schedule",
    "timezone",
    "allowWrites",
    "model",
    "effort",
    "allowCommands",
  ],
  routines_set_enabled: ["id", "enabled"],
  conductors_create: [
    "name",
    "agent",
    "model",
    "effort",
    "permission",
    "instructions",
  ],
  conductors_update: ["id", "name", "model", "instructions"],
  conductors_stop: ["to"],
  conductors_reset: ["to", "wrapUp"],
  chain_start: ["title", "steps", "loop", "check", "taskId"],
  chain_continue: ["chainId"],
  chain_stop: ["chainId"],
};

const RECOMMENDED = /\s*\*\(recommended\)\*\s*$/i;

/** A key as a label: `next_step` → `Next step`. */
function label(key: string): string {
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/** A card's checklist, split in its two sections; null when it has none. */
function checklistOf(value: unknown): PromptChecklist | null {
  if (!Array.isArray(value)) return null;
  const out: PromptChecklist = { decisions: [], verify: [] };
  for (const entry of value) {
    const item = obj(entry);
    const raw = str(item?.text);
    if (!item || !raw) continue;
    const group = str(item.group);
    const stream = str(item.stream);
    (item.section === "decisions" ? out.decisions : out.verify).push({
      text: raw.replace(RECOMMENDED, ""),
      group: group || null,
      recommended: RECOMMENDED.test(raw),
      stream: stream || null,
      checked: item.checked === true,
    });
  }
  return out.decisions.length + out.verify.length ? out : null;
}

/** Input keys nothing above shows, as fields: never hide a thing that writes. */
function leftovers(tool: string, input: Json): LaneworkField[] {
  const shown = new Set(SHOWN[tool] ?? []);
  return Object.entries(input).flatMap(([key, value]) => {
    if (HIDDEN.has(key) || shown.has(key) || value == null || value === "")
      return [];
    if (Array.isArray(value) && value.length === 0) return [];
    if (typeof value === "string") return field(label(key), value);
    if (typeof value === "number" || typeof value === "boolean")
      return field(label(key), value);
    return field(label(key), JSON.stringify(value), {
      mono: true,
      block: true,
    });
  });
}

/** A card's meta, id-less: category, priority, type, lane and tags. */
function chipsOf(input: Json): string[] {
  const tags = Array.isArray(input.tags)
    ? input.tags.map(str).filter(Boolean)
    : [];
  return [
    str(input.category),
    input.priority ? `${str(input.priority)} priority` : "",
    str(input.type),
    input.column ? `in ${str(input.column)}` : "",
    ...tags,
  ].filter(Boolean);
}

/**
 * How a Lanework tool's permission prompt reads, or null for any other tool,
 * a read-only one, or an input the summariser cannot read: the generic card
 * then shows as before.
 */
export function laneworkPrompt(
  tool: string,
  inputText: string,
): LanePrompt | null {
  const match = TOOL.exec(tool);
  const server = match?.[1];
  const name = match?.[2];
  if (!server || !name) return null;
  const titles = server === "lanework" ? BOARD_TOOLS : CONTROL_TOOLS;
  const titleOf = Object.hasOwn(titles, name) ? titles[name] : null;
  const input = parse(inputText);
  if (!titleOf || !input) return null;
  const row =
    server === "lanework"
      ? boardRow(name, input, null)
      : controlRow(name, input, null);
  if (!row) return null;
  const title = titleOf(input).trim();
  if (!title) return null;

  const card = str(input.card);
  const prompt: LanePrompt = {
    title,
    warning: null,
    lead: [],
    headline: "",
    chips: [],
    prose: "",
    checklist: null,
    message: null,
    fields: [],
  };
  // What the summariser says, less the fields this layout shows another way.
  let fields = row.fields;

  switch (name) {
    case "create_review":
    case "update_review": {
      prompt.headline = str(input.title);
      prompt.chips = chipsOf(input);
      prompt.prose = str(input.body);
      prompt.checklist = checklistOf(input.checklist);
      if (name === "update_review") prompt.lead = [{ kind: "id", text: card }];
      fields = [];
      if (name === "create_review" && str(input.parent_id))
        fields = field("Parent card", shortId(str(input.parent_id)), {
          mono: true,
        });
      break;
    }
    case "set_status":
      prompt.lead = [
        { kind: "id", text: card },
        { kind: "verb", text: "→" },
        { kind: "name", text: str(input.status) },
      ];
      fields = fields.filter(
        (f) => !["Card", "Lane", "Title"].includes(f.label),
      );
      break;
    case "delete_review":
      prompt.lead = [{ kind: "id", text: card }];
      prompt.warning = "deletes card";
      fields = [];
      break;
    case "link_repo":
      prompt.warning = "moves repo link";
      break;
    case "memory_write":
      prompt.warning = "replaces notes";
      break;
    case "conversation_message":
    case "sessions_send": {
      const to =
        name === "sessions_send"
          ? shortId(str(input.sessionId))
          : str(input.to);
      const text = str(name === "sessions_send" ? input.prompt : input.text);
      prompt.message = { to, text };
      fields = fields.filter((f) => !["To", "Message"].includes(f.label));
      break;
    }
    default:
      break;
  }
  prompt.fields = [...fields, ...leftovers(name, input)];
  return prompt;
}
