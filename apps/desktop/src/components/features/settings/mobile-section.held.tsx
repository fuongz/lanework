import type { MobileHeldSend } from "#/../shared/mobile-settings";
import { HeldSendBody } from "#/components/shared/mobile/held-send";

/**
 * "Waiting for approval": every prompt a phone sent that is held for Allow or
 * Deny (FE-239), the same fields as the in-app card.
 *
 * The page adds this section only while something waits: an empty "nothing
 * waiting" box on a page about pairing would be noise.
 */
export function MobileHeldSends({
  held,
  answering,
  onAnswer,
}: {
  held: MobileHeldSend[];
  answering: string | null;
  onAnswer: (id: string, decision: "allow" | "deny") => void;
}) {
  return (
    <ul className="border-border divide-border flex flex-col divide-y rounded-xl border">
      {held.map((send) => (
        <li key={send.id} className="flex flex-col gap-3 px-4 py-3.5">
          <HeldSendBody
            send={send}
            busy={answering !== null}
            onAnswer={onAnswer}
          />
        </li>
      ))}
    </ul>
  );
}
