import { MicOff01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useMicrophoneDenied } from "#/stores/dictation";
import { MessageQueue } from "./message-queue";

const SENTENCE =
  "Lanework can't use the microphone. Allow it in System Settings, Privacy & Security, Microphone.";

/** Whether the last dictation was refused the microphone, until it listens. */
export function useMicrophoneEar(): boolean {
  return useMicrophoneDenied((state) => state.denied);
}

/**
 * The row of the microphone ear: one truncated line, and the whole ear is
 * one button that opens System Settings at the microphone's page.
 *
 * The button's `::after` covers the ear (its parent is `relative`), so a
 * click anywhere on it works and nothing interactive nests inside another.
 * Under 22rem of ear the action label goes, never a sliver of it.
 */
export function MicrophoneRow() {
  return (
    <div role="alert" className="@container/ear flex h-6 items-center gap-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label="Lanework can't use the microphone. Open System Settings."
              onClick={() =>
                void window.desktop?.dictation.openMicrophoneSettings()
              }
              className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none after:absolute after:inset-0 after:rounded-t-lg after:transition-colors hover:after:bg-foreground/[0.06] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
            />
          }
        >
          <HugeiconsIcon
            icon={MicOff01Icon}
            className="text-tone-amber size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="max-w-full min-w-0 shrink truncate">
            Lanework can't use the microphone
          </span>
          <span className="ml-auto hidden shrink-0 underline underline-offset-2 @[22rem]/ear:inline">
            Open System Settings
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="text-pretty">
          {SENTENCE}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/**
 * The ear for a page that has no stack of its own (the new-session page):
 * a tab of its own above the composer.
 */
export function MicrophoneEar({ joined }: { joined?: boolean }) {
  return (
    <MessageQueue
      className={joined ? "rounded-t-none" : undefined}
      lead={<MicrophoneRow />}
    />
  );
}
