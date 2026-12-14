import { staleSentence } from "#/../shared/projects";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { columnOf } from "#/lib/board-view";
import { useBoard } from "#/stores/board";

/**
 * Asks before a card goes to Review with a ticked verify item whose code
 * changed afterwards (BE-33/D10).
 *
 * Opens on the store's parked `staleMove`, whichever control moved the card.
 * Cancel (or Esc) drops the move; "Move anyway" sends it, because the tick is
 * only marked, never taken back.
 */
export function StaleMoveDialog() {
  const staleMove = useBoard((state) => state.staleMove);
  const cancel = useBoard((state) => state.cancelStaleMove);
  const move = useBoard((state) => state.move);
  const view = useBoard((state) => state.view);
  const to = staleMove
    ? columnOf(view?.columns ?? [], staleMove.columnKey)?.name
    : undefined;
  return (
    <AlertDialog
      open={staleMove !== null}
      onOpenChange={(open) => !open && cancel()}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Move to {to ?? "review"} anyway?</AlertDialogTitle>
          <AlertDialogDescription>
            {staleMove ? staleSentence(staleMove.keys) : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (!staleMove) return;
              const { cardId, columnKey } = staleMove;
              cancel();
              void move(cardId, columnKey, undefined, true);
            }}
          >
            Move anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
