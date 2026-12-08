// The slice of the Agent Client Protocol (ACP) v1 Lanework speaks, and
// lenient readers for what an agent sends (BE-25).
//
// Every reader takes `unknown` and keeps only what has the right shape: a
// field of the wrong type is dropped, an unknown `session/update` kind is
// kept as `{ kind: "unknown" }`, and `_meta` is left alone. An agent's
// update may never stop the stream.
//
// Nothing here knows a particular agent, and nothing imports Electron.
import { type Json, record } from "./json-rpc";

/** The ACP generation Lanework speaks. */
export const ACP_PROTOCOL_VERSION = 1;

const str = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

// ─── initialize ─────────────────────────────────────────────────────────────

export interface ClientCapabilities {
  fs: { readTextFile: boolean; writeTextFile: boolean };
  terminal: boolean;
}

export interface AuthMethod {
  id: string;
  name: string;
  description: string | null;
}

export interface InitializeResult {
  /**
   * What the agent says it speaks. Informational only: an agent may report
   * a newer number with the v1 reply shape.
   */
  protocolVersion: number | null;
  agentCapabilities: Json;
  authMethods: AuthMethod[];
  agentInfo: { name: string | null; title: string | null; version: string };
}

export function readInitialize(value: unknown): InitializeResult {
  const result = record(value);
  const info = record(result.agentInfo);
  return {
    protocolVersion: num(result.protocolVersion),
    agentCapabilities: record(result.agentCapabilities),
    authMethods: list(result.authMethods).flatMap((entry) => {
      const method = record(entry);
      const id = str(method.id);
      return id
        ? [
            {
              id,
              name: str(method.name) ?? id,
              description: str(method.description),
            },
          ]
        : [];
    }),
    agentInfo: {
      name: str(info.name),
      title: str(info.title),
      version: str(info.version) ?? "",
    },
  };
}

/** Whether the agent resumes a session without replaying it (`session/resume`). */
export function canResume(init: InitializeResult): boolean {
  const resume = record(init.agentCapabilities.sessionCapabilities).resume;
  return resume !== undefined && resume !== null;
}

/** Whether the agent loads a session by replaying it (`session/load`). */
export function canLoad(init: InitializeResult): boolean {
  return init.agentCapabilities.loadSession === true;
}

/** The prompt content the agent takes beyond text. */
export function promptCapabilities(init: InitializeResult): {
  image: boolean;
  embeddedContext: boolean;
} {
  const caps = record(init.agentCapabilities.promptCapabilities);
  return {
    image: caps.image === true,
    embeddedContext: caps.embeddedContext === true,
  };
}

// ─── Sessions ───────────────────────────────────────────────────────────────

export interface EnvVariable {
  name: string;
  value: string;
}

export interface HttpHeader {
  name: string;
  value: string;
}

/**
 * An MCP server the agent starts for one session. Stdio is the transport
 * every ACP agent must take; `http` and `sse` only when it says so.
 */
export type McpServer =
  | { name: string; command: string; args: string[]; env: EnvVariable[] }
  | { type: "http" | "sse"; name: string; url: string; headers: HttpHeader[] };

/** One value of a `select` config option, under its group when it has one. */
export interface ConfigValue {
  value: string;
  name: string;
  description: string | null;
  group: string | null;
}

/** A session's config option (`model`, `mode`, a thinking level). */
export interface ConfigOption {
  id: string;
  name: string;
  category: string | null;
  type: string;
  currentValue: string | null;
  /** A `select`'s values, groups flattened; [] for anything else. */
  values: ConfigValue[];
}

export function readConfigOptions(value: unknown): ConfigOption[] {
  return list(value).flatMap((entry) => {
    const option = record(entry);
    const id = str(option.id);
    if (!id) return [];
    const values: ConfigValue[] = [];
    const push = (raw: unknown, group: string | null) => {
      const one = record(raw);
      const v = str(one.value);
      if (v === null) return;
      values.push({
        value: v,
        name: str(one.name) ?? v,
        description: str(one.description),
        group,
      });
    };
    for (const raw of list(option.options)) {
      const one = record(raw);
      if (Array.isArray(one.options))
        for (const inner of one.options) push(inner, str(one.name));
      else push(raw, null);
    }
    const current = option.currentValue;
    return [
      {
        id,
        name: str(option.name) ?? id,
        category: str(option.category),
        type: str(option.type) ?? "",
        currentValue:
          typeof current === "string"
            ? current
            : typeof current === "boolean"
              ? String(current)
              : null,
        values,
      },
    ];
  });
}

/** What `session/new`, `session/resume` and `session/load` answer. */
export interface SessionSetup {
  /** `session/new` only. */
  sessionId: string | null;
  configOptions: ConfigOption[];
  /** The legacy `modes` block: its current mode id, when sent. */
  currentModeId: string | null;
}

export function readSessionSetup(value: unknown): SessionSetup {
  const result = record(value);
  return {
    sessionId: str(result.sessionId),
    configOptions: readConfigOptions(result.configOptions),
    currentModeId: str(record(result.modes).currentModeId),
  };
}

// ─── Prompts ────────────────────────────────────────────────────────────────

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | {
      type: "resource_link";
      uri: string;
      name: string;
      mimeType?: string;
    };

export type StopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

/** A turn's tokens, as an agent counts them (unstable in the spec). */
export interface PromptUsage {
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number | null;
  cachedReadTokens: number | null;
  cachedWriteTokens: number | null;
}

export interface PromptResult {
  /** A reason the spec does not list is kept as said. */
  stopReason: StopReason | string;
  usage: PromptUsage | null;
}

export function readPromptResult(value: unknown): PromptResult {
  const result = record(value);
  const usage = record(result.usage);
  const input = num(usage.inputTokens);
  const output = num(usage.outputTokens);
  return {
    stopReason: str(result.stopReason) ?? "end_turn",
    usage:
      input === null || output === null
        ? null
        : {
            inputTokens: input,
            outputTokens: output,
            thoughtTokens: num(usage.thoughtTokens),
            cachedReadTokens: num(usage.cachedReadTokens),
            cachedWriteTokens: num(usage.cachedWriteTokens),
          },
  };
}

// ─── session/update ─────────────────────────────────────────────────────────

export type ToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

const TOOL_KINDS: readonly string[] = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
];
const TOOL_STATUSES: readonly string[] = [
  "pending",
  "in_progress",
  "completed",
  "failed",
];

/** One piece of a tool call's content. */
export type ToolContent =
  | { type: "content"; text: string | null; block: Json }
  | { type: "diff"; path: string; oldText: string | null; newText: string }
  | { type: "terminal"; terminalId: string };

export interface ToolLocation {
  path: string;
  line: number | null;
}

/**
 * A tool call, or an update of one: every field but the id may be absent,
 * and an update carries only what changed.
 */
export interface ToolCallFields {
  toolCallId: string;
  title?: string;
  kind?: ToolKind;
  status?: ToolStatus;
  content?: ToolContent[];
  locations?: ToolLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
  meta?: Json;
}

export function readToolContent(value: unknown): ToolContent[] {
  return list(value).flatMap((entry): ToolContent[] => {
    const item = record(entry);
    if (item.type === "content") {
      const block = record(item.content);
      return [{ type: "content", text: str(block.text), block }];
    }
    if (item.type === "diff") {
      const path = str(item.path);
      const newText = str(item.newText);
      return path !== null && newText !== null
        ? [{ type: "diff", path, oldText: str(item.oldText), newText }]
        : [];
    }
    if (item.type === "terminal") {
      const id = str(item.terminalId);
      return id ? [{ type: "terminal", terminalId: id }] : [];
    }
    return [];
  });
}

export function readToolCall(value: unknown): ToolCallFields | null {
  const call = record(value);
  const toolCallId = str(call.toolCallId);
  if (!toolCallId) return null;
  const out: ToolCallFields = { toolCallId };
  const title = str(call.title);
  if (title !== null) out.title = title;
  const kind = str(call.kind);
  if (kind && TOOL_KINDS.includes(kind)) out.kind = kind as ToolKind;
  const status = str(call.status);
  if (status && TOOL_STATUSES.includes(status))
    out.status = status as ToolStatus;
  if (Array.isArray(call.content)) out.content = readToolContent(call.content);
  if (Array.isArray(call.locations))
    out.locations = call.locations.flatMap((entry) => {
      const location = record(entry);
      const path = str(location.path);
      return path ? [{ path, line: num(location.line) }] : [];
    });
  if ("rawInput" in call) out.rawInput = call.rawInput;
  if ("rawOutput" in call) out.rawOutput = call.rawOutput;
  if (call._meta && typeof call._meta === "object")
    out.meta = record(call._meta);
  return out;
}

/** One `session/update`, by its `sessionUpdate` kind. */
export type SessionUpdate =
  | { kind: "user_message_chunk"; text: string | null }
  | { kind: "agent_message_chunk"; text: string | null }
  | { kind: "agent_thought_chunk"; text: string | null }
  | { kind: "tool_call"; call: ToolCallFields }
  | { kind: "tool_call_update"; call: ToolCallFields }
  | { kind: "plan"; entries: { content: string; status: string | null }[] }
  | { kind: "config_option_update"; configOptions: ConfigOption[] }
  | { kind: "current_mode_update"; modeId: string | null }
  | {
      kind: "usage_update";
      /** Context tokens in use, and the window's size. */
      used: number | null;
      size: number | null;
    }
  /** Any kind Lanework does not read, and a malformed one. */
  | { kind: "unknown"; name: string | null };

export function readSessionUpdate(value: unknown): SessionUpdate {
  const update = record(value);
  const name = str(update.sessionUpdate);
  const text = () => str(record(update.content).text);
  switch (name) {
    case "user_message_chunk":
    case "agent_message_chunk":
    case "agent_thought_chunk":
      return { kind: name, text: text() };
    case "tool_call":
    case "tool_call_update": {
      const call = readToolCall(update);
      return call ? { kind: name, call } : { kind: "unknown", name };
    }
    case "plan":
      return {
        kind: "plan",
        entries: list(update.entries).flatMap((entry) => {
          const item = record(entry);
          const content = str(item.content);
          return content ? [{ content, status: str(item.status) }] : [];
        }),
      };
    case "config_option_update":
      return {
        kind: "config_option_update",
        configOptions: readConfigOptions(update.configOptions),
      };
    case "current_mode_update":
      return {
        kind: "current_mode_update",
        modeId: str(update.currentModeId) ?? str(update.modeId),
      };
    case "usage_update":
      return {
        kind: "usage_update",
        used: num(update.used),
        size: num(update.size),
      };
    default:
      return { kind: "unknown", name };
  }
}

// ─── session/request_permission ─────────────────────────────────────────────

export type PermissionOptionKind =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always";

export interface PermissionOption {
  optionId: string;
  name: string;
  /** A kind the spec does not list is kept as said. */
  kind: PermissionOptionKind | string;
  meta: Json | null;
}

export interface PermissionRequestParams {
  sessionId: string;
  toolCall: ToolCallFields;
  options: PermissionOption[];
}

export function readPermissionRequest(
  value: unknown,
): PermissionRequestParams | null {
  const params = record(value);
  const sessionId = str(params.sessionId);
  const toolCall = readToolCall(params.toolCall);
  if (!sessionId || !toolCall) return null;
  return {
    sessionId,
    toolCall,
    options: list(params.options).flatMap((entry) => {
      const option = record(entry);
      const optionId = str(option.optionId);
      return optionId
        ? [
            {
              optionId,
              name: str(option.name) ?? optionId,
              kind: str(option.kind) ?? "",
              meta:
                option._meta && typeof option._meta === "object"
                  ? record(option._meta)
                  : null,
            },
          ]
        : [];
    }),
  };
}

/** The answer to a permission request. */
export type PermissionOutcome =
  | { outcome: "cancelled" }
  | { outcome: "selected"; optionId: string };
