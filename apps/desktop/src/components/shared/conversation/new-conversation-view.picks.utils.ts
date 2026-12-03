import type { BoardCard, BoardView } from "#/../shared/projects";

const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/**
 * The cards worth picking up (FE-98/D2a): the board's In Progress lane, then
 * its To-Do, highest priority first within each, newest after that.
 */
export function pickableCards(view: BoardView): BoardCard[] {
  const lane = (role: string) =>
    view.columns.find((column) => column.role === role)?.key;
  const order = [lane("active"), lane("start")].filter(
    (key): key is string => key !== undefined,
  );
  return view.cards
    .filter((card) => !card.archivedAt && order.includes(card.columnKey))
    .sort(
      (a, b) =>
        order.indexOf(a.columnKey) - order.indexOf(b.columnKey) ||
        (PRIORITY_RANK[a.priority ?? ""] ?? 3) -
          (PRIORITY_RANK[b.priority ?? ""] ?? 3) ||
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    );
}

/**
 * What a picked card puts in the composer (FE-98/D1a): a card already in
 * progress is resumed from its checkpoint, the rest are started.
 */
export function cardPrompt(view: BoardView, card: BoardCard): string {
  const role = view.columns.find((c) => c.key === card.columnKey)?.role;
  const verb = role === "active" ? "Resume" : "Work on";
  // An unfiled card has no task id; its title alone names it.
  return card.taskId
    ? `${verb} ${card.taskId}: ${card.title}`
    : `${verb} ${card.title}`;
}
