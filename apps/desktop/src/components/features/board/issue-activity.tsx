// A card's history and its thread, as the one sequence a reader sees.
//
// NOTE: The merge happens on the service, not here. Two independently paged
// reads stitched together on this side are correct only while both fit in one
// page; past that the seam silently drops whatever fell between them.
// Everything in this file renders an already-ordered list.
import {
  Add01Icon,
  ArrowDataTransferHorizontalIcon,
  Attachment01Icon,
  CheckListIcon,
  Delete02Icon,
  Link01Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  Refresh01Icon,
  Settings02Icon,
  ViewIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
  BoardActivity,
  BoardCard,
  BoardColumn,
  BoardLabel,
  BoardMember,
} from "#/../shared/projects";
import { IssueSection } from "#/components/shared/board/issue-section";
import { labelOf } from "#/components/shared/board/label-chip.utils";
import { Avatar } from "#/components/shared/board/people";
import { memberOf, personName } from "#/components/shared/board/people.utils";
import { ComposerCard } from "#/components/shared/common/composer-card";
import { MarkdownBody } from "#/components/shared/common/markdown-body";
import { MarkdownEditor } from "#/components/shared/common/markdown-editor";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { columnOf } from "#/lib/board-view";
import { relativeTime, shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { useCloudFeatures } from "#/stores/session";

const PRIORITY_NAME: Record<string, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

/** A diff entry the service writes as `[before, after]`. */
function pair(value: unknown): [unknown, unknown] | null {
  return Array.isArray(value) && value.length === 2
    ? [value[0], value[1]]
    : null;
}

const list = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];

/** Everyone in a diff half's `{ users, agents }`, users first. */
function people(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const row = value as Record<string, unknown>;
  return [...list(row.users), ...list(row.agents)];
}

/**
 * What an audit row says, in a sentence.
 *
 * The service's verbs are free text and this app is not deployed in lock step
 * with it. An unknown verb is a line this version cannot narrate, and "decio
 * patched the issue" for something that was an import is worse than a gap.
 *
 * @returns Null for a verb it does not recognise, or one drawn elsewhere; the
 * caller drops that row.
 */
function sentence(
  event: Extract<BoardActivity, { kind: "audit" }>,
  columns: BoardColumn[],
  labels: BoardLabel[],
  members: BoardMember[],
): React.ReactNode | null {
  const diff = event.diff ?? {};
  const laneName = (key: unknown) =>
    typeof key === "string" ? (columnOf(columns, key)?.name ?? key) : null;

  switch (event.verb) {
    case "created":
      return <>created the issue.</>;
    case "imported":
      return <>imported the issue.</>;
    case "archived":
      return <>deleted the issue.</>;
    case "restored":
      return <>restored the issue.</>;
    case "attached":
      return <>attached a file.</>;
    case "detached":
      return <>removed a file.</>;
    case "linked":
      return <>linked another issue.</>;
    case "unlinked":
      return <>removed a link.</>;
    case "checklist":
      return <>updated the checklist.</>;
    case "config":
      return <>changed the board's settings.</>;
    // A comment is in this feed as itself (`CommentEntry`). Narrating it here
    // as well would report one sentence twice.
    case "commented":
      return null;
    case "moved": {
      // The service writes `columnKey: [from, to]`; `from`/`to` is an older
      // spelling, still read.
      const lanes = pair(diff.columnKey);
      const from = laneName(lanes ? lanes[0] : diff.from);
      const to = laneName(lanes ? lanes[1] : diff.to);
      if (!to || from === to) return <>moved the issue.</>;
      // BE-23: a send-back from Review carries why. The reason itself is
      // drawn under the sentence (`AuditEntry`).
      if (from && movedReason(event))
        return (
          <>
            requested changes, moving it from <Strong>{from}</Strong> to{" "}
            <Strong>{to}</Strong>.
          </>
        );
      return from ? (
        <>
          changed status from <Strong>{from}</Strong> to <Strong>{to}</Strong>.
        </>
      ) : (
        <>
          changed status to <Strong>{to}</Strong>.
        </>
      );
    }
    case "patched":
      return <>{patched(diff, labels, members)}</>;
    default:
      return null;
  }
}

/** The reason a `moved` row carries (BE-23), or null for a plain move. */
function movedReason(
  event: Extract<BoardActivity, { kind: "audit" }>,
): string | null {
  if (event.verb !== "moved") return null;
  const reason = event.diff?.reason;
  return typeof reason === "string" && reason.trim() ? reason.trim() : null;
}

/**
 * What one `patched` row changed.
 *
 * A patch can move several fields at once, and this states every one of them
 * rather than picking the first. Setting the priority and the due date in one
 * save is one event, and reporting half of it makes the feed a record you
 * cannot trust to be complete.
 */
function patched(
  diff: Record<string, unknown>,
  labels: BoardLabel[],
  members: BoardMember[],
): React.ReactNode {
  const parts: React.ReactNode[] = [];

  for (const [field, raw] of Object.entries(diff)) {
    const both = pair(raw);
    if (!both) continue;
    const [before, after] = both;

    if (field === "tags") {
      const was = new Set(list(before));
      const now = new Set(list(after));
      const added = [...now].filter((tag) => !was.has(tag));
      const removed = [...was].filter((tag) => !now.has(tag));
      if (added.length)
        parts.push(
          <Part key="tags-add">
            added {added.length > 1 ? "labels" : "label"}{" "}
            <Names names={added.map((t) => labelOf(labels, t)?.name ?? t)} />
          </Part>,
        );
      if (removed.length)
        parts.push(
          <Part key="tags-remove">
            removed {removed.length > 1 ? "labels" : "label"}{" "}
            <Names names={removed.map((t) => labelOf(labels, t)?.name ?? t)} />
          </Part>,
        );
      continue;
    }

    if (field === "assignees") {
      const was = new Set(people(before));
      const now = new Set(people(after));
      const added = [...now].filter((ref) => !was.has(ref));
      const removed = [...was].filter((ref) => !now.has(ref));
      if (added.length)
        parts.push(
          <Part key="assign">
            assigned{" "}
            <Names names={added.map((ref) => personName(members, ref, ref))} />
          </Part>,
        );
      if (removed.length && !added.length)
        parts.push(<Part key="unassign">unassigned the issue</Part>);
      continue;
    }

    if (field === "priority") {
      parts.push(
        typeof after === "string" ? (
          <Part key="priority">
            set priority to <Strong>{PRIORITY_NAME[after] ?? after}</Strong>
          </Part>
        ) : (
          <Part key="priority">removed the priority</Part>
        ),
      );
      continue;
    }

    const SIMPLE: Record<string, string> = {
      title: "renamed the issue",
      body: "updated the description",
      categoryKey: "changed the category",
      estimate: "changed the estimate",
      dueAt: "changed the due date",
      parentId: "changed the parent issue",
      type: "changed the issue type",
      metadata: "updated the issue's metadata",
    };
    if (SIMPLE[field]) parts.push(<Part key={field}>{SIMPLE[field]}</Part>);
  }

  if (!parts.length) return <>updated the issue.</>;
  return (
    <>
      {parts.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts are positional
        <span key={index}>
          {index > 0 && (index === parts.length - 1 ? " and " : ", ")}
          {part}
        </span>
      ))}
      .
    </>
  );
}

/** One clause of a multi-field change, joined by the caller. */
const Part = ({ children }: { children: React.ReactNode }) => <>{children}</>;

const Strong = ({ children }: { children: React.ReactNode }) => (
  <span className="text-foreground font-medium">{children}</span>
);

/** "Bug, Feature and Improvement": a list a person would say out loud. */
function Names({ names }: { names: string[] }) {
  return (
    <>
      {names.map((name, index) => (
        <span key={name}>
          {index > 0 && (index === names.length - 1 ? " and " : ", ")}
          <Strong>{name}</Strong>
        </span>
      ))}
    </>
  );
}

/** The moment, spelled out, with the exact one in the tooltip. */
function When({ at, short = false }: { at: string; short?: boolean }) {
  const stamp = new Date(at);
  if (Number.isNaN(stamp.getTime())) return null;
  return (
    <time
      dateTime={stamp.toISOString()}
      title={stamp.toString()}
      className="text-muted-foreground shrink-0 text-xs tabular-nums"
    >
      {short ? shortAge(at, Date.now()) : relativeTime(at, Date.now())}
    </time>
  );
}

/** The glyph an audit row sits on the rail with, by what it did. */
function verbIcon(
  event: Extract<BoardActivity, { kind: "audit" }>,
): IconSvgElement {
  switch (event.verb) {
    case "created":
    case "imported":
      return Add01Icon;
    case "moved":
      return movedReason(event) ? ViewIcon : ArrowDataTransferHorizontalIcon;
    case "checklist":
      return CheckListIcon;
    case "attached":
    case "detached":
      return Attachment01Icon;
    case "linked":
    case "unlinked":
      return Link01Icon;
    case "archived":
      return Delete02Icon;
    case "restored":
      return Refresh01Icon;
    case "config":
      return Settings02Icon;
    default:
      return PencilEdit02Icon;
  }
}

/** The rail joining an entry to the next; the last has none. */
function Rail() {
  return (
    <span
      aria-hidden="true"
      className="bg-border absolute top-8 bottom-1 left-[13.5px] w-px group-last/entry:hidden"
    />
  );
}

/**
 * One event on the timeline: a glyph in a ring on the rail, the sentence, and
 * when on the right. The shape of a pull request's Activity
 * (`pull-activity.tsx`), not its code: this one speaks the board's language.
 */
function Entry({
  icon,
  tone = "text-muted-foreground",
  at,
  children,
  below,
}: {
  icon: IconSvgElement;
  tone?: string;
  at: string;
  children: ReactNode;
  below?: ReactNode;
}) {
  return (
    <li className="group/entry relative flex gap-3 pb-5 last:pb-0">
      <Rail />
      <span className="bg-muted/60 grid size-7 shrink-0 place-items-center rounded-full border">
        <HugeiconsIcon
          icon={icon}
          className={cn("size-3.5", tone)}
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-1">
        <div className="flex min-w-0 items-baseline gap-3">
          <p className="text-muted-foreground min-w-0 flex-1 text-[length:calc(13px*var(--lw-font-scale,1))] leading-5">
            {children}
          </p>
          <When at={at} short />
        </div>
        {below}
      </div>
    </li>
  );
}

function AuditEntry({
  event,
  columns,
  labels,
  members,
}: {
  event: Extract<BoardActivity, { kind: "audit" }>;
  columns: BoardColumn[];
  labels: BoardLabel[];
  members: BoardMember[];
}) {
  const said = sentence(event, columns, labels, members);
  if (!said) return null;
  const reason = movedReason(event);
  // An agent or a machine has no directory row; the ref it acted under is the
  // honest name for it.
  const who = personName(
    members,
    event.actorUserId,
    event.actorMachineId ?? event.actorKind,
  );
  return (
    <Entry
      icon={verbIcon(event)}
      tone={reason ? "text-tone-teal" : undefined}
      at={event.at}
      below={
        reason && (
          <blockquote className="border-tone-teal/50 text-foreground border-l-2 pl-3 text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed whitespace-pre-wrap">
            {reason}
          </blockquote>
        )
      }
    >
      <Strong>{who}</Strong> {said}
    </Entry>
  );
}

/**
 * A comment on the rail, as a thread reads (`GitHubComment`'s shape): the
 * author's face in the rail's ring, their name, the words as prose rather
 * than a boxed card, then when. The `…` fades in on hover or focus and stays
 * in the tab order all along.
 */
function CommentEntry({
  event,
  card,
  members,
}: {
  event: Extract<BoardActivity, { kind: "comment" }>;
  card: BoardCard;
  members: BoardMember[];
}) {
  const deleteComment = useBoard((state) => state.deleteComment);
  const editComment = useBoard((state) => state.editComment);
  const busy = useBoard((state) => state.busy);
  const stale = useBoard((state) => state.view?.stale ?? false);
  const [draft, setDraft] = useState<string | null>(null);

  const member = memberOf(members, event.authorUserId);
  const who = personName(members, event.authorUserId, event.authorRef);
  const writing = stale || busy === `${card.id}:${event.id}`;

  if (event.deletedAt) {
    return (
      <Entry icon={Delete02Icon} at={event.at}>
        <span className="italic">
          <Strong>{who}</Strong> deleted a comment.
        </span>
      </Entry>
    );
  }

  const save = () => {
    if (draft === null) return;
    const next = draft.trim();
    if (!next || next === event.body) return setDraft(null);
    void editComment(card.id, event.id, next).then((result) => {
      if (!result.error) setDraft(null);
    });
  };

  return (
    <li className="group/entry group/comment relative flex gap-3 pb-5 last:pb-0">
      <Rail />
      <span className="grid size-7 shrink-0 place-items-center">
        <Avatar member={member} name={who} size="lg" className="size-7" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-7 min-w-0 items-center gap-2">
          <span className="truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold">
            {who}
          </span>
          {event.editedAt && (
            <span
              className="text-muted-foreground shrink-0 text-xs"
              title={new Date(event.editedAt).toString()}
            >
              (edited)
            </span>
          )}
          {/* Shown for everyone, not only the author. The service decides who
              may edit (it answers 403), and hiding the menu on a guess would
              mean this app deciding authorship a second time, from a
              different field. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label="Comment actions"
                  disabled={writing}
                  className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] focus-visible:outline-ring ml-auto grid size-6 shrink-0 place-items-center rounded-md opacity-0 transition-[opacity,background-color,color] outline-none group-focus-within/comment:opacity-100 group-hover/comment:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 disabled:pointer-events-none aria-expanded:opacity-100"
                />
              }
            >
              <HugeiconsIcon
                icon={MoreHorizontalIcon}
                className="size-4"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max min-w-36">
              <DropdownMenuItem onClick={() => setDraft(event.body ?? "")}>
                <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={1.8} />
                Edit
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => void deleteComment(card.id, event.id)}
              >
                <HugeiconsIcon icon={Delete02Icon} strokeWidth={1.8} />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {draft === null ? (
          <div className="text-[length:calc(13px*var(--lw-font-scale,1))]">
            <MarkdownBody source={event.body ?? ""} />
          </div>
        ) : (
          // Framed like the comment box below, so an edit reads as writing.
          <div className="border-sidebar-border focus-within:border-accent-brand mt-1 flex flex-col gap-2 rounded-xl border px-3 pt-2.5 pb-2 transition-colors">
            <MarkdownEditor
              value={draft}
              onChange={setDraft}
              label="Edit comment"
              onCancel={() => setDraft(null)}
              onSubmit={save}
              className="-mx-1.5 min-h-12"
            />
            <div className="flex justify-end gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDraft(null)}
                disabled={writing}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={writing || !draft.trim()}
                onClick={save}
              >
                Save
              </Button>
            </div>
          </div>
        )}
        <div className="mt-1.5 flex items-center">
          <When at={event.at} />
        </div>
      </div>
    </li>
  );
}

/**
 * The box a reply is written in.
 *
 * NOTE: Not optimistic, unlike the star and the follow beside it. The service
 * stamps a comment's moment and orders it against the audit log with its own
 * counter; a comment spliced in here would sit in the feed at a time this
 * machine's clock invented, and jump when the real one arrived.
 */
function Composer({ card }: { card: BoardCard }) {
  const comment = useBoard((state) => state.comment);
  const busy = useBoard((state) => state.busy);
  const stale = useBoard((state) => state.view?.stale ?? false);
  const [draft, setDraft] = useState("");
  const writing = busy === `${card.id}:comment`;

  const send = () => {
    const body = draft.trim();
    if (!body || writing || stale) return;
    void comment(card.id, body).then((result) => {
      // The draft survives a failure. Clearing it on the way out would throw
      // away what someone wrote the moment the network was worst.
      if (!result.error) setDraft("");
    });
  };

  return (
    <ComposerCard
      ready={draft.trim() !== "" && !writing && !stale}
      sending={writing}
      onSend={send}
    >
      {/* `-mx-1.5` cancels CodeMirror's own 6px content padding, so the
          text starts where the pull request's textarea does. */}
      <MarkdownEditor
        value={draft}
        onChange={setDraft}
        onSubmit={send}
        label="Leave a comment"
        placeholder="Leave a comment"
        readOnly={stale}
        className="-mx-1.5 min-h-12"
      />
    </ComposerCard>
  );
}

/** Entries shown when a card opens, and how many each "Show more" adds. */
const RECENT = 3;
const MORE = 10;

export function IssueActivity({ card }: { card: BoardCard }) {
  const view = useBoard((state) => state.view);
  const activity = useBoard((state) => state.activity);
  const cursor = useBoard((state) => state.activityCursor);
  const loading = useBoard((state) => state.activityLoading);
  const loadActivity = useBoard((state) => state.loadActivity);
  const syncActivity = useBoard((state) => state.syncActivity);
  const setSubscribed = useBoard((state) => state.setSubscribed);
  // A local board has no comments and no subscribers (FE-52/D10).
  const active = useBoard((state) => state.active);
  const { comments, subscribers: canSubscribe } = useCloudFeatures(active);

  // NOTE: Keyed on the card's revision as well as its id. Every write this
  // app makes to the card hands back (or re-reads) the card, and a poll or a
  // local-board change that reports a newer revision re-reads it too
  // (`followDetail` in the store), so a moved revision is the one signal for
  // "something new happened here". The store dedupes by revision and reads
  // only the feed's last page again. The id matters on its own: following a
  // sub-issue link swaps the card under a page that never unmounts.
  useEffect(() => {
    void syncActivity(card.id, card.revision);
  }, [card.id, card.revision, syncActivity]);

  const members = view?.members ?? [];
  const labels = view?.labels ?? [];
  const columns = view?.columns ?? [];
  // NOTE: Only for this card. The store keys the feed by card id so the
  // previous card's history is not drawn under a new one while its read is in
  // flight.
  const events = activity?.cardId === card.id ? activity.events : [];
  // How many of the newest entries are drawn. Reset per card for the same
  // reason the read is: the page outlives the card under it. Reset while
  // rendering, so a new card never paints with the last one's count.
  const [shown, setShown] = useState(RECENT);
  const [shownFor, setShownFor] = useState(card.id);
  if (shownFor !== card.id) {
    setShownFor(card.id);
    setShown(RECENT);
  }
  // NOTE: The feed is oldest first and its cursor pages forward in time, so
  // the newest entries are on the last page. Every page is read before
  // slicing: three rows off the end of page one would be three rows from the
  // middle. A failed page leaves the cursor where it was; remembering which
  // one was asked for keeps that from turning into a request loop.
  const tried = useRef<string | null>(null);
  const loaded = activity?.cardId === card.id;
  useEffect(() => {
    if (!loaded || !cursor || loading || tried.current === cursor) return;
    tried.current = cursor;
    void loadActivity(card.id, true);
  }, [loaded, cursor, loading, card.id, loadActivity]);
  // Counted in rows a reader sees: a `commented` audit row or an unknown verb
  // draws nothing, and slicing before dropping them would show fewer than
  // three.
  const rows = events.filter(
    (event) =>
      event.kind === "comment" ||
      sentence(event, columns, labels, members) !== null,
  );
  const visible = rows.slice(-shown);
  const hidden = rows.length - visible.length;
  const subscribers = card.subscribers ?? [];

  const actions =
    canSubscribe && (card.subscribed !== null || subscribers.length > 0) ? (
      <>
        {subscribers.length > 0 && (
          <span className="flex items-center">
            {subscribers.slice(0, 3).map((userId) => (
              <Avatar
                key={userId}
                member={memberOf(members, userId)}
                name={userId}
                size="sm"
                className="ring-background -mr-1 ring-2 last:mr-0"
              />
            ))}
            {subscribers.length > 3 && (
              <span className="text-muted-foreground ml-2 text-xs tabular-nums">
                +{subscribers.length - 3}
              </span>
            )}
          </span>
        )}
        {/* `subscribed === null` means a list read, which never reaches
            this page. It is still not `false`, so no button is drawn rather
            than one inviting a click that would do the opposite. */}
        {card.subscribed !== null && (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground h-7 text-xs"
            onClick={() => void setSubscribed(card.id, !card.subscribed)}
          >
            {card.subscribed ? "Unsubscribe" : "Subscribe"}
          </Button>
        )}
      </>
    ) : undefined;

  return (
    <IssueSection
      title="Activity"
      count={rows.length > 0 ? rows.length : undefined}
      actions={actions}
    >
      {hidden > 0 && (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground focus-visible:outline-ring -mt-1 self-start rounded-md text-xs font-medium outline-none transition-colors focus-visible:outline-2"
          onClick={() => setShown((n) => n + MORE)}
        >
          Show {Math.min(hidden, MORE)} more
        </button>
      )}

      {visible.length > 0 && (
        <ol className="flex flex-col">
          {visible.map((event) =>
            event.kind === "comment" ? (
              <CommentEntry
                key={event.id}
                event={event}
                card={card}
                members={members}
              />
            ) : (
              <AuditEntry
                key={event.id}
                event={event}
                columns={columns}
                labels={labels}
                members={members}
              />
            ),
          )}
        </ol>
      )}

      {/* Said rather than drawn as a heading over nothing. Only once the
          feed is read, so a slow read never claims an empty history. */}
      {loaded && !loading && rows.length === 0 && !comments && (
        <p className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))]">
          Nothing has happened here yet.
        </p>
      )}

      {comments && <Composer card={card} />}
    </IssueSection>
  );
}
