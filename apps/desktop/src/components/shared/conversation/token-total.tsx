import { ArrowDataTransferVerticalIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactElement, ReactNode } from "react";
import {
  type SessionTokens,
  sessionTokenTotal,
} from "#/../shared/conversation";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { compact } from "#/lib/conversation-format";
import { cn } from "#/lib/utils";

/**
 * The mark for a token total: the composer's own "Tokens in and out" icon,
 * so a bare number reads as tokens wherever it stands.
 */
export const TOKENS_ICON = ArrowDataTransferVerticalIcon;

/**
 * A token total's breakdown, as its tooltip says it: the total first, then
 * Input, Output, Cache read and Cache write (when the agent writes one), each
 * as a full number.
 */
function TokenBreakdown({
  tokens,
  note,
}: {
  tokens: SessionTokens;
  note?: string;
}) {
  const full = (value: number) => value.toLocaleString();
  const parts: [string, number][] = [
    ["Input", tokens.input],
    ["Output", tokens.output],
    ["Cache read", tokens.cacheRead],
  ];
  if (tokens.cacheWrite !== null)
    parts.push(["Cache write", tokens.cacheWrite]);
  return (
    <span className="flex flex-col gap-1">
      <span className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
        <span className="font-medium">Total</span>
        <span className="text-end font-medium tabular-nums">
          {full(sessionTokenTotal(tokens))}
        </span>
        {parts.map(([label, value]) => (
          <span key={label} className="contents">
            <span className="opacity-70">{label}</span>
            <span className="text-end tabular-nums">{full(value)}</span>
          </span>
        ))}
      </span>
      {(note || tokens.subagents) && (
        <span className="opacity-70">
          {[note, tokens.subagents ? "Sub-agents included" : null]
            .filter(Boolean)
            .join(". ")}
        </span>
      )}
    </span>
  );
}

/**
 * `children` (the trigger, one element) with the token breakdown in a
 * ui/tooltip, for a total drawn in a style of its own.
 */
export function TokenTooltip({
  tokens,
  note,
  children,
}: {
  tokens: SessionTokens;
  /** Under the breakdown: whose tokens they are, when it is not plain. */
  note?: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>
        <TokenBreakdown tokens={tokens} note={note} />
      </TooltipContent>
    </Tooltip>
  );
}

/** `33.4k` for a session's tokens: the compact total every view shows. */
export function tokenTotalText(tokens: SessionTokens): string {
  return compact(sessionTokenTotal(tokens));
}

/**
 * One compact token total behind the tokens mark, its breakdown in a tooltip
 * (FE-226). Nothing when the tokens could not be read, never a 0; the slot
 * keeps its width either way, so a row does not shift when they arrive.
 */
export function TokenTotal({
  tokens,
  note,
  className,
}: {
  tokens: SessionTokens | null;
  note?: string;
  className?: string;
}) {
  const slot = cn(
    "text-muted-foreground inline-flex shrink-0 items-center justify-end gap-0.5 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums",
    className,
  );
  const inner = (mark: boolean, text: ReactNode) => (
    <>
      <HugeiconsIcon
        icon={TOKENS_ICON}
        className={cn("size-3 shrink-0 opacity-70", !mark && "invisible")}
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <span className="inline-block min-w-[4ch] text-end">{text}</span>
    </>
  );
  if (!tokens)
    return (
      <span aria-hidden="true" className={slot}>
        {inner(false, null)}
      </span>
    );
  return (
    <TokenTooltip tokens={tokens} note={note}>
      <span className={slot}>
        {inner(true, tokenTotalText(tokens))}
        <span className="sr-only"> tokens in total</span>
      </span>
    </TokenTooltip>
  );
}
