import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type RefObject, useMemo, useRef, useState } from "react";
import {
  ATTENTION_GROUPS,
  type AttentionGroup,
  type AttentionItem,
} from "#/../shared/assistant";
import { Button } from "#/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { useClock } from "#/hooks/use-clock";
import { shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useAssistantStore, useAttention } from "#/stores/assistant";
import {
  detailOf,
  KIND_ICON,
  type PromptAsk,
  useOpenAttention,
} from "./assistant-panels.attention";
import { useReviewCards } from "./assistant-strip.cards";
import { GROUP_LOOK, groupOf, requestOf } from "./assistant-strip.utils";

/**
 * "Waiting on you" (FE-244/D1), pinned above the Assistant chat's prompt,
 * outside what scrolls: one compact row per kind of thing that waits, with
 * its count, and nothing at all when nothing waits. A row opens its items
 * in a popover above it.
 *
 * - A permission answers in the popover, Allow or Deny, as the approval
 *   cards did.
 * - Anything else goes to where it is answered: a question this chat asks
 *   comes back to the dock above the prompt (`onReveal`), the rest open
 *   where they live (`useOpenAttention`).
 * - What the chat draws as a card above the prompt (`docked`, by engine
 *   request) is not counted again here.
 */
export function AssistantStrip({
  project,
  slug,
  conversation,
  docked,
  onReveal,
}: {
  project: string;
  slug: string;
  /** The chat on screen, the Assistant's own. */
  conversation: string;
  /** The engine requests its dock draws as cards right now. */
  docked: ReadonlySet<string>;
  /** Bring one of this chat's own folded questions back to the dock. */
  onReveal: (request: string) => void;
}) {
  const all = useAttention(project);
  const error = useAssistantStore(
    (state) => state.errors[`attention:${project}`],
  );
  const reviewCards = useReviewCards(project, slug);
  const [openGroup, setOpenGroup] = useState<AttentionGroup | null>(null);
  const strip = useRef<HTMLElement>(null);
  const groups = useMemo(() => {
    const byGroup = new Map<AttentionGroup, PromptAsk[]>();
    for (const item of all ?? []) {
      // FE-232/D1: Inbox notifications stay in Needs you, Inbox and the
      // island, never above the prompt.
      if (item.payload.kind === "notification") continue;
      // What the dock draws as a card is not counted again.
      const request = requestOf(item);
      if (
        request &&
        docked.has(request) &&
        item.source.conversation === conversation
      )
        continue;
      const group = groupOf(item);
      byGroup.set(group, [...(byGroup.get(group) ?? []), item as PromptAsk]);
    }
    // Board cards waiting in the review lane count under ship.
    if (reviewCards.length)
      byGroup.set("ship", [...(byGroup.get("ship") ?? []), ...reviewCards]);
    return ATTENTION_GROUPS.flatMap((group) => {
      const items = byGroup.get(group);
      return items?.length ? [{ group, items }] : [];
    });
  }, [all, docked, conversation, reviewCards]);

  if (groups.length === 0)
    return error ? (
      <p
        role="alert"
        className="bg-background text-destructive rounded-md px-1 text-xs"
      >
        {error}
      </p>
    ) : null;
  return (
    <section
      ref={strip}
      aria-label="Waiting on you"
      className="bg-background flex flex-col overflow-hidden rounded-xl border shadow-xs"
    >
      <ul className="divide-border/60 flex flex-col divide-y">
        {groups.map(({ group, items }) => (
          <li key={group}>
            <StripRow
              group={group}
              items={items}
              open={openGroup === group}
              onOpenChange={(next) => setOpenGroup(next ? group : null)}
              project={project}
              slug={slug}
              conversation={conversation}
              onReveal={onReveal}
              anchor={strip}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function StripRow({
  group,
  items,
  open,
  onOpenChange,
  project,
  slug,
  conversation,
  onReveal,
  anchor,
}: {
  group: AttentionGroup;
  items: PromptAsk[];
  /** The strip itself: the popover opens against it, at its width. */
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: string;
  slug: string;
  conversation: string;
  onReveal: (request: string) => void;
}) {
  const look = GROUP_LOOK[group];
  const now = useClock();
  const goTo = useOpenAttention(slug);
  const jump = (item: AttentionItem) => {
    onOpenChange(false);
    const request = requestOf(item);
    if (request && item.source.conversation === conversation) onReveal(request);
    else goTo(item);
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="hover:bg-foreground/[0.04] focus-visible:ring-accent-brand flex min-h-8 w-full min-w-0 items-start gap-2.5 px-3 py-1.5 text-left text-[length:calc(13px*var(--lw-font-scale,1))] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-inset"
          >
            <HugeiconsIcon
              icon={look.icon}
              className="text-muted-foreground/80 mt-0.5 size-4 shrink-0"
              strokeWidth={1.6}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate">{look.label}</span>
            <span className="bg-foreground/[0.06] shrink-0 self-center rounded-full px-1.5 text-xs font-medium tabular-nums">
              {items.length}
            </span>
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              className={cn(
                "text-muted-foreground/80 size-4 shrink-0 -rotate-90 self-center",
              )}
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </button>
        }
      />
      <PopoverContent
        variant="menu"
        side="top"
        align="start"
        sideOffset={6}
        // As wide as the strip, the composer's width, not its row's trigger.
        anchor={anchor}
        className="flex max-h-[min(420px,60vh,var(--available-height))] w-(--anchor-width) max-w-none min-w-0 flex-col"
      >
        <ul className="divide-border/60 flex min-h-0 flex-col divide-y overflow-y-auto">
          {items.map((item) => (
            <StripItem
              key={item.id}
              item={item}
              project={project}
              now={now}
              onJump={jump}
            />
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function StripItem({
  item,
  project,
  now,
  onJump,
}: {
  item: PromptAsk;
  project: string;
  now: number;
  onJump: (item: AttentionItem) => void;
}) {
  const resolve = useAssistantStore((state) => state.resolve);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { payload } = item;
  const age = shortAge(new Date(item.createdAt).toISOString(), now);

  // Answered, the item leaves the list; a failure keeps it here.
  const answer = async (decision: "approve" | "deny") => {
    setBusy(true);
    setError(null);
    const failure = await resolve(project, { id: item.id, decision });
    setBusy(false);
    setError(failure);
  };

  const body = (
    <>
      <HugeiconsIcon
        icon={KIND_ICON[item.kind]}
        className="text-muted-foreground mt-0.5 size-4 shrink-0"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
            {item.title}
          </span>
          {age && (
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              {age}
            </span>
          )}
        </span>
        <span className="text-muted-foreground line-clamp-2 text-xs leading-relaxed">
          {detailOf(payload)}
        </span>
        {payload.kind === "permission" && payload.input && (
          <code className="bg-foreground/[0.04] text-muted-foreground mt-1 line-clamp-2 rounded px-1.5 py-1 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] break-all">
            {payload.input}
          </code>
        )}
        {error && (
          <span role="alert" className="text-destructive text-xs">
            {error}
          </span>
        )}
      </span>
    </>
  );

  if (payload.kind === "permission")
    return (
      <li className="flex items-start gap-2.5 px-3 py-2.5">
        {body}
        <span className="flex shrink-0 items-center gap-1 self-center">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void answer("deny")}
          >
            Deny
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void answer("approve")}
          >
            Allow
          </Button>
        </span>
      </li>
    );
  return (
    <li>
      <button
        type="button"
        onClick={() => onJump(item)}
        className="hover:bg-foreground/[0.04] focus-visible:ring-accent-brand flex w-full items-start gap-2.5 px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset"
      >
        {body}
      </button>
    </li>
  );
}
