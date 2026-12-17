import { useEffect } from "react";
import { create } from "zustand";
import { ipcMessage } from "#/lib/ipc-error";
import { findDesktopSurface } from "#/server/desktop";
import {
  isProjectMuted,
  type NotificationKind,
  type NotificationMuteHours,
  type ProjectNotificationPrefs,
  type ProjectNotificationPrefsMap,
} from "../../shared/notifications";

// Each project's notification choices (FE-201), as main holds them: kinds a
// project turns off and its mute. Main broadcasts every change, so a mute set
// from the rail shows in Settings and the Inbox at once.

interface NotificationProjectsState {
  /** By project slug; null until the first read. */
  prefs: ProjectNotificationPrefsMap | null;
  /**
   * The clock mutes are read against, moved on when the next timed mute
   * ends, so a muted mark goes away on its own.
   */
  now: number;
  error: string | null;
}

export const useNotificationProjects = create<NotificationProjectsState>(
  () => ({ prefs: null, now: Date.now(), error: null }),
);

/** setTimeout's longest delay; a later end is timed again from there. */
const TIMER_MAX = 2_147_483_647;

let watchers = 0;
let unsubscribe: (() => void) | null = null;
let timer: number | null = null;
/** As in `stores/pulls.ts`: an older read must not win over a newer one. */
let ticket = 0;

/** Wake when the soonest timed mute ends, to read the clock again. */
function schedule(prefs: ProjectNotificationPrefsMap): void {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  const now = Date.now();
  let next = Number.POSITIVE_INFINITY;
  for (const project of Object.values(prefs)) {
    // A kind's mute (BE-50) ends on its own too.
    const ends = [
      project.mutedUntil,
      ...Object.values(project.mutedKinds ?? {}),
    ];
    for (const until of ends)
      if (typeof until === "number" && until > now && until < next)
        next = until;
  }
  if (next === Number.POSITIVE_INFINITY) return;
  timer = window.setTimeout(
    () => {
      const current = useNotificationProjects.getState().prefs;
      useNotificationProjects.setState({ now: Date.now() });
      if (current) schedule(current);
    },
    Math.min(next - now + 50, TIMER_MAX),
  );
}

function apply(prefs: ProjectNotificationPrefsMap): void {
  ++ticket;
  useNotificationProjects.setState({ prefs, now: Date.now(), error: null });
  schedule(prefs);
}

/** Read every project's choices again. */
export async function refreshNotificationProjects(): Promise<void> {
  const api = findDesktopSurface("notifications");
  if (!api) return;
  const mine = ++ticket;
  try {
    const prefs = await api.projects();
    if (mine === ticket) apply(prefs);
  } catch (error) {
    if (mine === ticket)
      useNotificationProjects.setState({
        error: ipcMessage(error, "Could not read the project notifications."),
      });
  }
}

/**
 * Keep the store current while mounted: the first watcher reads and listens
 * to main's broadcast, the last one stops.
 */
export function useNotificationProjectsWatch(): void {
  useEffect(() => {
    watchers += 1;
    if (watchers === 1) {
      unsubscribe =
        findDesktopSurface("notifications")?.onProjects(apply) ?? null;
      void refreshNotificationProjects();
    }
    return () => {
      watchers -= 1;
      if (watchers > 0) return;
      unsubscribe?.();
      unsubscribe = null;
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
  }, []);
}

/** One project's choices; undefined when it has none. */
export function useProjectNotificationPrefs(
  slug: string | null | undefined,
): ProjectNotificationPrefs | undefined {
  return useNotificationProjects((state) =>
    slug ? state.prefs?.[slug] : undefined,
  );
}

/** Whether a project is muted now. */
export function useProjectMuted(slug: string | null | undefined): boolean {
  return useNotificationProjects((state) =>
    slug ? isProjectMuted(state.prefs?.[slug], state.now) : false,
  );
}

/** Run one change in main and hold what it answers. */
async function change(
  run: () => Promise<ProjectNotificationPrefsMap> | undefined,
  failure: string,
): Promise<void> {
  try {
    const prefs = await run();
    if (prefs) apply(prefs);
  } catch (error) {
    useNotificationProjects.setState({ error: ipcMessage(error, failure) });
    throw error;
  }
}

/** Mute a project for `hours`, or until resumed when null. */
export function muteNotificationProject(
  slug: string,
  hours: NotificationMuteHours | null,
): Promise<void> {
  return change(
    () => findDesktopSurface("notifications")?.mute(slug, hours),
    "Could not mute the project.",
  );
}

/** End a project's mute. */
export function resumeNotificationProject(slug: string): Promise<void> {
  return change(
    () => findDesktopSurface("notifications")?.resume(slug),
    "Could not resume the project's notifications.",
  );
}

/** End one kind's mute for a project (BE-50). */
export function unmuteNotificationKind(
  slug: string,
  kind: NotificationKind,
): Promise<void> {
  return change(
    () => findDesktopSurface("notifications")?.unmuteKind(slug, kind),
    "Could not unmute this kind of notification.",
  );
}

/** Turn these kinds off for a project's banners, the rest on. */
export function setNotificationProjectDisabled(
  slug: string,
  disabled: NotificationKind[],
): Promise<void> {
  return change(
    () =>
      findDesktopSurface("notifications")?.setProjectDisabled(slug, disabled),
    "Could not save the project's notifications.",
  );
}
