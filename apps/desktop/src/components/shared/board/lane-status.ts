import type { BoardCard } from "#/../shared/projects";
import { columnOf } from "#/lib/board-view";
import { useBoard } from "#/stores/board";

/**
 * A card's status control, whichever surface draws it: the properties rail's
 * Status select and the list row's right-click Status submenu.
 *
 * - The lanes are the board's own, in the board's order.
 * - The move is the store's `move`, so every rule it carries (the send-back
 *   reason for review → active, the evidence a Review or Done move can be
 *   refused over) applies the same from either control.
 * - Off while the board is a saved copy or this card is mid-write, like every
 *   other write on the card.
 */
export function useLaneStatus(card: BoardCard) {
  const columns = useBoard((state) => state.view?.columns);
  const stale = useBoard((state) => state.view?.stale ?? false);
  const busy = useBoard((state) => state.busy);
  const lanes = columns ?? [];
  return {
    lanes,
    current: columnOf(lanes, card.columnKey),
    nameOf: (key: string) => columnOf(lanes, key)?.name ?? key,
    disabled: stale || busy === card.id,
    move: (columnKey: string | null) =>
      void useBoard.getState().move(card.id, columnKey),
  };
}
