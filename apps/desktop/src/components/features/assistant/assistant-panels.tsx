import {
  ArrowRight02Icon,
  BubbleChatIcon,
  Cancel01Icon,
  CheckListIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  GitCommitIcon,
  GitPullRequestIcon,
  Moon02Icon,
  Notification03Icon,
  PauseIcon,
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
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type ActivityEntry,
  type AttentionItem,
  type AttentionKind,
  type AttentionPayload,
  isLockedAction,
} from "#/../shared/assistant";
import type { PermissionRule } from "#/../shared/permissions";
import {
  LinkedText,
  type LinkRenderer,
} from "#/components/shared/common/markdown-body";
import { Button } from "#/components/ui/button";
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
import { ipcMessage } from "#/lib/ipc-error";
import { canBeRule, draftProblem, suggestRule } from "#/lib/permission-rules";
import { parsePullSearch } from "#/lib/pull-search";
import { shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import {
  lastAssistantVisit,
  markAssistantVisit,
  useActivity,
  useAssistantStore,
  useAttention,
} from "#/stores/assistant";

const CHAT = "/w/$slug/agents/chat/$conversation" as const;

/** How many approval cards show before "N more waiting". */
const STACK_ROWS = 2;

const KIND_ICON: Record<AttentionKind, IconSvgElement> = {
  permission: Shield01Icon,
  proposal: UserGroupIcon,
  chain_wait: PauseIcon,
  card_review: CheckListIcon,
  pull_request: GitPullRequestIcon,
  session_waiting: BubbleChatIcon,
  notification: Notification03Icon,
};

const CHAIN_REASON: Record<
  Extract<AttentionPayload, { kind: "chain_wait" }>["reason"],
  string
> = {
  paid_step: "The next step spends credits.",
  check: "A check needs your call.",
  rounds: "It used all its rounds.",
  repeated: "Its check fails as often as the round before.",
};

/** An attention item that asks for a call above the prompt (FE-232/D1). */
type PromptAsk = AttentionItem & {
  payload: Exclude<AttentionPayload, { kind: "notification" }>;
};

/** The line under an item's title: what it is about. */
function detailOf(payload: PromptAsk["payload"]): string {
  switch (payload.kind) {
    case "permission":
      return payload.summary;
    case "proposal":
      return payload.summary;
    case "chain_wait":
      return payload.step
        ? `${CHAIN_REASON[payload.reason]} Step: ${payload.step}.`
        : CHAIN_REASON[payload.reason];
    case "card_review":
      return `${payload.card} is in ${payload.lane}.`;
    case "pull_request":
      return `${payload.repo} #${payload.number}`;
    case "session_waiting":
      return payload.question ?? "A session waits for your reply.";
  }
}

/**
 * The Assistant's extras (FE-206), drawn by the conversation view of the
 * Assistant's own chat only:
 *
 * - {@link AssistantUpdates}: a chip in its header, "N updates", whose
 *   popover lists what was done since the user last looked. Opening it is
 *   looking: no Dismiss.
 * - {@link AssistantAttention}: what waits on the user, as approval cards
 *   above the prompt, where a permission card stands too.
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

export function AssistantAttention({
  project,
  slug,
  except,
}: {
  project: string;
  slug: string;
  /**
   * The conversation on screen: its own requests are asked by its own
   * permission card right below, so they are not asked twice.
   */
  except?: string;
}) {
  const all = useAttention(project);
  const items = useMemo(
    () =>
      all?.filter(
        (item): item is PromptAsk =>
          // FE-232/D1: Inbox notifications stay in Needs you, Inbox and the
          // island, never as cards above the prompt.
          item.payload.kind !== "notification" &&
          !(
            except &&
            (item.payload.kind === "permission" ||
              item.payload.kind === "session_waiting") &&
            item.payload.conversation === except
          ),
      ),
    [all, except],
  );
  const error = useAssistantStore(
    (state) => state.errors[`attention:${project}`],
  );
  const [expanded, setExpanded] = useState(false);
  const waiting = items ?? [];
  if (waiting.length === 0)
    return error ? (
      <p role="alert" className="text-destructive px-1 text-xs">
        {error}
      </p>
    ) : null;
  return (
    <AttentionList
      items={expanded ? waiting : waiting.slice(0, STACK_ROWS)}
      more={expanded ? 0 : waiting.length - STACK_ROWS}
      onMore={() => setExpanded(true)}
      project={project}
      slug={slug}
    />
  );
}

/**
 * "Needs you" in the chat's details panel (FE-206): what waits on the user
 * anywhere in the project, one row each, as a menu the panel opens as a page
 * of its own. A row opens where it is answered; the approval cards above the
 * Assistant's prompt answer it in place.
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
  const navigate = useNavigate();
  const now = useClock();
  const open = (item: AttentionItem) => {
    const { payload } = item;
    switch (payload.kind) {
      case "permission":
      case "session_waiting":
      case "proposal":
        void navigate({
          to: CHAT,
          params: { slug, conversation: payload.conversation },
        });
        return;
      case "chain_wait":
        void navigate({
          to: CHAT,
          params: { slug, conversation: payload.conductorConversation },
        });
        return;
      case "card_review":
        void navigate({
          to: "/w/$slug/issues/$taskId",
          params: { slug, taskId: payload.card },
        });
        return;
      case "pull_request":
        void navigate({
          to: "/w/$slug/inbox/pulls/$number",
          params: { slug, number: String(payload.number) },
          search: parsePullSearch({}),
        });
        return;
      case "notification":
        if (payload.route) void navigate({ to: payload.route });
        return;
    }
  };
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

/** What waits on the user: one approval card per item, oldest first. */
function AttentionList({
  items,
  more,
  onMore,
  project,
  slug,
}: {
  items: PromptAsk[];
  /** How many more wait beyond `items`; 0 for none. */
  more: number;
  onMore: () => void;
  project: string;
  slug: string;
}) {
  const now = useClock();
  return (
    <section
      aria-label="Waiting on you"
      className="flex max-h-[40vh] flex-col gap-1.5 overflow-y-auto"
    >
      <ul className="flex flex-col gap-1.5">
        {items.map((item) => (
          <AttentionCard
            key={item.id}
            item={item}
            project={project}
            slug={slug}
            now={now}
          />
        ))}
      </ul>
      {more > 0 && (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={onMore}
        >
          {more === 1 ? "1 more waiting" : `${more} more waiting`}
        </Button>
      )}
    </section>
  );
}

function AttentionCard({
  item,
  project,
  slug,
  now,
}: {
  item: PromptAsk;
  project: string;
  slug: string;
  now: number;
}) {
  const navigate = useNavigate();
  const resolve = useAssistantStore((state) => state.resolve);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const { payload } = item;

  const answer = async (
    decision: "approve" | "deny",
    before?: () => Promise<void>,
  ) => {
    setBusy(true);
    setError(null);
    let failure: string | null;
    try {
      await before?.();
      failure = await resolve(project, { id: item.id, decision });
    } catch (caught) {
      failure = ipcMessage(caught, "Could not answer it.");
    }
    // Answered, the card leaves the list; a failure keeps it here.
    if (!mounted.current) return;
    setBusy(false);
    setError(failure);
  };

  /** "Always allow": a project Allow rule for the request, then Allow. */
  const always = async () => {
    if (payload.kind !== "permission") return;
    const surface = window.desktop?.permissions;
    if (!surface) throw new Error("Rules cannot be saved in this window.");
    const draft = suggestRule(payload.tool, payload.input);
    const problem = draftProblem(draft);
    if (problem) throw new Error(problem);
    const rule: PermissionRule = {
      id: `rule-${crypto.randomUUID()}`,
      effect: "allow",
      tool: draft.tool.trim(),
      ...(draft.pattern.trim() ? { pattern: draft.pattern.trim() } : {}),
      createdAt: new Date().toISOString(),
    };
    await surface.save(project, rule);
  };

  const openChat = (conversation: string) =>
    void navigate({ to: CHAT, params: { slug, conversation } });

  let actions: ReactNode;
  switch (payload.kind) {
    case "permission": {
      // A locked row is asked every time: no rule may answer it.
      const canAlways =
        canBeRule(payload.tool) &&
        !(payload.action && isLockedAction(payload.action));
      actions = (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void answer("deny")}
          >
            Deny
          </Button>
          {canAlways && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void answer("approve", always)}
            >
              Always allow
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void answer("approve")}
          >
            Allow once
          </Button>
        </>
      );
      break;
    }
    case "proposal":
      actions = (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void answer("deny")}
          >
            Dismiss
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => openChat(payload.conversation)}
          >
            Open
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void answer("approve")}
          >
            Approve
          </Button>
        </>
      );
      break;
    case "chain_wait":
      actions = (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void answer("deny")}
          >
            Stop
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void answer("approve")}
          >
            Continue
          </Button>
        </>
      );
      break;
    case "card_review":
      actions = (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void navigate({
              to: "/w/$slug/issues/$taskId",
              params: { slug, taskId: payload.card },
            })
          }
        >
          Open
        </Button>
      );
      break;
    case "pull_request":
      actions = (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void navigate({
              to: "/w/$slug/inbox/pulls/$number",
              params: { slug, number: String(payload.number) },
              search: parsePullSearch({}),
            })
          }
        >
          Open
        </Button>
      );
      break;
    case "session_waiting":
      actions = (
        <Button
          size="sm"
          variant="outline"
          onClick={() => openChat(payload.conversation)}
        >
          Open
        </Button>
      );
      break;
  }

  const age = shortAge(new Date(item.createdAt).toISOString(), now);
  return (
    <li className="bg-background flex items-start gap-3 rounded-xl border px-3.5 py-3 shadow-xs">
      <HugeiconsIcon
        icon={KIND_ICON[item.kind]}
        className="text-muted-foreground mt-0.5 size-4 shrink-0"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13px] font-medium">{item.title}</span>
          {age && (
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              {age}
            </span>
          )}
        </div>
        <p className="text-muted-foreground line-clamp-2 text-xs leading-relaxed">
          {detailOf(payload)}
        </p>
        {payload.kind === "permission" && payload.input && (
          <code className="bg-foreground/[0.04] text-muted-foreground mt-1 line-clamp-2 rounded px-1.5 py-1 font-mono text-[11px] break-all">
            {payload.input}
          </code>
        )}
        {error && (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1 self-center">
        {actions}
      </div>
    </li>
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
