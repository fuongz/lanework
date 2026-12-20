import { Clock01Icon, SmartPhone01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";
import type { MobileHeldSend } from "#/../shared/mobile-settings";
import { PERMISSION_PILL } from "#/components/shared/conversation/permission-card";
import { Button } from "#/components/ui/button";

/** m:ss, rounded up so the last second reads 0:01, never 0:00 while it waits. */
function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Time left until `expiresAt`, ticking once a second. */
function useRemaining(expiresAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return expiresAt - now;
}

/**
 * One prompt waiting on the Mac: who sent it, to which project, what it says,
 * how long is left, and Allow or Deny.
 *
 * The in-app card and the Settings list draw the shell round it. The device's
 * name is the phone's own text, so it is plain text and truncated; the
 * preview is plain text in a block like the permission card's command.
 */
export function HeldSendBody({
  send,
  busy,
  onAnswer,
  aside,
}: {
  send: MobileHeldSend;
  busy: boolean;
  onAnswer: (id: string, decision: "allow" | "deny") => void;
  /** Beside the title: "1 of 3" on the in-app card. */
  aside?: ReactNode;
}) {
  const remaining = useRemaining(send.expiresAt);
  return (
    <>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="flex min-w-0 items-start gap-2 text-[length:calc(14px*var(--lw-font-scale,1))] leading-snug font-medium text-pretty">
          <HugeiconsIcon
            icon={SmartPhone01Icon}
            className="text-tone-amber mt-[0.2em] size-4 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="flex min-w-0 flex-1 items-baseline gap-1">
            <span className="truncate">{send.deviceName}</span>
            <span className="shrink-0">wants to send a prompt</span>
          </span>
          {aside}
        </h3>
        <p className="text-muted-foreground ps-6 text-[length:calc(13px*var(--lw-font-scale,1))] [overflow-wrap:anywhere]">
          To {send.projectName}
        </p>
      </div>
      <pre className="bg-foreground/[0.04] max-h-32 overflow-auto rounded-lg p-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] leading-relaxed break-words whitespace-pre-wrap">
        <code>{send.preview}</code>
      </pre>
      <div className="flex items-center gap-1.5">
        <span
          role="timer"
          aria-live="off"
          className="text-muted-foreground flex items-center gap-1 text-xs tabular-nums"
        >
          <HugeiconsIcon
            icon={Clock01Icon}
            className="size-3.5"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          {clock(remaining)} left
        </span>
        <span className="ml-auto" />
        <Button
          size="sm"
          variant="secondary"
          className={PERMISSION_PILL}
          disabled={busy}
          onClick={() => onAnswer(send.id, "deny")}
        >
          Deny
        </Button>
        <Button
          size="sm"
          className={PERMISSION_PILL}
          disabled={busy}
          onClick={() => onAnswer(send.id, "allow")}
        >
          Allow
        </Button>
      </div>
    </>
  );
}
