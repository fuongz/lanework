import { create } from "zustand";
import { findDesktopSurface } from "#/server/desktop";
import { HARNESS_AGENTS, type HarnessAgent } from "../../shared/harness";
import type { DesktopHarnessEnabledApi } from "../../shared/harness-enabled";
import { useNewChatDefaultsStore } from "./new-chat-defaults";

/**
 * Each harness's Enabled switch (FE-202), as main last reported it.
 *
 * A disabled harness offers nothing new (no picker entry, no new session, no
 * usage), while its past sessions stay listed and readable.
 *
 * NOTE: Every agent reads as enabled until main answers, the same default
 * main applies to a CLI it has not probed yet: nothing the user relies on
 * blinks away while the app starts.
 */
interface HarnessEnabledState {
  enabled: Record<HarnessAgent, boolean>;
  /** Whether main's first answer has come back. */
  loaded: boolean;
  /** An agent whose switch is being written. */
  saving: HarnessAgent | null;
  error: string | null;
  set: (agent: HarnessAgent, enabled: boolean) => Promise<void>;
}

// NOTE: every harness, Antigravity too (BE-25). One missing reads as
// `undefined`, and a Switch first drawn with `checked={undefined}` stays
// uncontrolled: it showed off for good, whatever main answered next.
const ALL_ON = Object.fromEntries(
  HARNESS_AGENTS.map((agent) => [agent, true]),
) as Record<HarnessAgent, boolean>;

function surface(): DesktopHarnessEnabledApi | undefined {
  return findDesktopSurface("harness")?.enabled;
}

/**
 * The request ticket: an answer asked for before a push or a later answer
 * must not land after it.
 */
let generation = 0;

export const useHarnessEnabledStore = create<HarnessEnabledState>((set) => ({
  enabled: ALL_ON,
  loaded: false,
  saving: null,
  error: null,
  set: async (agent, enabled) => {
    const api = surface();
    if (!api) return;
    const mine = ++generation;
    set({ saving: agent, error: null });
    try {
      const next = await api.set(agent, enabled);
      if (generation === mine) set({ enabled: next, loaded: true });
      if (!enabled) {
        void useNewChatDefaultsStore.getState().clearHarnessDefaults(agent);
      }
    } catch (error) {
      set({
        error:
          error instanceof Error ? error.message : "Could not save the switch.",
      });
    } finally {
      set({ saving: null });
    }
  },
}));

let started = false;

/**
 * Read the switches once and follow every change main pushes, for the life
 * of the window. Safe to call from anywhere, any number of times.
 */
function ensureLoaded(): void {
  if (started) return;
  const api = surface();
  if (!api) return;
  started = true;
  api.onChanged((enabled) => {
    generation++;
    useHarnessEnabledStore.setState({ enabled, loaded: true });
  });
  const mine = ++generation;
  api
    .get()
    .then((enabled) => {
      if (generation === mine)
        useHarnessEnabledStore.setState({ enabled, loaded: true });
    })
    .catch(() => {
      // Keep every agent on: a failed read must not hide a harness.
      useHarnessEnabledStore.setState({ loaded: true });
    });
}

/** Each harness's effective switch, following main's changes. */
export function useEnabledHarnesses(): Record<HarnessAgent, boolean> {
  ensureLoaded();
  return useHarnessEnabledStore((state) => state.enabled);
}

/** Whether one harness is enabled, following main's changes. */
export function useHarnessEnabled(agent: HarnessAgent): boolean {
  ensureLoaded();
  return useHarnessEnabledStore((state) => state.enabled[agent] ?? true);
}

/** Whether a harness is enabled, read now (outside React). */
export function isHarnessEnabled(agent: HarnessAgent): boolean {
  ensureLoaded();
  return useHarnessEnabledStore.getState().enabled[agent] ?? true;
}

/** The enabled agents of a list, in its order. */
export function enabledOnly<T extends HarnessAgent>(
  agents: readonly T[],
  enabled: Record<HarnessAgent, boolean>,
): T[] {
  return agents.filter((agent) => enabled[agent] ?? true);
}
