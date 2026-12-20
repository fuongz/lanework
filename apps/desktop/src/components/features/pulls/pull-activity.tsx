import {
  CheckmarkCircle02Icon,
  Copy01Icon,
  GitCommitIcon,
  GitPullRequestIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";
import { CommitAuthors } from "#/components/shared/pulls/commit-authors";
import { GitHubComment } from "#/components/shared/pulls/github-comment";
import { relativeTime, shortAge } from "#/lib/relative-time";
import { usePulls } from "#/stores/pulls";
import type {
  CommentMeta,
  PullCommit,
  PullTimelineItem,
} from "../../../../shared/git";

/**
 * What happened on a pull request, oldest first.
 *
 * - A timeline: every event sits on one rail. Words someone wrote (a comment,
 *   a review with a note) read as a thread does, through
 *   {@link GitHubComment}: name, prose, then Reply and when.
 * - The shape of `issue-activity.tsx`, not its code. That one speaks the
 *   board's language (task cards, checklist items, lanes), and one component
 *   serving two models would carry both sets of props forever.
 * - NOTE: No avatars. This window's CSP is `img-src 'self' data:` (see
 *   `protocol.ts`), so an `avatars.githubusercontent.com` URL is blocked and
 *   draws a broken image. An initial stands in, as in `AccountOrb`.
 */

/** The rail joining an event to the next; the last has none. */
function Rail() {
  return (
    <span
      aria-hidden="true"
      className="bg-border absolute top-8 bottom-1 left-[13.5px] w-px group-last/entry:hidden"
    />
  );
}

/** One event on the timeline: a glyph in a ring on the rail, a sentence and when. */
function Entry({
  icon,
  tone,
  at,
  children,
  below,
}: {
  icon: IconSvgElement;
  tone: string;
  at: string;
  children: ReactNode;
  /** What the event lists under its line: a push's commits. */
  below?: ReactNode;
}) {
  const age = shortAge(at, Date.now());
  return (
    <li className="group/entry relative flex gap-3 pb-5 last:pb-0">
      <Rail />
      <span className="bg-muted/60 grid size-7 shrink-0 place-items-center rounded-full border">
        <HugeiconsIcon
          icon={icon}
          className={`size-3.5 ${tone}`}
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 text-[length:calc(13px*var(--lw-font-scale,1))]">
            {children}
          </span>
          {age && (
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              {age}
            </span>
          )}
        </div>
        {below}
      </div>
    </li>
  );
}

/**
 * Words someone wrote, on the rail: a comment, or a review with a note.
 *
 * Reactions, edit and delete go through the pull request store, which patches
 * the activity with GitHub's answer. A review is never deleted: GitHub
 * deletes only a pending one.
 */
function Said({
  item,
  review = false,
  verdict,
  onReply,
}: {
  item: {
    id: string;
    actor: string | null;
    at: string;
    body: string;
  } & CommentMeta;
  review?: boolean;
  verdict?: { label: string; tone: string };
  onReply?: (login: string | null, body: string) => void;
}) {
  const reactComment = usePulls((state) => state.reactComment);
  const editComment = usePulls((state) => state.editComment);
  const deleteComment = usePulls((state) => state.deleteComment);
  return (
    <li className="group/entry relative pb-5 last:pb-0">
      <Rail />
      <GitHubComment
        login={item.actor}
        at={item.at}
        body={item.body}
        verdict={verdict}
        onReply={onReply ? () => onReply(item.actor, item.body) : undefined}
        actions={{
          meta: item,
          onReact: (content, on) => reactComment(item.id, content, on),
          onEdit: (body) => editComment(item.id, body),
          onDelete: review ? undefined : () => deleteComment(item.id),
        }}
      />
    </li>
  );
}

function Who({ login }: { login: string | null }) {
  return <span className="font-medium">{login ?? "someone"}</span>;
}

/** GitHub's review states, in words somebody reads rather than shouts. */
function verdictWords(verdict: string | null): string {
  switch ((verdict ?? "").toUpperCase()) {
    case "APPROVED":
      return "approved these changes";
    case "CHANGES_REQUESTED":
      return "requested changes";
    case "DISMISSED":
      return "had a review dismissed";
    default:
      return "reviewed this pull request";
  }
}

/** A review's verdict as the tag beside the reviewer's name. */
function verdictTag(verdict: string | null): { label: string; tone: string } {
  switch ((verdict ?? "").toUpperCase()) {
    case "APPROVED":
      return {
        label: "Approved",
        tone: "text-emerald-600 dark:text-emerald-400",
      };
    case "CHANGES_REQUESTED":
      return {
        label: "Changes requested",
        tone: "text-rose-600 dark:text-rose-400",
      };
    case "DISMISSED":
      return { label: "Dismissed", tone: "text-muted-foreground" };
    default:
      return { label: "Reviewed", tone: "text-muted-foreground" };
  }
}

/**
 * One commit under a push: who wrote it, its subject and age, then its short
 * hash with a button that copies the full one.
 */
function CommitLine({ commit }: { commit: PullCommit }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <li className="flex min-w-0 items-center gap-2 py-1 text-[length:calc(13px*var(--lw-font-scale,1))]">
      <HugeiconsIcon
        icon={GitCommitIcon}
        className="text-muted-foreground size-3.5 shrink-0"
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <CommitAuthors login={commit.authorLogin} agents={commit.agents} />
      <span className="min-w-0 truncate" title={commit.subject}>
        {commit.subject}
      </span>
      <time
        dateTime={commit.committedAt}
        title={new Date(commit.committedAt).toLocaleString()}
        className="text-muted-foreground shrink-0 text-xs"
      >
        {relativeTime(commit.committedAt, Date.now())}
      </time>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        <span className="text-muted-foreground font-mono text-[length:calc(11.5px*var(--lw-font-scale,1))]">
          {commit.shortSha}
        </span>
        <button
          type="button"
          aria-label={
            copied ? "Commit hash copied" : "Copy the full commit hash"
          }
          title={copied ? "Copied" : "Copy the full commit hash"}
          onClick={() => {
            void navigator.clipboard
              .writeText(commit.sha)
              .then(() => setCopied(true))
              .catch(() => {
                // Refused: the icon not turning into a tick already says so.
              });
          }}
          className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] focus-visible:outline-ring grid size-6 place-items-center rounded-md outline-none transition-colors focus-visible:outline-2"
        >
          <HugeiconsIcon
            icon={copied ? Tick02Icon : Copy01Icon}
            className="size-3.5"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </button>
      </span>
    </li>
  );
}

function Row({
  item,
  pushed,
  onReply,
}: {
  item: PullTimelineItem;
  /** For a push, the commits it brought, when the commit list has been read. */
  pushed?: PullCommit[];
  onReply?: (login: string | null, body: string) => void;
}) {
  if (item.kind === "opened")
    return (
      <Entry
        icon={GitPullRequestIcon}
        tone="text-emerald-600 dark:text-emerald-400"
        at={item.at}
      >
        <Who login={item.actor} />{" "}
        <span className="text-muted-foreground">opened this pull request</span>
      </Entry>
    );

  if (item.kind === "commits")
    return (
      <Entry
        icon={GitCommitIcon}
        tone="text-muted-foreground"
        at={item.at}
        below={
          pushed && pushed.length > 0 ? (
            <ul className="flex flex-col">
              {pushed.map((commit) => (
                <CommitLine key={commit.sha} commit={commit} />
              ))}
            </ul>
          ) : undefined
        }
      >
        <Who login={item.actor} />{" "}
        <span className="text-muted-foreground">
          pushed {item.count} commit{item.count === 1 ? "" : "s"}
        </span>
      </Entry>
    );

  if (item.kind === "review") {
    // A verdict with no note is the commonest review: one line on the rail,
    // not an empty comment.
    if (item.body.trim())
      return (
        <Said
          item={item}
          review
          verdict={verdictTag(item.verdict)}
          onReply={onReply}
        />
      );
    return (
      <Entry
        icon={CheckmarkCircle02Icon}
        tone={
          item.verdict === "CHANGES_REQUESTED"
            ? "text-rose-600 dark:text-rose-400"
            : "text-emerald-600 dark:text-emerald-400"
        }
        at={item.at}
      >
        <Who login={item.actor} />{" "}
        <span className="text-muted-foreground">
          {verdictWords(item.verdict)}
        </span>
      </Entry>
    );
  }

  return <Said item={item} onReply={onReply} />;
}

export function PullActivityList({
  items,
  truncated,
  commits,
  onReply,
}: {
  items: PullTimelineItem[];
  truncated: boolean;
  /**
   * The pull request's commits, oldest first, or null while unread. Each push
   * takes the next `count` of them: the timeline and the list are both in
   * commit order, and a push names how many it brought, not which.
   */
  commits?: PullCommit[] | null;
  /** Quotes a comment into the comment box. */
  onReply?: (login: string | null, body: string) => void;
}) {
  let taken = 0;
  return (
    <div className="flex flex-col gap-2">
      {truncated && (
        <p className="text-muted-foreground text-xs/relaxed">
          This pull request has more history than this view loads. Open it on
          GitHub to read the rest.
        </p>
      )}
      <ol className="flex flex-col">
        {items.map((item) => {
          let pushed: PullCommit[] | undefined;
          if (item.kind === "commits" && commits) {
            pushed = commits.slice(taken, taken + item.count);
            taken += item.count;
          }
          return (
            <Row key={item.id} item={item} pushed={pushed} onReply={onReply} />
          );
        })}
      </ol>
    </div>
  );
}
