// One ordered will-quit for the whole main process (BE-23).
//
// Modules register a named step here instead of calling
// `app.on("will-quit")`. Main's single listener (`index.ts`) runs them in
// `QUIT_ORDER`, then waits for the file watchers and exits.
//
// NOTE: Eleven listeners of their own passed Node's warning threshold of ten,
// and their order was only the order they happened to register in: the app
// database closed before the terminal and the conversations had stopped.
import { trace } from "./startup-trace";

/**
 * Every quit step, in the order it runs.
 *
 * 1. What the user sees: the menu bar icon.
 * 2. What would start new work: timers, the update schedule, routines, the
 *    reports scan, a dictation.
 * 3. Live work: terminals, agent engines, run ownership, board move locks.
 * 4. What is left to save: usage history, pending permissions.
 * 5. What serves other processes: the mobile gateway (its sockets close
 *    first), the control server, the kit socket, lwk.
 * 6. Files and storage, last, once nothing above writes: preview folders,
 *    then the app database.
 */
export const QUIT_ORDER = [
  "menu-bar",
  "metrics",
  "updater",
  "routines",
  "reports",
  "dictation",
  "terminal",
  "conversation",
  "orchestration",
  "projects",
  "usage-history",
  "permissions",
  "mobile-gateway",
  "control-server",
  "kit-socket",
  "lwk-serve",
  "worktree-previews",
  "app-db",
] as const;

export type QuitStep = (typeof QUIT_ORDER)[number];

interface Handler {
  run: () => unknown;
  once: boolean;
}

const steps = new Map<QuitStep, Handler[]>();

/**
 * Run `run` at quit, in `name`'s place in {@link QUIT_ORDER}.
 *
 * Like a will-quit listener: called with nothing, its result is not awaited,
 * so a promise it returns runs on alone. `once` drops it after its first run,
 * as `app.once` did.
 */
export function onQuit(
  name: QuitStep,
  run: () => unknown,
  options: { once?: boolean } = {},
): void {
  const handlers = steps.get(name) ?? [];
  handlers.push({ run, once: options.once === true });
  steps.set(name, handlers);
}

/**
 * Run every registered step in order.
 *
 * NOTE: A step that throws is logged and the next one still runs. As
 * separate listeners, a throw ended Electron's emit and skipped the rest.
 */
export function runQuitSteps(): void {
  for (const name of QUIT_ORDER) {
    const handlers = steps.get(name) ?? [];
    trace(`quit step ${name}: ${handlers.length} handler(s)`);
    for (const handler of [...handlers]) {
      if (handler.once) handlers.splice(handlers.indexOf(handler), 1);
      try {
        handler.run();
      } catch (error) {
        console.error(`[quit] ${name} failed`, error);
      }
    }
  }
}
