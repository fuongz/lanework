import { useCallback, useEffect, useState } from "react";
import type { MobileHeldSend } from "#/../shared/mobile-settings";
import { notify } from "#/stores/notify";

/** Main's own sentence for a prompt that is gone; the toast says ours. */
const GONE = "not waiting";

/**
 * The prompts a paired phone sent that wait for Allow or Deny on this Mac
 * (FE-239), oldest first.
 *
 * Main pushes the whole list on every change (a new send, an answer, an
 * expiry, a revoke, the kill switch, the gateway off), so the list is read
 * once and then followed; an answer's own reply is only a faster copy of the
 * next push. `answering` is the id with a call in flight, so a row's buttons
 * stay off until main has replied.
 */
export function useHeldSends() {
  const [held, setHeld] = useState<MobileHeldSend[]>([]);
  const [answering, setAnswering] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void window.desktop?.mobile
      .heldSends()
      .then(setHeld)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    return window.desktop?.mobile.onHeldSends(setHeld);
  }, [refresh]);

  const answer = useCallback(
    (id: string, decision: "allow" | "deny") => {
      setAnswering(id);
      void window.desktop?.mobile
        .answerHeldSend(id, decision)
        .then(setHeld)
        .catch((error: unknown) => {
          const gone = error instanceof Error && error.message.includes(GONE);
          notify(
            "error",
            gone
              ? "This prompt isn't waiting anymore."
              : "Couldn't answer this prompt. Try again.",
          );
          refresh();
        })
        .finally(() => setAnswering(null));
    },
    [refresh],
  );

  return { held, answering, answer };
}
