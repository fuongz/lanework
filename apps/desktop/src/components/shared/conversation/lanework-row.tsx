import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { ScrollArea } from "#/components/ui/scroll-area";
import { cn } from "#/lib/utils";
import type { LaneworkRow } from "./lanework-tools";

/** A Lanework tool's collapsed line: verbs and ids, then the muted detail. */
export function LaneworkLine({ row }: { row: LaneworkRow }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {row.line.map((part, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed line, never reordered.
          key={index}
          className={cn(
            part.kind === "verb" && "shrink-0",
            part.kind === "id" &&
              "text-foreground/80 shrink-0 font-mono text-[length:calc(12px*var(--lw-font-scale,1))]",
            part.kind === "name" && "text-foreground/80 shrink-0",
            part.kind === "text" && "text-muted-foreground min-w-0 truncate",
          )}
        >
          {part.text}
        </span>
      ))}
    </span>
  );
}

/**
 * The tallest a long field grows before it scrolls inside itself: a routine's
 * or a session's prompt can run to pages, and a card that grows with it runs
 * off the bottom of the chat (or of the docked permission prompt).
 */
const TALL = "max-h-72";

/** A long field's text, scrolling inside itself past {@link TALL}. */
function Scrolling({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <ScrollArea className="w-full" viewportClassName={cn("h-auto", TALL)}>
      <div
        className={cn(
          "w-full min-w-0 whitespace-pre-wrap break-words pr-2.5",
          className,
        )}
      >
        {children}
      </div>
    </ScrollArea>
  );
}

/**
 * A long text cut to a few lines, with a control to read all of it: nothing
 * is dropped, only folded.
 */
export function Clamp({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Measured while folded: whether six lines hold it all.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new `text` is measured again.
  useLayoutEffect(() => {
    const node = ref.current;
    if (node && !open) setOver(node.scrollHeight > node.clientHeight + 1);
  }, [open, text]);
  return (
    <div className="flex flex-col items-start gap-1">
      {open ? (
        <Scrolling className={className}>{text}</Scrolling>
      ) : (
        <div
          ref={ref}
          className={cn(
            "w-full min-w-0 whitespace-pre-wrap break-words line-clamp-6",
            className,
          )}
        >
          {text}
        </div>
      )}
      {(over || open) && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="text-muted-foreground hover:text-foreground text-xs transition-colors"
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/**
 * The readable fields of an opened Lanework call, above its raw input. With
 * `clamp`, a long block of text is folded to a few lines (a permission prompt).
 */
export function LaneworkBody({
  row,
  clamp = false,
}: {
  row: Pick<LaneworkRow, "fields">;
  clamp?: boolean;
}) {
  if (row.fields.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 font-sans text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-relaxed">
      {row.fields.map((entry, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: fields of one fixed call, never reordered.
          key={index}
          className="col-span-2 grid grid-cols-subgrid items-start"
        >
          <dt className="text-muted-foreground">{entry.label}</dt>
          <dd
            className={cn(
              "text-foreground/90 min-w-0 break-words",
              entry.mono &&
                "font-mono text-[length:calc(11.5px*var(--lw-font-scale,1))]",
            )}
          >
            {!entry.block ? (
              entry.value
            ) : clamp ? (
              <Clamp text={entry.value} />
            ) : (
              <Scrolling>{entry.value}</Scrolling>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
