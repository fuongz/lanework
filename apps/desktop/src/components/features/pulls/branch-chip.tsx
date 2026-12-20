import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { cn } from "#/lib/utils";
/** The chip's frame: tinted in the accent the user picked in Appearance. */
export const BRANCH_CHIP =
  "bg-accent-brand/10 text-accent-brand inline-flex h-6 max-w-64 min-w-0 items-center rounded-md font-mono text-[length:calc(11.5px*var(--lw-font-scale,1))]";

/** The hairline between a chip's name and its button. */
export function ChipDivider() {
  return (
    <span aria-hidden="true" className="bg-current/25 h-3.5 w-px shrink-0" />
  );
}

/**
 * The branch a pull request comes from, with a button that copies its name:
 * the next thing someone does with it is check it out.
 */
export function BranchChip({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <span className={cn(BRANCH_CHIP, className)}>
      <span className="truncate px-1.5" title={name}>
        {name}
      </span>
      <ChipDivider />
      <button
        type="button"
        aria-label={copied ? "Branch name copied" : `Copy “${name}”`}
        title={copied ? "Copied" : "Copy branch name"}
        onClick={() => {
          void navigator.clipboard
            .writeText(name)
            .then(() => setCopied(true))
            .catch(() => {
              // Refused: the icon not turning into a tick already says so.
            });
        }}
        className="hover:bg-current/10 focus-visible:outline-ring grid h-full w-6 shrink-0 place-items-center rounded-r-md outline-none transition-colors focus-visible:outline-2"
      >
        <HugeiconsIcon
          icon={copied ? Tick02Icon : Copy01Icon}
          className="size-3.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </button>
    </span>
  );
}
