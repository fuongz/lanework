import {
  AiChipIcon,
  ArrowDataTransferVerticalIcon,
  ArrowRight01Icon,
  Coins01Icon,
  DashboardSpeed02Icon,
  DashedLineCircleIcon,
  Database01Icon,
  FlashIcon,
  InformationCircleIcon,
  PlusSignIcon,
  Timer02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useState } from "react";
import type { AgentFacts } from "#/../shared/terminal";
import {
  type ContextPart,
  contextParts,
  contextUse,
  exact,
  STALE_NOTE,
} from "#/components/shared/agents/conversation-facts.utils";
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
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { ContextRing, type Fact, FactList, Facts } from "./facts";
import { costText, durationText, modelLabel, tokenText } from "./facts.utils";

/**
 * What the cost is, wherever it is shown.
 *
 * Claude's `cost-state` is the whole CLI's spend on the conversation (its
 * sub-agents' calls, titles and recaps included), priced as the API would be.
 */
export const COST_NOTE =
  "An estimate at API prices — not what a subscription is billed. It includes this conversation's sub-agents.";

/** The context, short: `142k`, and its share of the window when known. */
function contextText(facts: AgentFacts): string {
  if (!facts.context) return "";
  const share = contextUse(facts)?.share;
  return `${tokenText(facts.context.tokens)}${share != null ? ` (${Math.round(share * 100)}%)` : ""}`;
}

/** Why a Claude window is a guess: the CLI writes none down (FE-38/D2). */
const WINDOW_NOTE =
  "Claude does not record its window: it is taken from the model, 1M unless it is Haiku.";

/** Why a Codex or OpenCode context has no share: no window was written. */
const NO_WINDOW_NOTE =
  "The CLI did not record its window, so no share is shown.";

/** Each part of the context bar, by its tone; Free is the muted track. */
const PART_TONE: Record<ContextPart["key"], string> = {
  cached: "bg-tone-teal",
  fresh: "bg-tone-blue",
  used: "bg-tone-blue",
  free: "bg-foreground/10",
};

/** One row of the context card's table: its icon, label and value. */
function ContextRow({
  icon,
  label,
  value,
  note,
}: {
  icon: IconSvgElement;
  label: string;
  value: string;
  /** Why the value is a guess, behind an info icon. */
  note?: string;
}) {
  return (
    <div className="flex h-7 min-w-0 items-center gap-2">
      <HugeiconsIcon
        icon={icon}
        className="text-muted-foreground size-3.5 shrink-0"
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <dt className="text-muted-foreground flex shrink-0 items-center gap-1">
        {label}
        {note && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={note}
                  className="hover:text-foreground focus-visible:ring-ring/30 grid size-4 place-items-center rounded-sm outline-none focus-visible:ring-2"
                />
              }
            >
              <HugeiconsIcon
                icon={InformationCircleIcon}
                className="size-3"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent>{note}</TooltipContent>
          </Tooltip>
        )}
      </dt>
      <dd className="ms-auto min-w-0 truncate tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * The composer's context, as a small chart card.
 *
 * Its share of the window and the count, one segmented bar with its legend,
 * then the exact numbers. The bar splits the newest turn into Cached and New
 * this turn only when the CLI wrote that split; otherwise it is Used and
 * Free. With no window known there is no share and no Free, and a muted line
 * says why.
 */
function ContextCard({ facts }: { facts: AgentFacts }) {
  const context = contextParts(facts);
  if (!context)
    return (
      <p className="text-muted-foreground p-1.5 text-xs text-pretty">
        The CLI has not written this conversation's context yet.
      </p>
    );
  const { used, window, guessed, share, free, cached, fresh, parts } = context;
  // A bar of parts with nothing to compare them to says nothing.
  const bar = parts.length > 1 ? parts.filter((part) => part.tokens > 0) : [];
  return (
    <section
      aria-label="Context"
      data-testid="context-card"
      className="flex flex-col gap-3 p-1.5 text-[13px]"
    >
      <header className="flex flex-col gap-0.5">
        <h3 className="text-muted-foreground text-xs font-medium">Context</h3>
        <p className="flex items-baseline gap-2">
          <span className="text-2xl leading-tight font-semibold tabular-nums">
            {share !== null ? `${Math.round(share * 100)}%` : tokenText(used)}
          </span>
          <span className="text-muted-foreground text-xs tabular-nums">
            {window !== null
              ? `${tokenText(used)} of ${tokenText(window)}`
              : "tokens"}
          </span>
        </p>
      </header>
      {bar.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex h-2 gap-0.5" aria-hidden="true">
            {bar.map((part) => (
              <span
                key={part.key}
                className={cn(
                  "h-full min-w-1 rounded-full",
                  PART_TONE[part.key],
                )}
                style={{ flexGrow: part.tokens, flexBasis: 0 }}
              />
            ))}
          </div>
          <ul className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {parts.map((part) => (
              <li key={part.key} className="flex items-center gap-1.5">
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    PART_TONE[part.key],
                  )}
                  aria-hidden="true"
                />
                {part.label}
              </li>
            ))}
          </ul>
        </div>
      )}
      {window === null && (
        <p className="text-muted-foreground text-xs text-pretty">
          {NO_WINDOW_NOTE}
        </p>
      )}
      <dl className="border-border flex flex-col border-t pt-1.5">
        <ContextRow icon={Database01Icon} label="Used" value={exact(used)} />
        {free !== null && (
          <ContextRow
            icon={DashedLineCircleIcon}
            label="Free"
            value={exact(free)}
          />
        )}
        {window !== null && (
          <ContextRow
            icon={DashboardSpeed02Icon}
            label="Window"
            value={exact(window)}
            note={guessed ? WINDOW_NOTE : undefined}
          />
        )}
        {cached !== null && (
          <ContextRow icon={FlashIcon} label="Cached" value={exact(cached)} />
        )}
        {fresh !== null && (
          <ContextRow
            icon={PlusSignIcon}
            label="New this turn"
            value={exact(fresh)}
          />
        )}
      </dl>
      {facts.stale && (
        <p className="text-muted-foreground text-xs text-pretty">
          {STALE_NOTE}
        </p>
      )}
    </section>
  );
}

/**
 * The model popover's facts: model, cost ≈, tokens in and out, context.
 *
 * Each only when the CLI wrote it, so a number never reads 0 for "not
 * known". Cost is Claude's alone.
 */
function modelFacts(facts: AgentFacts): Fact[] {
  const out: Fact[] = [];
  const stale = facts.stale ? `\n${STALE_NOTE}` : "";
  if (facts.model)
    out.push({
      key: "model",
      label: "Model",
      icon: AiChipIcon,
      text: `${modelLabel(facts.model)}${facts.effort ? ` (${facts.effort})` : ""}`,
      title: `Model: ${facts.model}${facts.effort ? `, ${facts.effort} effort` : ""}`,
    });
  if (facts.costUSD !== null)
    out.push({
      key: "cost",
      label: "Cost",
      icon: Coins01Icon,
      text: `${costText(facts.costUSD)}${facts.stale ? "+" : ""}`,
      title: `${COST_NOTE}${stale}`,
    });
  if (facts.tokens)
    out.push({
      key: "tokens",
      label: "Tokens in and out",
      icon: ArrowDataTransferVerticalIcon,
      text: `${tokenText(facts.tokens.input)} in, ${tokenText(facts.tokens.output)} out`,
      title: `Tokens: ${exact(facts.tokens.input)} in (${exact(facts.tokens.cached)} from cache), ${exact(facts.tokens.output)} out`,
    });
  const use = contextUse(facts);
  if (facts.context && use)
    out.push({
      key: "context",
      label: "Context",
      mark: <ContextRing share={use.share} />,
      text: contextText(facts),
      title: use.window
        ? `Context: ${exact(facts.context.tokens)} of ${exact(use.window)} tokens${use.guessed ? `\n${WINDOW_NOTE}` : ""}`
        : `Context: ${exact(facts.context.tokens)} tokens. Codex did not record its window, so no share is shown.`,
    });
  return out;
}

/** The header's own row: how long it ran. Claude's alone. */
function runFacts(facts: AgentFacts): Fact[] {
  const stale = facts.stale ? `\n${STALE_NOTE}` : "";
  const ran = facts.duration ? durationText(facts.duration.wall) : null;
  if (!facts.duration || !ran) return [];
  return [
    {
      key: "ran",
      label: "Run time",
      icon: Timer02Icon,
      text: ran,
      title: `Ran ${ran}: the model ${durationText(facts.duration.api)}, tools ${durationText(facts.duration.tools)}${stale}`,
    },
  ];
}

/**
 * Claude's newest recap of the conversation, under its facts.
 *
 * One line until opened, with when Claude wrote it.
 */
export function ConversationRecap({
  recap,
}: {
  recap: NonNullable<AgentFacts["recap"]>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-label="Recap"
      // One line height for the label, the text and its time, so they sit
      // level when shut and the first line stays level when open.
      className="border-sidebar-border flex shrink-0 items-start gap-2 border-b px-3 py-2 text-xs"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="text-foreground flex h-5 shrink-0 items-center gap-1 leading-5 font-medium"
      >
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          className={cn(
            "text-muted-foreground size-3.5 transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
        Recap
      </button>
      <p
        className={cn(
          "text-muted-foreground min-w-0 flex-1 leading-5",
          open ? "max-h-40 overflow-y-auto whitespace-pre-line" : "truncate",
        )}
      >
        {recap.text}
      </p>
      {recap.at && (
        <time
          dateTime={recap.at}
          title={new Date(recap.at).toLocaleString()}
          className="text-muted-foreground shrink-0 leading-5 tabular-nums"
        >
          {relativeTime(recap.at, Date.now())}
        </time>
      )}
    </section>
  );
}

/**
 * A conversation's run time, in the agent view's header itself.
 *
 * Nothing when the CLI wrote none. Its model and usage are
 * {@link ModelButton}'s; Claude's recap is its own row,
 * {@link ConversationRecap}.
 *
 * @param extra facts that join the same row (a Codex goal's, FE-41/D4),
 *   shown even before the transcript's own numbers are read.
 */
export function ConversationFacts({
  facts,
  extra = [],
}: {
  facts: AgentFacts | null | undefined;
  extra?: Fact[];
}) {
  const list = [...(facts ? runFacts(facts) : []), ...extra];
  if (list.length === 0) return null;
  return (
    <Facts facts={list} inline data-testid="agent-facts" className="ms-1" />
  );
}

/**
 * The model by name, with a context ring before it, opening its usage.
 *
 * The usage is cost ≈, tokens and context. Nothing until the CLI names a
 * model.
 */
export function ModelButton({
  facts,
}: {
  facts: AgentFacts | null | undefined;
}) {
  if (!facts?.model) return null;
  const use = contextUse(facts);
  const list = modelFacts(facts);
  const share = use?.share ?? null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="secondary"
            data-testid="agent-model"
            aria-label={`${modelLabel(facts.model)}${share !== null ? `, context ${Math.round(share * 100)}% full` : ""}. Show its usage`}
          />
        }
      >
        <ContextRing
          share={share}
          className={cn(
            "size-3.5",
            share !== null && share >= 0.8
              ? "text-tone-amber"
              : "text-muted-foreground",
          )}
        />
        {modelLabel(facts.model)}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 gap-1 p-1.5">
        <FactList facts={list} data-testid="model-facts" />
      </PopoverContent>
    </Popover>
  );
}

/**
 * {@link ModelButton}'s ring for the chat composer's corner, alone.
 *
 * The composer already names the model; this opens the context only, as
 * {@link ContextCard}. Cost and tokens stay in {@link ModelButton}'s list.
 */
export function ContextButton({
  facts,
  costNote = null,
}: {
  facts: AgentFacts | null | undefined;
  /**
   * What the context costs each reply (FE-178), for a conductor's chat past
   * its threshold: the ring is tinted and the note leads its usage.
   */
  costNote?: string | null;
}) {
  if (!facts?.model) return null;
  const share = contextUse(facts)?.share ?? null;
  const warm = costNote !== null || (share !== null && share >= 0.8);
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-testid="chat-context"
            aria-label={`Context${share !== null ? ` ${Math.round(share * 100)}% full` : ""}. Show its usage`}
            title={costNote ?? undefined}
            className="hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] focus-visible:ring-ring/30 flex size-6 shrink-0 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2"
          />
        }
      >
        <ContextRing
          share={share}
          className={cn(
            "size-3.5",
            warm ? "text-tone-amber" : "text-muted-foreground",
          )}
        />
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-80 gap-1 p-1.5">
        {costNote && (
          // The same tinted alert as the chat's notice, its icon first.
          <div className="bg-tone-amber/10 text-foreground/80 mb-1 flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs leading-relaxed">
            <HugeiconsIcon
              icon={InformationCircleIcon}
              className="text-tone-amber mt-px size-3.5 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <p className="min-w-0 text-pretty">{costNote}</p>
          </div>
        )}
        <ContextCard facts={facts} />
      </PopoverContent>
    </Popover>
  );
}
