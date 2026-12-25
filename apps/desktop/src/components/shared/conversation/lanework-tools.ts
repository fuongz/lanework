// Lanework's own MCP tools read as a sentence in the chat (FE-236): the
// collapsed row's line and the fields of the opened row, out of a call's input
// and result. Display only: the raw input and result stay in the opened row.
import {
  AGENT_LABELS,
  type ConversationAgent,
  modelName,
  type ToolCall,
} from "#/../shared/conversation";
import { modelLabel } from "#/components/shared/agents/facts.utils";

/** One piece of a row's line: a verb, an id (mono) or a name, or muted text. */
export interface LaneworkSegment {
  kind: "verb" | "id" | "name" | "text";
  text: string;
}

/** One labelled field of the opened row; `block` text keeps its line breaks. */
export interface LaneworkField {
  label: string;
  value: string;
  mono?: boolean;
  block?: boolean;
}

export interface LaneworkRow {
  line: LaneworkSegment[];
  fields: LaneworkField[];
}

export type Json = Record<string, unknown>;

export const TOOL = /^mcp__(lanework|lanework_control)__([a-z_]+)$/;

/**
 * An MCP result as an object. The transcript joins a result's text blocks
 * with a newline, and the server writes its JSON answer as one line, so when
 * the whole text is not JSON (`get_review` adds a `<checkpoint>` label block,
 * BE-39) the first line is the answer.
 */
export function parse(text: string | null): Json | null {
  if (!text) return null;
  const read = (candidate: string): Json | null => {
    try {
      const value: unknown = JSON.parse(candidate);
      return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Json)
        : null;
    } catch {
      return null;
    }
  };
  const whole = read(text);
  if (whole) return whole;
  const first = text.slice(0, Math.max(0, text.indexOf("\n")));
  return first ? read(first) : null;
}

export const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

export const obj = (value: unknown): Json | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : null;

/** The first non-empty line of a text. */
export function firstLine(value: unknown): string {
  return (
    str(value)
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

/** An opaque id cut to 8 characters; a name or task id as it is. */
export function shortId(value: string): string {
  return /^[0-9a-f-]{12,}$/i.test(value) ? value.slice(0, 8) : value;
}

/**
 * A model id as the line says it (`claude-sonnet-5-5` → `Sonnet 5.5`); the raw
 * id stays in the opened row. An id nothing names is shown as it is.
 */
function modelShort(raw: string): string {
  const id = raw.replace(/\s*\[[^\]]*\]$/, "");
  const label = modelLabel(id);
  return label !== id ? label : (modelName(id) ?? id);
}

/** The model ids of a `models_list` entry: a string, or OpenCode's by provider. */
function listedModels(value: unknown): string[] {
  const split = (text: string, prefix = "") =>
    text
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => `${prefix}${entry}`);
  if (typeof value === "string") return split(value);
  const byProvider = obj(value);
  if (!byProvider) return [];
  return Object.entries(byProvider).flatMap(([provider, ids]) =>
    typeof ids === "string" ? split(ids, provider ? `${provider}/` : "") : [],
  );
}

const agentLabel = (key: string): string =>
  AGENT_LABELS[key as ConversationAgent] ?? key;

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

const verb = (text: string): LaneworkSegment => ({ kind: "verb", text });
const id = (text: string): LaneworkSegment => ({ kind: "id", text });
const name = (text: string): LaneworkSegment => ({ kind: "name", text });
const text = (value: string): LaneworkSegment => ({
  kind: "text",
  text: value,
});

export function field(
  label: string,
  value: unknown,
  extra: Partial<LaneworkField> = {},
): LaneworkField[] {
  const shown =
    typeof value === "string"
      ? value.trim()
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : "";
  return shown ? [{ label, value: shown, ...extra }] : [];
}

/**
 * A routine tool's allowed commands (BE-53), one field each; an update that
 * sends [] says it clears them.
 */
function allowedCommandFields(value: unknown, tool: string): LaneworkField[] {
  if (!Array.isArray(value)) return [];
  if (!value.length)
    return tool === "routines_update"
      ? field("Allowed commands", "none (cleared)")
      : [];
  return value.flatMap((rule) =>
    field("Allowed command", str(rule), { mono: true }),
  );
}

/** A routine's schedule as a short phrase, from the tool's input object. */
export function scheduleText(schedule: unknown): string {
  const s = obj(schedule);
  if (!s) return str(schedule);
  const clock = () =>
    `${String(s.hour ?? 0).padStart(2, "0")}:${String(s.minute ?? 0).padStart(2, "0")}`;
  if (s.kind === "cron") return `cron ${str(s.expr)}`;
  if (s.kind === "once") return `once ${str(s.at)}`;
  if (s.kind === "loop") return `every ${String(s.minutes)} min`;
  switch (s.preset) {
    case "hourly":
      return `hourly at :${String(s.minute ?? 0).padStart(2, "0")}`;
    case "daily":
      return `daily at ${clock()}`;
    case "weekdays":
      return `weekdays at ${clock()}`;
    case "weekly": {
      const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      return `${days[Number(s.weekday)] ?? "weekly"} at ${clock()}`;
    }
    default:
      return "";
  }
}

export function boardRow(
  tool: string,
  input: Json,
  result: Json | null,
): LaneworkRow | null {
  const card = str(input.card);
  const ack = obj(result?.card);
  const detail = obj(result?.item);
  const title = str(ack?.title) || str(detail?.title);
  const taskId = str(ack?.taskId) || str(detail?.taskId) || card;
  const lane = str(ack?.columnKey) || str(detail?.columnKey);
  switch (tool) {
    case "get_review": {
      if (!card) return null;
      const progress = obj(detail?.checklistProgress);
      return {
        line: [verb("Read"), id(card), ...(title ? [text(title)] : [])],
        fields: [
          ...field("Card", card, { mono: true }),
          ...field("Title", title),
          ...field("Lane", lane),
          ...(progress
            ? field(
                "Checklist",
                `${String(progress.done)} of ${String(progress.total)} ticked`,
              )
            : []),
        ],
      };
    }
    case "create_review": {
      const made = title || str(input.title);
      if (!made) return null;
      return {
        line: [
          verb("Created"),
          ...(taskId && taskId !== card ? [id(taskId)] : []),
          text(made),
        ],
        fields: [
          ...field("Card", taskId !== card ? taskId : "", { mono: true }),
          ...field("Title", made),
          ...field("Lane", lane || str(input.column)),
          ...field("Category", input.category),
          ...field("Priority", input.priority),
          ...field("Body", input.body, { block: true }),
        ],
      };
    }
    case "update_review": {
      if (!card) return null;
      const changed = Object.keys(input).filter(
        (key) => !["board_id", "card", "expected_revision"].includes(key),
      );
      return {
        line: [verb("Updated"), id(card), ...(title ? [text(title)] : [])],
        fields: [
          ...field("Card", card, { mono: true }),
          ...field("Changed", changed.join(", ")),
          ...field("Title", input.title),
          ...field("Priority", input.priority),
          ...field("Body", input.body, { block: true }),
        ],
      };
    }
    case "review_card": {
      if (!card) return null;
      const picks = Array.isArray(input.picks) ? input.picks.length : 0;
      return {
        line: [
          verb("Recorded review of"),
          id(card),
          ...(picks
            ? [text(`${picks} ${picks === 1 ? "answer" : "answers"}`)]
            : []),
        ],
        fields: [
          ...field("Card", card, { mono: true }),
          ...field("Answers", picks || ""),
          ...field(
            "Ready",
            typeof result?.ready === "boolean"
              ? result.ready
                ? "yes"
                : "no"
              : "",
          ),
        ],
      };
    }
    case "set_status": {
      const status = str(input.status);
      if (!card || !status) return null;
      return {
        line: [
          id(card),
          verb(`moved to ${status}`),
          ...(title ? [text(title)] : []),
        ],
        fields: [
          ...field("Card", card, { mono: true }),
          ...field("Title", title),
          ...field("Lane", status),
          ...field("Reason", input.reason, { block: true }),
        ],
      };
    }
    case "toggle_item": {
      const key = str(input.key);
      if (!card || !key) return null;
      const item = obj(result?.checklistItem);
      const itemText = str(item?.text);
      const evidence = obj(input.evidence);
      const ticked = input.checked;
      const word =
        ticked === true ? "Ticked" : ticked === false ? "Unticked" : "Updated";
      return {
        line: [
          verb(word),
          id(key),
          verb("on"),
          id(card),
          ...(itemText ? [text(itemText)] : []),
        ],
        fields: [
          ...field("Item", itemText ? `${key} ${itemText}` : key),
          ...field("Card", card, { mono: true }),
          ...(typeof ticked === "boolean"
            ? field("State", ticked ? "Ticked" : "Unticked")
            : []),
          ...field("Note", input.note, { block: true }),
          ...field("Evidence", evidence?.command, { mono: true, block: true }),
          ...(typeof evidence?.ok === "boolean"
            ? field("Result", evidence.ok ? "Passed" : "Failed")
            : []),
          ...field("Evidence link", evidence?.url, { mono: true }),
        ],
      };
    }
    case "checkpoint": {
      if (!card) return null;
      const summary = firstLine(input.summary);
      const commands = Array.isArray(input.commands)
        ? input.commands
            .map((entry) => {
              const c = obj(entry);
              return c
                ? `${c.ok === false ? "failed" : "passed"}: ${str(c.command)}`
                : "";
            })
            .filter(Boolean)
            .join("\n")
        : "";
      const files = Array.isArray(input.files)
        ? input.files.filter((f) => typeof f === "string").join("\n")
        : "";
      return {
        line: [
          verb("Checkpoint on"),
          id(card),
          ...(summary ? [text(summary)] : []),
        ],
        fields: [
          ...field("Card", card, { mono: true }),
          ...field("Summary", input.summary, { block: true }),
          ...field("Next step", input.next_step, { block: true }),
          ...field("Request", input.request, { block: true }),
          ...field("Commands", commands, { mono: true, block: true }),
          ...field("Files", files, { mono: true, block: true }),
        ],
      };
    }
    case "delete_review": {
      if (!card) return null;
      return {
        line: [verb("Deleted"), id(card)],
        fields: field("Card", card, { mono: true }),
      };
    }
    case "create_board": {
      const made = str(input.name);
      if (!made) return null;
      return {
        line: [verb("Created board"), name(made)],
        fields: [
          ...field("Name", made),
          ...field("Slug", input.slug, { mono: true }),
          ...field("Repo", input.repo, { mono: true }),
        ],
      };
    }
    case "link_repo": {
      const repo = str(input.repo);
      if (!repo) return null;
      return {
        line: [verb("Linked repo"), name(repo)],
        fields: [
          ...field("Repo", repo, { mono: true }),
          ...(input.replace === true
            ? field("Replaces", "the repo this board is linked to now")
            : []),
        ],
      };
    }
    case "board_summary":
      return { line: [verb("Board summary")], fields: [] };
    case "list_reviews": {
      const items = Array.isArray(result?.items) ? result.items.length : null;
      const filter = [input.column, input.category, input.tag, input.priority]
        .map(str)
        .filter(Boolean)
        .join(", ");
      return {
        line: [
          verb("Listed cards"),
          ...(items !== null ? [text(String(items))] : []),
          ...(filter ? [text(filter)] : []),
        ],
        fields: [...field("Cards", items ?? ""), ...field("Filter", filter)],
      };
    }
    case "list_boards": {
      const boards = Array.isArray(result?.boards)
        ? result.boards.length
        : null;
      return {
        line: [
          verb("Listed boards"),
          ...(boards !== null ? [text(String(boards))] : []),
        ],
        fields: field("Boards", boards ?? ""),
      };
    }
    default:
      return null;
  }
}

export function controlRow(
  tool: string,
  input: Json,
  result: Json | null,
): LaneworkRow | null {
  switch (tool) {
    case "conversation_message":
    case "sessions_send": {
      const message = tool === "sessions_send" ? input.prompt : input.text;
      const target =
        tool === "sessions_send" ? str(input.sessionId) : str(input.to);
      const line = firstLine(message);
      if (!target || !line) return null;
      // `conversations.message` answers `name`, `sessions.send` answers `title`.
      const known = str(result?.name) || str(result?.title);
      const queued = result?.queued === true;
      return {
        line: [verb("to"), id(`${known || shortId(target)}:`), text(line)],
        fields: [
          ...field("To", known ? `${known} (${target})` : target),
          ...field("Summary", input.summary),
          ...field("Message", message, { block: true }),
          ...field("Status", result?.status),
          ...(queued ? field("Delivery", "read once its turn ends") : []),
        ],
      };
    }
    case "memory_append": {
      const fact = firstLine(input.text);
      if (!fact) return null;
      return {
        line: [verb("Remembered"), text(fact)],
        fields: [
          ...field("Fact", input.text, { block: true }),
          ...(input.about === "you" ? field("About", "you") : []),
        ],
      };
    }
    case "memory_write": {
      if (typeof input.notes !== "string") return null;
      const notes = input.notes.trim();
      return {
        line: [
          verb(notes ? "Rewrote notes" : "Cleared notes"),
          ...(notes ? [text(firstLine(notes))] : []),
        ],
        fields: [
          ...(notes
            ? field("Notes", notes, { block: true })
            : field("Notes", "cleared")),
          ...(input.about === "you" ? field("About", "you") : []),
        ],
      };
    }
    case "routines_list": {
      const routines = Array.isArray(result?.routines)
        ? result.routines.length
        : null;
      return {
        line: [
          verb("Listed routines"),
          ...(routines !== null ? [text(String(routines))] : []),
        ],
        fields: field("Routines", routines ?? ""),
      };
    }
    case "routines_create":
    case "routines_update":
    case "routines_set_enabled": {
      const routine = obj(result?.routine);
      const label =
        str(routine?.name) || str(input.name) || shortId(str(input.id));
      if (!label) return null;
      const schedule = str(routine?.schedule) || scheduleText(input.schedule);
      const enabled =
        typeof routine?.enabled === "boolean"
          ? routine.enabled
          : tool === "routines_create"
            ? false
            : typeof input.enabled === "boolean" &&
                tool === "routines_set_enabled"
              ? input.enabled
              : null;
      const state = enabled === null ? "" : enabled ? "on" : "off";
      const lead =
        tool === "routines_create"
          ? "Saved routine"
          : tool === "routines_set_enabled"
            ? `Turned ${state || "on or off"} routine`
            : "Updated routine";
      const detail = [schedule, tool === "routines_set_enabled" ? "" : state]
        .filter(Boolean)
        .join(", ");
      return {
        line: [verb(lead), name(label), ...(detail ? [text(detail)] : [])],
        fields: [
          ...field("Name", label),
          ...field("Schedule", schedule),
          ...field("Timezone", routine?.timezone ?? input.timezone),
          ...field("Status", state),
          ...field(
            "Writes",
            typeof input.allowWrites === "boolean"
              ? input.allowWrites
                ? "allowed"
                : "read-only"
              : "",
          ),
          // BE-53: what it runs on and every command it may run unasked,
          // one line each, so the approval shows all of it. A create that
          // names none runs on main's default, Sonnet at medium.
          ...field(
            "Model",
            str(input.model) ||
              str(routine?.model) ||
              (tool === "routines_create" ? "claude-sonnet-5-5" : ""),
          ),
          ...field(
            "Effort",
            str(input.effort) ||
              str(routine?.effort) ||
              (tool === "routines_create" ? "medium" : ""),
          ),
          ...allowedCommandFields(input.allowCommands, tool),
          ...field("Next run", routine?.nextRunAt),
          ...field("Prompt", input.prompt, { block: true }),
        ],
      };
    }
    case "sessions_start": {
      const title = str(result?.title) || str(input.title);
      if (!title) return null;
      const awaiting = result?.status === "awaiting-user";
      const model = str(result?.model) || str(input.model);
      const agent = str(result?.agent) || str(input.agent);
      return {
        line: awaiting
          ? [verb("Waiting for your Allow to start"), name(title)]
          : [
              verb("Started session"),
              name(title),
              ...(model ? [text(modelShort(model))] : []),
            ],
        fields: [
          ...field("Title", title),
          ...field("Status", awaiting ? "Waiting for your Allow" : ""),
          ...field("Agent", agent),
          ...field("Model", model, { mono: true }),
          ...field("Effort", input.effort),
          ...field("Specialist", input.specialist ?? input.role),
          ...field("Card", input.taskId, { mono: true }),
          ...field("Prompt", input.prompt, { block: true }),
        ],
      };
    }
    case "sessions_read": {
      const title = str(result?.title);
      const target = str(input.sessionId);
      if (!title && !target) return null;
      const status = str(result?.status);
      const waiting = Array.isArray(result?.waiting) ? result.waiting : [];
      const exchanges = Array.isArray(result?.exchanges)
        ? result.exchanges.length
        : null;
      const asks = waiting
        .map((entry) => {
          const w = obj(entry);
          return w ? `${str(w.tool)}: ${str(w.ask)}` : "";
        })
        .filter(Boolean)
        .join("\n");
      return {
        line: [
          verb("Read session"),
          name(title || shortId(target)),
          ...(status ? [text(status)] : []),
        ],
        fields: [
          ...field("Session", title || target),
          ...field("Status", status),
          ...field("Exchanges", exchanges ?? ""),
          ...field("Waiting on", asks, { block: true }),
        ],
      };
    }
    case "sessions_list": {
      const sessions = Array.isArray(result?.sessions) ? result.sessions : null;
      if (!sessions) return null;
      const summary = sessions
        .map((entry) => {
          const e = obj(entry);
          return e ? `${str(e.title)}: ${str(e.status)}` : "";
        })
        .filter(Boolean)
        .join("\n");
      return {
        line: [verb("Listed sessions"), text(String(sessions.length))],
        fields: [
          ...field("Sessions", sessions.length),
          ...field("Status", summary, { block: true }),
        ],
      };
    }
    case "sessions_access": {
      const title = str(result?.title) || shortId(str(input.sessionId));
      if (!title || typeof input.userAccess !== "boolean") return null;
      return {
        line: [
          verb(input.userAccess ? "Gave you access to" : "Took back access to"),
          name(title),
        ],
        fields: [
          ...field("Session", title),
          ...field("Your access", input.userAccess ? "on" : "off"),
        ],
      };
    }
    case "sessions_answer": {
      const title = str(result?.title) || shortId(str(input.sessionId));
      if (!title || typeof input.allow !== "boolean") return null;
      const reason = firstLine(input.message);
      return {
        line: [
          verb(input.allow ? "Allowed a request in" : "Denied a request in"),
          name(title),
          ...(reason ? [text(reason)] : []),
        ],
        fields: [
          ...field("Session", title),
          ...field("Answer", input.allow ? "Allow" : "Deny"),
          ...field("Reason", input.message, { block: true }),
          ...field("Request", input.requestId, { mono: true }),
        ],
      };
    }
    case "models_list": {
      const listing = obj(result?.models);
      if (!listing) return null;
      const agents = Object.keys(listing);
      const total = agents.reduce(
        (sum, key) => sum + listedModels(listing[key]).length,
        0,
      );
      const per = (key: string) => listedModels(listing[key]).join("\n");
      const lines = (value: unknown): string =>
        Array.isArray(value) ? value.map(str).filter(Boolean).join("\n") : "";
      const instances = obj(result?.instances);
      const history = obj(result?.history);
      const specialists = obj(result?.specialists);
      const asked = [input.agent, input.query].map(str).filter(Boolean);
      return {
        line: [
          verb("Listed models"),
          text(
            [
              plural(total, "model"),
              agents.length ? `from ${agents.map(agentLabel).join(", ")}` : "",
            ]
              .filter(Boolean)
              .join(" "),
          ),
        ],
        fields: [
          ...field("Asked for", asked.join(", ")),
          ...field(
            "Source",
            result?.source === "conductor"
              ? "this conductor's workers"
              : result?.source === "catalog"
                ? "every model offered"
                : "",
          ),
          ...agents.flatMap((key) =>
            field(agentLabel(key), per(key), { mono: true, block: true }),
          ),
          ...Object.entries(instances ?? {}).flatMap(([key, entry]) =>
            field(`${agentLabel(key)} accounts`, lines(entry), { block: true }),
          ),
          ...field(
            "Past runs",
            Object.entries(history ?? {})
              .map(([model, said]) => `${model}: ${str(said)}`)
              .join("\n"),
            { mono: true, block: true },
          ),
          ...field(
            "Specialists",
            Object.entries(specialists ?? {})
              .map(([role, runs]) => `${role}: ${str(runs)}`)
              .join("\n"),
            { block: true },
          ),
        ],
      };
    }
    case "thread_read": {
      const sessions = (Array.isArray(result?.sessions) ? result.sessions : [])
        .map(obj)
        .filter((entry): entry is Json => entry !== null);
      const turns = (Array.isArray(result?.turns) ? result.turns : [])
        .map(obj)
        .filter((entry): entry is Json => entry !== null);
      if (!result || (!sessions.length && !turns.length)) return null;
      const ref = str(input.ref);
      const target = str(input.session);
      const conversation = str(input.conversation);
      const first = sessions[0];
      const models = [
        ...new Set(
          [...turns.map((turn) => str(turn.model)), str(first?.model)].filter(
            Boolean,
          ),
        ),
      ];
      const shortModels = [...new Set(models.map(modelShort))].join(", ");
      const total = typeof first?.turns === "number" ? first.turns : null;
      const more = obj(result.next);
      const where = conversation
        ? `in conversation ${shortId(conversation)}`
        : "";
      const listing = !ref && !target;
      const read = listing
        ? ""
        : ref
          ? "1 turn"
          : total !== null
            ? `${turns.length} of ${total} turns`
            : plural(turns.length, "turn");
      const lead = listing
        ? "Listed thread sessions"
        : ref
          ? "Read turn"
          : "Read thread";
      const label = ref || str(first?.session) || shortId(target);
      return {
        line: [
          verb(lead),
          ...(!listing && label ? [id(label)] : []),
          ...(() => {
            const detail = [
              listing ? plural(sessions.length, "session") : read,
              listing ? "" : shortModels,
              where,
              more ? "more to read" : "",
            ]
              .filter(Boolean)
              .join(", ");
            return detail ? [text(detail)] : [];
          })(),
        ],
        fields: [
          ...field("Conversation", conversation || first?.conversation, {
            mono: true,
          }),
          ...field("Session", first?.session, { mono: true }),
          ...field("Agent", first?.agent),
          ...field("Model", models.join("\n"), { mono: true, block: true }),
          ...field("Turn", ref, { mono: true }),
          ...(listing
            ? field(
                "Sessions",
                sessions
                  .map((entry) =>
                    `${str(entry.session)} ${str(entry.agent)} ${str(entry.model)} ${typeof entry.turns === "number" ? plural(entry.turns, "turn") : ""}`
                      .replace(/\s+/g, " ")
                      .trim(),
                  )
                  .join("\n"),
                { mono: true, block: true },
              )
            : field("Read", read)),
          ...(typeof input.after === "number"
            ? field("After turn", input.after)
            : []),
          ...field("Limit", input.limit),
          ...(input.includeTools === true
            ? field("Tool output", "included")
            : []),
          ...field(
            "Turns",
            turns
              .map((turn) => {
                const said = firstLine(turn.text);
                return `${str(turn.ref)} ${str(turn.role)}${said ? `: ${said.length > 90 ? `${said.slice(0, 90)}...` : said}` : ""}`;
              })
              .join("\n"),
            { block: true },
          ),
          ...(more
            ? field(
                "Next page",
                `session ${str(more.session)} after ${String(more.after)}`,
                { mono: true },
              )
            : []),
        ],
      };
    }
    case "conversations_list": {
      const reachable = Array.isArray(result?.reachable)
        ? result.reachable
        : null;
      if (!reachable) return null;
      const who = reachable
        .map((entry) => {
          const e = obj(entry);
          return e
            ? [str(e.name), str(e.status) || (e.busy === true ? "busy" : "")]
                .filter(Boolean)
                .join(": ")
            : "";
        })
        .filter(Boolean)
        .join("\n");
      return {
        line: [verb("Listed conversations"), text(String(reachable.length))],
        fields: [
          ...field("Conversations", reachable.length),
          ...field("Reachable", who, { block: true }),
        ],
      };
    }
    case "chain_start": {
      const title = str(input.title);
      if (!title) return null;
      const steps = Array.isArray(input.steps) ? input.steps : [];
      const titles = steps
        .map((step, index) => `${index + 1}. ${str(obj(step)?.title)}`)
        .join("\n");
      const loop = obj(input.loop);
      return {
        line: [
          verb("Started chain"),
          name(title),
          ...(steps.length
            ? [text(`${steps.length} ${steps.length === 1 ? "step" : "steps"}`)]
            : []),
        ],
        fields: [
          ...field("Chain", title),
          ...field("Steps", titles, { block: true }),
          ...(loop
            ? field(
                "Loop",
                `steps ${String(loop.from)} to ${String(loop.to)}, at most ${String(loop.maxRounds ?? "?")} rounds`,
              )
            : []),
          ...field("Check", input.check, { mono: true, block: true }),
          ...field("Card", input.taskId, { mono: true }),
          ...field("Chain id", result?.chainId, { mono: true }),
        ],
      };
    }
    case "chain_get":
    case "chain_continue":
    case "chain_stop": {
      const title = str(result?.title) || shortId(str(input.chainId));
      if (!title) return null;
      const status = str(result?.status);
      const steps = Array.isArray(result?.steps) ? result.steps : [];
      const views = steps.map((step) => obj(step) ?? {});
      const current =
        views.find((step) => step.status === "working") ??
        [...views].reverse().find((step) => step.status !== "pending");
      const stepText = current
        ? `step ${Number(current.index) + 1} of ${views.length}`
        : "";
      const lead =
        tool === "chain_get"
          ? "Read chain"
          : tool === "chain_continue"
            ? "Continued chain"
            : "Stopped chain";
      const rounds =
        tool === "chain_continue" && typeof input.extraRounds === "number"
          ? `${input.extraRounds} more ${input.extraRounds === 1 ? "round" : "rounds"}`
          : "";
      const list = views
        .map(
          (step) =>
            `${Number(step.index) + 1}. ${str(step.title)}: ${str(step.status)}`,
        )
        .join("\n");
      const check = obj(result?.check);
      return {
        line: [
          verb(lead),
          name(title),
          ...(stepText || rounds || status
            ? [text([rounds, stepText, status].filter(Boolean).join(", "))]
            : []),
        ],
        fields: [
          ...field("Chain", title),
          ...field("Status", status),
          ...field("Round", result?.round),
          ...field("Steps", list, { block: true }),
          ...(check ? field("Check", `exit ${String(check.exitCode)}`) : []),
        ],
      };
    }
    case "conductors_create": {
      const label = str(result?.name) || str(input.name);
      if (!label) return null;
      const model = str(result?.model) || str(input.model);
      return {
        line: [
          verb("Created conductor"),
          name(label),
          ...(model ? [text(modelShort(model))] : []),
        ],
        fields: [
          ...field("Name", label),
          ...field("Agent", result?.agent ?? input.agent),
          ...field("Model", model, { mono: true }),
          ...field("Effort", result?.effort ?? input.effort),
          ...field("Permission", result?.permission ?? input.permission),
          ...field("Instructions", input.instructions, { block: true }),
        ],
      };
    }
    case "conductors_update": {
      const label =
        str(result?.name) || str(input.name) || shortId(str(input.id));
      if (!label) return null;
      const changed = Array.isArray(result?.changed)
        ? result.changed.filter((c) => typeof c === "string").join(", ")
        : "";
      return {
        line: [
          verb("Updated conductor"),
          name(label),
          ...(changed ? [text(changed)] : []),
        ],
        fields: [
          ...field("Name", label),
          ...field("Changed", changed),
          ...field("Model", result?.model ?? input.model, { mono: true }),
          ...field("Instructions", input.instructions, { block: true }),
        ],
      };
    }
    case "conductors_stop":
    case "conductors_reset": {
      const label = str(result?.name) || shortId(str(input.to));
      if (!label) return null;
      const stopped = obj(result?.stopped);
      return {
        line: [
          verb(
            tool === "conductors_stop"
              ? "Stopped conductor"
              : "Reset conductor",
          ),
          name(label),
        ],
        fields: [
          ...field("Name", label),
          ...(stopped
            ? field(
                "Stopped",
                `${String(stopped.conversations)} conversations, ${String(stopped.sessions)} sessions`,
              )
            : []),
          ...(tool === "conductors_reset"
            ? field("Wrap-up first", input.wrapUp === true ? "yes" : "no")
            : []),
        ],
      };
    }
    default:
      return null;
  }
}

/**
 * How a call of one of Lanework's own tools reads, or null for any other call
 * (and for one that failed, still runs, or whose input cannot be read): the
 * row then shows as any tool's.
 */
export function laneworkRow(call: ToolCall): LaneworkRow | null {
  if (call.kind !== "mcp" || call.error || call.output === null) return null;
  const match = TOOL.exec(call.tool);
  if (!match?.[1] || !match[2]) return null;
  const input = parse(call.input);
  if (!input) return null;
  const result = parse(call.output);
  return match[1] === "lanework"
    ? boardRow(match[2], input, result)
    : controlRow(match[2], input, result);
}
