// `#` in the composer names an issue of the project's board (FE-217): a list
// of its cards, a chip for the one picked, and `FE-215 (its title)` in what
// is sent, so the agent reads both the id it can look up and what it is.
import { Task01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import type { BoardCard, BoardView } from "#/../shared/projects";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBoard } from "#/stores/board";
import type { ChipSpec } from "./composer.editor";

/** The board of `project` (the composer's project key), once it is open. */
export function useIssueBoard(project: string): BoardView | null {
  return useBoard((state) =>
    state.active && (state.active.id ?? state.active.slug) === project
      ? state.view
      : null,
  );
}

/** One issue offered after `#`. */
export interface IssueItem {
  /** What is inserted: `#FE-215`. */
  value: string;
  taskId: string;
  title: string;
  /** Its lane's name. */
  lane: string;
  priority: BoardCard["priority"];
}

/** Lanes offered before anything is typed: the work still open. */
const LIVE = ["active", "start", "review", "intake"];
const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/**
 * The issues `#query` offers: the open lanes first (In Progress, To-Do,
 * Review), highest priority first, newest after. Done and dropped ones only
 * once something is typed, matched on the id or the title.
 */
export function issueItems(view: BoardView, query: string): IssueItem[] {
  const q = query.trim().toLowerCase();
  const role = new Map(view.columns.map((c) => [c.key, c.role ?? ""]));
  const name = new Map(view.columns.map((c) => [c.key, c.name]));
  const rank = (card: BoardCard) => {
    const at = LIVE.indexOf(role.get(card.columnKey) ?? "");
    return at === -1 ? LIVE.length : at;
  };
  const score = (card: BoardCard & { taskId: string }) => {
    if (!q) return 0;
    const id = card.taskId.toLowerCase();
    if (id === q) return 0;
    if (id.startsWith(q)) return 1;
    if (id.includes(q)) return 2;
    return card.title.toLowerCase().includes(q) ? 3 : -1;
  };
  return view.cards
    .filter(
      (card): card is BoardCard & { taskId: string } =>
        !card.archivedAt && Boolean(card.taskId),
    )
    .filter((card) => (q ? score(card) >= 0 : rank(card) < LIVE.length))
    .sort(
      (a, b) =>
        score(a) - score(b) ||
        rank(a) - rank(b) ||
        (PRIORITY_RANK[a.priority ?? ""] ?? 3) -
          (PRIORITY_RANK[b.priority ?? ""] ?? 3) ||
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    )
    .slice(0, 12)
    .map((card) => ({
      value: `#${card.taskId}`,
      taskId: card.taskId,
      title: card.title,
      lane: name.get(card.columnKey) ?? "",
      priority: card.priority,
    }));
}

/** The card `#FE-215` names, if the board has it. */
export function cardOf(
  view: BoardView | null,
  token: string,
): (BoardCard & { taskId: string }) | null {
  if (!view || !token.startsWith("#")) return null;
  const id = token.slice(1);
  const card = view.cards.find(
    (entry) => !entry.archivedAt && entry.taskId === id,
  );
  return card ? (card as BoardCard & { taskId: string }) : null;
}

/** An issue named with `#` as a chip: its id, its title on hover. */
export function issueChip(card: BoardCard & { taskId: string }): ChipSpec {
  return {
    value: `#${card.taskId}`,
    label: card.taskId,
    title: `${card.taskId}\n${card.title}`,
    icon: <IssueIcon />,
    tone: "teal",
  };
}

export function IssueIcon({ className }: { className?: string }) {
  return (
    <HugeiconsIcon
      icon={Task01Icon}
      className={className ?? "size-3.5 shrink-0"}
      strokeWidth={1.8}
      aria-hidden="true"
    />
  );
}

/**
 * `text` as it is sent: each `#FE-215` the board knows becomes
 * `FE-215 (its title)`. Any other `#…` stays as typed.
 */
export function withIssues(text: string, view: BoardView | null): string {
  if (!view) return text;
  return text.replace(/(?<=^|\s)#[^\s#]+/g, (token) => {
    const card = cardOf(view, token);
    return card ? `${card.taskId} (${card.title})` : token;
  });
}

/** `#` after a space or at the start: the issue query the caret is in. */
export function issueTrigger(
  before: string,
  caret: number,
): { query: string; start: number } | null {
  const found = /(^|\s)#([^\s#]*)$/.exec(before);
  if (!found) return null;
  const query = found[2] ?? "";
  return { query, start: caret - query.length - 1 };
}

/**
 * The board's task ids in a sent message (FE-217/D4), each one the board
 * has: where it is, and its card.
 */
export function issueMentions(
  text: string,
  view: BoardView | null,
): { at: number; length: number; card: BoardCard & { taskId: string } }[] {
  if (!view) return [];
  const out: {
    at: number;
    length: number;
    card: BoardCard & { taskId: string };
  }[] = [];
  for (const match of text.matchAll(/(?<![\w-])#?([A-Z][A-Z0-9]*-\d+)\b/g)) {
    const card = cardOf(view, `#${match[1]}`);
    if (card) out.push({ at: match.index ?? 0, length: match[0].length, card });
  }
  return out;
}

/** A task id in a sent message, as a pill that opens its issue. */
export function IssuePill({
  slug,
  card,
}: {
  slug: string;
  card: Pick<BoardCard, "title"> & { taskId: string };
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/w/$slug/issues/$taskId"
            params={{ slug, taskId: card.taskId }}
            data-bubble-ink="chip"
            className="bg-foreground/[0.07] hover:bg-foreground/[0.12] mx-px inline-flex items-baseline gap-1 rounded-md px-1.5 align-baseline font-mono text-[0.86em] font-medium no-underline! text-inherit! transition-colors"
          />
        }
      >
        <IssueIcon className="size-3 shrink-0 self-center" />
        {card.taskId}
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">{card.title}</TooltipContent>
    </Tooltip>
  );
}
