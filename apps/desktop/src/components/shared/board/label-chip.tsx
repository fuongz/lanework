// A tag drawn as the label the board named it.
//
// NOTE: A tag with no label row is normal and still renders, neutral, with the
// tag as its own text. The vocabulary is a palette, not a whitelist: the
// service accepts any tag, imports bring over tags nobody has coloured, and a
// chip that appeared only for known labels would hide data the board stores.
import type { BoardLabel } from "#/../shared/projects";
import { cn } from "#/lib/utils";

export const labelOf = (
  labels: BoardLabel[],
  tag: string,
): BoardLabel | undefined => labels.find((label) => label.key === tag);

/**
 * A tone as the dot's colour.
 *
 * NOTE: A literal map, not `` `bg-tone-${tone}` ``. Tailwind reads source text
 * to decide what CSS to emit, so an interpolated class name produces none, and
 * the failure is an invisible dot rather than an error. Same reason
 * `glyphs.tsx` writes its map out.
 */
const TONE_DOT: Record<string, string> = {
  neutral: "bg-tone-neutral",
  violet: "bg-tone-violet",
  amber: "bg-tone-amber",
  blue: "bg-tone-blue",
  sky: "bg-tone-sky",
  emerald: "bg-tone-emerald",
  teal: "bg-tone-teal",
  rose: "bg-tone-rose",
  red: "bg-tone-rose",
};

export function LabelChip({
  tag,
  labels,
  onRemove,
  size = "default",
  className,
}: {
  tag: string;
  labels: BoardLabel[];
  onRemove?: () => void;
  /**
   * `sm` is the quiet chip a list row's meta line carries: no outline, the
   * height of the text around it, as a GitHub label is drawn in Inbox.
   */
  size?: "default" | "sm";
  className?: string;
}) {
  const label = labelOf(labels, tag);
  return (
    <span
      className={cn(
        size === "sm"
          ? "bg-foreground/[0.05] text-muted-foreground inline-flex max-w-28 min-w-0 items-center gap-1.5 rounded px-1.5 text-[11px] leading-[15px]"
          : "border-border bg-foreground/[0.03] inline-flex h-[22px] max-w-full items-center gap-1.5 rounded-full border pr-2 pl-2 text-xs",
        className,
      )}
    >
      {/* A dot beside the text rather than a tinted pill. The tones are 3:1
          non-text contrast, so filling the chip with one and putting the name
          on top would put readable text below 4.5:1 for half the palette. */}
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          TONE_DOT[label?.tone ?? "neutral"] ?? TONE_DOT.neutral,
        )}
      />
      <span className="truncate">{label?.name ?? tag}</span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          // The label's name, not "remove": on a card with four chips, four
          // buttons all called "Remove label" name nothing.
          aria-label={`Remove ${label?.name ?? tag}`}
          className="text-muted-foreground hover:text-foreground -mr-1 px-1 leading-none transition-colors"
        >
          ×
        </button>
      )}
    </span>
  );
}
