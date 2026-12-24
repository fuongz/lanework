import {
  AiChipIcon,
  ArrowDataTransferVerticalIcon,
  ArrowExpand01Icon,
  ArrowRight01Icon,
  Clock01Icon,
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
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type ContextSource, sourceTotals } from "#/../shared/context-usage";
import type { AgentFacts } from "#/../shared/terminal";
import {
  antigravityLimits,
  type ContextLimit,
  type ContextPart,
  cacheTtlRow,
  contextFigure,
  contextLimit,
  contextParts,
  exact,
  SOURCE_HINT,
  SOURCE_LABEL,
  STALE_NOTE,
  type UsageRow,
  type UsageTone,
  usageRows,
} from "#/components/shared/agents/conversation-facts.utils";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Skeleton } from "#/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useClock } from "#/hooks/use-clock";
import { useContextUsage } from "#/hooks/use-context-usage";
import { useUsageHistory } from "#/hooks/use-usage-history";
import { resetDuration, usageTone } from "#/lib/agent-usage";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import type { UsageSnapshot } from "#/stores/context-usage";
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
function contextText(figure: { used: number; share: number | null }): string {
  return `${tokenText(figure.used)}${figure.share != null ? ` (${Math.round(figure.share * 100)}%)` : ""}`;
}

/** Why a Claude window is a guess: the CLI writes none down (FE-38/D2). */
const WINDOW_NOTE =
  "Claude does not record its window: it is taken from the model, 1M unless it is an older Haiku.";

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

/** The prompt cache's lifetime, with where it came from on hover. */
function CacheTtlRow({ facts }: { facts: AgentFacts }) {
  const ttl = cacheTtlRow(facts);
  if (!ttl) return null;
  return (
    <ContextRow
      icon={Timer02Icon}
      label="Cache TTL"
      value={
        <Tooltip>
          <TooltipTrigger render={<span />}>{ttl.value}</TooltipTrigger>
          <TooltipContent>{ttl.hint}</TooltipContent>
        </Tooltip>
      }
    />
  );
}

/**
 * One row of the context popover's table: its icon, label and value. A
 * conductor's sessions rollup (FE-227) draws its rows with it too.
 */
export function ContextRow({
  icon,
  label,
  value,
  note,
}: {
  icon: IconSvgElement;
  label: string;
  /** The number, or an element (a tooltip trigger) that draws it. */
  value: ReactNode;
  /** What the value is, or why it is a guess, behind an info icon. */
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
 * The context popover's one frame (FE-224), for every view of it: the
 * header (share, count and bar) stays put above a hairline, and the rest
 * scrolls in the space the popover has. The bar floats over the rows, so
 * nothing moves sideways as the body starts to scroll.
 */
function ContextFrame({
  head,
  busy = false,
  children,
}: {
  head: ReactNode;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-label="Context"
      aria-busy={busy || undefined}
      data-testid="context-card"
      className="flex min-h-0 flex-1 flex-col text-[length:calc(13px*var(--lw-font-scale,1))]"
    >
      <div className="border-border flex shrink-0 flex-col gap-3 border-b p-1.5 pb-3">
        {head}
      </div>
      {/* Only a max-height above it: a flex column hands the viewport the
          area's real size, as the What's new dialog does. */}
      <ScrollArea
        className="flex min-h-0 flex-1 flex-col"
        viewportClassName="min-h-0 flex-1"
      >
        <div
          data-testid="context-card-body"
          className="flex flex-col gap-3 p-1.5 pt-2"
        >
          {children}
        </div>
      </ScrollArea>
    </section>
  );
}

/**
 * An Antigravity chat's Limits (FE-229/D6): both windows of the quota group
 * its model draws on, under the Context rows, each as room left and when it
 * resets. Nothing is drawn until `agy usage` has been read or when the
 * model's group is unknown, so it never shows zeros. The numbers are the
 * usage strip's own samples; this adds no read of its own.
 */
function AntigravityLimits({ model }: { model: string | null }) {
  const { history } = useUsageHistory(true);
  const now = useClock();
  const limits = antigravityLimits(history, model, now);
  if (limits.length === 0) return null;
  return (
    <section
      aria-label="Limits"
      data-testid="context-limits"
      className="flex flex-col border-t pt-2"
    >
      <h3 className="text-muted-foreground px-0.5 text-xs">Limits</h3>
      <dl className="flex flex-col">
        {limits.map((limit) => {
          const reset =
            limit.resetsAt === null
              ? null
              : resetDuration(limit.resetsAt - now);
          const row = (
            <ContextRow
              icon={Clock01Icon}
              label={limit.label}
              value={
                <>
                  <span
                    className={cn(
                      "font-medium",
                      usageTone(100 - limit.left).text,
                    )}
                  >
                    {`${Math.round(limit.left)}% left`}
                  </span>
                  {reset !== null && (
                    <span className="text-muted-foreground ms-2">
                      {reset === "now" ? "resets now" : `resets in ${reset}`}
                    </span>
                  )}
                </>
              }
            />
          );
          return (
            <div
              key={limit.window}
              data-testid={`context-limit-${limit.window}`}
            >
              {limit.resetsAt === null ? (
                row
              ) : (
                <Tooltip>
                  <TooltipTrigger render={<div />}>{row}</TooltipTrigger>
                  <TooltipContent>
                    {`Resets ${new Date(limit.resetsAt).toLocaleString()}`}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          );
        })}
      </dl>
    </section>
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
function TurnCard({
  facts,
  compactAt,
  onExpand,
}: {
  facts: AgentFacts;
  compactAt?: number;
  onExpand?: () => void;
}) {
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
    <ContextFrame
      head={
        <>
          <ContextHeader
            used={used}
            window={window}
            share={share}
            onExpand={onExpand}
          />
          {bar.length > 0 && (
            <div className="flex flex-col gap-2">
              <div className="relative">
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
                <CompactMark at={compactAt} window={window} />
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
        </>
      }
    >
      {window === null && (
        <p className="text-muted-foreground text-xs text-pretty">
          {NO_WINDOW_NOTE}
        </p>
      )}
      <dl className="flex flex-col">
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
        <CacheTtlRow facts={facts} />
        {fresh !== null && (
          <ContextRow
            icon={PlusSignIcon}
            label="New this turn"
            value={exact(fresh)}
          />
        )}
      </dl>
      {facts.agent === "antigravity" && (
        <AntigravityLimits model={facts.model} />
      )}
      {facts.stale && (
        <p className="text-muted-foreground text-xs text-pretty">
          {STALE_NOTE}
        </p>
      )}
    </ContextFrame>
  );
}

/**
 * Each category of the CLI's breakdown, by its tone (FE-224). The buffer is
 * a muted stripe and Free the muted track, as in {@link PART_TONE}.
 */
const USAGE_TONE: Record<UsageTone, string> = {
  prompt: "bg-tone-violet",
  tools: "bg-tone-sky",
  mcp: "bg-tone-teal",
  memory: "bg-tone-amber",
  skills: "bg-tone-emerald",
  agents: "bg-tone-rose",
  messages: "bg-tone-blue",
  other: "bg-tone-neutral",
  buffer: "bg-foreground/25",
  free: "bg-foreground/10",
};

/** Why the deferred tools are listed apart: they are not in the window. */
const DEFERRED_NOTE =
  "Tools Claude loads only when it needs them. They are not in the window until then.";

/**
 * Why the parts may not add up to Used: a turn ran after Claude counted
 * them (FE-224). The window holds; Used is the newest turn's.
 */
const EARLIER_NOTE =
  "Claude counted these before the newest turn. Used and Free are the newest turn's; open this again for a fresh count.";

/**
 * Why the parts are an earlier count: Claude is not running the
 * conversation now, so main shows what it counted as a turn last ended.
 */
const KEPT_NOTE =
  "Claude is not running now: these parts are as it counted them when a turn ended,";

/**
 * Where the conversation compacts (FE-258/D10): a tick on the context bar
 * at that share of the window, its value in a tooltip. Nothing when it is
 * not known, or past the window (a model with a smaller one compacts at its
 * own limit).
 */
function CompactMark({
  at,
  window,
}: {
  at: number | undefined;
  window: number | null;
}) {
  if (at === undefined || !window || at >= window) return null;
  const label = `Compacts near ${tokenText(at)}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            data-testid="context-compact-mark"
            className="focus-visible:ring-ring/30 absolute top-1/2 grid h-4 w-2 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-sm outline-none focus-visible:ring-2"
            style={{ left: `${(at / window) * 100}%` }}
          />
        }
      >
        <span
          className="bg-foreground/70 ring-popover h-3.5 w-0.5 rounded-full ring-1"
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Under the bar, when the chat runs in less than the model holds: the limit
 * at the start, the model's own window at the end.
 */
function LimitLine({ limit }: { limit: ContextLimit | null }) {
  if (!limit) return null;
  return (
    <p
      data-testid="context-limit-line"
      className="text-muted-foreground flex flex-wrap justify-between gap-x-3 text-xs"
    >
      <span>
        {limit.label}{" "}
        <span className="text-foreground tabular-nums">
          {tokenText(limit.window)}
        </span>
      </span>
      <span>
        Model maximum{" "}
        <span className="text-foreground tabular-nums">
          {tokenText(limit.maximum)}
        </span>
      </span>
    </p>
  );
}

/** The window's rows: one, or the limit and the model's own beside it. */
function WindowRows({
  window,
  limit,
  note,
}: {
  window: number | null;
  limit: ContextLimit | null;
  note?: string;
}) {
  if (window === null) return null;
  if (!limit)
    return (
      <ContextRow
        icon={DashboardSpeed02Icon}
        label="Window"
        value={exact(window)}
        note={note}
      />
    );
  return (
    <>
      <ContextRow
        icon={DashboardSpeed02Icon}
        label={limit.label}
        value={exact(limit.window)}
        note={limit.hint}
      />
      <ContextRow
        icon={AiChipIcon}
        label="Model maximum"
        value={exact(limit.maximum)}
      />
    </>
  );
}

/** The share and the count, the context card's first line. */
function ContextHeader({
  used,
  window,
  share,
  onExpand,
}: {
  used: number;
  window: number | null;
  share: number | null;
  onExpand?: () => void;
}) {
  return (
    <header className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-muted-foreground text-xs font-medium">Context</h3>
        {onExpand && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-testid="context-expand"
                  aria-label="Expand context"
                  onClick={onExpand}
                  className="text-muted-foreground hover:text-foreground -me-1"
                />
              }
            >
              <HugeiconsIcon icon={ArrowExpand01Icon} strokeWidth={1.8} />
            </TooltipTrigger>
            <TooltipContent>Expand</TooltipContent>
          </Tooltip>
        )}
      </div>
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
  );
}

/**
 * Whose a row is (FE-227/D12): Lanework, yours or the CLI's, a quiet tag
 * whose tooltip says what that source covers.
 */
function SourceTag({ source }: { source: ContextSource | null }) {
  if (!source) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="text-muted-foreground border-border shrink-0 rounded-sm border px-1 text-[length:calc(10px*var(--lw-font-scale,1))] leading-4" />
        }
      >
        {SOURCE_LABEL[source]}
      </TooltipTrigger>
      <TooltipContent>{SOURCE_HINT[source]}</TooltipContent>
    </Tooltip>
  );
}

/**
 * What Lanework, you and the CLI each hold in the window (FE-227/D12), one
 * line under the breakdown.
 */
function SourceTotals({ usage }: { usage: UsageSnapshot["usage"] }) {
  const totals = sourceTotals(usage.categories);
  const shown = (Object.keys(SOURCE_LABEL) as ContextSource[]).filter(
    (source) => totals[source] > 0,
  );
  if (shown.length === 0) return null;
  return (
    <ul
      aria-label="In the window by source"
      data-testid="context-sources"
      className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
    >
      {shown.map((source) => (
        <li key={source} className="flex items-center gap-1.5">
          <SourceTag source={source} />
          <span className="tabular-nums">{tokenText(totals[source])}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One category of the breakdown: its swatch, name and tokens. One with
 * parts (an MCP server, a memory file, a skill source) opens to list them.
 */
function UsageRowItem({ row }: { row: UsageRow }) {
  const [open, setOpen] = useState(false);
  const has = row.parts.length > 0;
  const label = (
    <>
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        className={cn(
          "text-muted-foreground size-3 shrink-0 transition-transform motion-reduce:transition-none",
          open && "rotate-90",
          !has && "invisible",
        )}
        strokeWidth={2}
        aria-hidden="true"
      />
      <span
        className={cn("size-2 shrink-0 rounded-full", USAGE_TONE[row.tone])}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate text-start">{row.label}</span>
      <SourceTag source={row.source} />
      <span className="text-muted-foreground shrink-0 tabular-nums">
        {tokenText(row.tokens)}
      </span>
    </>
  );
  return (
    <li className="flex flex-col">
      {has ? (
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${row.label}, ${exact(row.tokens)} tokens. ${open ? "Hide" : "Show"} its parts`}
          onClick={() => setOpen((value) => !value)}
          className="hover:bg-foreground/[0.04] focus-visible:ring-ring/30 -mx-1 flex h-7 min-w-0 items-center gap-2 rounded-md px-1 outline-none focus-visible:ring-2"
        >
          {label}
        </button>
      ) : (
        <div className="flex h-7 min-w-0 items-center gap-2">{label}</div>
      )}
      {has && open && (
        <ul
          aria-label={`${row.label} by part`}
          className="text-muted-foreground mb-1 flex flex-col ps-9 text-xs"
        >
          {row.parts.map((part) => (
            <li
              key={part.detail ?? part.name}
              className="flex h-6 min-w-0 items-center gap-2"
            >
              {part.detail ? (
                <Tooltip>
                  <TooltipTrigger
                    render={<span className="min-w-0 flex-1 truncate" />}
                  >
                    {part.name}
                  </TooltipTrigger>
                  <TooltipContent>{part.detail}</TooltipContent>
                </Tooltip>
              ) : (
                <span className="min-w-0 flex-1 truncate">{part.name}</span>
              )}
              {row.source === null && <SourceTag source={part.source} />}
              <span className="shrink-0 tabular-nums">
                {tokenText(part.tokens)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Shared breakdown metrics for both the context popover and its expanded
 * dialog, so the two always show identical numbers.
 */
function breakdownMetrics(facts: AgentFacts, snapshot: UsageSnapshot) {
  const { rows, deferred, ...counted } = usageRows(snapshot.usage);
  const turn = contextParts(facts);
  // The ring's own figure, so the two always show the same share.
  const figure = contextFigure(facts, snapshot);
  const later = figure?.source === "cli-window";
  const used = figure?.used ?? counted.used;
  const window = figure?.window ?? counted.window;
  const share = figure?.share ?? counted.share;
  // Free shrinks by what the turns since the answer added.
  const free =
    later && counted.free !== null
      ? Math.max(counted.free - (used - counted.used), 0)
      : counted.free;
  return { rows, deferred, turn, later, used, window, share, free };
}

/**
 * The context as Claude's CLI counts it (FE-224/D2a): one bar of what the
 * window holds by category, then the buffer and Free; each category a row
 * that opens to its parts. The tools loaded on demand are listed apart,
 * outside the bar. The newest turn's Cached and New stay in the table.
 */
function BreakdownCard({
  facts,
  snapshot,
  compactAt,
  limit,
  onExpand,
}: {
  facts: AgentFacts;
  snapshot: UsageSnapshot;
  compactAt?: number;
  limit: ContextLimit | null;
  onExpand?: () => void;
}) {
  const { rows, deferred, turn, later, used, window, share, free } =
    breakdownMetrics(facts, snapshot);
  return (
    <ContextFrame
      head={
        <>
          <ContextHeader
            used={used}
            window={window}
            share={share}
            onExpand={onExpand}
          />
          <div className="relative">
            <div className="flex h-2 gap-0.5" aria-hidden="true">
              {rows.map((row) => (
                <span
                  key={row.key}
                  className={cn(
                    "h-full min-w-1 rounded-full",
                    USAGE_TONE[row.tone],
                  )}
                  style={{ flexGrow: row.tokens, flexBasis: 0 }}
                />
              ))}
            </div>
            <CompactMark at={compactAt} window={window} />
          </div>
          <LimitLine limit={limit} />
        </>
      }
    >
      <ul
        aria-label="What fills the window"
        data-testid="context-breakdown"
        className="flex flex-col"
      >
        {rows.map((row) => (
          <UsageRowItem key={row.key} row={row} />
        ))}
      </ul>
      <SourceTotals usage={snapshot.usage} />
      {later && (
        <p
          data-testid="context-breakdown-earlier"
          className="text-muted-foreground text-xs text-pretty"
        >
          {snapshot.usage.live ? (
            EARLIER_NOTE
          ) : (
            <>
              {KEPT_NOTE}{" "}
              <time
                dateTime={new Date(snapshot.usage.at).toISOString()}
                className="tabular-nums"
              >
                {relativeTime(
                  new Date(snapshot.usage.at).toISOString(),
                  Date.now(),
                )}
              </time>
              .
            </>
          )}
        </p>
      )}
      {deferred.length > 0 && (
        <div className="border-border flex flex-col border-t pt-1.5">
          <p className="text-muted-foreground flex h-7 items-center gap-1 text-xs">
            On demand, not in the window
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={DEFERRED_NOTE}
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
              <TooltipContent>{DEFERRED_NOTE}</TooltipContent>
            </Tooltip>
          </p>
          <ul aria-label="Loaded on demand" className="flex flex-col">
            {deferred.map((row) => (
              <UsageRowItem key={row.key} row={row} />
            ))}
          </ul>
        </div>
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
        <WindowRows window={window} limit={limit} />
        {turn?.cached != null && (
          <ContextRow
            icon={FlashIcon}
            label="Cached"
            value={exact(turn.cached)}
          />
        )}
        <CacheTtlRow facts={facts} />
        {turn?.fresh != null && (
          <ContextRow
            icon={PlusSignIcon}
            label="New this turn"
            value={exact(turn.fresh)}
          />
        )}
      </dl>
    </ContextFrame>
  );
}

/**
 * The context card while Claude counts it for the first time: the share
 * already known, then placeholders where the breakdown goes.
 */
function LoadingCard({
  facts,
  onExpand,
}: {
  facts: AgentFacts;
  onExpand?: () => void;
}) {
  const context = contextParts(facts);
  return (
    <ContextFrame
      busy
      head={
        <>
          {context ? (
            <ContextHeader
              used={context.used}
              window={context.window}
              share={context.share}
              onExpand={onExpand}
            />
          ) : (
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-3 w-14" />
              <Skeleton className="h-6 w-28" />
            </div>
          )}
          <Skeleton className="h-2 w-full rounded-full" />
        </>
      }
    >
      <ListSkeleton
        label="Counting what fills the context"
        rows={8}
        icon={false}
        className="p-0 [&>div]:px-0"
      />
    </ContextFrame>
  );
}

/**
 * The composer's context card: Claude's own breakdown once its CLI has
 * answered (FE-224), placeholders while it counts for the first time, and
 * the newest turn's view otherwise (Codex, OpenCode, a failed request).
 */
function ContextCard({
  facts,
  snapshot,
  loading,
  compactAt,
  limit,
  onExpand,
}: {
  facts: AgentFacts;
  snapshot: UsageSnapshot | null;
  loading: boolean;
  compactAt?: number;
  limit: ContextLimit | null;
  onExpand?: () => void;
}) {
  if (snapshot)
    return (
      <BreakdownCard
        facts={facts}
        snapshot={snapshot}
        compactAt={compactAt}
        limit={limit}
        onExpand={onExpand}
      />
    );
  if (loading) return <LoadingCard facts={facts} onExpand={onExpand} />;
  return <TurnCard facts={facts} compactAt={compactAt} onExpand={onExpand} />;
}

/**
 * The model popover's facts: model, cost ≈, tokens in and out, context.
 *
 * Each only when the CLI wrote it, so a number never reads 0 for "not
 * known". Cost is Claude's alone.
 */
function modelFacts(facts: AgentFacts, snapshot: UsageSnapshot | null): Fact[] {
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
  // FE-224: the same figure as both rings and the context popover.
  const figure = contextFigure(facts, snapshot);
  if (figure)
    out.push({
      key: "context",
      label: "Context",
      mark: <ContextRing share={figure.share} />,
      text: contextText(figure),
      title: figure.window
        ? `Context: ${exact(figure.used)} of ${exact(figure.window)} tokens${figure.guessed ? `\n${WINDOW_NOTE}` : ""}`
        : `Context: ${exact(figure.used)} tokens. Codex did not record its window, so no share is shown.`,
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
  project = null,
  conversation = null,
}: {
  facts: AgentFacts | null | undefined;
  /**
   * The conversation whose kept count the ring reads (FE-224), the same one
   * the composer's ring and its popover show; without both, the model's
   * guess. This button never asks the CLI itself.
   */
  project?: string | null;
  conversation?: string | null;
}) {
  const { snapshot } = useContextUsage(project, conversation, facts);
  if (!facts?.model) return null;
  const list = modelFacts(facts, snapshot);
  const share = contextFigure(facts, snapshot)?.share ?? null;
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
/** Formats a token count as a percentage of the window (or null if unknown). */
function sharePercent(
  tokens: number,
  denominator: number | null,
): string | null {
  if (!denominator || denominator <= 0) return null;
  const pct = (tokens / denominator) * 100;
  if (pct === 0) return "0%";
  if (pct < 0.1) return "<0.1%";
  if (pct < 1) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

/**
 * Summary metrics in a multi-column grid for the expanded context dialog.
 */
function ContextSummaryGrid({
  facts,
  used,
  free,
  window,
  cached,
  fresh,
  windowNote,
  limit = null,
}: {
  facts: AgentFacts;
  used: number;
  free: number | null;
  window: number | null;
  cached: number | null;
  fresh: number | null;
  windowNote?: string;
  limit?: ContextLimit | null;
}) {
  return (
    <dl className="bg-muted/30 border-border grid grid-cols-2 gap-x-8 gap-y-0.5 rounded-lg border px-3.5 py-2 sm:grid-cols-3">
      <ContextRow icon={Database01Icon} label="Used" value={exact(used)} />
      {free !== null && (
        <ContextRow
          icon={DashedLineCircleIcon}
          label="Free"
          value={exact(free)}
        />
      )}
      <WindowRows window={window} limit={limit} note={windowNote} />
      {cached !== null && (
        <ContextRow icon={FlashIcon} label="Cached" value={exact(cached)} />
      )}
      <CacheTtlRow facts={facts} />
      {fresh !== null && (
        <ContextRow
          icon={PlusSignIcon}
          label="New this turn"
          value={exact(fresh)}
        />
      )}
    </dl>
  );
}

/**
 * One category row in the expanded context dialog: wider layout with an
 * optional percentage column and expandable child items showing full names
 * and details.
 */
function UsageDialogRow({
  row,
  denominator,
  open,
  onToggle,
}: {
  row: UsageRow;
  denominator: number | null;
  open: boolean;
  onToggle: () => void;
}) {
  const has = row.parts.length > 0;
  const pct = sharePercent(row.tokens, denominator);
  const content = (
    <>
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        className={cn(
          "text-muted-foreground mt-1 size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
          open && "rotate-90",
          !has && "invisible",
        )}
        strokeWidth={2}
        aria-hidden="true"
      />
      <span
        className={cn(
          "mt-1.5 size-2.5 shrink-0 rounded-full",
          USAGE_TONE[row.tone],
        )}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 text-start font-medium">{row.label}</span>
      <SourceTag source={row.source} />
      <span className="text-muted-foreground w-14 shrink-0 text-right text-xs tabular-nums">
        {pct ?? "—"}
      </span>
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="w-16 shrink-0 text-right font-medium tabular-nums" />
          }
        >
          {tokenText(row.tokens)}
        </TooltipTrigger>
        <TooltipContent>{`${exact(row.tokens)} tokens`}</TooltipContent>
      </Tooltip>
    </>
  );

  return (
    <li className="border-border/50 flex flex-col border-b last:border-b-0">
      {has ? (
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${row.label}, ${exact(row.tokens)} tokens. ${open ? "Hide" : "Show"} its parts`}
          onClick={onToggle}
          className="hover:bg-foreground/[0.04] focus-visible:ring-ring/30 flex min-w-0 items-start gap-2.5 rounded-md px-2 py-1.5 text-[length:calc(13px*var(--lw-font-scale,1))] outline-none focus-visible:ring-2"
        >
          {content}
        </button>
      ) : (
        <div className="flex min-w-0 items-start gap-2.5 px-2 py-1.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
          {content}
        </div>
      )}
      {has && open && (
        <ul
          aria-label={`${row.label} by part`}
          className="border-border text-muted-foreground ms-4 mb-2 flex flex-col gap-0.5 border-l ps-4 text-xs"
        >
          {row.parts.map((part) => {
            const partPct = sharePercent(part.tokens, denominator);
            return (
              <li
                key={part.detail ?? part.name}
                className="flex min-w-0 items-start gap-2.5 rounded-sm px-2 py-1"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-foreground/90 break-words">
                    {part.name}
                  </div>
                  {part.detail && part.detail !== part.name && (
                    <div className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] break-all">
                      {part.detail}
                    </div>
                  )}
                </div>
                {row.source === null && <SourceTag source={part.source} />}
                <span className="w-14 shrink-0 text-right tabular-nums">
                  {partPct ?? "—"}
                </span>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="w-16 shrink-0 text-right tabular-nums" />
                    }
                  >
                    {tokenText(part.tokens)}
                  </TooltipTrigger>
                  <TooltipContent>{`${exact(part.tokens)} tokens`}</TooltipContent>
                </Tooltip>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/**
 * Expanded dialog view for Claude's CLI breakdown: wide stacked bar with
 * segment tooltips, summary metrics grid, and expandable category/deferred
 * rows with a percentage column.
 */
function BreakdownDialogView({
  facts,
  snapshot,
  limit,
  costNote,
  footer,
}: {
  facts: AgentFacts;
  snapshot: UsageSnapshot;
  limit: ContextLimit | null;
  costNote: string | null;
  footer: ReactNode;
}) {
  const { rows, deferred, turn, later, used, window, share, free } =
    breakdownMetrics(facts, snapshot);
  const expandableKeys = [...rows, ...deferred]
    .filter((row) => row.parts.length > 0)
    .map((row) => row.key);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const allExpanded =
    expandableKeys.length > 0 &&
    expandableKeys.every((key) => expandedKeys.has(key));
  const toggleRow = (key: string) =>
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const toggleAll = () =>
    setExpandedKeys(allExpanded ? new Set() : new Set(expandableKeys));
  const denominator = window ?? used;

  return (
    <>
      <DialogHeader className="border-border shrink-0 gap-3 border-b px-5 pt-4 pr-12 pb-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <DialogTitle className="text-muted-foreground text-xs font-medium">
              Context
            </DialogTitle>
            <DialogDescription className="sr-only">
              Context window breakdown and token usage
            </DialogDescription>
            <p className="flex items-baseline gap-2">
              <span className="text-foreground text-3xl leading-tight font-semibold tabular-nums">
                {share !== null
                  ? `${Math.round(share * 100)}%`
                  : tokenText(used)}
              </span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {window !== null
                  ? `${tokenText(used)} of ${tokenText(window)}`
                  : "tokens"}
              </span>
            </p>
          </div>
          <SourceTotals usage={snapshot.usage} />
        </div>
        <div className="flex h-3 gap-0.5" aria-hidden="true">
          {rows.map((row) => {
            const pct = sharePercent(row.tokens, denominator);
            return (
              <Tooltip key={row.key}>
                <TooltipTrigger
                  render={
                    <span
                      className={cn(
                        "h-full min-w-1.5 rounded-full",
                        USAGE_TONE[row.tone],
                      )}
                      style={{ flexGrow: row.tokens, flexBasis: 0 }}
                    />
                  }
                />
                <TooltipContent>
                  {`${row.label}: ${exact(row.tokens)} tokens${pct ? ` (${pct})` : ""}`}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        <LimitLine limit={limit} />
      </DialogHeader>
      <ScrollArea
        className="flex min-h-0 flex-1 flex-col"
        viewportClassName="min-h-0 flex-1"
      >
        <div className="flex flex-col gap-4 px-5 py-4 text-[length:calc(13px*var(--lw-font-scale,1))]">
          {costNote && (
            <div className="bg-tone-amber/10 text-foreground/80 flex shrink-0 items-start gap-2 rounded-lg px-3 py-2 text-xs leading-relaxed">
              <HugeiconsIcon
                icon={InformationCircleIcon}
                className="text-tone-amber mt-px size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <p className="min-w-0 text-pretty">{costNote}</p>
            </div>
          )}
          <ContextSummaryGrid
            facts={facts}
            used={used}
            free={free}
            window={window}
            cached={turn?.cached ?? null}
            fresh={turn?.fresh ?? null}
            limit={limit}
          />
          <section
            aria-label="What fills the window"
            className="flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2 px-2">
              <h3 className="text-muted-foreground text-xs font-medium">
                Window breakdown
              </h3>
              <div className="flex items-center gap-3">
                {expandableKeys.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={toggleAll}
                    data-testid="context-dialog-toggle-all"
                  >
                    {allExpanded ? "Collapse all" : "Expand all"}
                  </Button>
                )}
                <span className="text-muted-foreground w-14 text-right text-[length:calc(11px*var(--lw-font-scale,1))]">
                  Share
                </span>
                <span className="text-muted-foreground w-16 text-right text-[length:calc(11px*var(--lw-font-scale,1))]">
                  Tokens
                </span>
              </div>
            </div>
            <ul
              data-testid="context-dialog-breakdown"
              className="border-border flex flex-col rounded-lg border px-1 py-1"
            >
              {rows.map((row) => (
                <UsageDialogRow
                  key={row.key}
                  row={row}
                  denominator={denominator}
                  open={expandedKeys.has(row.key)}
                  onToggle={() => toggleRow(row.key)}
                />
              ))}
            </ul>
          </section>
          {later && (
            <p className="text-muted-foreground text-xs text-pretty">
              {snapshot.usage.live ? (
                EARLIER_NOTE
              ) : (
                <>
                  {KEPT_NOTE}{" "}
                  <time
                    dateTime={new Date(snapshot.usage.at).toISOString()}
                    className="tabular-nums"
                  >
                    {relativeTime(
                      new Date(snapshot.usage.at).toISOString(),
                      Date.now(),
                    )}
                  </time>
                  .
                </>
              )}
            </p>
          )}
          {deferred.length > 0 && (
            <section
              aria-label="Loaded on demand"
              className="flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-between gap-2 px-2">
                <p className="text-muted-foreground flex items-center gap-1 text-xs font-medium">
                  On demand, not in the window
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={DEFERRED_NOTE}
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
                    <TooltipContent>{DEFERRED_NOTE}</TooltipContent>
                  </Tooltip>
                </p>
                <div className="flex items-center gap-3">
                  <span className="text-muted-foreground w-14 text-right text-[length:calc(11px*var(--lw-font-scale,1))]">
                    Share
                  </span>
                  <span className="text-muted-foreground w-16 text-right text-[length:calc(11px*var(--lw-font-scale,1))]">
                    Tokens
                  </span>
                </div>
              </div>
              <ul
                data-testid="context-dialog-deferred"
                className="border-border flex flex-col rounded-lg border px-1 py-1"
              >
                {deferred.map((row) => (
                  <UsageDialogRow
                    key={row.key}
                    row={row}
                    denominator={null}
                    open={expandedKeys.has(row.key)}
                    onToggle={() => toggleRow(row.key)}
                  />
                ))}
              </ul>
            </section>
          )}
          {footer}
        </div>
      </ScrollArea>
    </>
  );
}

/**
 * Expanded dialog view for turn-based or loading context (Codex, OpenCode,
 * Antigravity, or Claude before its breakdown arrives).
 */
function TurnDialogView({
  facts,
  loading,
  costNote,
  footer,
}: {
  facts: AgentFacts;
  loading: boolean;
  costNote: string | null;
  footer: ReactNode;
}) {
  const context = contextParts(facts);
  if (loading) {
    return (
      <>
        <DialogHeader className="border-border shrink-0 gap-3 border-b px-5 pt-4 pr-12 pb-4">
          <DialogTitle className="text-muted-foreground text-xs font-medium">
            Context
          </DialogTitle>
          <DialogDescription className="sr-only">
            Loading context breakdown
          </DialogDescription>
          {context ? (
            <p className="flex items-baseline gap-2">
              <span className="text-foreground text-3xl leading-tight font-semibold tabular-nums">
                {context.share !== null
                  ? `${Math.round(context.share * 100)}%`
                  : tokenText(context.used)}
              </span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {context.window !== null
                  ? `${tokenText(context.used)} of ${tokenText(context.window)}`
                  : "tokens"}
              </span>
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-7 w-32" />
            </div>
          )}
          <Skeleton className="h-3 w-full rounded-full" />
        </DialogHeader>
        <div className="px-5 py-4">
          <ListSkeleton
            label="Counting what fills the context"
            rows={8}
            icon={false}
            className="p-0 [&>div]:px-0"
          />
        </div>
      </>
    );
  }

  if (!context) {
    return (
      <>
        <DialogHeader className="border-border shrink-0 border-b px-5 pt-4 pr-12 pb-4">
          <DialogTitle className="text-muted-foreground text-xs font-medium">
            Context
          </DialogTitle>
          <DialogDescription className="sr-only">
            No context data yet
          </DialogDescription>
        </DialogHeader>
        <div className="px-5 py-6">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={Database01Icon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>No context data yet</EmptyTitle>
              <EmptyDescription>
                The CLI has not written this conversation's context yet.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      </>
    );
  }

  const { used, window, guessed, share, free, cached, fresh, parts } = context;
  const bar = parts.length > 1 ? parts.filter((part) => part.tokens > 0) : [];
  const denominator = window ?? used;

  return (
    <>
      <DialogHeader className="border-border shrink-0 gap-3 border-b px-5 pt-4 pr-12 pb-4">
        <DialogTitle className="text-muted-foreground text-xs font-medium">
          Context
        </DialogTitle>
        <DialogDescription className="sr-only">
          Context window summary and token usage
        </DialogDescription>
        <p className="flex items-baseline gap-2">
          <span className="text-foreground text-3xl leading-tight font-semibold tabular-nums">
            {share !== null ? `${Math.round(share * 100)}%` : tokenText(used)}
          </span>
          <span className="text-muted-foreground text-xs tabular-nums">
            {window !== null
              ? `${tokenText(used)} of ${tokenText(window)}`
              : "tokens"}
          </span>
        </p>
        {bar.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex h-3 gap-0.5" aria-hidden="true">
              {bar.map((part) => {
                const pct = sharePercent(part.tokens, denominator);
                return (
                  <Tooltip key={part.key}>
                    <TooltipTrigger
                      render={
                        <span
                          className={cn(
                            "h-full min-w-1.5 rounded-full",
                            PART_TONE[part.key],
                          )}
                          style={{ flexGrow: part.tokens, flexBasis: 0 }}
                        />
                      }
                    />
                    <TooltipContent>
                      {`${part.label}: ${exact(part.tokens)} tokens${pct ? ` (${pct})` : ""}`}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
            <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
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
      </DialogHeader>
      <ScrollArea
        className="flex min-h-0 flex-1 flex-col"
        viewportClassName="min-h-0 flex-1"
      >
        <div className="flex flex-col gap-4 px-5 py-4 text-[length:calc(13px*var(--lw-font-scale,1))]">
          {costNote && (
            <div className="bg-tone-amber/10 text-foreground/80 flex shrink-0 items-start gap-2 rounded-lg px-3 py-2 text-xs leading-relaxed">
              <HugeiconsIcon
                icon={InformationCircleIcon}
                className="text-tone-amber mt-px size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <p className="min-w-0 text-pretty">{costNote}</p>
            </div>
          )}
          {window === null && (
            <p className="text-muted-foreground text-xs text-pretty">
              {NO_WINDOW_NOTE}
            </p>
          )}
          <ContextSummaryGrid
            facts={facts}
            used={used}
            free={free}
            window={window}
            cached={cached}
            fresh={fresh}
            windowNote={guessed ? WINDOW_NOTE : undefined}
          />
          {facts.agent === "antigravity" && (
            <AntigravityLimits model={facts.model} />
          )}
          {facts.stale && (
            <p className="text-muted-foreground text-xs text-pretty">
              {STALE_NOTE}
            </p>
          )}
          {footer}
        </div>
      </ScrollArea>
    </>
  );
}

/**
 * The expanded context view in a modal dialog, opened from the Context
 * popover's Expand button.
 */
function ContextDialog({
  open,
  onOpenChange,
  facts,
  snapshot,
  loading,
  limit,
  costNote,
  footer,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  facts: AgentFacts;
  snapshot: UsageSnapshot | null;
  loading: boolean;
  limit: ContextLimit | null;
  costNote: string | null;
  footer: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="context-dialog"
        className="flex max-h-[85vh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
      >
        {open &&
          (snapshot ? (
            <BreakdownDialogView
              facts={facts}
              snapshot={snapshot}
              limit={limit}
              costNote={costNote}
              footer={footer}
            />
          ) : (
            <TurnDialogView
              facts={facts}
              loading={loading}
              costNote={costNote}
              footer={footer}
            />
          ))}
      </DialogContent>
    </Dialog>
  );
}

export function ContextButton({
  facts,
  compactAt,
  conductor = false,
  costNote = null,
  project = null,
  conversation = null,
  footer = null,
  dialogOpen: controlledDialogOpen,
  onDialogOpenChange,
}: {
  facts: AgentFacts | null | undefined;
  /**
   * Where the running conductor process compacts, in tokens, as it started
   * with (FE-258/D10): a mark on the bar. Absent draws none.
   */
  compactAt?: number;
  /** A conductor's own chat, whose limit is Lanework's. */
  conductor?: boolean;
  /**
   * The conversation whose running Claude CLI is asked what fills the
   * window when the popover opens (FE-224); without both, the turn's view.
   */
  project?: string | null;
  conversation?: string | null;
  /**
   * What the context costs each reply (FE-178), or the nudge to hand work
   * to a session (PD-12), for a conductor's chat past its threshold: the
   * ring is tinted and the note leads its usage.
   */
  costNote?: string | null;
  /**
   * Under the card: a conductor's sessions rolled up (FE-227/D12), drawn
   * by the caller, which knows whose chat it is.
   */
  footer?: ReactNode;
  /**
   * Controlled open state for `ContextDialog`, so callers (e.g. `/context`)
   * can open it without going through the popover.
   */
  dialogOpen?: boolean;
  onDialogOpenChange?: (open: boolean) => void;
}) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [internalDialogOpen, setInternalDialogOpen] = useState(false);
  const dialogOpen = controlledDialogOpen ?? internalDialogOpen;
  const setDialogOpen = (open: boolean) => {
    if (controlledDialogOpen === undefined) setInternalDialogOpen(open);
    onDialogOpenChange?.(open);
  };
  const { snapshot, loading, ask } = useContextUsage(
    project,
    conversation,
    facts,
  );
  const wasControlledOpen = useRef(false);
  useEffect(() => {
    if (controlledDialogOpen && !wasControlledOpen.current) {
      ask();
    }
    wasControlledOpen.current = Boolean(controlledDialogOpen);
  }, [controlledDialogOpen, ask]);
  if (!facts?.model) return null;
  // The same figure the popover's card heads with (FE-224).
  const share = contextFigure(facts, snapshot)?.share ?? null;
  const limit = contextLimit(facts, snapshot, { compactAt, conductor });
  const warm = costNote !== null || (share !== null && share >= 0.8);
  const handleExpand = () => {
    setPopoverOpen(false);
    setDialogOpen(true);
  };
  return (
    <>
      <Popover
        open={popoverOpen}
        onOpenChange={(open) => {
          setPopoverOpen(open);
          if (open) ask();
        }}
      >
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
        {/* FE-224: never taller than the room it has: the body scrolls. */}
        <PopoverContent
          align="end"
          side="top"
          className="flex max-h-[min(70vh,var(--available-height))] w-80 flex-col gap-1 p-1.5"
        >
          {costNote && (
            // The same tinted alert as the chat's notice, its icon first.
            <div className="bg-tone-amber/10 text-foreground/80 mb-1 flex shrink-0 items-start gap-2 rounded-lg px-2.5 py-2 text-xs leading-relaxed">
              <HugeiconsIcon
                icon={InformationCircleIcon}
                className="text-tone-amber mt-px size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <p className="min-w-0 text-pretty">{costNote}</p>
            </div>
          )}
          <ContextCard
            facts={facts}
            snapshot={snapshot}
            loading={loading}
            compactAt={compactAt}
            limit={limit}
            onExpand={handleExpand}
          />
          {footer}
        </PopoverContent>
      </Popover>
      <ContextDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        facts={facts}
        snapshot={snapshot}
        loading={loading}
        limit={limit}
        costNote={costNote}
        footer={footer}
      />
    </>
  );
}
