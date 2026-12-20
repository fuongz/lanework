import { ArrowDown01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useState } from "react";
import { cn } from "#/lib/utils";

/** Progress written as `n/n` with n above 0: every box ticked. */
function complete(count: ReactNode): boolean {
  if (typeof count !== "string") return false;
  const match = /^(\d+)\/(\d+)$/.exec(count);
  return !!match && match[1] === match[2] && Number(match[2]) > 0;
}

/**
 * One foldable part of an issue: a chevron, its title and a count, the shape
 * a pull request's Overview draws (`pull-summary.tsx`).
 *
 * - The title is a real heading with the toggle inside it, so the page still
 *   reads as an outline to a screen reader and "Verify" is found as one.
 * - Open by default and not remembered between cards. A remembered fold hides
 *   a new card's decisions with no hint why.
 * - `actions` sit at the right end of the title line (Activity's Subscribe).
 */
export function IssueSection({
  title,
  count,
  actions,
  children,
  className,
}: {
  title: string;
  /** A number, or progress written as `2/3`. */
  count?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className={cn("flex flex-col gap-3", className)}>
      <div className="flex min-h-7 items-center gap-2">
        <h2 className="m-0 flex min-w-0">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="hover:text-foreground text-foreground/90 focus-visible:outline-ring -ml-1 flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold outline-none focus-visible:outline-2"
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                "text-muted-foreground size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                !open && "-rotate-90",
              )}
              strokeWidth={2}
              aria-hidden="true"
            />
            {title}
            {count !== undefined &&
              (complete(count) ? (
                // Done reads at a glance: green with a tick, as a passed
                // check does on a pull request.
                <span className="bg-tone-emerald/15 text-tone-emerald inline-flex items-center gap-0.5 rounded-full ps-1 pe-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tabular-nums">
                  <HugeiconsIcon
                    icon={Tick02Icon}
                    className="size-3"
                    strokeWidth={2.4}
                    aria-hidden="true"
                  />
                  {count}
                </span>
              ) : (
                <span className="bg-foreground/[0.06] text-muted-foreground rounded-full px-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tabular-nums">
                  {count}
                </span>
              ))}
          </button>
        </h2>
        {actions && (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {actions}
          </div>
        )}
      </div>
      {open && children}
    </section>
  );
}
