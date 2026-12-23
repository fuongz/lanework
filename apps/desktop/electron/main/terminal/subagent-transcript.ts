// One sub-agent's transcript, read for the viewer as a chat's turns: what it
// was asked, what it said and did, and what it reported back. A Claude sub-agent, a thread
// a Codex conversation spawned, or a child session of OpenCode's (FE-104).
//
// NOTE: Read-only, and nothing here imports Electron: main calls it, and a
// spec can drive it under plain Node against a fake home folder.
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type AssistantTurn,
  type Block,
  spanMs,
  type ToolCall,
  type ToolKind,
  type Turn,
} from "../../../shared/conversation";
import {
  isAgentSessionIdOf,
  isClaudeSubagentId,
  isWorkflowRunId,
  type SubagentTranscript,
  type TerminalAgent,
} from "../../../shared/terminal";
import {
  buildOpenCodeTurns,
  type OpenCodeMessage,
} from "../conversation/opencode-transcript";
import { buildTurns, cut, inputText } from "../conversation/transcript";
import {
  claudeProjectDir,
  claudeSubagentGoing,
  codexRole,
  codexRollouts,
  codexWorking,
  type Line,
  lines,
  META_CHUNK,
  readRange,
  STALE_MS,
  tidy,
} from "./agent-sessions";
import { workflowRunEnded } from "./background-tasks";
import { opencodeModelName } from "./opencode-details";
import {
  type OpencodeSchema,
  opencodeDataDirOf,
  opencodeFillContent,
  opencodePromptText,
  opencodeSessionIn,
  opencodeSubagentTitle,
  withOpencodeDb,
} from "./opencode-sessions";
import { anyString, firstLine, shown } from "./step-summary";

/** The most of a transcript one read takes (FE-35/D10). */
const SUBAGENT_READ_MAX = 8 * 1024 * 1024;
/** Of a transcript longer than that: its end, for the report and the state. */
const TAIL = 1024 * 1024;
/** The most of a Claude sub-agent's `.meta.json` one read takes. */
const META_MAX = 64 * 1024;

/** What the viewer asks for, checked. */
interface SubagentRequest {
  project: string;
  agent: TerminalAgent;
  conversation: string;
  sub: string;
  /** The workflow run it is an agent of (FE-01); absent for any other. */
  run?: string;
}

/**
 * The viewer's request off the wire: ids, never a path (FE-35/D10).
 *
 * NOTE: Each one of the shape its CLI writes and nothing else (a
 * conversation is a UUID, a Claude sub-agent the `<id>` of its file's name,
 * a Codex thread a UUID, an OpenCode conversation and its child session each
 * a `ses_…`), so none can be `..`, a separator or an absolute
 * path. The path is built from them by {@link readSubagentTranscript},
 * inside the CLI's folder.
 *
 * @throws when any argument is missing or not of its shape.
 */
export function subagentRequest(args: unknown[]): SubagentRequest {
  if (args.length !== 4 && args.length !== 5)
    throw new Error("A project, a conversation and a sub-agent are required");
  const [project, agent, conversation, sub, run = null] = args;
  if (typeof project !== "string" || !project.trim() || project.length > 200)
    throw new Error("A valid project is required");
  if (agent !== "claude" && agent !== "codex" && agent !== "opencode")
    throw new Error("A valid agent is required");
  if (!isAgentSessionIdOf(agent, conversation))
    throw new Error("A valid conversation is required");
  if (
    typeof sub !== "string" ||
    !(agent === "claude"
      ? isClaudeSubagentId(sub)
      : isAgentSessionIdOf(agent, sub))
  )
    throw new Error("A valid sub-agent is required");
  // A workflow's agents are Claude's only, in a folder named by the run.
  if (run !== null && (agent !== "claude" || !isWorkflowRunId(run)))
    throw new Error("A valid workflow run is required");
  return {
    project,
    agent,
    conversation,
    sub,
    ...(run === null ? {} : { run }),
  };
}

/**
 * A transcript's lines, at most {@link SUBAGENT_READ_MAX} of it.
 *
 * The whole of one that fits. Of one that does not, its start and its last
 * {@link TAIL} (where the report and the state are), with what lies between
 * left out.
 *
 * @returns `fresh` when the file was written within {@link STALE_MS}, and
 *   when it was last written.
 * @throws when `file` is missing or not a file.
 */
async function readTranscript(file: string): Promise<{
  rows: Line[];
  truncated: boolean;
  fresh: boolean;
  mtimeMs: number;
}> {
  const info = await stat(file);
  if (!info.isFile()) throw new Error("That sub-agent has no transcript.");
  const fresh = Date.now() - info.mtimeMs <= STALE_MS;
  const { mtimeMs } = info;
  if (info.size <= SUBAGENT_READ_MAX)
    return {
      rows: lines(await readRange(file, 0, info.size), { head: true }),
      truncated: false,
      fresh,
      mtimeMs,
    };
  const head = lines(await readRange(file, 0, SUBAGENT_READ_MAX - TAIL), {
    head: true,
  });
  const tail = lines(await readRange(file, info.size - TAIL, TAIL), {
    head: false,
  });
  return { rows: [...head, ...tail], truncated: true, fresh, mtimeMs };
}

/** `value` when it is a string with something on it; otherwise null. */
const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/** A user turn's text: the string it is, or its text parts. */
function claudeText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const texts = (content as { type?: unknown; text?: unknown }[])
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string);
  return texts.length > 0 ? texts.join("\n\n") : null;
}

/**
 * What a sub-agent was told, out of the turn that told it.
 *
 * A fork's is wrapped: Claude puts its own rules for a fork in front of
 * the directive (`<fork-boilerplate>…</fork-boilerplate>`, then `Your
 * directive:`). The directive is what it was asked.
 */
function directive(text: string): string {
  return text
    .replace(/<fork-boilerplate>[\s\S]*?<\/fork-boilerplate>/, "")
    .trim()
    .replace(/^Your directive:\s*/, "")
    .trim();
}

/** The tool Claude's sub-agents hand their report back with (newer CLIs). */
const HANDBACK = "SubagentHandback";

/**
 * A turn with each {@link HANDBACK} call drawn as the words it handed over:
 * the report is what it said, not a tool it used.
 */
function withHandback(turn: Turn, handed: Map<string, string>): Turn {
  if (turn.role !== "assistant" || handed.size === 0) return turn;
  const blocks: Block[] = [];
  for (const block of turn.blocks) {
    if (block.type !== "tools") {
      blocks.push(block);
      continue;
    }
    let calls: ToolCall[] = [];
    const flush = () => {
      if (calls.length > 0) blocks.push({ type: "tools", calls });
      calls = [];
    };
    for (const call of block.calls) {
      const said = handed.get(call.id);
      if (said === undefined) {
        calls.push(call);
        continue;
      }
      flush();
      blocks.push({ type: "text", text: said });
    }
    flush();
  }
  return { ...turn, blocks };
}

/**
 * A sub-agent's turns as the viewer draws them: what it was told, then what
 * it did, the last of it open while it works.
 *
 * NOTE: A result longer than the page is sent keeps its cut end and no
 * "Show full output": that is read from a conversation's own transcript,
 * never from a sub-agent's.
 */
function drawnTurns(
  prompt: string | null,
  at: string | null,
  answered: Turn[],
  working: boolean,
): Turn[] {
  const turns: Turn[] =
    prompt === null
      ? []
      : [
          {
            role: "user",
            id: "prompt",
            text: prompt,
            attachments: [],
            at: at ?? "",
          },
        ];
  for (const turn of answered)
    turns.push(
      turn.role !== "assistant"
        ? turn
        : {
            ...turn,
            blocks: turn.blocks.map((block) =>
              block.type === "tools"
                ? {
                    ...block,
                    calls: block.calls.map((call) => ({
                      ...call,
                      outputCut: false,
                    })),
                  }
                : block,
            ),
          },
    );
  const last = turns.at(-1);
  if (working && last?.role === "assistant")
    turns[turns.length - 1] = { ...last, open: true, endedAt: null };
  return turns;
}

interface ClaudeMeta {
  agentType?: unknown;
  description?: unknown;
  model?: unknown;
}

/**
 * A Claude sub-agent's transcript, from its lines and its `.meta.json`.
 *
 * NOTE: A FORK's transcript opens with a `fork-context-ref` (the parent's
 * history it inherited is NOT copied in), followed by the parent's own call
 * that spawned it. Neither is the fork's: its prompt is the first user turn
 * after the ref, and its steps start after that turn.
 *
 * Its report is what it handed back through {@link HANDBACK} when it did.
 * Otherwise, once it is done, its last answer: the text after the last
 * thing it was told or shown.
 *
 * @param working Whether it is still going, by the check the capsules use
 *   ({@link claudeSubagentGoing}, FE-100/S4).
 */
function claudeSubagentTranscript(
  rows: Line[],
  meta: ClaudeMeta | null,
  {
    folder,
    working,
    truncated,
  }: { folder: string; working: boolean; truncated: boolean },
): SubagentTranscript {
  const ref = rows.findIndex((line) => line.type === "fork-context-ref");
  let at = ref + 1;
  let prompt: string | null = null;
  for (; at < rows.length; at++) {
    const line = rows[at] as Line;
    if (line.type !== "user" || line.isMeta) continue;
    const text = claudeText((line.message as { content?: unknown })?.content);
    const told = text === null ? "" : directive(text);
    if (told) {
      prompt = told;
      break;
    }
  }
  // No prompt found: every line is its own.
  const own = prompt === null ? rows.slice(ref + 1) : rows.slice(at);

  // What it handed back, by the call that did.
  const handed = new Map<string, string>();
  let handback: string | null = null;
  let model: string | null = null;
  // Where the newest thing it was told or shown is: its answer is after.
  let lastTold = -1;
  for (const [index, line] of own.entries()) {
    const content = (line.message as { content?: unknown } | undefined)
      ?.content;
    if (line.type === "assistant") {
      const named = (line.message as { model?: unknown }).model;
      if (typeof named === "string" && named && !named.startsWith("<"))
        model = named;
      if (!Array.isArray(content)) continue;
      for (const part of content as Record<string, unknown>[]) {
        if (part?.type !== "tool_use" || part.name !== HANDBACK) continue;
        const said = str(
          (part.input as { message?: unknown } | null | undefined)?.message,
        );
        if (!said) continue;
        handback = said;
        if (typeof part.id === "string") handed.set(part.id, said);
      }
      continue;
    }
    if (line.type === "user" && !line.isMeta) lastTold = index;
  }

  let report: string | null = handback;
  if (report === null && !working) {
    const answer = own
      .slice(lastTold + 1)
      .filter((line) => line.type === "assistant")
      .flatMap((line) => {
        const content = (line.message as { content?: unknown } | undefined)
          ?.content;
        return Array.isArray(content)
          ? (content as { type?: unknown; text?: unknown }[])
              .filter(
                (part) =>
                  part?.type === "text" && typeof part.text === "string",
              )
              .map((part) => (part.text as string).trim())
          : [];
      })
      .filter(Boolean);
    report = answer.length > 0 ? answer.join("\n\n") : null;
  }

  const stamps = own
    .map((line) => line.timestamp)
    .filter((stamp): stamp is string => typeof stamp === "string");
  const answered = buildTurns(
    // The chat skips a side chain's lines: here they are the conversation.
    // Its prompt is drawn from what was read above, a fork's unwrapped.
    (prompt === null ? own : own.slice(1)).map((line) => ({
      ...line,
      isSidechain: false,
    })),
    folder,
  ).map((turn) => withHandback(turn, handed));
  const described = str(meta?.description);
  const metaModel = str(meta?.model);
  return {
    title: described ? tidy(described) : prompt ? tidy(prompt) : "Sub-agent",
    type: str(meta?.agentType),
    model: model ?? (metaModel && metaModel !== "inherit" ? metaModel : null),
    startedAt: stamps[0] ?? null,
    endedAt: stamps.at(-1) ?? null,
    working,
    prompt,
    turns: drawnTurns(prompt, stamps[0] ?? null, answered, working),
    report,
    truncated,
  };
}

/** `cmd: "…"` in the script Codex's `exec` tool runs: what it ran. */
const CODEX_CMD = /\bcmd"?\s*:\s*("(?:[^"\\\n]|\\.)*")/;
/** `tools.<name>(` in that script: what it called, when it ran no command. */
const CODEX_TOOL = /\btools\.([A-Za-z0-9_]+)\s*\(/;

/** The files an `apply_patch` touches, by its `*** … File:` lines. */
function patched(patch: string, folder: string): string {
  return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)]
    .map((match) => shown(match[1]?.trim(), folder))
    .join(", ");
}

/** What a Codex tool call was made on, in one line (FE-35/D3). */
function codexStepSummary(
  tool: string,
  input: unknown,
  folder: string,
): string {
  if (typeof input === "string") {
    if (tool === "apply_patch") return patched(input, folder);
    const cmd = CODEX_CMD.exec(input)?.[1];
    if (cmd) {
      try {
        return firstLine(JSON.parse(cmd) as string);
      } catch {
        // Not a string after all: what it called, below.
      }
    }
    const called = CODEX_TOOL.exec(input)?.[1];
    return called ?? firstLine(input);
  }
  const args = (input ?? {}) as Record<string, unknown>;
  if (typeof args.cmd === "string") return firstLine(args.cmd);
  if (Array.isArray(args.command))
    return args.command.filter((part) => typeof part === "string").join(" ");
  if (typeof args.command === "string") return firstLine(args.command);
  if (tool === "apply_patch" && typeof args.input === "string")
    return patched(args.input, folder);
  if (typeof args.task_name === "string") return args.task_name;
  return anyString(args);
}

/** Whether a Codex tool's output says it failed. */
function codexFailed(output: unknown): boolean {
  const text =
    typeof output === "string"
      ? output
      : Array.isArray(output)
        ? ((output as { text?: unknown }[]).find(
            (part) => typeof part?.text === "string",
          )?.text as string | undefined)
        : undefined;
  if (!text) return false;
  // The `exec` tool: its script threw, or a call in it did.
  if (/^Script failed\b/.test(text)) return true;
  // Older CLIs: the shell's own output, as JSON with its exit code.
  try {
    const parsed = JSON.parse(text) as {
      metadata?: { exit_code?: unknown };
    } | null;
    const code = parsed?.metadata?.exit_code;
    return typeof code === "number" && code !== 0;
  } catch {
    return false;
  }
}

/** The plain text of a Codex message's parts. */
function codexText(content: unknown, kind: string): string | null {
  if (!Array.isArray(content)) return null;
  const texts = (content as { type?: unknown; text?: unknown }[])
    .filter((part) => part?.type === kind && typeof part.text === "string")
    .map((part) => part.text as string);
  return texts.length > 0 ? texts.join("\n\n") : null;
}

/**
 * What a Codex thread was told: the readable payload of the task its
 * spawner sent it, or the first thing typed into it.
 *
 * Often none: Codex sends a spawned thread its task ENCRYPTED, in its own
 * rollout and in its spawner's. The viewer then says so, rather than show
 * the envelope.
 */
function codexTold(rows: Line[]): string | null {
  for (const line of rows) {
    const payload = line.payload as Record<string, unknown> | null;
    if (line.type !== "response_item" || !payload) continue;
    const told = codexToldBy(payload);
    if (told) return told;
  }
  return null;
}

/** What one item told a Codex thread; null when it told it nothing readable. */
function codexToldBy(payload: Record<string, unknown>): string | null {
  if (payload.type === "agent_message") {
    const text = codexText(payload.content, "input_text");
    return text?.split(/^Payload:\n?/m)[1]?.trim() || null;
  }
  if (payload.type !== "message" || payload.role !== "user") return null;
  for (const part of (payload.content ?? []) as {
    type?: unknown;
    text?: unknown;
  }[]) {
    if (part?.type !== "input_text" || typeof part.text !== "string") continue;
    const text = part.text.trim();
    if (text && !text.startsWith("<") && !text.startsWith("# AGENTS.md"))
      return text;
  }
  return null;
}

/** How a Codex tool's row is drawn and counted, as the chat's are. */
function codexKind(tool: string): ToolKind {
  if (/^(?:exec|exec_command|shell|local_shell|shell_command)$/.test(tool))
    return "command";
  if (tool === "apply_patch") return "edit";
  return tool.startsWith("mcp__") ? "mcp" : "other";
}

/** A Codex tool's output as text: the string it is, or its text parts. */
function codexOutput(output: unknown): string {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return "";
  return (output as { text?: unknown }[])
    .map((part) => part?.text)
    .filter((text): text is string => typeof text === "string")
    .join("\n");
}

/**
 * A thread a Codex conversation spawned, from its rollout's lines (FE-35/D7).
 *
 * Its tool calls are `function_call` and `custom_tool_call` items, each
 * answered by an output with the same `call_id`.
 */
function codexSubagentTranscript(
  rows: Line[],
  {
    folder,
    fresh,
    truncated,
  }: { folder: string; fresh: boolean; truncated: boolean },
): SubagentTranscript {
  const meta = (rows.find((line) => line.type === "session_meta")?.payload ??
    {}) as Record<string, unknown>;
  const role = codexRole(meta);
  const answered: Turn[] = [];
  const calls = new Map<string, ToolCall>();
  let building: AssistantTurn | null = null;
  let told = false;
  let model: string | null = null;
  let finished: string | null = null;
  let answer: string | null = null;
  const open = (at: string, index: number): AssistantTurn => {
    if (!building) {
      building = {
        role: "assistant",
        id: `a-${index}`,
        blocks: [],
        model,
        usage: null,
        at,
        endedAt: null,
        open: false,
      };
      answered.push(building);
    }
    building.endedAt = at || building.endedAt;
    return building;
  };
  for (const [index, line] of rows.entries()) {
    const payload = line.payload as Record<string, unknown> | null;
    if (!payload) continue;
    const at = str(line.timestamp) ?? "";
    if (line.type === "turn_context") {
      model = str(payload.model) ?? model;
      continue;
    }
    if (line.type === "event_msg") {
      if (payload.type !== "task_complete") continue;
      finished = str(payload.last_agent_message) ?? finished;
      // Its last words, when no message of its own said them.
      if (finished && finished.trim() !== answer?.trim()) {
        open(at, index).blocks.push({ type: "text", text: finished });
        answer = finished;
      }
      continue;
    }
    if (line.type !== "response_item") continue;
    const id = typeof payload.call_id === "string" ? payload.call_id : null;
    if (
      payload.type === "function_call" ||
      payload.type === "custom_tool_call"
    ) {
      const tool = str(payload.name) ?? "tool";
      let input: unknown = payload.input;
      if (payload.type === "function_call") {
        try {
          input = JSON.parse(String(payload.arguments ?? "{}"));
        } catch {
          input = payload.arguments;
        }
      }
      const call: ToolCall = {
        id: id ?? `t-${index}`,
        tool,
        kind: codexKind(tool),
        summary: tidy(codexStepSummary(tool, input, folder)),
        input: inputText(input),
        output: null,
        error: false,
        filePath: null,
        subagent: null,
        startedAt: at || null,
        durationMs: null,
      };
      if (id) calls.set(id, call);
      const { blocks } = open(at, index);
      const last = blocks.at(-1);
      if (last?.type === "tools") last.calls.push(call);
      else blocks.push({ type: "tools", calls: [call] });
    } else if (
      payload.type === "function_call_output" ||
      payload.type === "custom_tool_call_output"
    ) {
      const call = id ? calls.get(id) : undefined;
      if (!call) continue;
      call.output = cut(codexOutput(payload.output));
      call.error = codexFailed(payload.output);
      call.durationMs = spanMs(call.startedAt, at);
      open(at, index);
    } else if (payload.type === "message" && payload.role === "assistant") {
      const text = str(codexText(payload.content, "output_text"));
      if (!text) continue;
      answer = text;
      open(at, index).blocks.push({ type: "text", text });
    } else {
      const more = codexToldBy(payload);
      if (!more) continue;
      // The first is its prompt, drawn from `codexTold`; a later one is a
      // follow-up its spawner sent.
      if (told) {
        building = null;
        answered.push({
          role: "user",
          id: `u-${index}`,
          text: more,
          attachments: [],
          at,
        });
      }
      told = true;
    }
  }
  const working = fresh && codexWorking(rows);
  const prompt = codexTold(rows);
  const spawned = role.kind === "spawned" ? role : null;
  const stamps = rows
    .map((line) => line.timestamp)
    .filter((stamp): stamp is string => typeof stamp === "string");
  return {
    title:
      [spawned?.nickname, spawned?.task].filter(Boolean).join(": ") ||
      (prompt ? tidy(prompt) : "Sub-agent"),
    type: spawned?.role ?? null,
    model,
    startedAt: str(meta.timestamp) ?? stamps[0] ?? null,
    endedAt: stamps.at(-1) ?? null,
    working,
    prompt,
    turns: drawnTurns(
      prompt,
      str(meta.timestamp) ?? stamps[0] ?? null,
      answered,
      working,
    ),
    report: working ? null : (finished ?? answer),
    truncated,
  };
}

/**
 * Codex rollouts found by thread, kept for the viewer's next read.
 *
 * A working thread is read again on its every write (FE-35/D11).
 */
const codexFiles = new Map<string, string>();

/**
 * The rollout of Codex thread `sub`, if it is one `conversation` spawned in
 * `folder`.
 *
 * Found by its file's name among the newest rollouts, then checked by its
 * `session_meta`.
 *
 * @throws when no such rollout is that conversation's thread.
 */
async function codexSubagentFile(
  home: string,
  folder: string,
  conversation: string,
  sub: string,
): Promise<string> {
  const key = `${folder}\0${conversation}\0${sub}`;
  const known = codexFiles.get(key);
  if (known && (await stat(known).catch(() => null))?.isFile()) return known;
  codexFiles.delete(key);
  const files = await codexRollouts(join(home, ".codex", "sessions"));
  for (const file of files) {
    if (!basename(file).endsWith(`-${sub}.jsonl`)) continue;
    const head = lines(await readRange(file, 0, META_CHUNK), { head: true });
    const meta = head.find((line) => line.type === "session_meta")?.payload as
      | Record<string, unknown>
      | undefined;
    if (!meta || meta.id !== sub || meta.cwd !== folder) continue;
    const role = codexRole(meta);
    if (role.kind !== "spawned" || role.root !== conversation) continue;
    codexFiles.set(key, file);
    return file;
  }
  throw new Error("That sub-agent is not one of this conversation's.");
}

/**
 * Sub-agent `sub` of `agent`'s conversation `conversation` in `folder`, read
 * for the viewer.
 *
 * NOTE: The ids are checked again here, and the path is built from them
 * inside the CLI's own folder under `home`: Claude's
 * `projects/<folder>/<conversation>/subagents/agent-<sub>.jsonl` (or
 * `subagents/workflows/<run>/agent-<sub>.jsonl`, a workflow's agent), or a
 * rollout whose own `session_meta` says it is that conversation's thread.
 *
 * @throws when an id is malformed or the sub-agent is not that
 * conversation's.
 */
export async function readSubagentTranscript(
  home: string,
  folder: string,
  { agent, conversation, sub, run }: Omit<SubagentRequest, "project">,
): Promise<SubagentTranscript> {
  subagentRequest(["-", agent, conversation, sub, run ?? null]);
  if (agent === "opencode")
    return opencodeSubagentTranscript(
      opencodeDataDirOf(home),
      folder,
      conversation,
      sub,
    );
  if (agent === "codex") {
    const file = await codexSubagentFile(home, folder, conversation, sub);
    const { rows, fresh, truncated } = await readTranscript(file);
    return codexSubagentTranscript(rows, { folder, fresh, truncated });
  }
  const dir = join(
    home,
    ".claude",
    "projects",
    claudeProjectDir(folder),
    conversation,
    "subagents",
    ...(run ? ["workflows", run] : []),
  );
  const file = join(dir, `agent-${sub}.jsonl`);
  const [{ rows, truncated, mtimeMs }, meta] = await Promise.all([
    readTranscript(file).catch(() => {
      throw new Error("That sub-agent is not one of this conversation's.");
    }),
    readRange(join(dir, `agent-${sub}.meta.json`), 0, META_MAX)
      .then((text) => JSON.parse(text) as unknown)
      .catch(() => null),
  ]);
  // The same check as the capsules: its conversation's word on its end, and
  // for a workflow's agent its run's.
  const working =
    (await claudeSubagentGoing(file, { mtimeMs, tail: rows })) &&
    !(
      run &&
      (await workflowRunEnded(
        join(
          home,
          ".claude",
          "projects",
          claudeProjectDir(folder),
          `${conversation}.jsonl`,
        ),
        run,
      ).catch(() => false))
    );
  return claudeSubagentTranscript(
    rows,
    meta && typeof meta === "object" ? (meta as ClaudeMeta) : null,
    { folder, working, truncated },
  );
}

/** An OpenCode child session's messages read at most (FE-35/D10). */
const OPENCODE_ROWS_MAX = 2000;
/** Of a longer one: its first ones, for the prompt; the rest from its end. */
const OPENCODE_HEAD_ROWS = 50;

/** A `session_message` row, as the transcript reads it. */
interface OpencodeRow {
  id?: unknown;
  type: unknown;
  /** Epoch ms. */
  created?: unknown;
  data: unknown;
}

/** Child session `sub`'s messages: all of them, or its start and its end. */
function opencodeRows(
  db: DatabaseSync,
  sub: string,
): { rows: OpencodeRow[]; truncated: boolean } {
  const select = `SELECT id, type, time_created AS created, data
                    FROM session_message
                   WHERE session_id = ? AND type IN ('user', 'assistant')`;
  const total = (
    db
      .prepare(
        `SELECT count(*) AS n FROM session_message
          WHERE session_id = ? AND type IN ('user', 'assistant')`,
      )
      .get(sub) as { n?: unknown } | undefined
  )?.n;
  if (typeof total !== "number" || total <= OPENCODE_ROWS_MAX)
    return {
      rows: opencodeFillContent(
        db,
        sub,
        db
          .prepare(`${select} ORDER BY seq`)
          .all(sub) as unknown as OpencodeRow[],
      ),
      truncated: false,
    };
  const head = db
    .prepare(`${select} ORDER BY seq LIMIT ?`)
    .all(sub, OPENCODE_HEAD_ROWS) as unknown as OpencodeRow[];
  const tail = (
    db
      .prepare(`${select} ORDER BY seq DESC LIMIT ?`)
      .all(
        sub,
        OPENCODE_ROWS_MAX - OPENCODE_HEAD_ROWS,
      ) as unknown as OpencodeRow[]
  ).reverse();
  return {
    rows: opencodeFillContent(db, sub, [...head, ...tail]),
    truncated: true,
  };
}

/** Whether `sub` was spawned, at any depth, by `conversation`. */
function opencodeDescends(
  db: DatabaseSync,
  schema: OpencodeSchema,
  sub: string,
  conversation: string,
): boolean {
  const up = db.prepare(
    `SELECT parent_id AS parent FROM ${schema.table} WHERE id = ?`,
  );
  let at: unknown = sub;
  for (let depth = 0; depth < 8 && typeof at === "string"; depth++) {
    at = (up.get(at) as { parent?: unknown } | undefined)?.parent;
    if (at === conversation) return true;
  }
  return false;
}

/**
 * OpenCode child session `sub` of `conversation` in `folder`, read for the
 * viewer (FE-104).
 *
 * What it was told is its first `user` message; its steps the tool parts of
 * its answers; its report the text of its last answer, once it is done.
 *
 * NOTE: Schema v2 only. The legacy one keeps its parts in `part`, and an
 * OpenCode that old shows the sub-agent with no steps.
 *
 * @throws when `sub` is not a session `conversation` spawned in `folder`.
 */
export async function opencodeSubagentTranscript(
  dataDir: string,
  folder: string,
  conversation: string,
  sub: string,
): Promise<SubagentTranscript> {
  const read = await withOpencodeDb(
    dataDir,
    null as SubagentTranscript | null,
    (db, schema) => {
      const row = opencodeSessionIn(db, schema, folder, sub);
      if (!row || !opencodeDescends(db, schema, sub, conversation)) return null;
      const { rows, truncated } = schema.v2
        ? opencodeRows(db, sub)
        : { rows: [], truncated: false };
      let prompt: string | null = null;
      let report: string | null = null;
      let model = opencodeModelName(row.model);
      const messages: OpenCodeMessage[] = [];
      for (const message of rows) {
        const user = message.type === "user";
        if (user) prompt ??= opencodePromptText(message.data);
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(String(message.data)) as Record<string, unknown>;
        } catch {
          continue;
        }
        messages.push({
          id: String(message.id ?? messages.length),
          type: String(message.type),
          created: typeof message.created === "number" ? message.created : 0,
          data,
        });
        if (user) continue;
        model =
          opencodeModelName(data.model as Record<string, unknown> | null) ??
          model;
        const content = Array.isArray(data.content) ? data.content : [];
        const texts = (content as Record<string, unknown>[])
          .filter((part) => part?.type === "text")
          .map((part) => str(part.text)?.trim())
          .filter((text): text is string => !!text);
        // The newest answer's words are its report; one of only tool calls
        // leaves the one before it standing.
        if (texts.length > 0) report = texts.join("\n\n");
      }
      const answered = buildOpenCodeTurns(messages, folder);
      // Its first message is its prompt, drawn from what was read above.
      if (prompt !== null && answered[0]?.role === "user") answered.shift();
      const startedAt = new Date(row.created).toISOString();
      return {
        title: opencodeSubagentTitle(row.title) ?? "Sub-agent",
        type: row.agent,
        model,
        startedAt,
        endedAt: new Date(row.updated).toISOString(),
        working: row.working,
        prompt,
        turns: drawnTurns(prompt, startedAt, answered, row.working),
        report: row.working ? null : report,
        truncated,
      } satisfies SubagentTranscript;
    },
  );
  if (!read)
    throw new Error("That sub-agent is not one of this conversation's.");
  return read;
}
