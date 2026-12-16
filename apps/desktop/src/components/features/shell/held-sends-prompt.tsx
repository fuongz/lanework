import { PERMISSION_CARD } from "#/components/shared/conversation/permission-card";
import { HeldSendBody } from "#/components/shared/mobile/held-send";
import { useHeldSends } from "#/hooks/use-held-sends";

/**
 * FE-239: a prompt a paired phone sent, waiting for Allow or Deny, wherever
 * the person is in the app.
 *
 * A card at the window's bottom right, in the permission card's look. The
 * oldest waits on top; the rest are counted ("1 of 3") rather than stacked,
 * and the next one takes its place when this one is answered or ends. Draws
 * nothing while nothing waits.
 */
export function HeldSendsPrompt() {
  const { held, answering, answer } = useHeldSends();
  const send = held[0];
  if (!send) return null;
  return (
    <section
      aria-label="Prompt from a paired phone"
      className={`${PERMISSION_CARD} fixed right-4 bottom-10 z-50 w-[min(380px,calc(100vw-32px))]`}
    >
      <HeldSendBody
        // NOTE: Keyed so the countdown starts over for each prompt.
        key={send.id}
        send={send}
        busy={answering !== null}
        onAnswer={answer}
        aside={
          held.length > 1 ? (
            <span className="text-muted-foreground shrink-0 text-xs leading-[19.25px] font-normal tabular-nums">
              1 of {held.length}
            </span>
          ) : undefined
        }
      />
    </section>
  );
}
