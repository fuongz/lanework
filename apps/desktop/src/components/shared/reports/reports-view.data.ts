import { useCallback, useEffect, useState } from "react";
import type { ReportsRequest, ReportsResponse } from "#/../shared/reports";
import { ipcMessage } from "#/lib/ipc-error";
import { desktopSurface, findDesktopSurface } from "#/server/desktop";

interface ReportsState {
  /** The last answer, kept while a new window is read so the page holds still. */
  data: ReportsResponse | null;
  error: string | null;
  /** A read is in flight. */
  reading: boolean;
  /** A rescan (⟳) is in flight. */
  scanning: boolean;
}

/**
 * The window's rows, read again when the window or scope changes and when
 * main says the rollup took in days inside it.
 */
export function useReports(request: ReportsRequest) {
  const { project, from, to } = request;
  const [state, setState] = useState<ReportsState>({
    data: null,
    error: null,
    reading: true,
    scanning: false,
  });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((value) => value + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is how a reload asks for a new read.
  useEffect(() => {
    let live = true;
    setState((current) => ({ ...current, reading: true }));
    // In a promise, so a window with no preload shows its sentence as the
    // error instead of throwing during render.
    Promise.resolve()
      .then(() => desktopSurface("reports").get({ project, from, to }))
      .then(
        (data) => {
          if (live)
            setState((s) => ({ ...s, data, error: null, reading: false }));
        },
        (failure: unknown) => {
          if (live)
            setState((s) => ({
              ...s,
              error: ipcMessage(failure, "Could not read the reports."),
              reading: false,
            }));
        },
      );
    return () => {
      live = false;
    };
  }, [project, from, to, tick]);

  useEffect(
    () =>
      findDesktopSurface("reports")?.onChanged((change) => {
        if (
          change.days === null ||
          change.days.some((day) => day >= from && day <= to)
        )
          reload();
      }),
    [from, to, reload],
  );

  const scan = useCallback(async () => {
    setState((s) => ({ ...s, scanning: true }));
    try {
      await desktopSurface("reports").refresh();
    } catch (failure) {
      setState((s) => ({
        ...s,
        error: ipcMessage(failure, "Could not scan again."),
      }));
    } finally {
      setState((s) => ({ ...s, scanning: false }));
      reload();
    }
  }, [reload]);

  return { ...state, reload, scan };
}
