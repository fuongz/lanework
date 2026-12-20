import { Cancel01Icon, Comment01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { cn } from "#/lib/utils";
import { usePulls } from "#/stores/pulls";
import type { ReviewVerdict } from "../../../../shared/git";

const VERDICTS: {
  value: ReviewVerdict;
  label: string;
  description: string;
  /** Why it is greyed out on the viewer's own pull request. */
  own: string | null;
}[] = [
  {
    value: "COMMENT",
    label: "Comment",
    description: "Submit general feedback without explicit approval.",
    own: null,
  },
  {
    value: "APPROVE",
    label: "Approve",
    description: "Submit feedback and approve merging these changes.",
    own: "Pull request authors can't approve their own pull requests.",
  },
  {
    value: "REQUEST_CHANGES",
    label: "Request changes",
    description: "Submit feedback that must be addressed before merging.",
    own: "Pull request authors can't request changes on their own pull requests.",
  },
];

/**
 * "Review" in the pull request's header: a popover to finish a review, as
 * GitHub's "Submit review" opens one. A note, then one verdict, then Submit.
 *
 * - A review carries a verdict that can block or allow a merge; the comment
 *   box at the end of Overview is for a plain comment, which cannot.
 * - Approve and Request changes are greyed out on the viewer's own pull
 *   request, with GitHub's reason, rather than offered and refused.
 * - Comment and Request changes need a note; an approval may go without.
 * - The note survives a failed submit, and the popover stays open to say why.
 */
export function ReviewPopover({
  number,
  authored,
}: {
  number: number;
  authored: boolean;
}) {
  // A note belongs to one pull request: switching to another starts clean.
  // NOTE: Keyed, so the note, verdict, error and open state all start over
  // on the first frame of the new pull request.
  return <ReviewPopoverFor key={number} number={number} authored={authored} />;
}

function ReviewPopoverFor({
  number,
  authored,
}: {
  number: number;
  authored: boolean;
}) {
  const review = usePulls((state) => state.review);
  const busy = usePulls((state) => state.reviewBusy);
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [verdict, setVerdict] = useState<ReviewVerdict>("COMMENT");
  const [error, setError] = useState<string | null>(null);

  const ready =
    busy === null &&
    !(authored && verdict !== "COMMENT") &&
    (verdict === "APPROVE" || body.trim() !== "");

  const submit = () => {
    if (!ready) return;
    setError(null);
    void review(number, verdict, body).then((result) => {
      if (result.error) {
        setError(result.error);
        return;
      }
      setBody("");
      setVerdict("COMMENT");
      setOpen(false);
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button size="sm" variant="outline">
            <HugeiconsIcon icon={Comment01Icon} aria-hidden="true" />
            Review
          </Button>
        }
      />
      <PopoverContent
        align="end"
        sideOffset={6}
        className="w-[440px] max-w-[calc(100vw-2rem)] gap-0 p-0"
      >
        <div className="border-border flex items-center justify-between border-b px-4 py-3">
          <span className="text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold">
            Finish your review
          </span>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setOpen(false)}
            className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] grid size-6 place-items-center rounded-md transition-colors"
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              className="size-3.5"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </button>
        </div>

        <div className="flex flex-col gap-4 p-4">
          <div className="border-border focus-within:border-accent-brand rounded-lg border px-3 py-2 transition-colors">
            <textarea
              // biome-ignore lint/a11y/noAutofocus: the popover opens to write the review.
              autoFocus
              value={body}
              onChange={(event) => setBody(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
              }}
              placeholder="Leave a comment"
              aria-label="Review note"
              rows={4}
              className="placeholder:text-muted-foreground field-sizing-content max-h-72 min-h-24 w-full resize-none bg-transparent text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
            />
          </div>

          <div
            role="radiogroup"
            aria-label="Verdict"
            className="flex flex-col gap-1"
          >
            {VERDICTS.map((option) => {
              const blocked = authored && option.own !== null;
              const checked = verdict === option.value;
              return (
                <label
                  key={option.value}
                  className={cn(
                    "flex items-start gap-2.5 rounded-md px-2 py-1.5",
                    blocked
                      ? "cursor-not-allowed opacity-55"
                      : "hover:bg-foreground/[0.03] cursor-pointer",
                  )}
                >
                  <input
                    type="radio"
                    name="review-verdict"
                    value={option.value}
                    checked={checked}
                    disabled={blocked}
                    onChange={() => setVerdict(option.value)}
                    className="accent-accent-brand mt-0.5 size-4 shrink-0"
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-foreground text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                      {option.label}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {blocked ? option.own : option.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>

          {error && (
            <p role="alert" className="text-destructive text-xs/relaxed">
              {error}
            </p>
          )}
        </div>

        <div className="border-border flex items-center justify-end gap-2 border-t px-4 py-3">
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={!ready} onClick={submit}>
            {busy !== null ? "Submitting…" : "Submit review"}
            <kbd className="ml-1 font-sans text-[length:calc(11px*var(--lw-font-scale,1))] opacity-70">
              ⌘↵
            </kbd>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
