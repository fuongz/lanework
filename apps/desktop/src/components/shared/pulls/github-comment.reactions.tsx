import { SmileIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { cn } from "#/lib/utils";
import {
  REACTIONS,
  type Reaction,
  type ReactionCount,
} from "../../../../shared/git";

/** Each reaction as GitHub draws it, and its name for a screen reader. */
const FACES: Record<Reaction, { emoji: string; name: string }> = {
  THUMBS_UP: { emoji: "👍", name: "thumbs up" },
  THUMBS_DOWN: { emoji: "👎", name: "thumbs down" },
  LAUGH: { emoji: "😄", name: "laugh" },
  HOORAY: { emoji: "🎉", name: "hooray" },
  CONFUSED: { emoji: "😕", name: "confused" },
  HEART: { emoji: "❤️", name: "heart" },
  ROCKET: { emoji: "🚀", name: "rocket" },
  EYES: { emoji: "👀", name: "eyes" },
};

/**
 * The reaction picker and the reactions used so far, as GitHub's footer
 * draws them: a smile that opens the eight faces, then one rounded pill per
 * face with its count. The viewer's own read in the accent; a click on a
 * pill adds or takes back theirs.
 */
export function CommentReactions({
  reactions,
  onToggle,
}: {
  reactions: ReactionCount[];
  onToggle: (content: Reaction, on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const mine = new Set(
    reactions.filter((group) => group.viewerReacted).map((g) => g.content),
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label="Add a reaction"
              title="Add a reaction"
              className="hover:text-foreground hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] aria-expanded:text-foreground focus-visible:outline-ring -ml-1 grid size-6 place-items-center rounded-full transition-colors outline-none focus-visible:outline-2"
            >
              <HugeiconsIcon
                icon={SmileIcon}
                className="size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          }
        />
        <PopoverContent
          side="top"
          align="start"
          className="w-auto flex-row gap-0.5 rounded-full p-1"
        >
          {REACTIONS.map((content) => {
            const on = mine.has(content);
            return (
              <button
                key={content}
                type="button"
                aria-pressed={on}
                aria-label={FACES[content].name}
                title={FACES[content].name}
                onClick={() => {
                  setOpen(false);
                  onToggle(content, !on);
                }}
                className={cn(
                  "focus-visible:outline-ring grid size-8 place-items-center rounded-full text-base transition-[background-color,scale] outline-none hover:scale-110 focus-visible:outline-2",
                  on ? "bg-accent-brand/10" : "hover:bg-foreground/[0.06]",
                )}
              >
                <span aria-hidden="true">{FACES[content].emoji}</span>
              </button>
            );
          })}
        </PopoverContent>
      </Popover>
      {reactions.map((group) => (
        <button
          key={group.content}
          type="button"
          aria-pressed={group.viewerReacted}
          aria-label={`${FACES[group.content].name}, ${group.count}${group.viewerReacted ? ", including you" : ""}`}
          onClick={() => onToggle(group.content, !group.viewerReacted)}
          className={cn(
            "focus-visible:outline-ring flex h-6 items-center gap-1 rounded-full border px-2 tabular-nums transition-colors outline-none focus-visible:outline-2",
            group.viewerReacted
              ? "bg-accent-brand/10 text-accent-brand border-accent-brand/30"
              : "border-border hover:bg-foreground/[0.06] hover:text-foreground",
          )}
        >
          <span
            aria-hidden="true"
            className="text-[length:calc(13px*var(--lw-font-scale,1))] leading-none"
          >
            {FACES[group.content].emoji}
          </span>
          <span className="font-medium">{group.count}</span>
        </button>
      ))}
    </div>
  );
}
