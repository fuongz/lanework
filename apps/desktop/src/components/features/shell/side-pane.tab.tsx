import { useDraggable, useDroppable } from "@dnd-kit/core";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { motion } from "motion/react";
import { type ReactNode, useCallback } from "react";
import { Kbd } from "#/components/ui/kbd";
import { Skeleton } from "#/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";

/**
 * Active tab chip look: white on light ground, lifted surface on dark ground.
 */
const ACTIVE_CHIP =
  "bg-background border-panel-edge shadow-[0_1px_2px_rgb(0_0_0/0.04)] dark:bg-muted dark:border-foreground/10 dark:text-foreground";

const glide = { duration: 0.2, ease: [0.22, 1, 0.36, 1] } as const;

/**
 * One tab of the side panel: pick it, close it, or drag it along the strip.
 *
 * As a terminal's tab: the name is the drag handle and the × its sibling, so
 * a shaky click on the × never drags. Tabs step aside by `shift` meanwhile.
 */
export function SidePaneTabChip({
  id,
  title,
  hint,
  icon,
  selected,
  shift,
  onSelect,
  onClose,
  onMove,
}: {
  id: string;
  /** Null while the name is being read: a skeleton holds its place. */
  title: string | null;
  /** What the tooltip says: two files may share a name, not a path. */
  hint: string | null;
  icon: ReactNode;
  selected: boolean;
  shift: number;
  onSelect: () => void;
  onClose: () => void;
  /** ⌥⌘← / ⌥⌘→ on the focused tab: the keyboard's way to the same move. */
  onMove: (delta: -1 | 1) => void;
}) {
  const drag = useDraggable({ id });
  const { setNodeRef: setDragNode } = drag;
  const { setNodeRef: setDropNode } = useDroppable({ id });
  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      setDragNode(node);
      setDropNode(node);
    },
    [setDragNode, setDropNode],
  );

  return (
    <motion.div
      ref={setRefs}
      data-tab={id}
      layout={drag.isDragging ? false : "position"}
      initial={false}
      animate={{ x: drag.isDragging ? (drag.transform?.x ?? 0) : shift }}
      transition={drag.isDragging ? { duration: 0 } : glide}
      className={cn(
        "group/tab relative flex h-8 max-w-52 min-w-24 shrink-0 items-center rounded-lg border transition-colors duration-150",
        selected
          ? ACTIVE_CHIP
          : "text-muted-foreground hover:text-foreground border-transparent bg-foreground/[0.04] hover:bg-rail-hover",
        // Opaque in hand: it passes over its neighbours' names.
        drag.isDragging &&
          "bg-background border-panel-edge text-foreground dark:bg-muted hover:bg-background dark:hover:bg-muted z-10",
      )}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        onClose();
      }}
    >
      <Tooltip disabled={drag.isDragging || !hint}>
        <TooltipTrigger
          render={
            <button
              ref={drag.setActivatorNodeRef}
              {...drag.listeners}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-label={title === null ? "Loading name" : undefined}
              aria-keyshortcuts="Alt+Meta+ArrowLeft Alt+Meta+ArrowRight"
              onClick={onSelect}
              onKeyDown={(event) => {
                if (!event.altKey || !(event.metaKey || event.ctrlKey)) return;
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                  return;
                event.preventDefault();
                onMove(event.key === "ArrowLeft" ? -1 : 1);
              }}
              className="flex h-full min-w-0 flex-1 items-center gap-2 px-2.5 text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
            />
          }
        >
          <span className="grid size-4 shrink-0 place-items-center transition-opacity duration-150 group-hover/tab:opacity-0 group-has-[button:focus-visible]/tab:opacity-0">
            {title === null ? (
              <Skeleton className="bg-foreground/10 size-3.5 motion-reduce:animate-none" />
            ) : (
              icon
            )}
          </span>
          {title === null ? (
            <Skeleton className="bg-foreground/10 h-3 w-16 motion-reduce:animate-none" />
          ) : (
            <span className={cn("truncate pr-0.5", selected && "font-medium")}>
              {title}
            </span>
          )}
        </TooltipTrigger>
        <TooltipContent className="max-w-md break-words">{hint}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={title ? `Close ${title}` : "Close tab"}
              onClick={(event) => {
                event.stopPropagation();
                onClose();
              }}
              className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] absolute top-1/2 left-2 grid size-5 -translate-y-1/2 place-items-center rounded-md opacity-0 transition-opacity duration-150 group-hover/tab:opacity-100 focus-visible:opacity-100"
            />
          }
        >
          <HugeiconsIcon
            icon={Cancel01Icon}
            className="size-3"
            strokeWidth={2}
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent>
          Close tab
          {selected && <Kbd>⌘W</Kbd>}
        </TooltipContent>
      </Tooltip>
    </motion.div>
  );
}
