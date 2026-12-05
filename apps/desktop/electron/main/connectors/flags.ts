// Connectors (FE-166): turn a conductor's disabled list into what one agent
// process is started with. Pure: no I/O, no Electron, nothing at module
// level that changes, so engines and unit tests call it directly.
//
// NOTE: Checked on 2026-11-23 against the CLIs installed on the dev machine,
// read-only (no conversation started, no config written):
//
// - Claude Code 2.1.330. `--disallowedTools, --disallowed-tools <tools...>`
//   takes "comma or space-separated" names. A rule `mcp__<server>__*` denies
//   every tool of that server; the server itself still starts, its tools are
//   just refused. `--strict-mcp-config` drops every configured server at once,
//   so it does not fit a denylist. (FE-225: `deniedMcpServers` does skip one
//   server, see below.) The flag is variadic (Commander), so a second
//   `--disallowedTools` would also work, but a variadic flag swallows the
//   words after it. One merged flag is safer: {@link withDisallowedTools}.
//   Server names are normalised as the 2.1.330 bundle does (`xn()`):
//   `[^a-zA-Z0-9_-]` → `_`, and for a `claude.ai ` name runs of `_` collapse
//   and the edges are trimmed, so `claude.ai Gmail` → `claude_ai_Gmail`. A
//   plugin's server is `plugin:<plugin>:<server>` (→ `plugin_<plugin>_<server>`).
// - Claude Code 2.1.337 (FE-225, probed 2026-12-05 in throwaway processes,
//   no user config written). `deniedMcpServers` merges from every settings
//   source, `--settings` included, so one process can skip a server:
//   `--settings '{"deniedMcpServers":[{"serverName":"claude.ai Figma"}]}'`.
//   The denied server never connects, so its instructions and deferred tools
//   leave `get_context_usage` (a deny rule alone keeps the instructions).
//   It matches the display name verbatim: `claude.ai Figma` works,
//   `claude_ai_Figma` matches nothing; a plugin's server matches as
//   `plugin:<plugin>:<server>` (probed with `plugin:serena:serena`). One
//   invalid entry drops the whole list, so the deny rules stay as the
//   backstop. Each denied claude.ai server also prints "claude.ai MCP servers
//   blocked by enterprise policy: …" on stderr.
//   `disableClaudeAiConnectors: true` (same flag) unloads every claude.ai
//   connector, one connected after the inventory was cached included, with
//   no such warning, and keeps every other server. Same tokens saved as
//   naming all of them; `ENABLE_CLAUDEAI_MCP_SERVERS=false` does the same.
// - Codex CLI 0.170.0. `-c, --config <key=value>` overrides config.toml for
//   one process, with a dotted path and a TOML value. `mcp_servers.<name>.enabled`
//   is a field of its MCP server config. Verified with
//   `codex -c mcp_servers.lanework-kit.enabled=false mcp list`, which then
//   lists that server as `disabled`. A dotted path cannot quote a name, so a
//   name outside `[A-Za-z0-9_-]` gets no override (Codex's own names fit it).
// - OpenCode 2.3.2. It has no CLI flag for MCP servers. It reads
//   `OPENCODE_CONFIG_CONTENT` (inline JSON) as its last config source. Its v2
//   schema drops a server's `enabled` key: an inline `enabled: false` is
//   stripped, and an entry without `type` is dropped. What works is a policy,
//   `{ action: "mcp.use", resource: "<server>", effect: "deny" }`. The bundle
//   removes every server whose `mcp.use` evaluates to deny from its MCP list.
//   `opencode debug config --standalone` shows the inline policy kept. CAVEAT:
//   an env var only reaches an OpenCode the app starts with it. The chat talks
//   to the user's shared background service (`opencode-service.ts`), which
//   never sees a per-conversation env. The override applies only to a
//   process started with `--standalone`, or to a server the app spawns itself.

/** Lanework's own servers, by Claude-normalised, lower-cased name. */
const LANEWORK_NAMES = new Set([
  "lanework",
  "lanework_control",
  "lanework_kit",
]);

/**
 * `name` as Claude Code names it in a tool id (`mcp__<this>__<tool>`).
 *
 * Idempotent: a name that is already normalised comes back as it was.
 */
export function claudeServerName(name: string): string {
  let out = name.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (name.startsWith("claude.ai "))
    out = out.replace(/_+/g, "_").replace(/^_|_$/g, "");
  return out;
}

/**
 * Whether `name` is one of Lanework's own servers, which can never be
 * disabled: `lanework`, `lanework_control`, `lanework-kit`, any claude.ai
 * Lanework connector, and a plugin's server of one of those names.
 */
export function isLaneworkConnector(name: string): boolean {
  const server = name.startsWith("plugin:")
    ? (name.split(":").at(-1) ?? "")
    : name;
  const key = claudeServerName(server)
    .toLowerCase()
    .replace(/[-_]+/g, "_")
    .replace(/^_|_$/g, "");
  return LANEWORK_NAMES.has(key) || key.startsWith("claude_ai_lanework");
}

/** The names that may be turned off: non-empty, unique, never Lanework's. */
function disablable(disabled: readonly string[]): string[] {
  return [
    ...new Set(
      disabled
        .map((name) => name.trim())
        .filter((name) => name && !isLaneworkConnector(name)),
    ),
  ];
}

/** Whether `name` is a claude.ai account connector (`claude.ai Gmail`). */
export function isClaudeAiConnector(name: string): boolean {
  return name.startsWith("claude.ai ") && !isLaneworkConnector(name);
}

/**
 * Claude Code's `deniedMcpServers` entries for the disabled servers, for its
 * `--settings` flag (FE-225): a denied server is never started, so it costs
 * no context. Names go as the inventory holds them (`claude.ai Gmail`,
 * `plugin:<plugin>:<server>`), never normalised; Lanework's own are never
 * among them.
 *
 * @param claudeAiOff The process unloads every claude.ai connector through
 *   `disableClaudeAiConnectors`, so those are left out here.
 */
export function claudeDeniedMcpServers(
  disabled: readonly string[],
  claudeAiOff = false,
): { serverName: string }[] {
  return disablable(disabled)
    .filter((name) => !(claudeAiOff && isClaudeAiConnector(name)))
    .map((serverName) => ({ serverName }));
}

const DISALLOWED_FLAGS = new Set(["--disallowedTools", "--disallowed-tools"]);

/** Claude Code's deny rules for the disabled servers' tools. */
export function claudeDisallowedTools(disabled: readonly string[]): string[] {
  return [
    ...new Set(
      disablable(disabled)
        .map(claudeServerName)
        .filter((name) => name && !isLaneworkConnector(name))
        .map((name) => `mcp__${name}__*`),
    ),
  ];
}

/**
 * A `--disallowedTools` value as its rules: split on commas and spaces, but
 * never inside parentheses, so `Bash(python3 film.py render:*)` stays one.
 */
export function splitToolRules(value: string): string[] {
  const out: string[] = [];
  let current = "";
  let depth = 0;
  for (const char of value) {
    if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === "," || /\s/.test(char))) {
      if (current) out.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current) out.push(current);
  return out;
}

/**
 * `args` with `tools` added to its `--disallowedTools`.
 *
 * Merges into the first `--disallowedTools` / `--disallowed-tools` (its next
 * argument, comma-separated) instead of adding a second flag. Appends a new
 * flag only when there is none. Returns a new array; `args` is not changed.
 */
export function withDisallowedTools(
  args: readonly string[],
  tools: readonly string[],
): string[] {
  const out = [...args];
  if (!tools.length) return out;
  const at = out.findIndex((arg) => DISALLOWED_FLAGS.has(arg));
  if (at >= 0 && at + 1 < out.length) {
    const have = splitToolRules(out[at + 1] ?? "");
    out[at + 1] = [...new Set([...have, ...tools])].join(",");
    return out;
  }
  const inline = out.findIndex((arg) =>
    [...DISALLOWED_FLAGS].some((flag) => arg.startsWith(`${flag}=`)),
  );
  if (inline >= 0) {
    const arg = out[inline] ?? "";
    const eq = arg.indexOf("=");
    const have = splitToolRules(arg.slice(eq + 1));
    out[inline] =
      `${arg.slice(0, eq)}=${[...new Set([...have, ...tools])].join(",")}`;
    return out;
  }
  out.push("--disallowedTools", tools.join(","));
  return out;
}

/**
 * Claude Code's args for the disabled list: one `--disallowedTools` with
 * `mcp__<server>__*` per server; none when nothing is disabled.
 *
 * Beside an existing `--disallowedTools` (a guarded lead's), use
 * {@link withDisallowedTools} with {@link claudeDisallowedTools} instead.
 */
export function claudeConnectorArgs(disabled: readonly string[]): string[] {
  return withDisallowedTools([], claudeDisallowedTools(disabled));
}

/** A name a Codex `-c` dotted path can hold unquoted. */
const CODEX_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** Codex's args: `-c mcp_servers.<name>.enabled=false` per server. */
export function codexConnectorArgs(disabled: readonly string[]): string[] {
  return disablable(disabled)
    .filter((name) => CODEX_NAME.test(name))
    .flatMap((name) => ["-c", `mcp_servers.${name}.enabled=false`]);
}

/** OpenCode's inline-config variable (see the NOTE above). */
export const OPENCODE_CONFIG_CONTENT = "OPENCODE_CONFIG_CONTENT";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * OpenCode's per-process override: the env to add, or null when nothing is
 * disabled.
 *
 * @param existing The process's current `OPENCODE_CONFIG_CONTENT`, if any.
 *   Its keys are kept and its `policies` come first, so ours win; text that
 *   is not a JSON object is replaced.
 */
export function opencodeConnectorConfig(
  disabled: readonly string[],
  existing?: string,
): Record<string, string> | null {
  const names = disablable(disabled);
  if (!names.length) return null;
  let base: Json = {};
  if (existing) {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (isObject(parsed)) base = parsed;
    } catch {
      // Not JSON: ours replaces it.
    }
  }
  const policies = [
    ...(Array.isArray(base.policies) ? base.policies : []),
    ...names.map((resource) => ({
      action: "mcp.use",
      resource,
      effect: "deny",
    })),
  ];
  return {
    [OPENCODE_CONFIG_CONTENT]: JSON.stringify({ ...base, policies }),
  };
}

/**
 * What a conductor with a tool policy (FE-179) is told, appended to its
 * system prompt: which tools it lacks, and how to get that work done.
 */
export function toolPolicyHint(deny: readonly string[]): string | null {
  if (!deny.length) return null;
  return `These tools are denied to you by the conductor's policy: ${deny.join(", ")}. When you need one, start a session (sessions_start, with a specialist) to do it.`;
}

/**
 * The `Bash(...)` deny rule `command` falls under, or null (FE-179).
 *
 * Claude Code's shapes: `Bash(git push:*)` and `Bash(git push*)` deny any
 * command that starts with the prefix, `Bash(git push)` that command
 * exactly, `Bash` or `Bash(*)` every command. Each part of a `&&`, `||`,
 * `;` or `|` chain is checked on its own. Rules for other tools are skipped.
 */
export function bashDenyRule(
  command: string,
  deny: readonly string[],
): string | null {
  const parts = command
    .split(/&&|\|\||;|\|/)
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  for (const rule of deny) {
    const match = /^Bash(?:\((.*)\))?$/.exec(rule.trim());
    if (!match) continue;
    const body = (match[1] ?? "*").trim();
    if (body === "*" || body === "") return rule;
    const words = body.replace(/\s+/g, " ");
    // `:*` ends at a word (`ffmpeg:*` is not `ffmpegx`); a bare `*` does not.
    const hit = (part: string) =>
      words.endsWith(":*")
        ? part === words.slice(0, -2).trim() ||
          part.startsWith(`${words.slice(0, -2).trim()} `)
        : words.endsWith("*")
          ? part.startsWith(words.slice(0, -1))
          : part === words;
    if (parts.some(hit)) return rule;
  }
  return null;
}
