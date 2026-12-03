import {
  Delete02Icon,
  Link01Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import {
  githubLink,
  linkMentions,
} from "#/components/shared/common/github-link";
import { MarkdownBody } from "#/components/shared/common/markdown-body";
import { UserAvatar } from "#/components/shared/common/user-avatar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import type {
  CommentMeta,
  Reaction,
  ReactionCount,
} from "../../../../shared/git";
import { CommentReactions, toggledReactions } from "./github-comment.reactions";

/** A write's answer: the failure, ready to show, or nothing. */
type Outcome = Promise<{ error?: string }>;

/**
 * What can be done to a comment on GitHub, and the writes that do it.
 *
 * `onDelete` is left out for a review: GitHub never deletes a submitted one.
 */
export interface GitHubCommentActions {
  meta: CommentMeta;
  onReact: (content: Reaction, on: boolean) => Outcome;
  onEdit: (body: string) => Outcome;
  onDelete?: () => Outcome;
}

/** The footer's separator: a hairline, never "·". */
function Hairline() {
  return <span aria-hidden="true" className="bg-border h-3 w-px" />;
}

/**
 * The text field a comment is edited in, framed like the comment box
 * ({@link ComposerCard}'s outline) with Cancel and Save.
 *
 * ⌘/Ctrl+Enter saves, Esc cancels. A failed save keeps the text and says why.
 */
function EditField({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (body: string) => Outcome;
  onCancel: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const box = field.current;
    if (!box) return;
    box.focus();
    box.selectionStart = box.selectionEnd = box.value.length;
  }, []);

  const ready = body.trim() !== "" && body !== initial && !saving;
  const save = () => {
    if (!ready) return;
    setSaving(true);
    setError(null);
    void onSave(body).then((result) => {
      setSaving(false);
      if (result.error) setError(result.error);
    });
  };

  return (
    <div className="mt-1 flex flex-col gap-2">
      <div className="border-sidebar-border focus-within:border-accent-brand rounded-xl border px-3 pt-2.5 pb-2 transition-colors">
        <textarea
          ref={field}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              save();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
            }
          }}
          rows={2}
          aria-label="Edit comment"
          className="placeholder:text-muted-foreground field-sizing-content max-h-96 min-h-12 w-full resize-none bg-transparent text-[13px] outline-none"
        />
        <div className="flex items-center justify-end gap-1.5">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" disabled={!ready} onClick={save}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-destructive text-xs/relaxed">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The `…` beside the name: Copy link, and Edit and Delete where GitHub lets
 * the viewer. Faded until the comment is hovered or holds focus, so a thread
 * reads quietly; it stays in the tab order all along.
 */
function CommentMenu({
  url,
  canEdit,
  canDelete,
  onEdit,
  onDelete,
}: {
  url: string;
  canEdit: boolean;
  canDelete: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!url && !canEdit && !canDelete) return null;
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1.5">
      {/* The menu closes on the click, so the confirmation lives here. */}
      <span
        aria-live="polite"
        className="text-muted-foreground flex items-center gap-1 text-xs"
      >
        {copied && (
          <>
            <HugeiconsIcon
              icon={Tick02Icon}
              className="size-3.5 text-emerald-600 dark:text-emerald-400"
              strokeWidth={2}
              aria-hidden="true"
            />
            Link copied
          </>
        )}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label="Comment actions"
              className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] focus-visible:outline-ring grid size-6 place-items-center rounded-md opacity-0 transition-[opacity,background-color,color] outline-none group-focus-within/comment:opacity-100 group-hover/comment:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 aria-expanded:opacity-100"
            >
              <HugeiconsIcon
                icon={MoreHorizontalIcon}
                className="size-4"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          }
        />
        <DropdownMenuContent align="end" className="w-max min-w-36">
          {url && (
            <DropdownMenuItem
              onClick={() => {
                void navigator.clipboard
                  .writeText(url)
                  .then(() => setCopied(true))
                  .catch(() => {
                    // Refused: no "Link copied" already says so.
                  });
              }}
            >
              <HugeiconsIcon icon={Link01Icon} strokeWidth={1.8} />
              Copy link
            </DropdownMenuItem>
          )}
          {canEdit && (
            <DropdownMenuItem onClick={onEdit}>
              <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={1.8} />
              Edit
            </DropdownMenuItem>
          )}
          {canDelete && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <HugeiconsIcon icon={Delete02Icon} strokeWidth={1.8} />
                Delete…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * One comment someone wrote on GitHub, as a thread reads: their picture, their
 * name (and a review's verdict), the words as plain prose rather than a boxed
 * card, then a quiet line with reactions, Reply and when.
 *
 * - Shared by a pull request's Activity and a GitHub issue's comments, so
 *   both read as one conversation style. Parts of the last line sit apart by
 *   a hairline, never by "·".
 * - With `actions`, the comment takes reactions, and a `…` menu beside the
 *   name copies its link and edits or deletes it where GitHub allows.
 * - A reaction shows at once and is put right by GitHub's answer; a failed
 *   write says why under the footer.
 */
export function GitHubComment({
  login,
  avatarUrl,
  at,
  body,
  verdict,
  onReply,
  actions,
}: {
  /** GitHub's login, or null for a deleted account ("ghost"). */
  login: string | null;
  avatarUrl?: string | null;
  at: string;
  body: string;
  /** A review's verdict in words and its tone, beside the name. */
  verdict?: { label: string; tone: string };
  /** Quotes this comment into the reply box; no Reply without one. */
  onReply?: () => void;
  actions?: GitHubCommentActions;
}) {
  const who = login ?? "ghost";
  const stamp = new Date(at);
  const valid = !Number.isNaN(stamp.getTime());
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The reactions as the viewer's click left them, until GitHub answers.
  const [pending, setPending] = useState<ReactionCount[] | null>(null);
  const reactions = pending ?? actions?.meta.reactions ?? [];
  const canEdit = Boolean(actions?.meta.viewerCanEdit);
  const canDelete = Boolean(actions?.meta.viewerCanDelete && actions.onDelete);

  const react = (content: Reaction, on: boolean) => {
    if (!actions || pending) return;
    setError(null);
    setPending(toggledReactions(reactions, content, on));
    void actions.onReact(content, on).then((result) => {
      setPending(null);
      if (result.error) setError(result.error);
    });
  };

  return (
    <div className="group/comment flex min-w-0 gap-3">
      <UserAvatar
        src={avatarUrl}
        seed={who}
        title={who}
        className="size-7 shrink-0"
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-7 min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-semibold">{who}</span>
          {verdict && (
            <span
              className={cn(
                "shrink-0 rounded-full bg-current/10 px-2 text-[11px] leading-5 font-medium",
                verdict.tone,
              )}
            >
              {verdict.label}
            </span>
          )}
          {actions && (
            <CommentMenu
              url={actions.meta.url}
              canEdit={canEdit && !editing}
              canDelete={canDelete}
              onEdit={() => {
                setError(null);
                setEditing(true);
              }}
              onDelete={() => setConfirming(true)}
            />
          )}
        </div>
        {editing && actions ? (
          <EditField
            initial={body}
            onCancel={() => setEditing(false)}
            onSave={async (next) => {
              const result = await actions.onEdit(next);
              if (!result.error) setEditing(false);
              return result;
            }}
          />
        ) : (
          <div className="text-[13px]">
            {/* Elements, never HTML (see `lib/markdown`): this is text other
                people wrote, arriving in a web origin. */}
            <MarkdownBody
              source={linkMentions(body)}
              link={githubLink}
              empty="No text."
            />
          </div>
        )}
        <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-2 text-xs">
          {actions && (
            <>
              <CommentReactions reactions={reactions} onToggle={react} />
              {(onReply || valid) && <Hairline />}
            </>
          )}
          {onReply && (
            <>
              <button
                type="button"
                onClick={onReply}
                className="hover:text-foreground focus-visible:outline-ring -mx-1 rounded px-1 font-medium transition-colors outline-none focus-visible:outline-2"
              >
                Reply
              </button>
              {valid && <Hairline />}
            </>
          )}
          {valid && (
            <time dateTime={stamp.toISOString()} title={stamp.toString()}>
              {relativeTime(at, Date.now())}
            </time>
          )}
        </div>
        {error && (
          <p role="alert" className="text-destructive mt-1 text-xs/relaxed">
            {error}
          </p>
        )}
      </div>

      {actions?.onDelete && (
        <AlertDialog
          open={confirming}
          onOpenChange={(open) => !open && !deleting && setConfirming(false)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this comment?</AlertDialogTitle>
              <AlertDialogDescription>
                It is deleted on GitHub for everyone, with its reactions. This
                cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                // Every destructive confirmation in this app carries this
                // `border-0` (see `projects-section.tsx`).
                className="border-0"
                disabled={deleting}
                onClick={() => {
                  const remove = actions.onDelete;
                  if (!remove) return;
                  setDeleting(true);
                  setError(null);
                  void remove().then((result) => {
                    setDeleting(false);
                    setConfirming(false);
                    // On success the comment leaves the list with this.
                    if (result.error) setError(result.error);
                  });
                }}
              >
                {deleting ? "Deleting…" : "Delete comment"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

/**
 * What Reply puts in the comment box: the comment quoted, as GitHub's "Quote
 * reply" does, then a mention of who wrote it.
 */
export function replyDraft(login: string | null, body: string): string {
  const quoted = body
    .trim()
    .split("\n")
    .slice(0, 8)
    .map((line) => `> ${line}`)
    .join("\n");
  return `${quoted ? `${quoted}\n\n` : ""}${login ? `@${login} ` : ""}`;
}
