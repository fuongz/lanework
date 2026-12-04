// Lanework's own MCP tools under a short name (FE-214 follow-up):
// `mcp__lanework_control__sessions_answer` reads as SessionAnswer, with the
// Lanework mark beside it where a logo can show.

/** Lanework's servers, as their tools are prefixed. */
const LANEWORK_TOOL =
  /\bmcp__(?:lanework|lanework_control|lanework_kit|lanework-kit)__([A-Za-z0-9_]+)/g;

/** A first word read as one thing: `sessions_start` starts a session. */
const SINGULAR: Record<string, string> = {
  sessions: "session",
  conversations: "conversation",
  conductors: "conductor",
  models: "model",
  chains: "chain",
  runs: "run",
  reviews: "review",
  boards: "board",
};

/** `sessions_answer` → `SessionAnswer`; `find_files` → `FindFiles`. */
function pascal(name: string): string {
  const words = name.split("_").filter(Boolean);
  if (words.length > 1 && words[0] && SINGULAR[words[0]])
    words[0] = SINGULAR[words[0]];
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

/**
 * The short name of one of Lanework's tools, or null for any other tool.
 * `mcp__lanework_control__sessions_start` → `SessionStart`.
 */
export function laneworkToolName(tool: string): string | null {
  LANEWORK_TOOL.lastIndex = 0;
  const match = LANEWORK_TOOL.exec(tool);
  return match && match.index === 0 && match[0] === tool && match[1]
    ? pascal(match[1])
    : null;
}

/** A tool's name for people: Lanework's short, any other as it is. */
export function toolDisplayName(tool: string): string {
  return laneworkToolName(tool) ?? tool;
}

/** Text with every Lanework tool name in it shortened. */
export function maskToolNames(text: string): string {
  return text.replace(LANEWORK_TOOL, (_, name: string) => pascal(name));
}
