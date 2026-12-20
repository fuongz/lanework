import {
  ArrowRight02Icon,
  BubbleChatIcon,
  Cancel01Icon,
  CheckListIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  GitCommitIcon,
  Moon02Icon,
  PencilEdit02Icon,
  PlayIcon,
  Refresh01Icon,
  Shield01Icon,
  StopIcon,
  Sun03Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import type { ActivityEntry } from "#/../shared/assistant";
import {
  LinkedText,
  type LinkRenderer,
} from "#/components/shared/common/markdown-body";
import { useClock } from "#/hooks/use-clock";
import { shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import {
  lastAssistantVisit,
  markAssistantVisit,
  useActivity,
  useAttention,
} from "#/stores/assistant";
import { KIND_ICON, useOpenAttention } from "./assistant-panels.attention";

const CHAT = "/w/$slug/agents/chat/$conversation" as const;

/**
 * The Assistant's extras (FE-206), drawn by the conversation view of the
 * Assistant's own chat only:
 *
 * - {@link AssistantUpdates}: "Updates" in the details panel's Assistant
 *   tab, under Needs you: what was done since the user last looked. Showing
 *   it is looking: no Dismiss.
 *
 * What waits on the user stands above the prompt as the "Waiting on you"
 * strip (`assistant-strip.tsx`).
 *
 * Day dividers are drawn by the conversation view itself, from the wrap's
 * day markers (`conversation-view.days.tsx`).
 */
export function AssistantUpdates({
  project,
  slug,
  frame,
}: {
  project: string;
  slug: string;
  /** Draws the group around the rows, as {@link AssistantNeedsYou}'s. */
  frame: (count: number, rows: ReactNode) => ReactNode;
}) {
  const entries = useActivity(project);
  // When the user last looked: read once per mount, so the list stays what
  // was new while the panel is up. The visit is marked when it goes away.
  const [since] = useState(() => lastAssistantVisit(project));
  useEffect(() => () => markAssistantVisit(project), [project]);
  const fresh =
    !entries || since === null
      ? (entries ?? [])
      : entries.filter((entry) => entry.at > since);
  // Nothing new: the latest ten, so the section is never a blank.
  const shown = fresh.length ? fresh : (entries ?? []).slice(0, 10);
  return frame(
    shown.length,
    shown.length === 0 ? (
      <li className="text-muted-foreground px-3 py-2 text-[length:calc(13px*var(--lw-font-scale,1))]">
        Nothing new.
      </li>
    ) : (
      <AwayRows entries={shown} slug={slug} />
    ),
  );
}

/**
 * "Needs you" in the chat's details panel (FE-206): what waits on the user
 * anywhere in the project, one row each, as a menu the panel opens as a page
 * of its own. A row opens where it is answered; the strip above the
 * Assistant's prompt answers it in place.
 *
 * `frame` draws the group around the rows, as the panel's own blocks are
 * drawn (`LeadRuns`): this file never imports the panel.
 */
export function AssistantNeedsYou({
  project,
  slug,
  frame,
}: {
  project: string;
  slug: string;
  frame: (count: number, rows: ReactNode) => ReactNode;
}) {
  const items = useAttention(project) ?? [];
  const now = useClock();
  const open = useOpenAttention(slug);
  return frame(
    items.length,
    items.length === 0 ? (
      <li className="text-muted-foreground px-3 py-2 text-[length:calc(13px*var(--lw-font-scale,1))]">
        Nothing waits on you.
      </li>
    ) : (
      items.map((item) => {
        const age = shortAge(new Date(item.createdAt).toISOString(), now);
        return (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => open(item)}
              className="hover:bg-foreground/[0.03] focus-visible:ring-accent-brand flex h-8 w-full min-w-0 items-center gap-2.5 px-3 text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none focus-visible:ring-2 focus-visible:ring-inset"
            >
              <HugeiconsIcon
                icon={KIND_ICON[item.kind]}
                className="text-muted-foreground/80 size-4 shrink-0"
                strokeWidth={1.6}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
              {age && (
                <span className="text-muted-foreground/80 shrink-0 text-xs tabular-nums">
                  {age}
                </span>
              )}
            </button>
          </li>
        );
      })
    ),
  );
}

/** The verb and mark of one activity row: what kind of thing was done. */
const ACTIVITY_LOOK: Record<
  ActivityEntry["kind"],
  { verb: string; icon: IconSvgElement }
> = {
  delegated: { verb: "Handed off", icon: ArrowRight02Icon },
  session_started: { verb: "Started", icon: PlayIcon },
  chain_started: { verb: "Started", icon: PlayIcon },
  proposal: { verb: "Proposed", icon: UserGroupIcon },
  commit: { verb: "Committed", icon: GitCommitIcon },
  push: { verb: "Pushed", icon: GitCommitIcon },
  release: { verb: "Released", icon: GitCommitIcon },
  card_moved: { verb: "Moved", icon: CheckListIcon },
  message: { verb: "Messaged", icon: BubbleChatIcon },
  approved: { verb: "Approved", icon: CheckmarkCircle02Icon },
  denied: { verb: "Declined", icon: Cancel01Icon },
  policy_changed: { verb: "Policy", icon: Shield01Icon },
  brief: { verb: "Brief", icon: Sun03Icon },
  wrap: { verb: "Wrapped up", icon: Moon02Icon },
  reset: { verb: "Reset", icon: Refresh01Icon },
  refresh: { verb: "Wrapped up and started fresh", icon: Refresh01Icon },
  stop: { verb: "Stopped", icon: StopIcon },
  edit: { verb: "Edited", icon: PencilEdit02Icon },
};

/**
 * What the Assistant and its conductors did since the user last looked, one
 * `li` each, for the group's list.
 */
function AwayRows({
  entries,
  slug,
}: {
  entries: ActivityEntry[];
  slug: string;
}) {
  const navigate = useNavigate();
  const now = useClock();

  const open = (entry: ActivityEntry) => {
    const ref = entry.ref;
    if (!ref) return;
    if (ref.conversation)
      void navigate({
        to: CHAT,
        params: { slug, conversation: ref.conversation },
      });
    else if (ref.card)
      void navigate({
        to: "/w/$slug/issues/$taskId",
        params: { slug, taskId: ref.card },
      });
  };

  return (
    <>
      {entries.map((entry, index) => {
        const age = shortAge(new Date(entry.at).toISOString(), now);
        const look = ACTIVITY_LOOK[entry.kind] ?? {
          verb: "",
          icon: Clock01Icon,
        };
        // A routine's brief (FE-234) reads as a short message: its lines and
        // links kept. Links inside it, so the row itself is no button.
        const brief = entry.kind === "brief" && entry.summary.includes("\n");
        const openable =
          !brief && Boolean(entry.ref?.conversation || entry.ref?.card);
        const body = (
          <>
            <HugeiconsIcon
              icon={look.icon}
              className="text-muted-foreground mt-0.5 size-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 text-[length:calc(13px*var(--lw-font-scale,1))] leading-5">
              {look.verb && <span className="font-medium">{look.verb} </span>}
              {brief ? (
                <span className="text-muted-foreground mt-0.5 block break-words whitespace-pre-line">
                  <LinkedText source={entry.summary} link={briefLink} />
                </span>
              ) : (
                <span className="text-muted-foreground">
                  {readable(entry.summary)}
                </span>
              )}
            </span>
            <span className="text-muted-foreground mt-0.5 shrink-0 text-xs tabular-nums">
              {age}
            </span>
          </>
        );
        // Entries carry no id: two alike in one moment are told apart by place.
        const key = `${entry.at}:${entry.kind}:${index}`;
        const row = "flex w-full items-start gap-2.5 px-3 py-1.5 text-left";
        return (
          <li key={key}>
            {openable ? (
              <button
                type="button"
                onClick={() => open(entry)}
                className={cn(
                  row,
                  "hover:bg-foreground/[0.05] transition-colors",
                )}
              >
                {body}
              </button>
            ) : entry.ref?.url && !brief ? (
              <a
                href={entry.ref.url}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  row,
                  "hover:bg-foreground/[0.05] transition-colors",
                )}
              >
                {body}
              </a>
            ) : (
              <div className={row}>{body}</div>
            )}
          </li>
        );
      })}
    </>
  );
}

/** A link in a brief: opens outside, like the chat's. */
const briefLink: LinkRenderer = (span) =>
  span.wiki ? (
    span.raw
  ) : (
    <a
      href={span.href}
      rel="noreferrer noopener"
      onClick={(event) => {
        event.preventDefault();
        void window.desktop?.conversation.openLink(span.href);
      }}
      className="text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
    >
      {span.text}
    </a>
  );

/**
 * An entry's summary without the verb its row already shows: older entries
 * were written as "Approved from the Assistant: …".
 */
function readable(summary: string): string {
  return summary.replace(/^(Approved|Denied) from the Assistant:\s*/, "");
}
