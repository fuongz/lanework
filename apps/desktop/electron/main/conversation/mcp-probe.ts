// What `/mcp` shows of a Claude session's MCP servers (FE-245): state and
// tool count from the session's own `system`/`init`, each server's
// Instructions from asking it (an MCP `initialize`), which the init does not
// carry. Nothing here imports Electron.
//
// NOTE: A server's entry holds secrets (headers, env values, a URL's query).
// They are USED to make the request here and never returned: every answer is
// a {@link McpServerInfo}, whose fields are built from the server's own text,
// a command's file name or a URL's bare host, and a scrubbed error.

import { type ChildProcess, spawn as spawnChild } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
  McpServerInfo,
  McpServerState,
} from "../../../shared/conversation";
import { WORKER_ROLE_HEADER, workerHeadersHelper } from "./mcp-args";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** How long one server gets to answer, in all. */
export const PROBE_TIMEOUT_MS = 8_000;
/** The longest Instructions text kept, in characters. */
const INSTRUCTIONS_MAX = 20_000;
/** The most tool names kept per server. */
const TOOL_NAMES_MAX = 200;
const PROTOCOL_VERSION = "2025-06-18";
const STATES: readonly McpServerState[] = [
  "connected",
  "failed",
  "needs-auth",
  "pending",
  "disabled",
];

/** What a session's `system`/`init` said of its MCP servers and tools. */
export interface McpInit {
  servers: { name: string; status: string }[];
  tools: string[];
}

/** The `mcp_servers` and `tools` of an init line; null when it has neither. */
export function readInit(line: Record<string, unknown>): McpInit | null {
  const listed = Array.isArray(line.mcp_servers) ? line.mcp_servers : null;
  const tools = Array.isArray(line.tools) ? line.tools : [];
  if (!listed && !tools.length) return null;
  return {
    servers: (listed ?? []).flatMap((entry) =>
      isObject(entry) && typeof entry.name === "string"
        ? [
            {
              name: entry.name,
              status: typeof entry.status === "string" ? entry.status : "",
            },
          ]
        : [],
    ),
    tools: tools.filter((tool): tool is string => typeof tool === "string"),
  };
}

/** The `--mcp-config` object in a CLI's arguments; empty when it has none. */
export function mcpConfigOf(args: readonly string[]): Record<string, Json> {
  const at = args.indexOf("--mcp-config");
  const raw = at < 0 ? undefined : args[at + 1];
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    const servers = isObject(parsed) ? parsed.mcpServers : null;
    if (!isObject(servers)) return {};
    return Object.fromEntries(
      Object.entries(servers).filter((pair): pair is [string, Json] =>
        isObject(pair[1]),
      ),
    );
  } catch {
    return {};
  }
}

/**
 * The servers the user's own Claude config gives a folder: `~/.claude.json`'s
 * user and project maps, then the folder's `.mcp.json` (a project's wins).
 * Empty when a file is missing or not JSON.
 */
export async function userMcpEntries(
  claudeJson: string,
  folder: string,
): Promise<Record<string, Json>> {
  const read = async (file: string): Promise<Json> => {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
      return isObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const maps = (value: unknown): Record<string, Json> =>
    isObject(value)
      ? Object.fromEntries(
          Object.entries(value).filter((pair): pair is [string, Json] =>
            isObject(pair[1]),
          ),
        )
      : {};
  const config = await read(claudeJson);
  const projects = isObject(config.projects) ? config.projects : {};
  const project = isObject(projects[folder]) ? projects[folder] : {};
  const repo = await read(join(folder, ".mcp.json"));
  return {
    ...maps(config.mcpServers),
    ...maps(repo.mcpServers),
    ...maps(project.mcpServers),
  };
}

/** `${VAR}` and `${VAR:-fallback}` in `value`, from `env`, as Claude expands them. */
function expand(value: string, env: Record<string, string | undefined>) {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_, name: string, fallback?: string) => env[name] || fallback || "",
  );
}

const strings = (
  value: unknown,
  env: Record<string, string | undefined>,
): Record<string, string> =>
  isObject(value)
    ? Object.fromEntries(
        Object.entries(value).flatMap(([key, entry]) =>
          typeof entry === "string" ? [[key, expand(entry, env)]] : [],
        ),
      )
    : {};

/** An entry's kind and where it goes, with nothing secret in either. */
export function describeEntry(entry: Json | null): {
  transport: McpServerInfo["transport"];
  where: string | null;
} {
  if (!entry) return { transport: "unknown", where: null };
  if (typeof entry.url === "string") {
    try {
      return { transport: "http", where: new URL(entry.url).host || null };
    } catch {
      return { transport: "http", where: null };
    }
  }
  if (typeof entry.command === "string")
    return { transport: "stdio", where: basename(entry.command) || null };
  return { transport: "unknown", where: null };
}

/**
 * `text` without anything that could be a credential: every secret value in
 * `secrets` (a header's or an env entry's), a URL's query, fragment and
 * userinfo, and a `Bearer` token.
 */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets)
    if (secret.length >= 4) out = out.split(secret).join("…");
  return out
    .replace(/\b(https?:\/\/)[^/\s@]*@/gi, "$1")
    .replace(/(https?:\/\/[^\s?#]*)[?#]\S*/gi, "$1")
    .replace(/\bBearer\s+\S+/gi, "Bearer …")
    .slice(0, 300);
}

interface Answer {
  instructions: string | null;
  tools: string[] | null;
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "lanework", version: "1" },
  },
};
const INITIALIZED = { jsonrpc: "2.0", method: "notifications/initialized" };
const TOOLS_LIST = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

/** The Instructions and tool names a JSON-RPC pair of answers holds. */
function readAnswers(init: unknown, tools: unknown): Answer {
  const result = isObject(init) && isObject(init.result) ? init.result : null;
  if (!result) {
    const said =
      isObject(init) && isObject(init.error) ? init.error.message : null;
    throw new Error(
      typeof said === "string" ? said : "It did not answer initialize.",
    );
  }
  const text =
    typeof result.instructions === "string" ? result.instructions : null;
  const listed =
    isObject(tools) &&
    isObject(tools.result) &&
    Array.isArray(tools.result.tools)
      ? tools.result.tools.flatMap((tool) =>
          isObject(tool) && typeof tool.name === "string" ? [tool.name] : [],
        )
      : null;
  return {
    instructions: text ? text.slice(0, INSTRUCTIONS_MAX) : null,
    tools: listed,
  };
}

/** The deps a probe takes, so a test can stand in for the network. */
export interface ProbeDeps {
  spawn?: typeof spawnChild;
  fetch?: typeof fetch;
}

/** Ask a stdio server: newline-delimited JSON-RPC on its stdin and stdout. */
function askStdio(
  entry: Json,
  env: Record<string, string | undefined>,
  wantTools: boolean,
  signal: AbortSignal,
  spawn: typeof spawnChild,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const command = expand(String(entry.command), env);
    const args = Array.isArray(entry.args)
      ? entry.args.flatMap((arg) =>
          typeof arg === "string" ? [expand(arg, env)] : [],
        )
      : [];
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        env: { ...env, ...strings(entry.env, env) } as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch (error) {
      reject(error);
      return;
    }
    const replies = new Map<number, unknown>();
    let buffer = "";
    let settled = false;
    const finish = (done: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      // The server is ours for this one question: ended, never left running.
      child.stdin?.end();
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1_000).unref();
      done();
    };
    const onAbort = () =>
      finish(() => reject(new Error("It did not answer in time.")));
    signal.addEventListener("abort", onAbort);
    const send = (message: unknown) =>
      child.stdin?.write(`${JSON.stringify(message)}\n`);
    child.on("error", (error) => finish(() => reject(error)));
    child.on("exit", (code) =>
      finish(() =>
        reject(
          new Error(`It exited before it answered (code ${code ?? "?"}).`),
        ),
      ),
    );
    child.stdin?.on("error", () => {});
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line) continue;
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isObject(message) || typeof message.id !== "number") continue;
        replies.set(message.id, message);
        if (message.id === 1) {
          if (!isObject(message.result)) {
            finish(() => {
              try {
                readAnswers(message, null);
              } catch (error) {
                reject(error);
              }
            });
            return;
          }
          send(INITIALIZED);
          if (wantTools) send(TOOLS_LIST);
          else finish(() => resolve(readAnswers(replies.get(1), null)));
        }
        if (message.id === 2)
          finish(() => {
            try {
              resolve(readAnswers(replies.get(1), replies.get(2)));
            } catch (error) {
              reject(error);
            }
          });
      }
    });
    send(INITIALIZE);
  });
}

/** The JSON-RPC message a streamable-HTTP answer holds, JSON or SSE. */
async function messageOf(response: Response, id: number): Promise<unknown> {
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("text/event-stream")) {
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    // An event ends at a blank line; its `data:` lines are one message.
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? "";
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((row) => row.startsWith("data:"))
        .map((row) => row.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!data) continue;
      try {
        const message: unknown = JSON.parse(data);
        if (isObject(message) && message.id === id) {
          void reader.cancel().catch(() => {});
          return message;
        }
      } catch {
        // Not a message of ours.
      }
    }
    if (done) return null;
  }
}

/** Ask a streamable-HTTP server: POST each JSON-RPC message. */
async function askHttp(
  entry: Json,
  env: Record<string, string | undefined>,
  wantTools: boolean,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<Answer> {
  const url = expand(String(entry.url), env);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...strings(entry.headers, env),
  };
  if (typeof entry.headersHelper === "string") {
    // NOTE: Only the app's own worker-role helper, which is a fixed literal;
    // another command is the user's, and is not run to answer a panel.
    if (entry.headersHelper !== workerHeadersHelper())
      throw new Error("Its headers come from a helper command, not asked.");
    headers[WORKER_ROLE_HEADER] = "worker";
  }
  const post = (message: unknown) =>
    fetcher(url, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal,
    });
  const first = await post(INITIALIZE);
  if (first.status === 401 || first.status === 403)
    throw new Error(`It needs a sign-in (HTTP ${first.status}).`);
  if (!first.ok) throw new Error(`It answered HTTP ${first.status}.`);
  const session = first.headers.get("mcp-session-id");
  const init = await messageOf(first, 1);
  if (session) headers["mcp-session-id"] = session;
  headers["mcp-protocol-version"] = PROTOCOL_VERSION;
  await post(INITIALIZED)
    .then((reply) => reply.body?.cancel())
    .catch(() => {});
  let tools: unknown = null;
  if (wantTools) {
    const reply = await post(TOOLS_LIST).catch(() => null);
    tools = reply?.ok ? await messageOf(reply, 2).catch(() => null) : null;
  }
  if (session)
    void fetcher(url, { method: "DELETE", headers, signal })
      .then((reply) => reply.body?.cancel())
      .catch(() => {});
  return readAnswers(init, tools);
}

/**
 * Ask one server for its Instructions (and its tools, when `wantTools`).
 *
 * @returns The answer, or a scrubbed `error`; never throws.
 */
export async function probeServer(
  entry: Json,
  env: Record<string, string | undefined>,
  wantTools: boolean,
  deps: ProbeDeps = {},
): Promise<{ answer: Answer | null; error: string | null }> {
  const secrets = [
    ...Object.values(strings(entry.env, env)),
    ...Object.values(strings(entry.headers, env)),
  ];
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), PROBE_TIMEOUT_MS);
  try {
    if (typeof entry.url === "string") {
      const type = entry.type;
      if (type !== undefined && type !== "http" && type !== "streamable-http")
        throw new Error(`Its transport (${String(type)}) is not asked.`);
      return {
        answer: await askHttp(
          entry,
          env,
          wantTools,
          control.signal,
          deps.fetch ?? fetch,
        ),
        error: null,
      };
    }
    if (typeof entry.command === "string")
      return {
        answer: await askStdio(
          entry,
          env,
          wantTools,
          control.signal,
          deps.spawn ?? spawnChild,
        ),
        error: null,
      };
    throw new Error("Its settings name neither a command nor a URL.");
  } catch (error) {
    const raw = control.signal.aborted
      ? `It did not answer in ${PROBE_TIMEOUT_MS / 1000} s.`
      : error instanceof Error
        ? error.message
        : "It could not be asked.";
    return { answer: null, error: scrub(raw, secrets) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The `/mcp` list: every server the init names (else every configured one),
 * with the init's state and tool count, and what asking it returned.
 *
 * @param entries The session's own config (its flags, then the user's).
 * @param env The process's environment, for the servers' own variables.
 */
export async function describeServers(
  init: McpInit | null,
  entries: Record<string, Json>,
  env: Record<string, string | undefined>,
  deps: ProbeDeps = {},
): Promise<McpServerInfo[]> {
  const names = init
    ? init.servers.map((server) => server.name)
    : Object.keys(entries);
  return Promise.all(
    names.map(async (name): Promise<McpServerInfo> => {
      const entry = entries[name] ?? null;
      const status = init?.servers.find((s) => s.name === name)?.status;
      const state = (STATES as readonly string[]).includes(status ?? "")
        ? (status as McpServerState)
        : "unknown";
      const prefix = `mcp__${name}__`;
      const fromInit = (init?.tools ?? [])
        .filter((tool) => tool.startsWith(prefix))
        .map((tool) => tool.slice(prefix.length));
      const { transport, where } = describeEntry(entry);
      const base = {
        name,
        transport,
        where,
        state,
      };
      // A server that is not connected cannot be asked; say what it said.
      if (!entry)
        return {
          ...base,
          tools: init ? fromInit.length : null,
          toolNames: fromInit.slice(0, TOOL_NAMES_MAX),
          instructions: null,
          error:
            "Its settings are not available to ask (a plugin's, or managed).",
        };
      if (state === "disabled" || state === "failed")
        return {
          ...base,
          tools: init ? fromInit.length : null,
          toolNames: fromInit.slice(0, TOOL_NAMES_MAX),
          instructions: null,
          error: null,
        };
      const { answer, error } = await probeServer(
        entry,
        env,
        fromInit.length === 0,
        deps,
      );
      const names = fromInit.length ? fromInit : (answer?.tools ?? []);
      return {
        ...base,
        tools: fromInit.length || answer?.tools ? names.length : null,
        toolNames: names.slice(0, TOOL_NAMES_MAX),
        instructions: answer?.instructions ?? null,
        error,
      };
    }),
  );
}
