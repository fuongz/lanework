// The Assistant's chat as a messenger (FE-213): its words in grey bubbles
// on the left, a cluster to a reply, its mark beside the last; the user's
// on the right in the brand colour or the one picked (FE-216); dots while it types.
import type { ReactNode } from "react";
import { OWN_BUBBLE } from "#/lib/assistant-appearance";
import { cn } from "#/lib/utils";

/**
 * A reply's text as the messages it would be texted as: one per paragraph,
 * a fenced code block kept whole.
 */
export function messageParts(text: string): string[] {
  const parts: string[] = [];
  let current: string[] = [];
  let fenced = false;
  const flush = () => {
    const part = current.join("\n").trim();
    if (part) parts.push(part);
    current = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && line.trim() === "") flush();
    else current.push(line);
  }
  flush();
  return parts;
}

/** Where a bubble sits in its cluster: its corners join the next one's. */
export interface ClusterPlace {
  first: boolean;
  last: boolean;
}

/** One message: grey on the left (the Assistant's), brand on the right. */
export function Bubble({
  side,
  place,
  className,
  children,
}: {
  side: "left" | "right";
  place: ClusterPlace;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "w-fit max-w-[78%] min-w-0 rounded-[18px] px-3.5 py-2 [overflow-wrap:anywhere]",
        // One paragraph to a bubble: its own margins only pad it.
        "[&_ol]:my-0 [&_p]:my-0 [&_pre]:my-0 [&_ul]:my-0",
        side === "right" ? OWN_BUBBLE : "bg-muted dark:bg-foreground/[0.08]",
        side === "left" && !place.first && "rounded-tl-md",
        side === "left" && !place.last && "rounded-bl-md",
        side === "right" && !place.first && "rounded-tr-md",
        side === "right" && !place.last && "rounded-br-md",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** The Assistant's row: its mark beside the last bubble of a cluster. */
export function LeftRow({
  mark,
  showMark,
  children,
}: {
  mark: ReactNode;
  showMark: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-end gap-2">
      <span
        aria-hidden="true"
        className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-full"
      >
        {showMark && mark}
      </span>
      {children}
    </div>
  );
}

/** Something that is not a message (tools, cards): under the bubbles. */
export function Aside({ children }: { children: ReactNode }) {
  return (
    <div className="min-w-0 ps-9 text-[length:calc(13px*var(--lw-font-scale,1))]">
      {children}
    </div>
  );
}

/** Three dots in a grey bubble: the Assistant is writing. */
export function TypingBubble({
  mark,
  label,
}: {
  mark: ReactNode;
  label: string;
}) {
  return (
    <div role="status" aria-label={label}>
      <LeftRow mark={mark} showMark>
        <Bubble
          side="left"
          place={{ first: true, last: true }}
          className="py-3"
        >
          <span className="flex items-center gap-1" aria-hidden="true">
            {[0, 150, 300].map((delay) => (
              <span
                key={delay}
                className="bg-muted-foreground/70 size-1.5 animate-bounce rounded-full motion-reduce:animate-none"
                style={{
                  animationDelay: `${delay}ms`,
                  animationDuration: "1s",
                }}
              />
            ))}
          </span>
        </Bubble>
      </LeftRow>
    </div>
  );
}

/** "Today", "Yesterday" or the date, centred over the day's first message. */
export function MessengerDay({ at }: { at: string }) {
  const parsed = Date.parse(at);
  if (Number.isNaN(parsed)) return null;
  const day = new Date(parsed);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const label = same(day, today)
    ? "Today"
    : same(day, yesterday)
      ? "Yesterday"
      : day.toLocaleDateString([], {
          weekday: "short",
          month: "short",
          day: "numeric",
          ...(day.getFullYear() !== today.getFullYear()
            ? { year: "numeric" }
            : {}),
        });
  return (
    <div className="text-muted-foreground flex justify-center py-1 text-[length:calc(11.5px*var(--lw-font-scale,1))] font-medium">
      {label}
    </div>
  );
}

/** Whether `at` falls on another local day than `before`. */
export function newDay(before: string | null, at: string): boolean {
  if (!before) return true;
  const a = Date.parse(before);
  const b = Date.parse(at);
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  return new Date(a).toDateString() !== new Date(b).toDateString();
}
