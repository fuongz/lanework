import { useEffect } from "react";
import { create } from "zustand";
import { ipcMessage } from "#/lib/ipc-error";
import { findDesktopSurface } from "#/server/desktop";
import type {
  AccountHarness,
  AccountLabels,
  DesktopInstancesApi,
  HarnessInstance,
  InstanceQuota,
  InstancesList,
} from "../../shared/accounts";

/**
 * Each harness's instances (FE-197): "Claude Code", "Claude Code - Personal".
 *
 * One list for Settings, the pickers and the usage island. Main owns it: what
 * a call or `onChanged` hands back replaces it whole. Who each instance is
 * signed in as and its quota are read on demand and kept here by id.
 */
interface InstancesState {
  list: InstancesList | null;
  /** Who each instance is signed in as; null when the read failed. */
  labels: Record<string, AccountLabels | null>;
  /** Each instance's quota as last read. */
  quotas: Record<string, InstanceQuota>;
  /** Instances whose sign-in is open in Terminal, until they read signed in. */
  signingIn: string[];
  error: string | null;
  load: () => Promise<void>;
  /** Sign `id` in, in Terminal; it reads "Finish signing in" until it is. */
  startLogin: (id: string) => Promise<void>;
  /** Read who `id` is signed in as again. */
  probe: (id: string) => Promise<AccountLabels | null>;
  /** Read `id`'s quota; main caches it briefly, so this is cheap. */
  readQuota: (id: string) => Promise<void>;
}

/** The instances surface, or null in a window without it (a preview). */
export function instancesSurface(): DesktopInstancesApi | null {
  return findDesktopSurface("harness")?.instances ?? null;
}

/** A list asked for before a later one must not land after it. */
let generation = 0;

export const useInstances = create<InstancesState>((set) => ({
  list: null,
  labels: {},
  quotas: {},
  signingIn: [],
  error: null,
  load: async () => {
    const surface = instancesSurface();
    if (!surface) return;
    const mine = ++generation;
    try {
      const list = await surface.list();
      if (generation === mine) set({ list, error: null });
    } catch (failure) {
      if (generation === mine)
        set({ error: ipcMessage(failure, "Could not read the harnesses.") });
    }
  },
  probe: async (id) => {
    const surface = instancesSurface();
    if (!surface) return null;
    const who = await surface.probe({ id }).catch(() => null);
    set((state) => ({
      labels: { ...state.labels, [id]: who },
      signingIn: who?.signedIn
        ? state.signingIn.filter((entry) => entry !== id)
        : state.signingIn,
    }));
    return who;
  },
  startLogin: async (id) => {
    const surface = instancesSurface();
    if (!surface) return;
    await surface.startLogin({ id });
    set((state) => ({
      signingIn: state.signingIn.includes(id)
        ? state.signingIn
        : [...state.signingIn, id],
    }));
  },
  readQuota: async (id) => {
    const surface = instancesSurface();
    if (!surface) return;
    try {
      const quota = await surface.quota({ id });
      set((state) => ({ quotas: { ...state.quotas, [id]: quota } }));
    } catch {
      // No quota line for it: nothing else depends on the read.
    }
  },
}));

/**
 * Read the list once and follow every change main pushes, while mounted.
 * More than one caller only costs a listener each.
 */
export function useInstancesWatch(): void {
  const load = useInstances((state) => state.load);
  useEffect(() => {
    const surface = instancesSurface();
    if (!surface) return;
    const stop = surface.onChanged((list) => {
      generation++;
      useInstances.setState({ list, error: null });
    });
    void load();
    return stop;
  }, [load]);
}

const NO_INSTANCES: HarnessInstance[] = [];

/** `harness`'s instances, the default first; none for a harness without. */
export function instancesOf(
  list: InstancesList | null,
  harness: string | null | undefined,
): HarnessInstance[] {
  if (!list || !harness) return NO_INSTANCES;
  const own = list.instances.filter((entry) => entry.harness === harness);
  return own.length ? own : NO_INSTANCES;
}

/** `harness`'s instances, following main's list. */
export function useHarnessInstances(
  harness: string | null | undefined,
): HarnessInstance[] {
  useInstancesWatch();
  const list = useInstances((state) => state.list);
  return instancesOf(list, harness);
}

/** What a new conversation of `harness` starts on: its last picked, else its default. */
export function lastPickedOf(
  list: InstancesList | null,
  harness: AccountHarness,
): string {
  return list?.lastPicked[harness] ?? harness;
}
