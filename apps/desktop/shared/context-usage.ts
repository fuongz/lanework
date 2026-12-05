// What fills a Claude conversation's context window (FE-224), as the CLI's
// `get_context_usage` control request answers it (claude 2.1.337).
//
// The reply was probed, not documented (V1: `.agents/scratch/
// 2026-12-05-fe224-context-usage.json`). Its `categories` each carry a
// `kind`: `used` ones add up to `totalTokens`, `deferred` ones are tools
// the CLI loads on demand (outside the window), `buffer` is what
// autocompact keeps back and `free` the rest of `maxTokens`. The parts come
// from its side lists: `mcpTools` and `mcpInstructions` by server,
// `memoryFiles` by file, `skills.skillFrontmatter` by source. Each of those
// adds up to its category; `messageBreakdown` does not, so Messages has no
// parts.
//
// Every field is read as optional: a newer CLI may drop or add any of them.

/** One part of a category: an MCP server, a memory file, a skill source. */
export interface ContextUsagePart {
  name: string;
  /** A longer name for its tooltip: the memory file's whole path. */
  detail: string | null;
  tokens: number;
}

/**
 * One category, as the CLI names it.
 *
 * `used` counts in the window; `deferred` is loaded on demand and does not;
 * `buffer` is kept back for autocompact; `free` is what is left.
 */
export interface ContextUsageCategory {
  id: string;
  name: string;
  tokens: number;
  kind: "used" | "deferred" | "buffer" | "free";
  /** Largest first; empty when the CLI named none. */
  parts: ContextUsagePart[];
}

export interface ContextUsage {
  /** The model the CLI counted for, as it names it. */
  model: string | null;
  /** The `used` categories' total: what the window holds now. */
  used: number;
  /** The window the CLI counts against; null when it named none. */
  window: number | null;
  categories: ContextUsageCategory[];
  /** When the CLI counted it, in ms since the epoch. */
  at: number;
  /**
   * The running CLI answered just now. False: the count main kept from the
   * end of an earlier turn, because no process runs the conversation now
   * (an idle end, an app restart). FE-224.
   */
  live: boolean;
}

type Raw = Record<string, unknown>;

const record = (value: unknown): Raw | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : null;

const records = (value: unknown): Raw[] =>
  Array.isArray(value)
    ? value.map(record).filter((item): item is Raw => item !== null)
    : [];

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/** The last segment of a path, for a part's short name. */
const baseName = (path: string): string =>
  path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** What the CLI calls a skill's source, in the popover's words. */
const SKILL_SOURCES: Record<string, string> = {
  userSettings: "Your skills",
  projectSettings: "Project skills",
  plugin: "Plugins",
  "built-in": "Built in",
  syncedSkills: "Synced",
  policySettings: "Managed",
};

/** Sum `items`' tokens under the name `key` picks, largest first. */
function grouped(
  items: Raw[],
  key: (item: Raw) => string | null,
): ContextUsagePart[] {
  const sums = new Map<string, number>();
  for (const item of items) {
    const name = key(item);
    const tokens = count(item.tokens);
    if (name === null || tokens === null) continue;
    sums.set(name, (sums.get(name) ?? 0) + tokens);
  }
  return [...sums]
    .map(([name, tokens]) => ({ name, detail: null, tokens }))
    .sort((a, b) => b.tokens - a.tokens);
}

function kindOf(item: Raw, id: string): ContextUsageCategory["kind"] {
  const kind = item.kind;
  if (kind === "used" || kind === "deferred" || kind === "buffer") return kind;
  if (kind === "free") return "free";
  if (item.isDeferred === true) return "deferred";
  if (id === "free_space") return "free";
  if (id === "autocompact_buffer") return "buffer";
  return "used";
}

/** The parts of category `id`, from the reply's side lists. */
function partsOf(
  reply: Raw,
  id: string,
  kind: ContextUsageCategory["kind"],
  deferredMcp: boolean,
): ContextUsagePart[] {
  const server = (item: Raw) => text(item.serverName);
  if (id.startsWith("mcp_tools")) {
    // With tool search on, only the tools already loaded are in the window.
    const tools = records(reply.mcpTools).filter((tool) =>
      kind === "deferred"
        ? tool.isLoaded !== true
        : !deferredMcp || tool.isLoaded === true,
    );
    return grouped(tools, server);
  }
  if (id === "mcp_instructions")
    return grouped(records(reply.mcpInstructions), server);
  if (id === "memory_files")
    return records(reply.memoryFiles)
      .flatMap((file) => {
        const path = text(file.path);
        const tokens = count(file.tokens);
        if (!path || tokens === null) return [];
        const type = text(file.type);
        return [
          {
            name: type ? `${baseName(path)} (${type})` : baseName(path),
            detail: path,
            tokens,
          },
        ];
      })
      .sort((a, b) => b.tokens - a.tokens);
  if (id === "skills")
    return grouped(records(record(reply.skills)?.skillFrontmatter), (skill) => {
      const source = text(skill.source);
      return source ? (SKILL_SOURCES[source] ?? source) : "Other";
    });
  if (id === "custom_agents" || id === "agents")
    return grouped(
      records(reply.agents),
      (agent) => text(agent.agentType) ?? text(agent.name),
    );
  if (id === "system_tools")
    return grouped(records(reply.systemTools), (tool) => text(tool.name));
  return [];
}

/**
 * The CLI's `get_context_usage` answer, typed; null when it holds no
 * category the popover can draw.
 */
export function readContextUsage(
  value: unknown,
  at: number = Date.now(),
): ContextUsage | null {
  const reply = record(value);
  if (!reply) return null;
  const raw = records(reply.categories).flatMap((item) => {
    const name = text(item.name);
    const tokens = count(item.tokens);
    if (!name || tokens === null) return [];
    const id = text(item.id) ?? name;
    return [{ item, id, name, tokens, kind: kindOf(item, id) }];
  });
  const deferredMcp = raw.some(
    (entry) => entry.kind === "deferred" && entry.id.startsWith("mcp_tools"),
  );
  const categories: ContextUsageCategory[] = raw.map(
    ({ id, name, tokens, kind }) => {
      const parts = partsOf(reply, id, kind, deferredMcp);
      // A side list that does not add up to its category is not its parts.
      const sum = parts.reduce((total, part) => total + part.tokens, 0);
      return {
        id,
        name,
        tokens,
        kind,
        parts: parts.length > 0 && sum <= tokens * 1.05 ? parts : [],
      };
    },
  );
  const inWindow = categories.filter((category) => category.kind === "used");
  if (inWindow.length === 0) return null;
  const used =
    count(reply.totalTokens) ??
    inWindow.reduce((total, category) => total + category.tokens, 0);
  const window = count(reply.maxTokens);
  return {
    model: text(reply.model),
    used,
    window: window && window > 0 ? window : null,
    categories,
    at,
    live: true,
  };
}

/**
 * Who put a category or part in the window (FE-227/D12): Lanework (its MCP
 * servers), the user (their skills, memory files, agents and other MCP
 * servers) or the CLI itself (its system prompt and tools, built-in skills).
 */
export type ContextSource = "lanework" | "yours" | "cli";

/** Lanework's own MCP servers, by the names the app starts them under. */
const LANEWORK_SERVERS = new Set([
  "lanework",
  "lanework_local",
  "lanework-kit",
  "lanework_control",
]);

/** The skill source the popover names "Built in": the CLI's own. */
const BUILT_IN_SKILLS = SKILL_SOURCES["built-in"];

/**
 * Whose part `part` of category `id` is; null when it cannot be told.
 */
export function partSource(
  id: string,
  part: Pick<ContextUsagePart, "name">,
): ContextSource | null {
  if (id.startsWith("mcp_tools") || id === "mcp_instructions")
    return LANEWORK_SERVERS.has(part.name) ? "lanework" : "yours";
  if (id === "skills") return part.name === BUILT_IN_SKILLS ? "cli" : "yours";
  if (id === "memory_files" || id === "custom_agents" || id === "agents")
    return "yours";
  if (id.startsWith("system_tools")) return "cli";
  return null;
}

/**
 * Whose category `category` is: its parts' one source when they share it,
 * else what its id says. Null for the conversation itself (Messages), the
 * buffer, Free, a category whose parts are of more than one source, and one
 * the CLI may add later.
 *
 * NOTE: The system prompt is the CLI's, though Lanework's start hints are
 * appended to it: the CLI does not count them apart.
 */
export function categorySource(
  category: Pick<ContextUsageCategory, "id" | "kind" | "parts">,
): ContextSource | null {
  if (category.kind === "free" || category.kind === "buffer") return null;
  const { id } = category;
  if (category.parts.length > 0) {
    const sources = new Set(category.parts.map((part) => partSource(id, part)));
    if (sources.size === 1) return [...sources][0] ?? null;
    return null;
  }
  if (id === "system_prompt" || id.startsWith("system_tools")) return "cli";
  if (
    id === "memory_files" ||
    id === "skills" ||
    id === "custom_agents" ||
    id === "agents"
  )
    return "yours";
  return null;
}

/**
 * What each source holds in the window (FE-227/D12): a category whose
 * source is known counts whole, one of mixed sources by its parts. What no
 * source can be told for (Messages, a mixed category's unnamed rest) is
 * left out, so the three need not add up to Used.
 */
export function sourceTotals(
  categories: readonly ContextUsageCategory[],
): Record<ContextSource, number> {
  const totals: Record<ContextSource, number> = {
    lanework: 0,
    yours: 0,
    cli: 0,
  };
  for (const category of categories) {
    if (category.kind !== "used") continue;
    const whole = categorySource(category);
    if (whole) {
      totals[whole] += category.tokens;
      continue;
    }
    for (const part of category.parts) {
      const source = partSource(category.id, part);
      if (source) totals[source] += part.tokens;
    }
  }
  return totals;
}

const KINDS: readonly ContextUsageCategory["kind"][] = [
  "used",
  "deferred",
  "buffer",
  "free",
];

/**
 * A count main kept on disk (FE-224), checked again as it is read back;
 * null when it is not one. Always `live: false`: it is an earlier count.
 */
export function checkContextUsage(value: unknown): ContextUsage | null {
  const usage = record(value);
  if (!usage) return null;
  const used = count(usage.used);
  const at = count(usage.at);
  const window = usage.window === null ? null : count(usage.window);
  if (used === null || at === null) return null;
  if (usage.window !== null && window === null) return null;
  const categories = records(usage.categories).flatMap((item) => {
    const id = text(item.id);
    const name = text(item.name);
    const tokens = count(item.tokens);
    const kind = KINDS.find((known) => known === item.kind);
    if (!id || !name || tokens === null || !kind) return [];
    const parts = records(item.parts).flatMap((part) => {
      const partName = text(part.name);
      const partTokens = count(part.tokens);
      if (!partName || partTokens === null) return [];
      return [
        { name: partName, detail: text(part.detail), tokens: partTokens },
      ];
    });
    return [{ id, name, tokens, kind, parts }];
  });
  if (!categories.some((category) => category.kind === "used")) return null;
  return {
    model: text(usage.model),
    used,
    window,
    categories,
    at,
    live: false,
  };
}
