import { useEffect, useState } from "react";
import { create } from "zustand";
import { ipcMessage } from "#/lib/ipc-error";
import { readStored, writeStored } from "#/lib/stored";
import { desktopSurface, findDesktopSurface } from "#/server/desktop";
import type {
  ActivityEntry,
  AssistantPolicy,
  AssistantRhythm,
  AssistantRhythmSlot,
  AttentionItem,
  AttentionResolution,
} from "../../shared/assistant";

/**
 * Each project's Assistant (FE-206) as main last reported it: what waits on
 * the user (the attention queue), what was done on its own (the activity
 * log), and its autonomy policy.
 *
 * - Attention and activity are keyed by the project's key (its cloud id, or
 *   its slug), as conversations and conductors are; the policy by slug, as
 *   the autonomy dial is.
 * - A key absent from a record has not been read yet.
 * - Main's change event reads again only what was read before, so a project
 *   nobody looked at costs nothing.
 */
interface AssistantState {
  attention: Record<string, AttentionItem[]>;
  activity: Record<string, ActivityEntry[]>;
  policies: Record<string, AssistantPolicy>;
  /** By `attention:<key>`, `activity:<key>` or `policy:<slug>`. */
  errors: Record<string, string>;
  loadAttention: (project: string) => Promise<void>;
  loadActivity: (project: string) => Promise<void>;
  loadPolicy: (slug: string) => Promise<void>;
  /**
   * Approve or deny one item. It leaves the list at once; main's change
   * event brings the list back in step.
   *
   * @returns Why it failed, or null.
   */
  resolve: (
    project: string,
    resolution: AttentionResolution,
  ) => Promise<string | null>;
  /**
   * Store a policy. Shown at once; put back to what main holds when it
   * refuses.
   *
   * @returns Why it failed, or null.
   */
  setPolicy: (slug: string, policy: AssistantPolicy) => Promise<string | null>;
}

/** Request tickets: a read that started earlier must not land after a later one. */
const generation: Record<string, number> = {};
function bump(key: string): number {
  generation[key] = (generation[key] ?? 0) + 1;
  return generation[key];
}

let unwatch: (() => void) | null = null;

const NONE = "The Assistant is not available in this window.";

export const useAssistantStore = create<AssistantState>((set, get) => {
  function clearError(key: string) {
    set((state) => {
      if (!(key in state.errors)) return state;
      const { [key]: _, ...errors } = state.errors;
      return { errors };
    });
  }
  function fail(key: string, message: string) {
    set((state) => ({ errors: { ...state.errors, [key]: message } }));
  }

  function watch() {
    if (unwatch) return;
    const surface = findDesktopSurface("assistant");
    if (!surface) return;
    unwatch = surface.onChanged(({ project, what }) => {
      const state = get();
      if (what === "attention" && project in state.attention)
        void state.loadAttention(project);
      if (what === "activity" && project in state.activity)
        void state.loadActivity(project);
      if (what === "policy" && project in state.policies)
        void state.loadPolicy(project);
    });
  }

  return {
    attention: {},
    activity: {},
    policies: {},
    errors: {},

    loadAttention: async (project) => {
      const key = `attention:${project}`;
      const surface = findDesktopSurface("assistant");
      if (!surface) return fail(key, NONE);
      watch();
      const mine = bump(key);
      try {
        const items = await surface.attention(project);
        if (generation[key] !== mine) return;
        set((state) => ({
          attention: { ...state.attention, [project]: items },
        }));
        clearError(key);
      } catch (error) {
        if (generation[key] === mine)
          fail(key, ipcMessage(error, "Could not read what waits on you."));
      }
    },

    loadActivity: async (project) => {
      const key = `activity:${project}`;
      const surface = findDesktopSurface("assistant");
      if (!surface) return fail(key, NONE);
      watch();
      const mine = bump(key);
      try {
        const entries = await surface.activity(project);
        if (generation[key] !== mine) return;
        set((state) => ({
          activity: { ...state.activity, [project]: entries },
        }));
        clearError(key);
      } catch (error) {
        if (generation[key] === mine)
          fail(key, ipcMessage(error, "Could not read the activity."));
      }
    },

    loadPolicy: async (slug) => {
      const key = `policy:${slug}`;
      const surface = findDesktopSurface("assistant");
      if (!surface) return fail(key, NONE);
      watch();
      const mine = bump(key);
      try {
        const policy = await surface.getPolicy(slug);
        if (generation[key] !== mine) return;
        set((state) => ({ policies: { ...state.policies, [slug]: policy } }));
        clearError(key);
      } catch (error) {
        if (generation[key] === mine)
          fail(key, ipcMessage(error, "Could not read the policy."));
      }
    },

    resolve: async (project, resolution) => {
      const surface = findDesktopSurface("assistant");
      if (!surface) return NONE;
      watch();
      const before = get().attention[project];
      // Gone from the list at once: the card was answered.
      if (before)
        set((state) => ({
          attention: {
            ...state.attention,
            [project]: before.filter((item) => item.id !== resolution.id),
          },
        }));
      try {
        await surface.resolveAttention(project, resolution);
        return null;
      } catch (error) {
        void get().loadAttention(project);
        return ipcMessage(error, "Could not answer it.");
      }
    },

    setPolicy: async (slug, policy) => {
      const key = `policy:${slug}`;
      const surface = findDesktopSurface("assistant");
      if (!surface) return NONE;
      watch();
      const mine = bump(key);
      set((state) => ({ policies: { ...state.policies, [slug]: policy } }));
      try {
        const saved = await surface.setPolicy(slug, policy);
        if (generation[key] === mine)
          set((state) => ({ policies: { ...state.policies, [slug]: saved } }));
        clearError(key);
        return null;
      } catch (error) {
        const message = ipcMessage(error, "Could not save the policy.");
        if (generation[key] === mine) {
          void get().loadPolicy(slug);
          fail(key, message);
        }
        return message;
      }
    },
  };
});

const NO_ITEMS: AttentionItem[] = [];

/**
 * What waits on the user in a project, read on first use and kept in step
 * with main. Undefined while it is read (and always without a project).
 */
export function useAttention(
  project: string | null | undefined,
): AttentionItem[] | undefined {
  const items = useAssistantStore((state) =>
    project ? state.attention[project] : undefined,
  );
  const load = useAssistantStore((state) => state.loadAttention);
  useEffect(() => {
    if (project) void load(project);
  }, [project, load]);
  return items;
}

/** How many items wait on the user in a project: 0 until read. */
export function useAttentionCount(project: string | null | undefined): number {
  return (useAttention(project) ?? NO_ITEMS).length;
}

/** What was done on its own in a project, newest first; undefined while read. */
export function useActivity(
  project: string | null | undefined,
): ActivityEntry[] | undefined {
  const entries = useAssistantStore((state) =>
    project ? state.activity[project] : undefined,
  );
  const load = useAssistantStore((state) => state.loadActivity);
  useEffect(() => {
    if (project) void load(project);
  }, [project, load]);
  return entries;
}

/** A project's policy, by slug; undefined while it is read. */
export function useAssistantPolicy(
  slug: string | null | undefined,
): AssistantPolicy | undefined {
  const policy = useAssistantStore((state) =>
    slug ? state.policies[slug] : undefined,
  );
  const load = useAssistantStore((state) => state.loadPolicy);
  useEffect(() => {
    if (slug) void load(slug);
  }, [slug, load]);
  return policy;
}

// ─── Last visit ─────────────────────────────────────────────────────────────

const visitKey = (project: string) => `lanework.assistant.seen.${project}`;

/** When the user last left the Assistant's page in `project`, epoch ms. */
export function lastAssistantVisit(project: string): number | null {
  const raw = readStored(visitKey(project));
  const at = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(at) && at > 0 ? at : null;
}

/** Note that the user was on the Assistant's page in `project` until now. */
export function markAssistantVisit(project: string, at = Date.now()): void {
  writeStored(visitKey(project), String(at));
  // Main keeps its own mark too: what the brief counts as "since you looked".
  void findDesktopSurface("assistant")
    ?.markSeen(project)
    .catch(() => undefined);
}

// ─── Daily brief and evening wrap ───────────────────────────────────────────

/** One scheduled message from the Assistant: when, and whether it is on. */
export interface AssistantRoutine {
  enabled: boolean;
  /** Local time, `HH:MM`. */
  time: string;
}

export interface AssistantSchedule {
  /** The morning brief: what changed, what waits, what is next. */
  brief: AssistantRoutine;
  /** The evening wrap: what was done today; it marks the day in the chat. */
  wrap: AssistantRoutine;
}

const pad = (value: number) => String(value).padStart(2, "0");

function routineOf(slot: AssistantRhythmSlot): AssistantRoutine {
  return {
    enabled: slot.enabled,
    time: `${pad(slot.hour)}:${pad(slot.minute)}`,
  };
}

/** The page's `HH:MM` as main's slot; a malformed time keeps the old one. */
function slotOf(routine: AssistantRoutine): Partial<AssistantRhythmSlot> {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(routine.time);
  return match
    ? {
        enabled: routine.enabled,
        hour: Number(match[1]),
        minute: Number(match[2]),
      }
    : { enabled: routine.enabled };
}

function scheduleOf(rhythm: AssistantRhythm): AssistantSchedule {
  return { brief: routineOf(rhythm.brief), wrap: routineOf(rhythm.wrap) };
}

/**
 * The brief and wrap times of a project (by slug), as main stores them: the
 * two built-in routines. Null while reading. Follows edits made elsewhere
 * (the Routines page) through the `rhythm` change event.
 */
export function useAssistantSchedule(slug: string): {
  schedule: AssistantSchedule | null;
  error: string | null;
  save: (key: keyof AssistantSchedule, routine: AssistantRoutine) => void;
} {
  const [schedule, setSchedule] = useState<AssistantSchedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const surface = findDesktopSurface("assistant");
    const read = async () => {
      try {
        const rhythm = await desktopSurface("assistant").getRhythm(slug);
        if (live) setSchedule(scheduleOf(rhythm));
      } catch (failure) {
        if (live)
          setError(ipcMessage(failure, "Could not read the check-in times."));
      }
    };
    void read();
    const off = surface?.onChanged((event) => {
      if (event.what === "rhythm") void read();
    });
    return () => {
      live = false;
      off?.();
    };
  }, [slug]);
  const save = (key: keyof AssistantSchedule, routine: AssistantRoutine) => {
    setSchedule((current) =>
      current ? { ...current, [key]: routine } : current,
    );
    setError(null);
    void (async () => {
      try {
        const rhythm = await desktopSurface("assistant").setRhythm(slug, {
          [key]: slotOf(routine),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        setSchedule(scheduleOf(rhythm));
      } catch (failure) {
        setError(ipcMessage(failure, "Could not save the check-in time."));
      }
    })();
  };
  return { schedule, error, save };
}
