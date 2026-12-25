import { useEffect } from "react";
import { useTerminal } from "#/stores/terminal";

/** How long after each unfinished check the next one starts, then no more. */
const RETRY_MS = [5_000, 20_000, 60_000];

/**
 * Ask which agent CLIs this machine has, and ask again while no check has
 * finished (FE-273): after each of {@link RETRY_MS}, and whenever the window
 * is focused.
 *
 * A finished check ends it, whatever it found: no more shells are started.
 *
 * @param wanted Something here needs the answer.
 */
export function useAgentsCheck(wanted: boolean): void {
  const loadAgents = useTerminal((state) => state.loadAgents);
  useEffect(() => {
    if (!wanted) return;
    const answered = () => useTerminal.getState().agentsAnswered;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const ask = async () => {
      await loadAgents();
      const wait = RETRY_MS[tries++];
      if (stopped || answered() || wait === undefined) return;
      timer = setTimeout(() => {
        if (!answered()) void ask();
      }, wait);
    };
    const onFocus = () => {
      if (!answered()) void loadAgents();
    };
    void ask();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [wanted, loadAgents]);
}
