import {
  Add01Icon,
  CheckListIcon,
  FilterIcon,
  ViewIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type BoardCard,
  type BoardView,
  matchesSearch,
} from "#/../shared/projects";
import { CardAgentsMark } from "#/components/shared/board/card-agents";
import {
  PriorityIcon,
  ProgressRing,
  StatusIcon,
} from "#/components/shared/board/glyphs";
import { IssueMenu } from "#/components/shared/board/issue-menu";
import { LabelChip } from "#/components/shared/board/label-chip";
import { PRIORITY_LABEL } from "#/components/shared/board/properties.constants";
import { IssuesListSkeleton } from "#/components/shared/board/skeletons";
import { ListGroupHeader } from "#/components/shared/navigation/list-group-header";
import { RAIL_ROW, RailHover } from "#/components/shared/navigation/rail-hover";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { ScrollArea } from "#/components/ui/scroll-area";
import {
  checklistProgress,
  columnOf,
  defaultStatusKeys,
  groupIssues,
  statusKeys,
} from "#/lib/board-view";
import { type IssueSearch, parseIssueSearch } from "#/lib/issue-search";
import { relativeTime, shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { attentionField } from "./filter-bar.fields";
import { ChangesRequestedMark, DiagnosisMark } from "./issues-list.diagnosis";
import {
  type AttentionFilter,
  type Diagnosis,
  diagnoseBoard,
  diagnosisCounts,
  needsAttention,
} from "./issues-list.diagnostics";
import { LoadMore } from "./load-more";
import { ViewToolbar } from "./view-toolbar";

/**
 * What a card's URL is addressed by: its task id, or its card id when it has
 * none (a card filed under no category is minted none). The detail route
 * resolves either.
 */
const cardRef = (card: BoardCard) => card.taskId ?? card.id;

/**
 * What the board is read grouped by.
 *
 * The list is not grouped, but the service still reads one page per status,
 * so that is the grouping it is asked for.
 */
const GROUP_BY = "status";

/** An ISO time as a number to sort by; 0 for one that is missing. */
const stamp = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};

/**
 * Whether a key press belongs to something else on screen.
 *
 * j and k are letters, so a field or an editor gets them first. A menu, a
 * listbox or a dialog gets the arrows.
 */
function ownedElsewhere(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], .cm-editor, [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]',
    ) !== null
  );
}

/**
 * The lanes in the order the list draws them: the work under way first,
 * then what waits on a reviewer, then what is next, then what is over.
 */
const ROLE_ORDER = [
  "active",
  "review",
  "start",
  "intake",
  null,
  "done",
  "archive",
];
const roleRank = (role: string | null) => {
  const at = ROLE_ORDER.indexOf(role);
  return at === -1 ? ROLE_ORDER.indexOf(null) : at;
};
/** Lanes that start folded: what is finished is rarely what is looked for. */
const FOLDED_ROLES = new Set(["done", "archive"]);

/**
 * One card as two lines, the pull request list's shape: its lane's mark in a
 * column of its own, the title with its age on the right, then its id,
 * priority, checklist and labels in quiet text, with its warnings on the
 * right. Parts sit apart by space, never by "·".
 */
function CardRow({
  card,
  view,
  slug,
  search,
  now,
  diagnoses,
}: {
  card: BoardCard;
  view: BoardView;
  slug: string;
  search: IssueSearch;
  now: number;
  /** What the board diagnostics found on this card (FE-116), if anything. */
  diagnoses: readonly Diagnosis[] | undefined;
}) {
  const column = columnOf(view.columns, card.columnKey);
  const progress = checklistProgress(card);
  const counted = progress && progress.total > 0 ? progress : null;
  const mark =
    column?.role === "active" && counted ? (
      <ProgressRing
        column={column}
        done={counted.done}
        total={counted.total}
        className="size-4"
      />
    ) : (
      <StatusIcon column={column} className="size-4" />
    );
  const finished = counted !== null && counted.done === counted.total;
  return (
    // NOTE: The menu renders the `li` rather than wrapping it: a `ul` whose
    // children are divs reports the wrong number of items to a screen reader.
    <IssueMenu card={card} render={<li />}>
      <Link
        to="/w/$slug/issues/$taskId"
        params={{ slug, taskId: cardRef(card) }}
        // The list's filters ride along, so opening a card keeps the list.
        search={search}
        activeOptions={{ includeSearch: false }}
        activeProps={{ className: "bg-foreground/[0.06]" }}
        className={`${RAIL_ROW} group focus-visible:ring-accent-brand relative flex items-start gap-2.5 rounded-lg px-2.5 py-2 outline-none focus-visible:ring-2`}
      >
        {/* While an agent works on the card, its presence takes the mark's
            place. */}
        <span className="flex h-5 shrink-0 items-center">
          <CardAgentsMark card={card}>{mark}</CardAgentsMark>
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-[length:calc(13px*var(--lw-font-scale,1))]/5 font-medium">
              {card.title}
            </span>
            <span
              className="text-muted-foreground/80 shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums"
              title={relativeTime(card.updatedAt ?? card.createdAt, now)}
            >
              {shortAge(card.updatedAt ?? card.createdAt, now)}
            </span>
          </span>
          {/* One line, never clipped mid-word: in a narrow list whatever does
              not fit wraps onto a hidden second line, so the row loses its
              last facts (labels, then the count) whole. */}
          <span className="text-muted-foreground flex h-4 min-w-0 flex-wrap content-start items-center gap-x-2 overflow-hidden text-[length:calc(11.5px*var(--lw-font-scale,1))] leading-4">
            {card.taskId && (
              <span className="shrink-0 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
                {card.taskId}
              </span>
            )}
            {card.priority && (
              <span
                className="flex shrink-0 items-center gap-1"
                title={`${PRIORITY_LABEL[card.priority]} priority`}
              >
                <PriorityIcon priority={card.priority} className="size-3" />
                {PRIORITY_LABEL[card.priority]}
              </span>
            )}
            {counted && (
              <span
                className={cn(
                  "flex shrink-0 items-center gap-1 tabular-nums",
                  finished && "text-tone-emerald",
                )}
                title={`${counted.done} of ${counted.total} checked`}
              >
                <HugeiconsIcon
                  icon={CheckListIcon}
                  className="size-3"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
                {counted.done}/{counted.total}
              </span>
            )}
            {/* Two at most: a row is not where six labels are read, and
                the card is one click away. When the pane is narrow a chip
                that does not fit wraps onto a hidden second line rather than
                shrinking to a bare dot, so the id and the count always fit. */}
            {card.tags.length > 0 && (
              <span className="flex h-[15px] min-w-0 flex-wrap content-start gap-x-1 overflow-hidden">
                {card.tags.slice(0, 2).map((tag) => (
                  <LabelChip
                    key={tag}
                    tag={tag}
                    labels={view.labels ?? []}
                    size="sm"
                    className="max-w-[min(7rem,100%)] shrink-0"
                  />
                ))}
                {card.tags.length > 2 && (
                  <span className="shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
                    +{card.tags.length - 2}
                  </span>
                )}
              </span>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-1.5 empty:hidden">
              <ChangesRequestedMark request={card.changesRequested} />
              {diagnoses && <DiagnosisMark diagnoses={diagnoses} />}
            </span>
          </span>
        </span>
      </Link>
    </IssueMenu>
  );
}

/**
 * The issue list: the board's cards grouped by lane. The repo's GitHub issues
 * live under Inbox (FE-203).
 *
 * - Lanes under way first (In Progress, To-Do), done and archived last and
 *   folded until opened. Newest activity first within each.
 * - The board's filters (status, category, priority, tag) and the search
 *   box cut the cards; a search hides a lane left empty.
 * - j/k and ↑/↓ move the selection down the rows as drawn, skipping folded
 *   groups (FE-75/D8).
 */
export function IssuesList() {
  const { slug } = useParams({ from: "/_app/w/$slug/issues" });
  // NOTE: Parsed again, not used as read. A match's search also carries the
  // raw keys of the page beside the list (New issue's prefill, an old
  // `?view=board`), and the list's links would carry them along.
  const raw = useSearch({ from: "/_app/w/$slug/issues" });
  const search = useMemo(() => parseIssueSearch(raw), [raw]);
  const selected = useParams({ strict: false }) as { taskId?: string };
  const navigate = useNavigate();
  const view = useBoard((state) => state.view);
  const loading = useBoard((state) => state.loading);
  const setQuery = useBoard((state) => state.setQuery);
  const [query, setText] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  // The URL is the board's query (FE-17): the service reads one page per
  // group, under these filters, so changing either is a new read, not a new
  // filter over the cards already here.
  //
  // NOTE: Status is not sent. The board is read one page per status anyway,
  // and the status filter is a set of lanes, so it picks among the groups that
  // came back rather than asking the service for one.
  const { category, priority, tag } = search;
  useEffect(
    () =>
      setQuery(slug, {
        groupBy: GROUP_BY,
        filters: { category, priority, tag },
      }),
    [setQuery, slug, category, priority, tag],
  );

  const onSearch = (next: IssueSearch) =>
    void navigate({
      to: ".",
      search: next,
      replace: true,
    });

  // Ages are measured from when the list was read, not from now. A row that
  // says "2h" next to a badge saying the copy is from this morning would be
  // two clocks disagreeing on one screen.
  const now = view ? new Date(view.fetchedAt).getTime() : Date.now();

  // The board diagnostics (FE-116): read-only, over every card loaded, not
  // just the ones a filter leaves on screen. A parent filtered out of sight
  // is still the parent.
  const diagnoses = useMemo(
    () => (view ? diagnoseBoard(view.cards, view.columns, now) : new Map()),
    [view, now],
  );
  const diagnosed = useMemo(() => diagnosisCounts(diagnoses), [diagnoses]);
  const [attention, setAttention] = useState<AttentionFilter | undefined>();
  const attentionControl = {
    field: attentionField(diagnosed, attention),
    value: attention,
    onChange: setAttention,
  };

  const needle = query.trim();
  // A search or the attention filter only sees the cards already read.
  const narrowed = Boolean(needle) || attention !== undefined;
  const groups = useMemo(() => {
    if (!view) return [];
    const lanes = statusKeys(view.columns, search.status);
    return groupIssues(view, GROUP_BY, {
      ...search,
      status: lanes.length ? lanes.join(",") : "none",
    }).map((group) => ({
      ...group,
      cards: group.cards.filter(
        (card) =>
          (!needle || matchesSearch(card, needle)) &&
          (!attention || needsAttention(diagnoses, card, attention)),
      ),
    }));
  }, [view, search, needle, attention, diagnoses]);

  // NOTE: The service's counts when it sent them. A group holds one page of
  // its cards, and counting those would say "20" for 226. A search is the
  // exception: it only sees the cards that are here. So does the attention
  // filter.
  const counts = narrowed ? undefined : view?.stats?.byColumn;
  // "No cards yet" is about the board, not the page of it on screen.
  const emptyBoard = view ? (view.total ?? view.cards.length) === 0 : false;

  // Folded or open, by group key; unset follows the lane (done and archive
  // start folded).
  const [fold, setFold] = useState<Record<string, boolean>>({});
  const isOpen = (key: string, role: string | null) =>
    fold[key] ?? !FOLDED_ROLES.has(role ?? "");
  const toggle = (key: string, role: string | null) =>
    setFold((state) => ({ ...state, [key]: !isOpen(key, role) }));

  // The lanes under way first, each newest activity first. A search keeps a
  // lane only while something in it matches.
  const lanes = useMemo(() => {
    if (!view) return [];
    const shown = statusKeys(view.columns, search.status);
    return groups
      .filter((group) => shown.includes(group.key))
      .map((group) => ({
        ...group,
        cards: [...group.cards].sort(
          (left, right) =>
            stamp(right.updatedAt ?? right.createdAt) -
            stamp(left.updatedAt ?? left.createdAt),
        ),
      }))
      .filter((group) => group.cards.length > 0)
      .sort((left, right) => roleRank(left.role) - roleRank(right.role));
  }, [view, groups, search.status]);

  // j/k walk the rows as drawn, past folded groups (FE-75/D8), by the ref
  // each card's URL carries.
  const entries: string[] = [];
  for (const lane of lanes)
    if (isOpen(lane.key, lane.role))
      for (const card of lane.cards) entries.push(cardRef(card));

  /** The cards a lane has on the service and not on screen, if it pages. */
  const leftIn = (key: string, shown: number) =>
    view?.groups?.[key]?.cursor
      ? Math.max((counts?.[key] ?? 0) - shown, 0)
      : null;

  const current: string | null = selected.taskId ?? null;

  const go = (ref: string) =>
    void navigate({
      to: "/w/$slug/issues/$taskId",
      params: { slug, taskId: ref },
      search,
    });

  // j/k anywhere a letter is not being typed; the arrows only while the list
  // or nothing has focus, so they still scroll the issue being read.
  const keys = useRef({ entries, current, go });
  // NOTE: Written after the commit, never while rendering: a render React
  // throws away must not leave its values behind.
  useLayoutEffect(() => {
    keys.current = { entries, current, go };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const down = event.key === "j" || event.key === "ArrowDown";
      const up = event.key === "k" || event.key === "ArrowUp";
      if (!down && !up) return;
      if (ownedElsewhere(event.target)) return;
      if (event.key.startsWith("Arrow")) {
        const focus = document.activeElement;
        const inList = scrollRef.current?.contains(focus) ?? false;
        if (!inList && focus && focus !== document.body) return;
      }
      const { entries, current, go } = keys.current;
      if (!entries.length) return;
      const at = entries.indexOf(current ?? "");
      const next =
        at === -1
          ? down
            ? 0
            : entries.length - 1
          : Math.min(entries.length - 1, Math.max(0, at + (down ? 1 : -1)));
      if (next === at) return;
      event.preventDefault();
      go(entries[next]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The selected row is kept in view as j/k walk past the edge. `nearest`
  // leaves the scroll alone whenever the row is already on screen.
  useEffect(() => {
    if (!current) return;
    const row = scrollRef.current?.querySelector("[aria-current]");
    row?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const nothing = view && lanes.length === 0;
  const intakeColumns = useMemo(
    () => (view ? view.columns.filter((col) => col.role === "intake") : []),
    [view],
  );
  const backlogCount = useMemo(() => {
    if (!view || !intakeColumns.length) return 0;
    return intakeColumns.reduce(
      (sum, col) =>
        sum +
        (view.stats?.byColumn?.[col.key] ??
          view.cards.filter((card) => card.columnKey === col.key).length),
      0,
    );
  }, [view, intakeColumns]);
  const onlyInBacklog =
    Boolean(nothing) &&
    !emptyBoard &&
    search.status === undefined &&
    !needle &&
    !attention &&
    backlogCount > 0;
  const showBacklog = () => {
    if (!view) return;
    const keys = [
      ...defaultStatusKeys(view.columns),
      ...intakeColumns.map((col) => col.key),
    ];
    onSearch({ ...search, status: keys.join(",") });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ViewToolbar
        slug={slug}
        search={search}
        onSearch={onSearch}
        query={query}
        onQuery={setText}
        attention={attentionControl}
      />
      {/* The diagnostics banner (`DiagnosticsBanner`) is parked: it crowded
          the list. The rules, the row marks and the toolbar's attention
          filter stay; render it here, above the scroller, to bring it back. */}
      {/* The scroller is this area, not the list: the list stays mounted
          while issues open beside it, so its scroll survives every switch.
          Its bar floats over the rows, so the rows keep their width. */}
      <ScrollArea viewportRef={scrollRef} className="flex-1">
        <RailHover backgroundClassName="rounded-lg bg-foreground/[0.03]">
          {!view && loading && <IssuesListSkeleton />}
          {nothing && (
            <Empty className="py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HugeiconsIcon
                    icon={emptyBoard ? Add01Icon : FilterIcon}
                    strokeWidth={1.8}
                  />
                </EmptyMedia>
                {/* An empty board and an empty result have different ways
                  out: one wants a card, the other wants the filter
                  loosened. */}
                <EmptyTitle>
                  {emptyBoard
                    ? "No cards yet"
                    : onlyInBacklog
                      ? `${backlogCount} in Backlog`
                      : "No matches"}
                </EmptyTitle>
                <EmptyDescription>
                  {emptyBoard
                    ? "Create one with New issue (⌘N)."
                    : onlyInBacklog
                      ? "Backlog is hidden by default."
                      : needle
                        ? `No card matches “${needle}”.`
                        : "Try fewer filters."}
                </EmptyDescription>
              </EmptyHeader>
              {onlyInBacklog && (
                <EmptyContent>
                  <Button variant="outline" size="sm" onClick={showBacklog}>
                    <HugeiconsIcon
                      icon={ViewIcon}
                      strokeWidth={1.8}
                      data-icon="inline-start"
                      aria-hidden="true"
                    />
                    Show Backlog
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          )}
          <div className="flex flex-col gap-3 px-2 pb-2">
            {lanes.map((lane) => {
              const open = isOpen(lane.key, lane.role);
              const left = narrowed
                ? null
                : leftIn(lane.key, lane.cards.length);
              return (
                <section key={lane.key} aria-label={lane.name}>
                  <ListGroupHeader
                    name={lane.name}
                    count={counts?.[lane.key] ?? lane.cards.length}
                    open={open}
                    onToggle={() => toggle(lane.key, lane.role)}
                    icon={
                      <StatusIcon
                        column={columnOf(view?.columns ?? [], lane.key)}
                        className="size-3"
                      />
                    }
                  />
                  {open && view && (
                    <ul className="flex flex-col gap-0.5">
                      {lane.cards.map((card) => (
                        <CardRow
                          key={card.id}
                          card={card}
                          view={view}
                          slug={slug}
                          search={search}
                          now={now}
                          diagnoses={diagnoses.get(card.id)}
                        />
                      ))}
                    </ul>
                  )}
                  {/* A search only looks through what is already read, so
                      it does not offer to read more. */}
                  {open && left !== null && (
                    <LoadMore groups={[lane.key]} left={left} />
                  )}
                </section>
              );
            })}
          </div>
        </RailHover>
      </ScrollArea>
    </div>
  );
}
