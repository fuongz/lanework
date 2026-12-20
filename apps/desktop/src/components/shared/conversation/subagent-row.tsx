import {
  ArrowRight01Icon,
  CheckmarkCircle02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ConversationAgent } from "#/../shared/conversation";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import { useSidePane } from "#/stores/side-pane";

/**
 * Status mark for a sub-agent row: our app's spinner while running,
 * a check icon once finished.
 */
export function SubagentStatusIcon({
  running,
  error = false,
  className,
}: {
  running: boolean;
  error?: boolean;
  className?: string;
}) {
  if (running) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "startup-loading-spinner border-foreground/20 border-t-foreground/75 size-3.5 shrink-0 rounded-full border-[1.5px]",
          className,
        )}
      />
    );
  }
  return (
    <HugeiconsIcon
      icon={CheckmarkCircle02Icon}
      className={cn(
        "size-3.5 shrink-0",
        error ? "text-destructive" : "text-muted-foreground",
        className,
      )}
      strokeWidth={1.8}
      aria-hidden="true"
    />
  );
}

/**
 * Arrow icon button that opens a sub-agent's transcript, with a tooltip.
 */
export function SubagentOpenLink({
  slug,
  conversation,
  subagent,
  agent,
  title,
}: {
  slug: string;
  conversation: string;
  subagent: string;
  agent?: ConversationAgent;
  title?: string;
}) {
  const openSubagent = useSidePane((state) => state.openSubagent);
  const openConversation = useSidePane((state) => state.openConversation);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={() => {
              if (agent === "antigravity") {
                openConversation({
                  slug,
                  id: subagent,
                  title,
                });
              } else {
                openSubagent({
                  slug,
                  conversation,
                  sub: subagent,
                  agent,
                  title,
                });
              }
            }}
            aria-label="Open sub-agent"
            className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] grid size-6 shrink-0 place-items-center rounded-md transition-colors"
          />
        }
      >
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          className="size-3.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>Open sub-agent</TooltipContent>
    </Tooltip>
  );
}
