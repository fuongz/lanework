import { Alert02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import { AGENT_LABELS, type ConversationAgent } from "#/../shared/conversation";
import type { HarnessAgent } from "#/../shared/harness";
import { harnessDisabledMessage } from "#/../shared/harness-enabled";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { HARNESS_NAMES } from "#/components/shared/agents/harness-island.constants";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { MessageQueue } from "./message-queue";

/**
 * In place of the composer, on a conversation whose harness is turned off
 * (FE-202): it stays readable, and says where to turn the harness back on
 * to continue it.
 */
export function HarnessOffNote({ agent }: { agent: ConversationAgent }) {
  const name = AGENT_LABELS[agent];
  return (
    <section
      role="status"
      aria-label={`${name} is turned off`}
      data-testid="composer-harness-off"
      className="bg-card border-border flex items-start gap-3 rounded-2xl border px-3.5 py-3"
    >
      <AgentMark kind={agent} className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-0.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
        <span className="font-medium">{name} is turned off</span>
        <span className="text-muted-foreground leading-relaxed">
          This conversation stays readable. To continue it, turn {name} on in{" "}
          <Link
            to="/settings/harness/$cli"
            params={{ cli: agent }}
            className="text-foreground underline underline-offset-2"
          >
            Settings › Harness
          </Link>
          .
        </span>
      </div>
    </section>
  );
}

/**
 * The row a send refused by a turned-off harness leaves in the red ear above
 * the composer, on a conversation and on the new-session page alike.
 *
 * One truncated line like the trust and outdated rows: the short words stay
 * on it, the whole sentence is the tooltip, and the way to fix it stays a
 * link to that harness's page in Settings.
 */
export function HarnessOffEar({
  agent,
  joined,
}: {
  agent: HarnessAgent;
  /** Another ear sits right above: this one is a row under it, not a tab. */
  joined?: boolean;
}) {
  const name = HARNESS_NAMES[agent];
  return (
    <MessageQueue
      tone="destructive"
      className={joined ? "rounded-t-none" : undefined}
      lead={
        <div
          role="alert"
          className="@container/ear flex h-6 items-center gap-2"
        >
          {/* One link is the whole ear: its ::after covers the tab (the
              section is `relative`), so a click anywhere goes to Settings
              and nothing interactive nests inside another. The tooltip sits
              on the same element. */}
          <Tooltip>
            <TooltipTrigger
              render={
                <Link
                  to="/settings/harness/$cli"
                  params={{ cli: agent }}
                  aria-label={`${name} is turned off. Open Settings, Harness, to turn it on.`}
                  // A link answers Enter on its own; Space is added so the
                  // ear acts as the button it looks like.
                  onKeyDown={(event) => {
                    if (event.key !== " ") return;
                    event.preventDefault();
                    event.currentTarget.click();
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 outline-none after:absolute after:inset-0 after:rounded-t-lg after:transition-colors hover:after:bg-destructive/10 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-destructive"
                />
              }
            >
              <HugeiconsIcon
                icon={Alert02Icon}
                className="size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              {/* The name truncates first; under 22rem of ear the action label
                  goes, never a sliver of it. The ear stays the link and the
                  tooltip has the sentence. */}
              <span className="max-w-full shrink-0 truncate">
                {name} is off
              </span>
              <span className="ml-auto hidden shrink-0 underline underline-offset-2 @[22rem]/ear:inline">
                Turn on in Settings
              </span>
            </TooltipTrigger>
            <TooltipContent>{harnessDisabledMessage(agent)}</TooltipContent>
          </Tooltip>
        </div>
      }
    />
  );
}
