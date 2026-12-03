// The properties rail's shared parts, used by the card that exists and the one
// being written.
//
// One copy for both pages: two rails for one set of properties drift apart a
// field at a time, and the page where a card is created disagreeing with the
// page where it is edited is the drift a person notices first.

/**
 * The value that means "this field is deliberately empty".
 *
 * NOTE: A sentinel, not `""`. An empty string is how a Select says "nothing is
 * selected", so using it for the real choice "this card has no category"
 * renders the trigger blank instead of saying so.
 */
export const NONE = "__none__";

export const PRIORITY_LABEL: Record<string, string> = {
  [NONE]: "No priority",
  high: "High",
  medium: "Medium",
  low: "Low",
};

/**
 * One row of the properties panel: what it is on the left, what it says on the
 * right.
 *
 * Label beside the value, not above it. A panel of eight stacked label/value
 * pairs is twice as tall as the same panel read as a table, and this one has
 * to sit beside a document.
 */
export function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    // Top-aligned with the label on the first line's height, so a value that
    // wraps (a row of labels) keeps its name beside its first line.
    <div className="flex min-h-8 items-start gap-2 px-2">
      <span className="text-muted-foreground w-[76px] shrink-0 text-xs leading-8">
        {label}
      </span>
      <div className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5">
        {children}
      </div>
    </div>
  );
}

/**
 * A titled run of rows in the rail: Properties, Checklist, Dates. A hairline
 * above every group but the first, so the rail reads as three short tables
 * rather than one long one.
 */
export function RailGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-border flex flex-col gap-0.5 border-t px-2 py-3 first:border-t-0">
      <span className="text-muted-foreground/80 px-2 pb-1 text-[11px] font-medium">
        {title}
      </span>
      {children}
    </div>
  );
}

/**
 * How far through a checklist section the card is: a thin bar and the count.
 * Emerald once every box is ticked, so a finished section reads at a glance.
 */
export function RailProgress({ done, total }: { done: number; total: number }) {
  const share = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5 px-1.5">
      <span
        aria-hidden="true"
        className="bg-foreground/[0.08] h-1 min-w-0 flex-1 overflow-hidden rounded-full"
      >
        <span
          className={
            share >= 1
              ? "bg-tone-emerald block h-full rounded-full"
              : "bg-foreground/40 block h-full rounded-full"
          }
          style={{ width: `${share * 100}%` }}
        />
      </span>
      <span className="shrink-0 text-[13px] tabular-nums">
        {done}/{total}
      </span>
    </span>
  );
}

/**
 * A rail control: no ground until you point at it.
 *
 * The chevron is hidden. The row lights up on hover, which says "this is a
 * control" without a permanent arrow in every row.
 */
export const RAIL =
  // NOTE: `dark:bg-transparent` and `dark:hover:` as well as the plain ones.
  // The base trigger carries `dark:bg-input/30` and `dark:hover:bg-input/50`,
  // which are different variants that class merging does not cancel, so
  // without these the rail keeps a filled box per row in dark mode only.
  "h-7 w-full justify-start rounded-md border-0 bg-transparent px-1.5 text-[13px] shadow-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-accent-brand dark:bg-transparent dark:hover:bg-foreground/[0.06] [&>svg:last-child]:hidden";

/**
 * A read-only fact in the rail, aligned to the text of the controls above it.
 *
 * `tabular-nums`: everything that lands here is numeric (a date, a count), and
 * proportional digits make a column of them look kerned by hand.
 */
export function RailValue({ children }: { children: React.ReactNode }) {
  return <span className="px-1.5 text-[13px] tabular-nums">{children}</span>;
}
