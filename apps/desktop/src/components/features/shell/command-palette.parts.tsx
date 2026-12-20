import { ArrowLeft01Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { motion, useReducedMotion } from "motion/react";
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { BoardCard } from "#/../shared/projects";
import { StatusIcon } from "#/components/shared/board/glyphs";
import { RAIL_SPRING } from "#/components/shared/navigation/rail-hover.constants";
import { Kbd } from "#/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { columnOf } from "#/lib/board-view";
import { useBoard } from "#/stores/board";

/** One row of the palette: a result at the root, an action in a card's view. */
export interface Command {
  id: string;
  label: string;
  /** The section it is listed under; an empty one draws no heading. */
  group: string;
  /** A line under the label: what it does or where it goes. */
  detail?: string;
  /** Text on the right of its row: a card's task id, or "Current". */
  hint?: string;
  /** Its keyboard shortcut, one key per entry, drawn as keycaps. */
  keys?: string[];
  icon?: ComponentProps<typeof HugeiconsIcon>["icon"];
  /** The card behind an Issues row: only cards have actions (→). */
  card?: BoardCard;
  /** What Enter does, in one word on the bottom pill; "Open" when unset. */
  verb?: string;
  /** Drawn instead of `icon` when a card's own lane glyph is the right cue. */
  lane?: string;
  /** Drawn instead of `icon` and `lane`: an agent's mark. */
  mark?: ReactNode;
  destructive?: boolean;
  /** Drawn dimmed, and Enter does nothing. */
  disabled?: boolean;
  run: () => void;
}

/**
 * The field on top: a search mark at the root, a back button in a card's
 * actions (after Raycast's pushed view).
 */
export function PaletteInput({
  inputRef,
  onBack,
  trailing,
  ...input
}: Omit<ComponentProps<"input">, "ref"> & {
  inputRef: RefObject<HTMLInputElement | null>;
  /** Set in a pushed view: goes up one level. */
  onBack?: () => void;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex h-12 items-center gap-2.5 px-4">
      {onBack ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label="Back"
                tabIndex={-1}
                onClick={onBack}
                className="text-muted-foreground hover:text-foreground hover:bg-foreground/5 -ml-1.5 flex size-7 shrink-0 cursor-default items-center justify-center rounded-md outline-none"
              />
            }
          >
            <HugeiconsIcon
              icon={ArrowLeft01Icon}
              className="size-4"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent side="bottom">Back</TooltipContent>
        </Tooltip>
      ) : (
        <HugeiconsIcon
          icon={Search01Icon}
          className="text-muted-foreground size-4 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      )}
      <input
        // A palette that opens without the caret in its field needs a second
        // keystroke to do the one thing it exists for.
        // biome-ignore lint/a11y/noAutofocus: the field is what the palette opens for
        autoFocus
        ref={inputRef}
        className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[length:calc(14px*var(--lw-font-scale,1))] outline-none"
        {...input}
      />
      {trailing}
    </div>
  );
}

/**
 * The list under the field, at the root and in a card's actions alike: the
 * same rows, the same highlight that slides to the active one.
 *
 * - It is measured when it mounts, so a list that has just opened (or a level
 *   just pushed: the caller keys it) puts the highlight in place at once and
 *   only later moves spring.
 * - The last rows fade out behind the floating bar, and the padding lets the
 *   last one scroll fully clear of it.
 */
export function PaletteList({
  rows,
  groups,
  cursor,
  label,
  onHover,
  onPick,
  onContext,
  notice,
  empty,
}: {
  rows: Command[];
  groups: readonly string[];
  cursor: number;
  label: string;
  /** The pointer moved over row `index`. */
  onHover: (index: number) => void;
  onPick: (row: Command) => void;
  /** A right click on a row. */
  onContext?: (row: Command) => void;
  notice?: ReactNode;
  /** Drawn when there are no rows. */
  empty: ReactNode;
}) {
  const columns = useBoard((state) => state.view?.columns);
  const activeId = rows[cursor]?.id;
  const [box, setBox] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const placed = useRef(false);
  const reduced = useReducedMotion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new result list moves the active row, so it is measured again
  useLayoutEffect(() => {
    const row = activeId ? document.getElementById(activeId) : null;
    if (!row) return setBox(null);
    // ↑ ↓ past the visible rows scroll the list along.
    row.scrollIntoView({ block: "nearest" });
    // The list is the rows' offset parent: fieldsets are not positioned.
    setBox({
      x: row.offsetLeft,
      y: row.offsetTop,
      width: row.offsetWidth,
      height: row.offsetHeight,
    });
  }, [activeId, rows.length]);
  const jump = reduced || !placed.current;
  useEffect(() => {
    if (box) placed.current = true;
  }, [box]);

  return (
    <div
      id="command-palette-list"
      role="listbox"
      aria-label={label}
      className="relative flex max-h-[min(26rem,60vh)] flex-col overflow-y-auto px-2 pb-16 mask-[linear-gradient(to_bottom,black_calc(100%-4.5rem),transparent_calc(100%-1rem))]"
    >
      {box && (
        <motion.div
          aria-hidden="true"
          className="bg-rail-active pointer-events-none absolute top-0 left-0 rounded-lg"
          initial={false}
          animate={box}
          transition={jump ? { duration: 0 } : RAIL_SPRING}
        />
      )}
      {notice}
      {rows.length === 0 && empty}
      {groups.map((group) => {
        const inGroup = rows.filter((command) => command.group === group);
        if (inGroup.length === 0) return null;
        return (
          <fieldset
            key={group}
            aria-label={group || label}
            className="m-0 min-w-0 border-0 p-0"
          >
            {group && (
              <div className="text-muted-foreground px-2.5 pt-2.5 pb-1 text-[length:calc(12px*var(--lw-font-scale,1))] font-medium">
                {group}
              </div>
            )}
            {inGroup.map((command) => {
              const index = rows.indexOf(command);
              return (
                <button
                  key={command.id}
                  id={command.id}
                  type="button"
                  role="option"
                  aria-selected={index === cursor}
                  aria-disabled={command.disabled || undefined}
                  // A move, not an enter: a list changing under a resting
                  // pointer is not the pointer choosing that row.
                  onMouseMove={() => index !== cursor && onHover(index)}
                  onClick={() => !command.disabled && onPick(command)}
                  onContextMenu={
                    onContext
                      ? (event) => {
                          // Not the browser's menu, nor the app's: the row's
                          // own actions are the menu.
                          event.preventDefault();
                          event.stopPropagation();
                          onContext(command);
                        }
                      : undefined
                  }
                  className={`relative flex w-full min-w-0 items-start gap-3 rounded-lg px-2.5 py-2 text-left ${command.disabled ? "opacity-50" : ""} ${command.destructive ? "text-destructive" : ""}`}
                >
                  {/* The first line's middle: a 20px line, a 16px mark. */}
                  <span className="flex h-5 shrink-0 items-center">
                    {command.mark ??
                      (command.lane ? (
                        <StatusIcon
                          column={columnOf(columns ?? [], command.lane)}
                        />
                      ) : (
                        command.icon && (
                          <HugeiconsIcon
                            icon={command.icon}
                            className={
                              command.destructive
                                ? "size-4"
                                : "text-muted-foreground size-4"
                            }
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                        )
                      ))}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[length:calc(13.5px*var(--lw-font-scale,1))] leading-5">
                      {command.label}
                    </span>
                    {command.detail && (
                      <span className="text-muted-foreground truncate text-[length:calc(12px*var(--lw-font-scale,1))] leading-4">
                        {command.detail}
                      </span>
                    )}
                  </span>
                  {command.hint && (
                    <span className="text-muted-foreground shrink-0 font-mono text-[length:calc(11.5px*var(--lw-font-scale,1))] leading-5">
                      {command.hint}
                    </span>
                  )}
                  {command.keys && (
                    // The first line's middle, as the mark on the left.
                    <span className="inline-flex h-5 shrink-0 items-center gap-1">
                      {command.keys.map((key) => (
                        <Kbd key={key}>{key}</Kbd>
                      ))}
                    </span>
                  )}
                </button>
              );
            })}
          </fieldset>
        );
      })}
    </div>
  );
}

/** The look of a pill floating over the list, in both themes. */
export const BAR_SURFACE =
  "bg-popover text-popover-foreground ring-1 ring-foreground/10 shadow-[0_6px_18px_-6px_rgb(0_0_0/0.25)]";

/**
 * The bar floating over the bottom of the list, after Raycast's launcher:
 * something on the left, and on the right a pill with what Enter does.
 *
 * - No divider: the list fades out behind it. The wrapper takes no pointer
 *   events, so only the two controls catch the mouse and the rows between them
 *   stay clickable.
 * - A pill's parts are told apart by a gap or a hairline, never a glyph.
 */
export function PaletteBar({
  left,
  right,
}: {
  left: ReactNode;
  right: ReactNode;
}) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 px-3 pb-3">
      {left}
      {right}
    </div>
  );
}

/** The pill on the right: what Enter does on the highlighted row. */
export function EnterPill({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  /** More parts after the hairline: a card's Actions. */
  children?: ReactNode;
}) {
  return (
    <div
      className={`${BAR_SURFACE} pointer-events-auto flex h-9 shrink-0 items-center gap-1 rounded-full px-1.5`}
    >
      <button
        type="button"
        tabIndex={-1}
        onClick={onClick}
        className="hover:bg-foreground/5 flex h-7 cursor-default items-center gap-2 rounded-full px-2.5 text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
      >
        {label}
        <Kbd className="h-5 rounded-md">↵</Kbd>
      </button>
      {children}
    </div>
  );
}
