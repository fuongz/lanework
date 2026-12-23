import { useEffect, useState } from "react";
import type { EngineRetry } from "#/../shared/conversation";
import { OrbitSpinner } from "#/components/shared/common/orbit-spinner";
import { RollingText } from "./conversation-view.rolling";

/**
 * What a turn at work says of itself: "Working" and how long since the
 * prompt. The same words and clock on the chat's own line and on a turn's
 * running tools, so one takes over from the other without a jump.
 */
export function WorkingText({
  label,
  since,
}: {
  label: string;
  since: string | null;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const from = since ? Date.parse(since) : Number.NaN;
  const seconds = Number.isNaN(from)
    ? null
    : Math.max(0, Math.floor((now - from) / 1000));
  return (
    <>
      <span className="text-shimmer min-w-0 truncate">{label}</span>
      {seconds !== null && seconds > 0 && (
        <RollingText text={elapsed(seconds)} />
      )}
    </>
  );
}

/**
 * The chat's "still working" line: a turn is running with nothing drawn for
 * it yet. Seconds since the prompt tick beside it, so a long wait reads as
 * alive rather than stuck.
 *
 * While the CLI waits to retry a refused request (a 429), it says so and
 * counts down to the retry instead: minutes of "Working…" with nothing
 * coming read as a hang.
 */
export function WorkingLine({
  label,
  since,
  retry,
  agent,
}: {
  label: string;
  since: string | null;
  retry?: EngineRetry;
  /** The CLI's name, for the retry: "Codex". */
  agent: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  const counting = retry !== undefined;
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [counting]);
  if (retry) {
    const left = retry.at === null ? null : Math.ceil((retry.at - now) / 1000);
    const when = left === null || left <= 0 ? "now" : `in ${elapsed(left)}`;
    return (
      <div
        role="status"
        className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[length:calc(13px*var(--lw-font-scale,1))]"
      >
        <OrbitSpinner className="size-[13px]" />
        <span className="text-foreground">{retry.reason}.</span>
        <span>
          {agent} tries again {when}
          {retry.attempt !== null && retry.of !== null
            ? `, attempt ${retry.attempt} of ${retry.of}`
            : ""}
          .
        </span>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="text-muted-foreground flex items-center gap-2 text-[length:calc(13px*var(--lw-font-scale,1))]"
    >
      <OrbitSpinner className="size-[13px]" />
      <WorkingText label={label} since={since} />
    </div>
  );
}

/** `42s`, `3m 05s`. */
function elapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}
