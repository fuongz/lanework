import { type ReactNode, useLayoutEffect, useRef } from "react";
import { cn } from "#/lib/utils";

/**
 * What stands at the end of a chat (the composer, a read-only notice), over
 * the turns rather than under them: they scroll on behind it.
 *
 * - Its height is `--chat-foot` on the nearest `data-chat-foot-root`, else on
 *   its parent. The parent must be `relative`. The
 *   scroller keeps that much room after its last turn, with
 *   {@link FOOT_SPACE}, so the end is never covered.
 * - From inside its lowest box down, the turns are covered: words would show
 *   between the box and the window's edge, behind the composer's own row.
 */
export function FloatingFoot({
  cover,
  className,
  children,
}: {
  /** How high the cover reaches: past the lowest box's round corners. */
  cover: string;
  className?: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = root.current;
    // The chat's root when it marks one: what floats outside the scroller
    // stays clear of the foot too.
    const parent =
      node?.closest<HTMLElement>("[data-chat-foot-root]") ??
      node?.parentElement;
    if (!node || !parent) return;
    const measure = () =>
      parent.style.setProperty("--chat-foot", `${node.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      parent.style.removeProperty("--chat-foot");
    };
  }, []);
  return (
    <div
      ref={root}
      data-testid="chat-foot"
      className="pointer-events-none absolute inset-x-0 bottom-0 z-20"
    >
      <div
        className={cn(
          "relative mx-auto flex w-full max-w-[940px] min-w-0 flex-col *:pointer-events-auto",
          className,
        )}
      >
        {/* Clear of the scrollbar, wider than the turns. */}
        <div
          aria-hidden="true"
          className={cn(
            "bg-background absolute inset-x-4 bottom-0 -z-10",
            cover,
          )}
        />
        {children}
      </div>
    </div>
  );
}

/** The room a {@link FloatingFoot} takes, after the last turn. */
export const FOOT_SPACE = "h-[var(--chat-foot,0px)] shrink-0";

/** The one box of a foot with no composer: a read-only chat's, a file's. */
export const FOOT_BAR =
  "bg-card border-border text-muted-foreground flex h-10 items-center rounded-2xl border px-3.5 text-xs";

/**
 * The foot of a side panel tab with only a {@link FOOT_BAR} in it. Its cover
 * reaches the scrollbar: a file's long lines run to the pane's edge.
 */
export const FOOT_BAR_PANE = {
  cover: "left-0 right-2 h-7",
  className: "px-3 pb-3",
};

/** How tall {@link FOOT_BAR_PANE} is, in px, for a view that cannot read CSS. */
export const FOOT_BAR_PANE_PX = 52;
