import { type ReactElement, type ReactNode, useState } from "react";
import type { BoardCard } from "#/../shared/projects";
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
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import { useBoard } from "#/stores/board";
import { AssignAgentMenuItems, useAssignAgent } from "./assign-agent";
import { StatusIcon } from "./glyphs";
import { useLaneStatus } from "./lane-status";

/**
 * What a right click on a card offers, on a lane card and a list row alike.
 *
 * - NOTE: `render` rather than a wrapper element. Both call sites own their
 *   `<li>`: the list's carries a link, the board's carries dnd-kit's drag
 *   listeners and a layout animation, and neither survives being nested in a
 *   div this component invents. Base UI merges its trigger's handlers into
 *   the element it is handed, so the card keeps being the card.
 * - The menu names the card it belongs to. On a lane of eight rows the card
 *   you meant and the one under the cursor are one pixel apart, and the
 *   confirmation is the only place that gap can still be caught.
 */
export function IssueMenu({
  card,
  render,
  children,
}: {
  card: BoardCard;
  render: ReactElement;
  children: ReactNode;
}) {
  const stale = useBoard((state) => state.view?.stale ?? false);
  const busy = useBoard((state) => state.busy);
  const [confirming, setConfirming] = useState(false);
  const assign = useAssignAgent(card);
  const name = card.taskId ?? card.title;

  return (
    <>
      <ContextMenu
        onOpenChange={(open) => {
          if (open) assign.load();
        }}
      >
        <ContextMenuTrigger render={render}>{children}</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuGroup>
            <ContextMenuLabel>{name}</ContextMenuLabel>
            <StatusSubmenu card={card} />
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            <AssignAgentMenuItems assign={assign} />
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            <ContextMenuItem
              variant="destructive"
              // Off while the board is a saved copy, like every other write. A
              // delete that appeared to work offline would be a card gone from
              // this screen and still on everybody else's.
              disabled={stale || busy === card.id}
              onClick={() => setConfirming(true)}
            >
              Delete…
            </ContextMenuItem>
          </ContextMenuGroup>
        </ContextMenuContent>
      </ContextMenu>

      <DeleteIssueDialog
        card={card}
        open={confirming}
        onOpenChange={setConfirming}
      />
      {assign.dialog}
    </>
  );
}

/**
 * Status: the board's lanes, the card's own ticked, as the properties rail
 * lists them. Picking one moves the card through the same store call the
 * rail makes, so a send-back still asks why and a refused Review or Done
 * still opens the checklist at the missing evidence.
 */
function StatusSubmenu({ card }: { card: BoardCard }) {
  const status = useLaneStatus(card);
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={status.disabled}>
        Status
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-48">
        <ContextMenuRadioGroup
          value={card.columnKey}
          onValueChange={(value: string) => status.move(value)}
        >
          {status.lanes.map((column) => (
            <ContextMenuRadioItem
              key={column.key}
              value={column.key}
              // A radio item stays open by default; a status pick is done.
              closeOnClick
            >
              <StatusIcon column={column} />
              {column.name}
            </ContextMenuRadioItem>
          ))}
        </ContextMenuRadioGroup>
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/**
 * The delete confirmation, on its own so two menus can share it.
 *
 * Two dialogs for one destructive action drift a sentence at a time, and the
 * sentence here is the only place a person is told that nothing in this app
 * can bring the card back.
 */
export function DeleteIssueDialog({
  card,
  open,
  onOpenChange,
}: {
  card: BoardCard;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const archiveCard = useBoard((state) => state.archiveCard);
  const name = card.taskId ?? card.title;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          {/* It says what happens, which is not quite "delete". The service
                archives the card (a tombstone with its own change seq, which
                is how every other machine is told it went), but nothing in
                this app can bring one back, so from here it is gone. */}
          <AlertDialogDescription>
            “{card.title}” comes off the board for everyone on this account. The
            service keeps an archived copy, but nothing in this app can restore
            it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            // The registry button pairs `border border-transparent` with
            // `bg-clip-padding`, so the fill stops short of the edge and the
            // popup shows through as a 1px ring. Every destructive
            // confirmation in this app carries the same `border-0`.
            className="border-0"
            onClick={() => {
              onOpenChange(false);
              void archiveCard(card.id);
            }}
          >
            Delete card
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
