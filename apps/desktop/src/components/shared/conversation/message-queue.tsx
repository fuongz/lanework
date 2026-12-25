import {
  ArrowUp02Icon,
  Attachment01Icon,
  Delete02Icon,
  PauseIcon,
  PencilEdit02Icon,
  PlayIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import type { QueuedMessage } from "#/../shared/conversation";
import { Kbd } from "#/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { readEnvelope, visibleText } from "#/lib/orchestration-prompt";
import { cn } from "#/lib/utils";

const NO_QUEUE: QueuedMessage[] = [];
const noop = () => {};

/**
 * The messages the engine holds back, drawn on top of the composer.
 *
 * They could not go into the running turn yet. Each one can be taken back to
 * the composer to edit (✏️, or ↑ there for the last) or dropped. A queue that
 * Stop paused waits for Resume.
 *
 * A queued `/orchestrate` is the planning prompt it became: it is labelled as
 * the user typed it, never as the prompt (FE-91/U1). A repair has nothing the
 * user typed, so it cannot be taken back to edit, only dropped.
 */
export function MessageQueue({
  lead,
  bareLead = false,
  tone,
  className,
  queue = NO_QUEUE,
  paused = false,
  onEdit = noop,
  onRemove = noop,
  onSteer,
  onResume = noop,
  onClear = noop,
}: {
  /** A notice row stacked above the queue's own, inside the same tab. */
  lead?: ReactNode;
  /**
   * Render `lead` outside the queue's outer box (used when `NoticeStack` draws
   * 2+ separate stacked cards so no extra box wraps them).
   */
  bareLead?: boolean;
  /**
   * `destructive` tints the tab red, for a notice that stops a send (a
   * harness turned off). Rows inside use `currentColor`, so they follow.
   */
  tone?: "destructive";
  className?: string;
  /**
   * The queue and its actions are optional: the composer draws a notice-only
   * tab (no queue) above its own field, on every page that has one.
   */
  queue?: QueuedMessage[];
  paused?: boolean;
  onEdit?: (id: string) => void;
  onRemove?: (id: string) => void;
  onSteer?: (id: string) => void;
  onResume?: () => void;
  onClear?: () => void;
}) {
  if (queue.length === 0 && !lead) return null;
  const failed = queue.some((message) => message.error);
  const toneSurface =
    tone === "destructive"
      ? "bg-[color-mix(in_oklab,var(--destructive)_10%,var(--background))] border-destructive/30 text-destructive"
      : "bg-[color-mix(in_oklab,var(--muted)_60%,var(--background))] border-border text-muted-foreground";
  const toneText =
    tone === "destructive" ? "text-destructive" : "text-muted-foreground";

  const queueContent = queue.length > 0 && (
    <>
      <div
        className={`flex h-6 items-center gap-2 ${lead && !bareLead ? "border-border/60 border-t" : ""}`}
      >
        {paused && (
          <HugeiconsIcon
            icon={PauseIcon}
            className="size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 flex-1 truncate">
          {paused
            ? failed
              ? "A message could not be sent"
              : "Queue paused because you stopped"
            : `${queue.length} queued`}
        </span>
        {paused && (
          <button
            type="button"
            onClick={onResume}
            className="hover:bg-foreground/[0.06] hover:text-foreground flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 transition-colors"
          >
            <HugeiconsIcon
              icon={PlayIcon}
              className="size-3.5"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            {failed ? "Retry" : "Resume"}
          </button>
        )}
        <button
          type="button"
          onClick={onClear}
          className="hover:text-foreground shrink-0 underline underline-offset-2 transition-colors"
        >
          Clear
        </button>
      </div>
      <ul>
        {queue.map((message, index) => {
          const said = visibleText(message.text).trim();
          const label =
            said ||
            `${message.attachments.length} attachment${message.attachments.length === 1 ? "" : "s"}`;
          const editable = readEnvelope(message.text)?.kind !== "repair";
          return (
            <li
              key={message.id}
              className="border-border/60 flex min-h-7 items-center gap-1 border-t"
            >
              <div className="min-w-0 flex-1 py-1">
                <p
                  className="text-foreground/80 flex min-w-0 items-center gap-2"
                  title={label}
                >
                  <span className="truncate">{label}</span>
                  {/* The count behind a paperclip rather than a "·". */}
                  {said && message.attachments.length > 0 && (
                    <span className="text-muted-foreground flex shrink-0 items-center gap-0.5 tabular-nums">
                      <HugeiconsIcon
                        icon={Attachment01Icon}
                        className="size-3"
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                      {message.attachments.length}
                      <span className="sr-only">attached</span>
                    </span>
                  )}
                </p>
                {message.error && (
                  <p role="alert" className="text-destructive truncate">
                    {message.error}
                  </p>
                )}
              </div>
              {onSteer && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Steer now"
                        onClick={() => onSteer(message.id)}
                        className="hover:bg-foreground/[0.06] hover:text-foreground grid size-6 shrink-0 place-items-center rounded-md transition-colors"
                      />
                    }
                  >
                    <HugeiconsIcon
                      icon={ArrowUp02Icon}
                      className="size-3.5"
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  </TooltipTrigger>
                  <TooltipContent className="gap-2">
                    Steer now
                    {index === 0 && <Kbd>⇧⌘↩</Kbd>}
                  </TooltipContent>
                </Tooltip>
              )}
              {editable && (
                <button
                  type="button"
                  title="Edit queued message"
                  aria-label="Edit queued message"
                  onClick={() => onEdit(message.id)}
                  className="hover:bg-foreground/[0.06] hover:text-foreground grid size-6 shrink-0 place-items-center rounded-md transition-colors"
                >
                  <HugeiconsIcon
                    icon={PencilEdit02Icon}
                    className="size-3.5"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </button>
              )}
              <button
                type="button"
                title="Remove queued message"
                aria-label="Remove queued message"
                onClick={() => onRemove(message.id)}
                className="hover:bg-foreground/[0.06] hover:text-foreground grid size-6 shrink-0 place-items-center rounded-md transition-colors"
              >
                <HugeiconsIcon
                  icon={Delete02Icon}
                  className="size-3.5"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );

  return (
    <section
      aria-label={queue.length > 0 ? "Queued messages" : "Notices"}
      className={cn(
        // Opaque: the chat scrolls behind it.
        "relative mx-3 text-xs",
        bareLead
          ? toneText
          : cn("rounded-t-lg border border-b-0 px-2.5 py-1", toneSurface),
        className,
      )}
    >
      {lead}
      {bareLead && queueContent ? (
        <div className={cn("border-x border-t px-2.5 py-1", toneSurface)}>
          {queueContent}
        </div>
      ) : (
        queueContent
      )}
    </section>
  );
}
