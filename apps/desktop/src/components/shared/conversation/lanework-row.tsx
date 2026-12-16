import { useLayoutEffect, useRef, useState } from "react";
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
              "text-foreground/80 shrink-0 font-mono text-[12px]",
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
      <div
        ref={ref}
        className={cn(
          "w-full min-w-0 whitespace-pre-wrap break-words",
          !open && "line-clamp-6",
          className,
        )}
      >
        {text}
      </div>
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
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 font-sans text-[12.5px] leading-relaxed">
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
              entry.mono && "font-mono text-[11.5px]",
              entry.block && !clamp && "whitespace-pre-wrap",
            )}
          >
            {clamp && entry.block ? <Clamp text={entry.value} /> : entry.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
