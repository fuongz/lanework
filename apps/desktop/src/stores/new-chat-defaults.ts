import { create } from "zustand";
import {
  type ConversationAgent,
  type ModelPick,
  type NewChatDefaults,
  type NewChatPick,
  setHarnessDefaults,
} from "../../shared/conversation";

interface NewChatDefaultsState {
  defaults: NewChatDefaults;
  refresh: () => Promise<void>;
  setProjectDefault: (
    project: string,
    pick: NewChatPick | null,
  ) => Promise<void>;
  setHarnessDefault: (
    agent: ConversationAgent,
    pick: ModelPick | null,
  ) => Promise<void>;
  clearModelDefaults: (modelId: string) => Promise<void>;
  clearHarnessDefaults: (agent: ConversationAgent) => Promise<void>;
}

const EMPTY: NewChatDefaults = {
  harnesses: {},
  projects: {},
  remembered: {},
};

function apply(defaults: NewChatDefaults): NewChatDefaults {
  setHarnessDefaults(defaults.harnesses);
  return defaults;
}

let started = false;

export const useNewChatDefaultsStore = create<NewChatDefaultsState>((set) => ({
  defaults: EMPTY,
  refresh: async () => {
    const api = window.desktop?.conversation;
    if (!api?.newChatDefaults) return;
    try {
      const next = await api.newChatDefaults();
      set({ defaults: apply(next) });
    } catch {
      // The CLI's own defaults stand in.
    }
  },
  setProjectDefault: async (project, pick) => {
    const api = window.desktop?.conversation;
    if (!api?.setProjectDefault) return;
    const next = await api.setProjectDefault(project, pick);
    set({ defaults: apply(next) });
  },
  setHarnessDefault: async (agent, pick) => {
    const api = window.desktop?.conversation;
    if (!api?.setHarnessDefault) return;
    const next = await api.setHarnessDefault(agent, pick);
    set({ defaults: apply(next) });
  },
  clearModelDefaults: async (modelId) => {
    const api = window.desktop?.conversation;
    if (!api?.clearModelDefaults) return;
    const next = await api.clearModelDefaults(modelId);
    set({ defaults: apply(next) });
  },
  clearHarnessDefaults: async (agent) => {
    const api = window.desktop?.conversation;
    if (!api?.clearHarnessDefaults) return;
    const next = await api.clearHarnessDefaults(agent);
    set({ defaults: apply(next) });
  },
}));

/** Ensure new-chat defaults are loaded and synced into `shared/conversation.ts`. */
export function useNewChatDefaults(): NewChatDefaults {
  if (!started) {
    started = true;
    void useNewChatDefaultsStore.getState().refresh();
  }
  return useNewChatDefaultsStore((state) => state.defaults);
}
