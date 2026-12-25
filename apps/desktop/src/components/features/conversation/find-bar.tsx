import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import type { Turn } from "#/../shared/conversation";
import { Button } from "#/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "#/components/ui/input-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import { useConversationFind } from "./use-conversation-find";

export interface ConversationFindHandle {
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  step: (delta: 1 | -1) => void;
}

interface FindBarProps {
  open: boolean;
  query: string;
  matchCount: number;
  activeIndex: number;
  loadingFull: boolean;
  focusRequestId: number;
  onQueryChange: (query: string) => void;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
}

export function FindBar({
  open,
  query,
  matchCount,
  activeIndex,
  loadingFull,
  focusRequestId,
  onQueryChange,
  onStep,
  onClose,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    } else if (!open && wasOpenRef.current) {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target?.isConnected) {
        requestAnimationFrame(() => target.focus());
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open || focusRequestId === 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequestId, open]);

  if (!open) return null;

  const hasQuery = query.trim().length > 0;
  const noResults = hasQuery && !loadingFull && matchCount === 0;
  const countLabel = !hasQuery
    ? ""
    : loadingFull
      ? "…"
      : matchCount === 0
        ? "0/0"
        : `${activeIndex + 1}/${matchCount}`;

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    if (event.key === "Enter" && event.target === inputRef.current) {
      event.preventDefault();
      event.stopPropagation();
      onStep(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const navDisabled = matchCount === 0;

  return (
    <div
      data-chat-find-bar=""
      className="pointer-events-auto absolute top-3 right-3 z-40 w-[min(22rem,calc(100%-1.5rem))]"
    >
      <InputGroup
        role="search"
        aria-label="Find in chat"
        onKeyDown={handleKeyDown}
        className="bg-popover border-border h-9 w-full rounded-lg shadow-md"
      >
        <InputGroupInput
          ref={inputRef}
          type="search"
          value={query}
          aria-label="Find in chat"
          // Chromium's own ✕ would sit beside the bar's Close button.
          className="[&::-webkit-search-cancel-button]:hidden"
          placeholder="Find in chat"
          maxLength={200}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onQueryChange(event.target.value)}
        />
        <InputGroupAddon align="inline-end" className="gap-0.5 pr-3">
          <span
            aria-live="polite"
            className={cn(
              "min-w-10 text-center text-xs tabular-nums",
              noResults ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {countLabel}
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Previous match"
                  disabled={navDisabled}
                  onClick={() => onStep(-1)}
                />
              }
            >
              <HugeiconsIcon
                icon={ArrowUp01Icon}
                className="size-3.5"
                strokeWidth={2}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent>Previous match</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Next match"
                  disabled={navDisabled}
                  onClick={() => onStep(1)}
                />
              }
            >
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className="size-3.5"
                strokeWidth={2}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent>Next match</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Close find"
                  onClick={onClose}
                />
              }
            >
              <HugeiconsIcon
                icon={Cancel01Icon}
                className="size-3.5"
                strokeWidth={2}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent>Close</TooltipContent>
          </Tooltip>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

/**
 * Owns chat find state below ConversationView so typing and stepping never
 * re-render the transcript or composer.
 */
export function ConversationFind({
  ref,
  project,
  conversationId,
  turns,
  earlier,
  scrollerRef,
  contentRef,
  onRevealTurn,
  onScrollToMatch,
}: {
  ref: RefObject<ConversationFindHandle | null>;
  project: string | null;
  conversationId: string;
  turns: readonly Turn[];
  earlier: number;
  scrollerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  onRevealTurn: (turnId: string) => void;
  onScrollToMatch: () => void;
}) {
  const find = useConversationFind({
    project,
    conversationId,
    turns,
    earlier,
    scrollerRef,
    contentRef,
    onRevealTurn,
    onScrollToMatch,
  });

  useImperativeHandle(
    ref,
    () => ({
      open: find.open,
      close: find.close,
      isOpen: () => find.isOpen,
      step: find.step,
    }),
    [find.open, find.close, find.isOpen, find.step],
  );

  return (
    <FindBar
      open={find.isOpen}
      query={find.query}
      matchCount={find.matchCount}
      activeIndex={find.activeIndex}
      loadingFull={find.loadingFull}
      focusRequestId={find.focusRequestId}
      onQueryChange={find.setQuery}
      onStep={find.step}
      onClose={find.close}
    />
  );
}
