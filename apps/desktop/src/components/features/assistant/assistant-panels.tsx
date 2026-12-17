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
import { type ReactNode, useState } from "react";
import type { ActivityEntry } from "#/../shared/assistant";
import {
  LinkedText,
  type LinkRenderer,
} from "#/components/shared/common/markdown-body";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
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
 * - {@link AssistantUpdates}: a chip in its header, "N updates", whose
 *   popover lists what was done since the user last looked. Opening it is
 *   looking: no Dismiss.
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
}: {
  project: string;
  slug: string;
}) {
  const entries = useActivity(project);
  // When the user last looked: read once per mount, moved on when they open
  // the popover, so the count goes to zero as they read.
  const [since, setSince] = useState(() => lastAssistantVisit(project));
  const [open, setOpen] = useState(false);
  const fresh =
    !entries || since === null
      ? (entries ?? [])
      : entries.filter((entry) => entry.at > since);
  // The list shown stays what was new when it opened, even as the count
  // goes to zero on close.
  const [shown, setShown] = useState<ActivityEntry[]>([]);
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setShown(fresh.length ? fresh : (entries ?? []).slice(0, 10));
      return;
    }
    markAssistantVisit(project);
    setSince(Date.now());
  };
  if (fresh.length === 0 && !open) return null;
  const label = fresh.length === 1 ? "1 update" : `${fresh.length} updates`;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  aria-label={`${label} while you were away`}
                  className="hover:bg-foreground/[0.06] text-foreground flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors"
                >
                  <span
                    aria-hidden="true"
                    className="bg-primary size-1.5 rounded-full"
                  />
                  {fresh.length ? label : "Updates"}
                </button>
              }
            />
          }
        />
        <TooltipContent>What was done while you were away</TooltipContent>
      </Tooltip>
      <PopoverContent
        variant="menu"
        align="end"
        sideOffset={6}
        className="flex max-h-[min(480px,70vh,var(--available-height))] w-[420px] max-w-[420px] flex-col gap-1 p-2"
      >
        <h2 className="text-muted-foreground px-1.5 pt-1 pb-0.5 text-xs font-medium">
          While you were away
        </h2>
        <AwayList
          entries={shown}
          slug={slug}
          onOpened={() => onOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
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
      <li className="text-muted-foreground px-3 py-2 text-[13px]">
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
              className="hover:bg-foreground/[0.03] focus-visible:ring-accent-brand flex h-8 w-full min-w-0 items-center gap-2.5 px-3 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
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

/** What the Assistant and its conductors did since the user last looked. */
function AwayList({
  entries,
  slug,
  onOpened,
}: {
  entries: ActivityEntry[];
  slug: string;
  /** A row was followed: the popover closes. */
  onOpened: () => void;
}) {
  const navigate = useNavigate();
  const now = useClock();

  const open = (entry: ActivityEntry) => {
    const ref = entry.ref;
    if (!ref) return;
    onOpened();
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

  if (entries.length === 0)
    return (
      <p className="text-muted-foreground px-1.5 py-2 text-xs">
        Nothing new since you last looked.
      </p>
    );
  return (
    <ul className="flex min-h-0 flex-col overflow-y-auto">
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
            <span className="min-w-0 flex-1 text-[13px] leading-5">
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
        const row =
          "flex w-full items-start gap-2.5 rounded-md px-1.5 py-1.5 text-left";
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
    </ul>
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
