import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { Turn } from "#/../shared/conversation";
import type { TerminalAgent } from "#/../shared/terminal";
import {
  type TurnHandlers,
  TurnView,
  WorkingLine,
} from "#/components/shared/conversation/embedded-conversation";
import { FOOT_SPACE } from "#/components/shared/conversation/floating-foot";
import { cn } from "#/lib/utils";

/** How near the end counts as at it, px. */
const END_SLACK = 40;

/** Read-only: nothing here asks, forks or replies. */
const HANDLERS: Record<TerminalAgent, TurnHandlers> = {
  claude: { kind: "claude", onAnswer: async () => {} },
  codex: { kind: "codex", onAnswer: async () => {} },
  opencode: { kind: "opencode", onAnswer: async () => {} },
};

/**
 * A sub-agent's turns, drawn as a session's chat is: what it was told as the
 * bubble on the right, its words and its tool calls down the left.
 *
 * Opens at the end, as a chat does, and stays there while it works, unless
 * the reader moved up.
 */
export function SubagentTurns({
  turns,
  working,
  agent,
  slug,
  conversation,
  embedded,
  before,
  after,
}: {
  turns: Turn[];
  working: boolean;
  agent: TerminalAgent;
  slug: string;
  /** The conversation it is a sub-agent of: its own ones open by it too. */
  conversation: string;
  /** In the side panel: the chat's narrower padding. */
  embedded: boolean;
  /** Said above the turns: what is missing of them. */
  before?: ReactNode;
  /** Said under them: how it ended, when no report says it. */
  after?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const footSpace = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const touched = useRef(false);

  // NOTE: Turns off screen settle to their height only once drawn, so the
  // end moves after the first paint: followed until the reader takes over.
  useLayoutEffect(() => {
    const box = scroller.current;
    const node = content.current;
    if (!box || !node) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current && (working || !touched.current))
        box.scrollTop = box.scrollHeight;
    });
    observer.observe(node);
    observer.observe(box);
    if (footSpace.current) observer.observe(footSpace.current);
    const touch = () => {
      touched.current = true;
    };
    const inputs = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const type of inputs)
      box.addEventListener(type, touch, { passive: true });
    return () => {
      observer.disconnect();
      for (const type of inputs) box.removeEventListener(type, touch);
    };
  }, [working]);

  const last = turns.at(-1);
  // A turn with something drawn says it is working itself.
  const live =
    working && last?.role === "assistant" && last.open && last.blocks.length > 0
      ? last
      : null;
  const told = turns.findLast((turn) => turn.role === "user");
  return (
    <div
      ref={scroller}
      onScroll={(event) => {
        if (!touched.current) return;
        const box = event.currentTarget;
        atEnd.current =
          box.scrollHeight - box.scrollTop - box.clientHeight < END_SLACK;
      }}
      className="min-h-0 flex-1 scroll-pb-[var(--chat-foot,0px)] overflow-y-auto [overflow-anchor:none]"
    >
      <div
        ref={content}
        className={cn(
          "mx-auto flex w-full max-w-[920px] min-w-0 flex-col gap-6",
          embedded ? "px-5 pt-4 pb-8" : "px-10 pt-6 pb-10",
        )}
      >
        {before}
        {turns.map((turn) => (
          <TurnView
            key={turn.id}
            turn={turn}
            delta=""
            live={turn === live}
            since={turn === live ? told?.at || null : null}
            slug={slug}
            conversation={conversation}
            handlers={HANDLERS[agent]}
            forking={false}
          />
        ))}
        {working && !live && (
          <WorkingLine label="Working" since={told?.at || null} agent={agent} />
        )}
        {after}
      </div>
      <div ref={footSpace} aria-hidden="true" className={FOOT_SPACE} />
    </div>
  );
}
