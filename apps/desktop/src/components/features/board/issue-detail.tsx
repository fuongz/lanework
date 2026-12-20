import {
  ArrowDown01Icon,
  ArrowExpand01Icon,
  Attachment01Icon,
  Copy01Icon,
  GitBranchIcon,
  MoreHorizontalIcon,
  SidebarRight01Icon,
  StarIcon,
  Tag01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { BoardAttachment, BoardCard } from "#/../shared/projects";
import { AssignAgentButton } from "#/components/shared/board/assign-agent";
import { CardAgentsLine } from "#/components/shared/board/card-agents";
import { PriorityIcon, StatusIcon } from "#/components/shared/board/glyphs";
import { DeleteIssueDialog } from "#/components/shared/board/issue-menu";
import { IssueSection } from "#/components/shared/board/issue-section";
import { LabelChip } from "#/components/shared/board/label-chip";
import { Avatar } from "#/components/shared/board/people";
import { memberOf } from "#/components/shared/board/people.utils";
import {
  IssueDetailSkeleton,
  PropertiesSkeleton,
} from "#/components/shared/board/skeletons";
import { ErrorState } from "#/components/shared/common/error-state";
import { MarkdownBody } from "#/components/shared/common/markdown-body";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { useCopy } from "#/hooks/use-copy";
import { columnOf, subIssueProgress, subIssues } from "#/lib/board-view";
import { fileSize } from "#/lib/file-size";
import { parseIssueSearch } from "#/lib/issue-search";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { useIssueView } from "#/stores/issue-view";
import { useLayout } from "#/stores/layout";
import { useCloudFeatures } from "#/stores/session";
import { IssueActivity } from "./issue-activity";
import { IssueChangesRequested } from "./issue-changes-requested";
import { IssueCheckpoint } from "./issue-checkpoint";
import {
  Checklist,
  useChecklistTicks,
  WorkBreakdown,
} from "./issue-detail.checklist";
import { Fields } from "./issue-detail.properties";
import { IssueHeader } from "./issue-header";

export function IssueDetail() {
  const { slug, taskId } = useParams({ from: "/_app/w/$slug/issues/$taskId" });
  const openIssue = useBoard((state) => state.openIssue);
  const closeIssue = useBoard((state) => state.closeIssue);
  const card = useBoard((state) => state.detail);
  const loading = useBoard((state) => state.detailLoading);
  const error = useBoard((state) => state.detailError);
  const active = useBoard((state) => state.active);
  // Just the list's filters: the URL can carry keys of other pages too.
  const filters = parseIssueSearch(useSearch({ from: "/_app/w/$slug/issues" }));
  const propertiesOpen = useIssueView((state) => state.propertiesOpen);
  const toggleProperties = useIssueView((state) => state.toggleProperties);
  const pane = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(pane);
  // Narrow, the rail floats over the card instead of taking 288px from it,
  // and is shut until asked for: the remembered "open" is for a wide pane.
  // NOTE: Widening shuts it while rendering, so narrowing again later starts
  // shut rather than reopening the float left from before.
  const [floating, setFloating] = useState(false);
  if (!narrow && floating) setFloating(false);
  useEffect(() => {
    if (!floating) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFloating(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [floating]);
  const railShown = narrow ? floating : propertiesOpen;

  // NOTE: Keyed on the project too. Opening `FE-06` in one project and then
  // the same id in another would otherwise reuse the first project's card
  // while the second was still loading.
  useEffect(() => {
    if (active?.id) void openIssue(taskId);
    return () => closeIssue();
  }, [active?.id, closeIssue, openIssue, taskId]);

  // No leave-without-saving prompt any more: a tick is saved the moment it
  // is made, so there is nothing unsaved to lose by leaving.

  // Two panes side by side, each scrolling on its own, as on the New issue
  // page. A card's properties are a fixed, short list; scrolling them away
  // with a body that can run for pages puts the rail off screen exactly when a
  // long card is being read.
  return (
    <div ref={pane} className="relative flex min-h-0 flex-1">
      <section className="@container/issue-detail flex min-h-0 min-w-0 flex-1 flex-col">
        {/* The breadcrumb and the card's actions live in the window's title
            bar, the way Codex has it, so the pane is the card's body from its
            first line. Portalled out of this tree, but React still delivers
            its events through it. */}
        <WindowTitlebar className="gap-1">
          <Link
            to="/w/$slug/issues"
            params={{ slug }}
            search={filters}
            className="hover:bg-foreground/[0.05] -ml-2 flex h-7 min-w-0 items-center rounded-md px-2 transition-colors @max-[520px]/issue-detail:hidden"
          >
            <span className={WINDOW_TITLE}>{active?.name ?? "Issues"}</span>
          </Link>
          <span className="text-muted-foreground shrink-0 text-[length:calc(13px*var(--lw-font-scale,1))] @max-[520px]/issue-detail:hidden">
            ›
          </span>
          {/* The id is under the title too: in a narrow pane it gives its
              room to the actions rather than have them run over the rail. */}
          <span className="text-muted-foreground shrink-0 px-1 font-mono text-xs @max-[520px]/issue-detail:hidden">
            {shownId(card, taskId)}
          </span>
          {card && <CardAgentsLine card={card} />}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {card && <HeaderActions card={card} />}
            <PaneToggles
              propertiesShown={railShown}
              onProperties={
                narrow ? () => setFloating((open) => !open) : toggleProperties
              }
            />
          </div>
        </WindowTitlebar>
        {/* Keyed on the card: the pane stays mounted while j/k move through
            the list, and the next card must open at its top. `relative` so
            a checklist box's hidden input scrolls with the card. */}
        <div
          key={taskId}
          className="@container relative min-h-0 flex-1 overflow-y-auto"
        >
          {loading && !card && <IssueDetailSkeleton />}
          {error && !card && (
            <ErrorState
              title="Could not open this card"
              message={error}
              onRetry={() => void openIssue(taskId)}
            />
          )}
          {card && <Article card={card} slug={slug} />}
        </div>
      </section>

      {/* The rail's frame is drawn before the card arrives, not with it. It
          is 288px of the pane; mounting it on load would shove a body that
          had already been laid out and read. It is a panel somebody can put
          away (FE-75/D3), and the choice is remembered app-wide. */}
      {railShown && narrow && (
        // A click beside the floating rail puts it away, as a sheet's does.
        <button
          type="button"
          aria-label="Hide properties"
          tabIndex={-1}
          onClick={() => setFloating(false)}
          className="absolute inset-0 z-20 cursor-default bg-transparent"
        />
      )}
      {railShown && (
        <aside
          id={PROPERTIES_ID}
          aria-label="Card properties"
          className={cn(
            "border-border bg-background flex w-72 shrink-0 flex-col border-l",
            narrow &&
              "absolute inset-y-0 right-0 z-30 max-w-[calc(100%-2rem)] shadow-xl",
          )}
        >
          {/* The rail's own header band: its id and actions belong to this
            rail, not to the page. Not a drag region, since it does not sit
            at the window's top edge. */}
          <header className="border-border flex h-11 shrink-0 items-center gap-1 border-b px-4">
            <span className="text-muted-foreground font-mono text-xs">
              {shownId(card, taskId)}
            </span>
            {card && <RailActions card={card} />}
          </header>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {card ? (
              <Fields card={card} />
            ) : (
              !error && (
                <div className="p-4">
                  <PropertiesSkeleton />
                </div>
              )
            )}
          </div>
        </aside>
      )}
    </div>
  );
}

/** Below this, the card and a docked 288px rail no longer both fit. */
const DOCKED_MIN = 760;

/** Whether the detail pane is too narrow to dock the properties rail. */
function useNarrow(ref: React.RefObject<HTMLDivElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < DOCKED_MIN);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}

/** The Properties panel's id, which its toggle names in `aria-controls`. */
const PROPERTIES_ID = "issue-properties";

/**
 * The header's two layout buttons: Properties, and focus.
 *
 * - Properties shows or hides the card's properties panel (FE-75/D3).
 * - Focus hides the rail and the issue list, as it does for a pull request.
 */
function PaneToggles({
  propertiesShown: propertiesOpen,
  onProperties: toggleProperties,
}: {
  propertiesShown: boolean;
  onProperties: () => void;
}) {
  const focusMode = useLayout((state) => state.focusMode);
  const toggleFocusMode = useLayout((state) => state.toggleFocusMode);
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className={cn("size-7", propertiesOpen && "bg-foreground/[0.07]")}
        aria-pressed={propertiesOpen}
        aria-controls={propertiesOpen ? PROPERTIES_ID : undefined}
        aria-label="Properties"
        title={propertiesOpen ? "Hide properties" : "Show properties"}
        onClick={toggleProperties}
      >
        <HugeiconsIcon
          icon={SidebarRight01Icon}
          className="text-muted-foreground size-4"
          strokeWidth={1.8}
        />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className={cn("size-7", focusMode && "bg-foreground/[0.07]")}
        aria-pressed={focusMode}
        aria-label={focusMode ? "Show the other panels" : "Focus the issue"}
        title={focusMode ? "Show the other panels" : "Focus the issue"}
        onClick={toggleFocusMode}
      >
        <HugeiconsIcon
          icon={ArrowExpand01Icon}
          className="text-muted-foreground size-4"
          strokeWidth={1.8}
        />
      </Button>
    </>
  );
}

/**
 * The branch name a card would be worked on.
 *
 * Derived from the task id and the title, not from the card's uuid: a branch a
 * human reads, like `be-06-issue-detail-activity`. One carrying a uuid tells
 * nobody what it is for.
 */
function branchName(card: BoardCard): string {
  const words = card.title
    .toLowerCase()
    .normalize("NFD")
    // Marks only: this strips the accents off a Vietnamese title rather than
    // the letters, so "Kết nối git" becomes `ket-noi-git`, not `k-t-n-i-git`.
    .replace(/\p{M}+/gu, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .filter(Boolean)
    .slice(0, 6)
    .join("-");
  const prefix = card.taskId?.toLowerCase();
  return [prefix, words].filter(Boolean).join("-") || card.id;
}

/** The card's actions beside the breadcrumb: star, assign, and `…`. */
function HeaderActions({ card }: { card: BoardCard }) {
  const setFavorite = useBoard((state) => state.setFavorite);
  const stale = useBoard((state) => state.view?.stale ?? false);
  const busy = useBoard((state) => state.busy);
  const [confirming, setConfirming] = useState(false);
  // Ticks still on their way: the gate would judge the card without them.
  const ticking = useChecklistTicks(card).pending.size > 0;

  return (
    <>
      {/* `favorite === null` means nobody asked (a list read). It draws
          nothing rather than an empty star, which would invite a click that
          silently means the opposite of what it looks like. */}
      {card.favorite !== null && (
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label={
            card.favorite ? "Remove from favorites" : "Add to favorites"
          }
          aria-pressed={card.favorite}
          onClick={() => void setFavorite(card.id, !card.favorite)}
        >
          <HugeiconsIcon
            icon={StarIcon}
            className={
              card.favorite
                ? "text-tone-amber size-4"
                : "text-muted-foreground size-4"
            }
            // A filled star and an outline of one are the same glyph at two
            // weights; colour alone would not survive being read without it.
            strokeWidth={card.favorite ? 2.5 : 1.8}
          />
        </Button>
      )}
      <div className="flex items-center gap-1">
        <AssignAgentButton card={card} unsaved={ticking} />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label="Issue actions"
                className="size-7"
              />
            }
          >
            <HugeiconsIcon
              icon={MoreHorizontalIcon}
              className="text-muted-foreground size-4"
              strokeWidth={1.8}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem
              variant="destructive"
              // Off while the board is a saved copy, like every other write: a
              // delete that appeared to work offline would be a card gone from
              // this screen and still on everybody else's.
              disabled={stale || busy === card.id}
              onClick={() => setConfirming(true)}
            >
              Delete…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <DeleteIssueDialog
        card={card}
        open={confirming}
        onOpenChange={setConfirming}
      />
    </>
  );
}

/**
 * The rail's one copy button: a menu of what can be copied, each named, its
 * value beside it.
 *
 * - One button that says "copy", not two bare icons to guess at. A link icon
 *   read as "copy a link", which this was not.
 * - Neither copies a URL. This app registers no deep-link scheme, so a link
 *   would hand somebody a string that opens nothing. The issue id is what
 *   people say to each other and what every agent tool takes; the branch name
 *   is what the id is for next.
 */
function RailActions({ card }: { card: BoardCard }) {
  const [copied, copy] = useCopy();
  const id = card.taskId;
  const branch = branchName(card);
  const items = [
    ...(id
      ? [{ key: "id", label: "Copy ID", value: id, icon: Tag01Icon }]
      : []),
    {
      key: "branch",
      label: "Copy branch name",
      value: branch,
      icon: GitBranchIcon,
    },
  ];
  return (
    <div className="ml-auto flex items-center">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground h-7 gap-1 px-2"
              aria-label={copied ? "Copied" : "Copy the ID or branch name"}
            />
          }
        >
          <HugeiconsIcon
            icon={copied ? Tick02Icon : Copy01Icon}
            className={cn("size-4", copied && "text-tone-emerald")}
            strokeWidth={1.8}
          />
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className="size-3.5"
            strokeWidth={2}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {items.map((item) => (
            <DropdownMenuItem
              key={item.key}
              className="gap-2.5 text-[length:calc(13px*var(--lw-font-scale,1))]"
              onClick={() => copy(item.key, item.value)}
            >
              <HugeiconsIcon
                icon={item.icon}
                className="text-muted-foreground size-4 shrink-0"
                strokeWidth={1.8}
              />
              <span className="shrink-0">{item.label}</span>
              <span
                className="text-muted-foreground ml-auto min-w-0 truncate font-mono text-[length:calc(11.5px*var(--lw-font-scale,1))]"
                title={item.value}
              >
                {item.value}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function Article({ card, slug }: { card: BoardCard; slug: string }) {
  const view = useBoard((state) => state.view);
  // A local board keeps no attachments (FE-52/D10).
  const { attachments } = useCloudFeatures(useBoard((state) => state.active));
  const update = useBoard((state) => state.update);
  const stale = view?.stale ?? false;
  const [title, setTitle] = useState(card.title);

  // The server is the source of truth for this field; a title changed on
  // another machine has to win over an untouched draft here.
  useEffect(() => setTitle(card.title), [card.title]);

  const save = (patch: Parameters<typeof update>[1]) =>
    void update(card.id, patch, card.revision);

  const parent = view?.cards.find((entry) => entry.id === card.parentId);

  return (
    // One column at a reading width, centred once the pane is wider: the
    // shape of a pull request's Overview, so the two read as one app.
    //
    // The title row sticks, so it and the rows around it are the article's
    // own children: a wrapper would end its sticking where the wrapper ends
    // (FE-208). Spacing is margins here for the same reason.
    <article className="mx-auto flex w-full max-w-3xl min-w-0 flex-col px-5 pt-5 pb-10 @lg:px-8">
      {parent && (
        <Link
          to="/w/$slug/issues/$taskId"
          params={{ slug, taskId: parent.taskId ?? parent.id }}
          className="text-muted-foreground hover:text-foreground mb-2 flex min-w-0 items-center gap-1.5 self-start text-xs transition-colors"
        >
          <StatusIcon
            column={columnOf(view?.columns ?? [], parent.columnKey)}
          />
          {parent.taskId && <span className="font-mono">{parent.taskId}</span>}
          <span className="truncate">{parent.title}</span>
        </Link>
      )}
      <IssueHeader
        card={card}
        title={title}
        stale={stale}
        onTitle={setTitle}
        onSave={(draft) => {
          const next = draft.trim();
          if (next && next !== card.title) save({ title: next });
          else setTitle(card.title);
        }}
      />
      <div className="mt-8 flex flex-col gap-8">
        <IssueChangesRequested card={card} />
        <IssueSection title="Description">
          <div className="flex flex-col gap-3">
            {/* `MarkdownBody` draws its own empty state for a blank body. */}
            <div className="rounded-xl border px-4 py-3 text-[length:calc(13px*var(--lw-font-scale,1))] [&>div>:first-child]:mt-0">
              <MarkdownBody source={card.body} />
            </div>
            {attachments && <Attachments card={card} />}
          </div>
        </IssueSection>
        <Checklist card={card} />
        <WorkBreakdown card={card} />
        <SubIssues card={card} slug={slug} />
        <IssueCheckpoint card={card} />
        <IssueActivity card={card} />
      </div>
    </article>
  );
}

/**
 * The files a card refers to.
 *
 * Metadata and a reference only: the service stores no bytes and serves none,
 * so there is nothing here to download. A row states what was recorded and
 * copies the reference.
 */
function Attachments({ card }: { card: BoardCard }) {
  const [copied, copy] = useCopy();
  const files = card.attachments;
  if (!files?.length) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {files.map((file) => (
        <AttachmentRow
          key={file.id}
          file={file}
          copied={copied === file.id}
          onCopy={() => copy(file.id, file.reference)}
        />
      ))}
    </ul>
  );
}

function AttachmentRow({
  file,
  copied,
  onCopy,
}: {
  file: BoardAttachment;
  copied: boolean;
  onCopy: () => void;
}) {
  const bytes = file.sizeBytes;
  const size =
    bytes === null || !Number.isFinite(bytes) || bytes < 0
      ? null
      : fileSize(bytes);
  return (
    <li>
      <button
        type="button"
        onClick={onCopy}
        title={file.reference}
        className="border-border hover:bg-foreground/[0.03] flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors"
      >
        <FileTypeIcon path={file.name} className="size-5 shrink-0" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
            {file.name}
          </span>
          <span className="text-muted-foreground truncate text-xs">
            {copied
              ? "Reference copied"
              : [size, file.mimeType].filter(Boolean).join(", ") ||
                file.reference}
          </span>
        </span>
        <HugeiconsIcon
          icon={Attachment01Icon}
          className="text-muted-foreground ml-auto size-4 shrink-0"
          strokeWidth={1.5}
        />
      </button>
    </li>
  );
}

/**
 * The cards filed under this one.
 *
 * A section that folds, per card, for as long as the card is open. A card
 * with fourteen sub-issues pushes its own activity off the screen; a card
 * with two does not, and one preference applied to both would be wrong for
 * one of them every time.
 */
function SubIssues({ card, slug }: { card: BoardCard; slug: string }) {
  const view = useBoard((state) => state.view);
  const children = view ? subIssues(view.cards, card.id) : [];
  const progress = view
    ? subIssueProgress(view.cards, card.id, view.columns)
    : null;
  if (!children.length) return null;

  const members = view?.members ?? [];
  const labels = view?.labels ?? [];

  return (
    <IssueSection
      title="Sub-issues"
      count={progress ? `${progress.done}/${progress.total}` : children.length}
    >
      <ul className="divide-border flex flex-col divide-y overflow-hidden rounded-xl border">
        {children.map((child) => (
          <li key={child.id}>
            <Link
              to="/w/$slug/issues/$taskId"
              params={{ slug, taskId: child.taskId ?? child.id }}
              className="hover:bg-foreground/[0.03] focus-visible:outline-ring flex min-h-10 items-center gap-2.5 px-3.5 py-2 text-[length:calc(13px*var(--lw-font-scale,1))] outline-none transition-colors focus-visible:-outline-offset-2 focus-visible:outline-2"
            >
              <StatusIcon
                column={columnOf(view?.columns ?? [], child.columnKey)}
                className="size-4"
              />
              <span className="min-w-0 flex-1 truncate font-medium">
                {child.title}
              </span>
              {/* The title keeps the room: in a narrow pane the labels go
                  first, then the key, never the words. */}
              <span className="text-muted-foreground flex shrink-0 items-center gap-2">
                {/* Two at most: a row is not a place to read six labels, and
                    the card's own page is one click away. */}
                {child.tags.length > 0 && (
                  <span className="hidden items-center gap-1 @xl:flex">
                    {child.tags.slice(0, 2).map((tag) => (
                      <LabelChip
                        key={tag}
                        tag={tag}
                        labels={labels}
                        size="sm"
                      />
                    ))}
                  </span>
                )}
                {child.taskId && (
                  <span className="hidden font-mono text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums @md:inline">
                    {child.taskId}
                  </span>
                )}
                <PriorityIcon priority={child.priority} />
                {/* `assignees` is null on a board read, and every card here
                    came from one, so this can draw the unassigned outline
                    for a card somebody is on. */}
                <Avatar
                  member={memberOf(members, child.assignees?.users[0])}
                  size="sm"
                />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </IssueSection>
  );
}

/**
 * The key to print for the open card. The route param is a task id, or the
 * raw card id for a card with no category; a uuid is noise in a header.
 */
function shownId(card: { taskId: string | null } | null, param: string) {
  if (card) return card.taskId;
  return /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(param) ? param : null;
}
