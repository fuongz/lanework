import {
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowLeft02Icon,
  CheckmarkCircle02Icon,
  Copy01Icon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  Tick02Icon,
  ViewIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";
import {
  githubLink,
  linkMentions,
} from "#/components/shared/common/github-link";
import { MarkdownBody } from "#/components/shared/common/markdown-body";
import { UserAvatar } from "#/components/shared/common/user-avatar";
import { replyDraft } from "#/components/shared/pulls/github-comment";
import { MergeControl } from "#/components/shared/pulls/merge-control";
import { checksLabel, checksTone } from "#/components/shared/pulls/pull-state";
import { Skeleton } from "#/components/ui/skeleton";
import { useProjectKey } from "#/hooks/use-project-key";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { usePulls } from "#/stores/pulls";
import type { PullDetail } from "../../../../shared/git";
import { BaseBranchPicker } from "./base-branch-picker";
import { CommentBox } from "./comment-box";
import { PullActivityList } from "./pull-activity";
import { AgentContributionList, useAgentContribution } from "./pull-agents";

/**
 * What a pull request is, as opposed to what changed in it.
 *
 * The timeline and the checks are read here, not with the pull request. The
 * screen lands on the diff (the `view` search param), so most opens never
 * show this tab, and attaching the read to `openPull` would charge every one
 * of them. `loadActivity` is safe to call on each mount: it skips a read it
 * has already answered.
 */

/** One fact in the summary strip: a quiet label over its value. */
function Fact({
  label,
  icon,
  tone,
  children,
}: {
  label: string;
  icon?: IconSvgElement;
  tone?: string;
  children: ReactNode;
}) {
  return (
    <div className="bg-background flex min-w-0 flex-col gap-1 px-4 py-3">
      <span className="text-muted-foreground text-[11px] font-medium">
        {label}
      </span>
      <span
        className={cn(
          "flex min-w-0 items-center gap-1.5 text-[13px] font-medium",
          tone,
        )}
      >
        {icon && (
          <HugeiconsIcon
            icon={icon}
            className="size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 truncate">{children}</span>
      </span>
    </div>
  );
}

/** The chip's frame: tinted in the accent the user picked in Appearance. */
const CHIP =
  "bg-accent-brand/10 text-accent-brand inline-flex h-6 max-w-64 min-w-0 items-center rounded-md font-mono text-[11.5px]";

/** The hairline between a chip's name and its button. */
function ChipDivider() {
  return (
    <span
      aria-hidden="true"
      className="bg-accent-brand/25 h-3.5 w-px shrink-0"
    />
  );
}

/**
 * The branch a pull request comes from, with a button that copies its name:
 * the next thing someone does with it is check it out.
 */
function HeadChip({ name }: { name: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <span className={CHIP}>
      <span className="truncate px-1.5" title={name}>
        {name}
      </span>
      <ChipDivider />
      <button
        type="button"
        aria-label={copied ? "Branch name copied" : `Copy “${name}”`}
        title={copied ? "Copied" : "Copy branch name"}
        onClick={() => {
          void navigator.clipboard
            .writeText(name)
            .then(() => setCopied(true))
            .catch(() => {
              // Refused: the icon not turning into a tick already says so.
            });
        }}
        className="hover:bg-accent-brand/15 focus-visible:outline-ring grid h-full w-6 shrink-0 place-items-center rounded-r-md outline-none transition-colors focus-visible:outline-2"
      >
        <HugeiconsIcon
          icon={copied ? Tick02Icon : Copy01Icon}
          className="size-3.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </button>
    </span>
  );
}

/**
 * The branch a pull request goes into; while it is open, with a chevron that
 * switches it to another branch.
 */
function BaseChip({
  name,
  head,
  slug,
  number,
  editable,
}: {
  name: string;
  head: string;
  slug: string | null;
  number: number;
  editable: boolean;
}) {
  return (
    <span className={CHIP}>
      <span className="truncate px-1.5" title={name}>
        {name}
      </span>
      {editable && slug && (
        <>
          <ChipDivider />
          <BaseBranchPicker
            slug={slug}
            number={number}
            base={name}
            head={head}
          />
        </>
      )}
    </span>
  );
}

/**
 * One foldable section: a chevron, its title and a count.
 *
 * Open by default and not remembered between pull requests. A remembered
 * fold hides a new pull request's description with no hint why.
 */
function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="flex flex-col gap-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="hover:text-foreground text-foreground/90 -ml-1 flex items-center gap-1.5 self-start rounded-md px-1 py-0.5 text-[13px] font-semibold"
      >
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          className={cn(
            "text-muted-foreground size-3.5 transition-transform duration-150",
            !open && "-rotate-90",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
        {title}
        {count !== undefined && (
          <span className="bg-foreground/[0.06] text-muted-foreground rounded-full px-1.5 text-[11px] font-medium tabular-nums">
            {count}
          </span>
        )}
      </button>
      {open && children}
    </section>
  );
}

/** The pull request's state, in the same vocabulary the list uses. */
function stateMark(detail: PullDetail) {
  const { pull } = detail;
  if (pull.state === "merged")
    return {
      icon: GitMergeIcon,
      label: "Merged",
      pill: "bg-violet-600 text-white dark:bg-violet-500",
    };
  if (pull.state === "closed")
    return {
      icon: GitPullRequestClosedIcon,
      label: "Closed",
      pill: "bg-rose-600 text-white dark:bg-rose-500",
    };
  if (pull.draft)
    return {
      icon: GitPullRequestDraftIcon,
      label: "Draft",
      pill: "bg-foreground/[0.08] text-muted-foreground",
    };
  return {
    icon: GitPullRequestIcon,
    label: "Open",
    pill: "bg-emerald-600 text-white dark:bg-emerald-500",
  };
}

/** Where review stands, as the strip says it. */
function reviewFact(decision: string | null): {
  label: string;
  icon: IconSvgElement;
  tone: string;
} {
  if (decision === "APPROVED")
    return {
      label: "Approved",
      icon: CheckmarkCircle02Icon,
      tone: "text-emerald-600 dark:text-emerald-400",
    };
  if (decision === "CHANGES_REQUESTED")
    return {
      label: "Changes requested",
      icon: AlertCircleIcon,
      tone: "text-amber-600 dark:text-amber-400",
    };
  if (decision === "REVIEW_REQUIRED")
    return {
      label: "Review required",
      icon: ViewIcon,
      tone: "text-foreground",
    };
  return { label: "No reviews", icon: ViewIcon, tone: "text-muted-foreground" };
}

export function PullSummary({ detail }: { detail: PullDetail }) {
  const { pull } = detail;
  const mark = stateMark(detail);
  const opened = relativeTime(pull.createdAt, Date.now());
  const review = reviewFact(pull.reviewDecision);
  const activity = usePulls((state) => state.activity);
  const loading = usePulls((state) => state.activityLoading);
  const error = usePulls((state) => state.activityError);
  const loadActivity = usePulls((state) => state.loadActivity);
  const slug = usePulls((state) => state.slug);
  const project = useProjectKey(slug ?? undefined);
  // Read by `useAgentContribution` already; the Activity lists them under
  // each push.
  const commits = usePulls((state) => state.commits);
  const contribution = useAgentContribution(project, detail);
  // Tagged with its pull request: the summary stays mounted across a switch,
  // and a quote from one must not land in the next one's box.
  const [reply, setReply] = useState<{
    number: number;
    text: string;
    at: number;
  } | null>(null);

  useEffect(() => {
    void loadActivity(pull.number);
  }, [loadActivity, pull.number]);

  // NOTE: Only when it is this pull request's. The store keeps one activity,
  // and it survives a switch until the next read lands; drawing it meanwhile
  // would put one pull request's history under another's title.
  const mine = activity?.number === pull.number ? activity : null;
  const checks = mine?.checks ?? null;
  const verb =
    pull.state === "merged"
      ? "merged into"
      : pull.state === "closed"
        ? "wanted to merge into"
        : "wants to merge into";

  return (
    // This pane scrolls, unlike the diff: the diff virtualizes and owns its
    // viewport, while a description is prose that needs room to overflow.
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-8 px-8 py-8">
        <header className="flex flex-col gap-3">
          <h1 className="text-[22px] leading-snug font-semibold tracking-tight text-balance">
            {pull.title}{" "}
            <span className="text-muted-foreground font-normal tabular-nums">
              #{pull.number}
            </span>
          </h1>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 gap-y-2 text-[13px]">
            <span
              className={cn(
                "mr-1 inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-medium",
                mark.pill,
              )}
            >
              <HugeiconsIcon
                icon={mark.icon}
                className="size-3.5"
                strokeWidth={2}
                aria-hidden="true"
              />
              {mark.label}
            </span>
            {pull.author && (
              <span className="text-foreground inline-flex items-center gap-1.5 font-medium">
                <UserAvatar
                  src={pull.author.avatarUrl}
                  seed={pull.author.login}
                  className="size-4"
                />
                {pull.author.login}
              </span>
            )}
            <span>{verb}</span>
            {/* One unit: wrapping between the chips would strand the arrow
                at a line's end. */}
            <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
              <BaseChip
                name={pull.baseRef}
                head={pull.headRef}
                slug={slug}
                number={pull.number}
                editable={pull.state === "open"}
              />
              <HugeiconsIcon
                icon={ArrowLeft02Icon}
                className="size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-label="from"
              />
              <HeadChip name={pull.headRef} />
            </span>
            {opened && <span className="ml-1">opened {opened}</span>}
          </div>
        </header>

        {/* The four things someone checks before reading further, side by
            side in one strip rather than a label column down the page. */}
        {/* Four across when the pane has room, two by two when it does not;
            the lines between cells are the grid's gap over the border tint,
            so they stay right in either shape. */}
        <div className="@container overflow-hidden rounded-xl border">
          <div className="bg-border grid grid-cols-2 gap-px @2xl:grid-cols-4">
            <Fact label="Review" icon={review.icon} tone={review.tone}>
              {review.label}
            </Fact>
            <Fact
              label="Checks"
              icon={checks?.state ? CheckmarkCircle02Icon : undefined}
              tone={
                checks?.state
                  ? checksTone(checks.state)
                  : "text-muted-foreground"
              }
            >
              {mine === null
                ? error !== null
                  ? "Unavailable"
                  : "Reading…"
                : (checksLabel(checks?.state ?? null) ?? "None")}
            </Fact>
            <Fact label="Changes">
              <span className="font-mono text-[12.5px] tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">
                  +{pull.additions.toLocaleString()}
                </span>{" "}
                <span className="text-rose-600 dark:text-rose-400">
                  −{pull.deletions.toLocaleString()}
                </span>
              </span>
            </Fact>
            <Fact label="Files">
              <span className="tabular-nums">
                {pull.changedFiles.toLocaleString()}{" "}
                {pull.changedFiles === 1 ? "file" : "files"}
              </span>
            </Fact>
          </div>
        </div>

        <Section title="Description">
          {/* `MarkdownBody` draws its own empty state for a blank body, the
              same one the board's cards use. */}
          <div className="rounded-xl border px-4 py-3 text-[13px] [&>div>:first-child]:mt-0">
            <MarkdownBody
              source={linkMentions(detail.body)}
              link={githubLink}
            />
          </div>
        </Section>

        {/* No section while reading or when no agent wrote a file: an empty
            one would read as "agents wrote none", which a shell edit could
            contradict (FE-171). */}
        {slug && contribution.rows && contribution.rows.length > 0 && (
          <Section title="Agent contribution" count={contribution.rows.length}>
            <AgentContributionList
              slug={slug}
              rows={contribution.rows}
              partial={contribution.partial}
            />
          </Section>
        )}

        {/* A failed read is reported as a failure, in place of the sections
            it would have filled. "No CI checks" and "I could not ask GitHub"
            look identical when both are drawn as nothing; `PullsView.stale`
            exists for the same reason. */}
        {error !== null ? (
          <p className="text-destructive text-xs/relaxed">{error}</p>
        ) : mine === null ? (
          <div className="flex flex-col gap-2" aria-busy={loading}>
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : (
          <Section title="Activity" count={mine.items.length}>
            <PullActivityList
              items={mine.items}
              truncated={mine.truncated}
              commits={commits}
              onReply={(login, body) =>
                setReply({
                  number: pull.number,
                  text: replyDraft(login, body),
                  at: Date.now(),
                })
              }
            />
          </Section>
        )}
        {pull.state === "open" && (
          <section
            aria-label="Merge pull request"
            className="rounded-xl border p-4"
          >
            <MergeControl key={pull.number} detail={detail} />
          </section>
        )}
        <CommentBox
          key={pull.number}
          number={pull.number}
          reply={reply?.number === pull.number ? reply : null}
        />
      </div>
    </div>
  );
}
