import type { ToolCall, ToolKind, Turn } from "#/../shared/conversation";
import { laneworkToolName } from "#/../shared/tool-names";

/** `68`, `25.3k`, `2.9m` — a token count as the Usage tooltip says it (D7). */
export function compact(value: number): string {
  const trim = (n: number) => n.toFixed(1).replace(/\.0$/, "");
  if (value < 1000) return String(Math.round(value));
  if (value < 1_000_000) return `${trim(value / 1000)}k`;
  return `${trim(value / 1_000_000)}m`;
}

/** `9:32` — when a message was written, in the person's own clock. */
export function clock(iso: string | null): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return at.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

function localDayIndex(date: Date): number {
  return Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000,
  );
}

/** Local calendar day difference: 0 = today, 1 = yesterday. */
export function localDayDiff(at: Date, now = new Date()): number {
  return localDayIndex(now) - localDayIndex(at);
}

/** "Today", "Yesterday", or the short date for a day divider. */
export function messengerDayLabel(
  iso: string | null,
  now = new Date(),
): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  const day = new Date(parsed);
  const diff = localDayDiff(day, now);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(day.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/**
 * Message timestamp label:
 * - Today: time only (`3:06 PM`)
 * - Yesterday: `Yesterday 3:06 PM`
 * - Within the last 6 days: `Mon 3:06 PM`
 * - Older (this year): `Dec 18, 3:06 PM`
 * - Older (other year): `Dec 18, 2025, 3:06 PM`
 */
export function relativeClock(
  iso: string | null,
  now = new Date(),
): string | null {
  const time = clock(iso);
  if (!iso || !time) return null;
  const at = new Date(iso);
  const diff = localDayDiff(at, now);
  if (diff === 0) return time;
  if (diff === 1) return `Yesterday ${time}`;
  if (diff >= 2 && diff <= 6) {
    const weekday = at.toLocaleDateString(undefined, { weekday: "short" });
    return `${weekday} ${time}`;
  }
  const date = at.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
  return `${date}, ${time}`;
}

/** Full local date and time for a timestamp tooltip. */
export function fullDateTime(iso: string | null): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return at.toLocaleString(undefined, {
    dateStyle: "full",
    timeStyle: "short",
  });
}

/** The first non-empty line of `text`, without markdown's leading marks. */
export function firstLine(text: string): string {
  return textLines(text, 1)[0] ?? "";
}

/** Up to `max` of `text`'s lines, as `firstLine` cleans one. */
export function textLines(text: string, max: number): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s?)/, "")
      .replace(/[*`]/g, "")
      .trim();
    if (line) out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

/** The text of an assistant turn, its text blocks joined: what Copy copies. */
export function turnText(turn: Turn): string {
  if (turn.role === "user") return turn.text;
  // A compaction's divider is not something said, nor is a handoff's
  // marker between a thread's sessions.
  if (turn.role === "compaction" || turn.role === "handoff") return "";
  // Another session's message: its own text, as a user turn's is.
  if (turn.role === "peer") return turn.text;
  return turn.blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
}

/** The last segment of a path: `links.mjs`. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif|heic)$/i;

export function isImagePath(path: string | null): boolean {
  return !!path && IMAGE.test(path);
}

/**
 * Saves `text` as a `.md` file through the browser's own download — no IPC,
 * no folder named by the page (D7).
 */
export function downloadMarkdown(text: string, name: string) {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name.endsWith(".md") ? name : `${name}.md`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A file name from the first words of `text`: `fix-the-login-form.md`. */
export function fileNameFor(text: string, fallback: string): string {
  const slug = firstLine(text)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return `${slug || fallback}.md`;
}

const plural = (n: number, one: string, many: string) =>
  n === 1 ? one : `${n} ${many}`;

/**
 * A folded group's title (D6): `Edited links.mjs, ran 3 commands, read 3
 * files`, its kinds in the order they were first called. A sentence, not a
 * list joined by "·".
 */
export function groupTitle(calls: ToolCall[]): string {
  const byKind = new Map<ToolKind, ToolCall[]>();
  for (const call of calls) {
    const list = byKind.get(call.kind);
    if (list) list.push(call);
    else byKind.set(call.kind, [call]);
  }
  const parts: string[] = [];
  for (const [kind, list] of byKind) {
    const n = list.length;
    const files = new Set(
      list.map((call) => call.filePath).filter((path) => path !== null),
    );
    const only = files.size === 1 ? baseName([...files][0] ?? "") : null;
    switch (kind) {
      case "edit":
        parts.push(only ? `Edited ${only}` : `Edited ${files.size || n} files`);
        break;
      case "command":
        parts.push(`Ran ${plural(n, "a command", "commands")}`);
        break;
      case "read":
        parts.push(only ? `Read ${only}` : `Read ${files.size || n} files`);
        break;
      case "search":
        parts.push(`Searched ${plural(n, "once", "times")}`);
        break;
      case "fetch":
        parts.push(`Fetched ${plural(n, "a page", "pages")}`);
        break;
      case "agent":
        parts.push(`Ran ${plural(n, "a sub-agent", "sub-agents")}`);
        break;
      case "message":
        parts.push(`Messaged ${plural(n, "an agent", "agents")}`);
        break;
      case "mcp":
        parts.push(
          n === 1
            ? `Called ${mcpName(list[0]?.tool ?? "")}`
            : `Called ${n} MCP tools`,
        );
        break;
      default:
        parts.push(
          n === 1 ? `Used ${list[0]?.tool ?? "a tool"}` : `Used ${n} tools`,
        );
    }
  }
  return parts
    .map((part, index) =>
      index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1),
    )
    .join(", ");
}

/**
 * A duration, compact: `0.4s`, `3.2s`, `12s`, `1m 05s`, `1h 02m`.
 */
export function formatDuration(ms: number): string {
  const value = Math.max(0, ms);
  if (value < 10_000) return `${(value / 1000).toFixed(1)}s`;
  const seconds = Math.round(value / 1000);
  if (seconds < 60) return `${seconds}s`;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (seconds < 3600)
    return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

/**
 * `mcp__github__get_issue` → `get_issue`; Lanework's own read short,
 * `mcp__lanework__get_review` → `GetReview`.
 */
export function mcpName(tool: string): string {
  const short = laneworkToolName(tool);
  if (short) return short;
  const parts = tool.split("__");
  return parts.length >= 3 ? parts.slice(2).join("__") : tool;
}

const ENVELOPE_OPEN = /(?<!`)<(lanework_[A-Za-z_]*)/g;
const PARTIAL_OPEN = /<(?:l(?:a(?:n(?:e(?:w(?:o(?:r(?:k)?)?)?)?)?)?)?)?$/;

/**
 * `text` without the app's envelopes (`<lanework_proposal>` and every other
 * `<lanework_…>` block), as it is still being written (FE-91/U2).
 */
export function withoutEnvelopes(text: string, streaming: boolean): string {
  if (!text.includes("<")) return text;
  let out = "";
  let from = 0;
  ENVELOPE_OPEN.lastIndex = 0;
  for (;;) {
    const open = ENVELOPE_OPEN.exec(text);
    if (!open) break;
    out += text.slice(from, open.index);
    const close = `</${open[1]}>`;
    const end = text.indexOf(close, open.index);
    if (end === -1) return out.trimEnd();
    from = end + close.length;
    ENVELOPE_OPEN.lastIndex = from;
  }
  out += text.slice(from);
  return streaming ? out.replace(PARTIAL_OPEN, "") : out;
}
