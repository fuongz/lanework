// Timestamped marks of startup, the watcher and quit (BE-22), for a spec that
// asks: `LANEWORK_TEST_TRACE_STARTUP=<folder>` appends them to
// `<folder>/<pid>.log`. Unset, or in a packaged build, `trace` does nothing.
//
// NOTE: Written synchronously, one line a mark, so an abort on quit keeps
// every line before it.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import * as electron from "electron";
import { testEnv } from "./test-seams";

const folder = testEnv("LANEWORK_TEST_TRACE_STARTUP");
const file = folder ? join(folder, `${process.pid}.log`) : null;
if (file && folder) {
  try {
    mkdirSync(folder, { recursive: true });
  } catch {
    // Every append below fails quietly too.
  }
}

/** Whether marks are written. */
export const tracing = file !== null;

/** Appends `mark`, with the ms since the process started. */
export function trace(mark: string): void {
  if (!file) return;
  const ms = (performance.timeOrigin + performance.now() - startedAt).toFixed(
    0,
  );
  try {
    appendFileSync(file, `${new Date().toISOString()} +${ms}ms ${mark}\n`);
  } catch {
    // A trace never breaks the app.
  }
}

// The process's own start, which comes before this module runs.
const startedAt = Date.now() - process.uptime() * 1000;
trace(`process start; module eval; home=${process.env.LANEWORK_HOME ?? ""}`);

// Under Playwright, its loader holds Electron's `ready` until the runner
// calls `__playwright_run()` through the inspector: mark both halves.
if (file && process.versions.electron) {
  const app = electron.app;
  const emit = app.emit.bind(app);
  app.emit = ((event: string | symbol, ...args: unknown[]) => {
    if (event === "ready") trace("electron ready emitted");
    return emit(event, ...args);
  }) as typeof app.emit;
  const holder = globalThis as { __playwright_run?: () => Promise<void> };
  const run = holder.__playwright_run;
  trace(`playwright loader ${run ? "present" : "absent"}`);
  if (run)
    holder.__playwright_run = async () => {
      trace("__playwright_run called");
      await run();
      trace("__playwright_run done");
    };
}
