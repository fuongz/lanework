import type { BoardCard, BoardColumn } from "#/../shared/projects";
import { CategoryDot, StatusIcon } from "#/components/shared/board/glyphs";
import { personName } from "#/components/shared/board/people.utils";
import { categoryOf, columnOf } from "#/lib/board-view";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";

/**
 * A lane's tone as the pill's fill and text.
 *
 * NOTE: A literal map, not `` `bg-tone-${tone}/12` ``: Tailwind emits CSS only
 * for class names it can read in the source (see `glyphs.tsx`).
 */
const PILL_TONE: Record<string, string> = {
  neutral: "bg-tone-neutral/15 text-foreground/80",
  violet: "bg-tone-violet/15 text-tone-violet",
  amber: "bg-tone-amber/15 text-tone-amber",
  blue: "bg-tone-blue/15 text-tone-blue",
  sky: "bg-tone-sky/15 text-tone-sky",
  emerald: "bg-tone-emerald/15 text-tone-emerald",
  teal: "bg-tone-teal/15 text-tone-teal",
  rose: "bg-tone-rose/15 text-tone-rose",
};

/** The card's lane as a pill: the pull request's state pill, in lane colours. */
function LanePill({ column }: { column: BoardColumn | undefined }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium",
        PILL_TONE[column?.tone ?? "neutral"] ?? PILL_TONE.neutral,
      )}
    >
      <StatusIcon column={column} className="text-current" />
      {column?.name ?? "No status"}
    </span>
  );
}

/** The hairline between parts of the meta line, never a "·". */
function Hairline() {
  return <span aria-hidden="true" className="bg-border h-3 w-px shrink-0" />;
}

/**
 * Who opened the card, read off its activity when the feed is here.
 *
 * The card itself names no author; the `created` row of its history does.
 * Null until that row has been read, and then the line says only when.
 */
function useOpener(card: BoardCard): string | null {
  const activity = useBoard((state) => state.activity);
  const members = useBoard((state) => state.view?.members ?? null);
  if (activity?.cardId !== card.id) return null;
  const row = activity.events.find(
    (event) =>
      event.kind === "audit" &&
      (event.verb === "created" || event.verb === "imported"),
  );
  if (row?.kind !== "audit") return null;
  return personName(
    members ?? [],
    row.actorUserId,
    row.actorMachineId ?? row.actorKind,
  );
}

/**
 * The top of an issue, as a pull request's Overview has it: the title large,
 * then where the card stands as a pill, its key, its category and a sentence
 * saying who opened it and when.
 *
 * - The title is the field it is edited in. It sticks under the window's
 *   title bar once the page scrolls, over frosted glass, at one size
 *   scrolled or not: a title that shrinks as it sticks moves the page under
 *   the pointer the moment it starts to scroll.
 * - A textarea, not an input, so a long title wraps the way the pull
 *   request's does instead of running off the pane's edge. Enter still
 *   saves: a title is one line of meaning, however many it wraps to.
 *
 * NOTE: Two rows, no wrapper: they must be direct children of the page's
 * full-height article. A sticky box sticks only within its parent, and a
 * `<header>` around the title is only as tall as the title and meta line,
 * so the title would scroll away with it (FE-208). The caller spaces the
 * rows around them.
 */
export function IssueHeader({
  card,
  title,
  onTitle,
  onSave,
  stale,
}: {
  card: BoardCard;
  title: string;
  onTitle: (next: string) => void;
  onSave: (next: string) => void;
  stale: boolean;
}) {
  const view = useBoard((state) => state.view);
  const column = columnOf(view?.columns ?? [], card.columnKey);
  const category = card.categoryKey
    ? categoryOf(view?.categories ?? [], card.categoryKey)
    : undefined;
  const opener = useOpener(card);
  const now = Date.now();
  const opened = card.createdAt ? relativeTime(card.createdAt, now) : null;
  const updated =
    card.updatedAt && card.updatedAt !== card.createdAt
      ? relativeTime(card.updatedAt, now)
      : null;

  return (
    <>
      <div className="bg-background/70 sticky top-0 z-10 -mx-2 px-2 py-1 backdrop-blur-xl backdrop-saturate-150">
        <textarea
          aria-label="Card title"
          value={title}
          maxLength={500}
          rows={1}
          disabled={stale}
          // 18px in a narrow pane, 22px once there is room: five lines of
          // 22px stuck to the top would bury the page they title.
          className="focus-visible:bg-foreground/[0.04] dark:focus-visible:bg-foreground/[0.06] field-sizing-content -mx-1.5 block w-[calc(100%+0.75rem)] resize-none rounded-md bg-transparent px-1.5 py-0.5 text-[length:calc(18px*var(--lw-font-scale,1))] leading-snug font-semibold tracking-tight text-balance outline-none transition-[color,background-color] duration-150 disabled:opacity-100 @lg:text-[length:calc(22px*var(--lw-font-scale,1))]"
          onChange={(event) => onTitle(event.target.value.replace(/\n/g, " "))}
          onBlur={() => onSave(title)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
            if (event.key === "Escape") onTitle(card.title);
          }}
        />
      </div>
      {/* One pill, then plain words: the lane is the one thing filled. A
          second chip in another shape and fill beside it read as clutter. */}
      <div className="text-muted-foreground mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[length:calc(13px*var(--lw-font-scale,1))]">
        <LanePill column={column} />
        {(card.taskId || category) && (
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5 whitespace-nowrap">
            {card.taskId && (
              <span className="text-foreground/80 font-mono text-xs tabular-nums">
                {card.taskId}
              </span>
            )}
            {card.taskId && category && <Hairline />}
            {category && (
              <span className="text-foreground/80 inline-flex min-w-0 items-center gap-1.5">
                <CategoryDot category={category} className="size-1.5" />
                <span className="truncate">{category.name}</span>
              </span>
            )}
          </span>
        )}
        {(opened || updated) && (
          // One group: when the line runs out of room, "opened" and "updated"
          // move down together rather than splitting around the hairline.
          <span className="inline-flex max-w-full min-w-0 items-center gap-2 whitespace-nowrap">
            {opened && (
              <span className="min-w-0 truncate">
                {opener ? (
                  <>
                    <span className="text-foreground font-medium">
                      {opener}
                    </span>{" "}
                    opened this {opened}
                  </>
                ) : (
                  <>Opened {opened}</>
                )}
              </span>
            )}
            {opened && updated && <Hairline />}
            {updated && (
              <span className="min-w-0 truncate">Updated {updated}</span>
            )}
          </span>
        )}
      </div>
    </>
  );
}
