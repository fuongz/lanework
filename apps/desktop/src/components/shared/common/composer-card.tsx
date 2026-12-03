import { ArrowUp01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { cn } from "#/lib/utils";

/**
 * The card a comment is written in: the field and a round send button in the
 * accent the user picked in Appearance, inside one outline.
 *
 * - One shape for every comment box in the app: the pull request's Summary
 *   and an issue's Activity both use it. Two ways to write a reply on
 *   neighbouring screens read as two different features.
 * - The field is a child, not a prop. An issue writes markdown in CodeMirror
 *   and a pull request writes into a plain textarea; the card owns only the
 *   frame, never how text is entered.
 */
export function ComposerCard({
  children,
  ready,
  sending = false,
  onSend,
}: {
  children: ReactNode;
  /** True when there is something to send and nothing in the way. */
  ready: boolean;
  sending?: boolean;
  onSend: () => void;
}) {
  return (
    // The outline follows focus because the field inside has none of its own;
    // without it the card never acknowledges being typed in.
    <div className="border-sidebar-border focus-within:border-accent-brand rounded-xl border px-4 pt-3 pb-2.5 transition-colors">
      {children}
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={onSend}
          disabled={!ready}
          aria-label="Post comment"
          title={sending ? "Posting…" : "Post comment"}
          className={cn(
            "flex size-8 items-center justify-center rounded-full transition-colors",
            ready
              ? "bg-accent-brand text-accent-brand-foreground hover:opacity-90"
              : "bg-foreground/[0.08] text-muted-foreground cursor-not-allowed",
          )}
        >
          <HugeiconsIcon
            icon={ArrowUp01Icon}
            className={cn("size-4", sending && "animate-pulse")}
            strokeWidth={2.2}
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
  );
}
