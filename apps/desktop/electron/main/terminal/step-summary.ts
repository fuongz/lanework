// What a tool call was made on, in one line: the chat's rows and a
// sub-agent's (FE-35/D3).
import { isAbsolute, relative } from "node:path";

/** The first line of `text` with something on it. */
export function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim()) ?? "";
}

/** A path as the step shows it: from the project's folder, when it is in it. */
export function shown(path: unknown, folder: string): string {
  if (typeof path !== "string") return "";
  if (!isAbsolute(path)) return path;
  const inside = relative(folder, path);
  return inside && !inside.startsWith("..") && !isAbsolute(inside)
    ? inside
    : path;
}

/**
 * The first string an input holds, in one line.
 *
 * What a tool not known here was called on.
 */
export function anyString(input: Record<string, unknown>): string {
  for (const value of Object.values(input))
    if (typeof value === "string" && value.trim()) return firstLine(value);
  return "";
}

/**
 * What a Claude tool call was made on, in one line (FE-35/D3).
 *
 * The path for a file tool, the pattern for a search, the first line of a
 * command.
 */
export function claudeStepSummary(
  tool: string,
  input: Record<string, unknown>,
  folder: string,
): string {
  const path = shown(input.file_path ?? input.notebook_path, folder);
  switch (tool) {
    case "Read": {
      const offset = typeof input.offset === "number" ? input.offset : null;
      const limit = typeof input.limit === "number" ? input.limit : null;
      const start = offset ?? 1;
      const range =
        limit !== null
          ? `:${start}-${start + limit - 1}`
          : offset !== null
            ? `:${offset}`
            : "";
      return `${path}${range}`;
    }
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return path;
    case "Grep":
    case "Glob": {
      const where = shown(input.path, folder);
      const glob = typeof input.glob === "string" ? input.glob : "";
      return [
        typeof input.pattern === "string" ? `"${input.pattern}"` : "",
        glob,
        where,
      ]
        .filter(Boolean)
        .join(" ");
    }
    case "Bash":
      return typeof input.command === "string" ? firstLine(input.command) : "";
    case "WebFetch":
      return typeof input.url === "string" ? input.url : "";
    case "WebSearch":
    case "ToolSearch":
      return typeof input.query === "string" ? input.query : "";
    case "Agent":
    case "Task":
      return typeof input.description === "string" ? input.description : "";
    case "Skill":
      return typeof input.skill === "string" ? input.skill : "";
    case "SendMessage":
      // Its own short title, else the message's first line.
      return typeof input.summary === "string" && input.summary.trim()
        ? input.summary
        : typeof input.message === "string"
          ? firstLine(input.message)
          : "";
    case "TodoWrite":
      return Array.isArray(input.todos)
        ? `${input.todos.length} item${input.todos.length === 1 ? "" : "s"}`
        : "";
    default:
      return anyString(input);
  }
}
