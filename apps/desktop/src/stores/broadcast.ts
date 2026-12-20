import { create } from "zustand";
import { findDesktopSurface } from "#/server/desktop";
import {
  type BroadcastMachineContext,
  EMPTY_BROADCAST_CONTEXT,
} from "../../shared/broadcast";

interface BroadcastStore {
  enabled: boolean;
  context: BroadcastMachineContext;
  loaded: boolean;
  setEnabled: (enabled: boolean) => void;
  toggle: () => void;
}

let initialized = false;

export const useBroadcastStore = create<BroadcastStore>((set, get) => ({
  enabled: false,
  context: EMPTY_BROADCAST_CONTEXT,
  loaded: false,
  setEnabled: (enabled) => {
    set({ enabled });
    void findDesktopSurface("broadcast")?.setEnabled(enabled);
  },
  toggle: () => {
    get().setEnabled(!get().enabled);
  },
}));

/** Subscribe once to main's broadcast state and machine identity context. */
export function ensureBroadcastInitialized(): void {
  if (initialized) return;
  initialized = true;
  const api = findDesktopSurface("broadcast");
  if (!api) {
    useBroadcastStore.setState({ loaded: true });
    return;
  }
  void api
    .getState()
    .then((state) => {
      useBroadcastStore.setState({
        enabled: state.enabled,
        context: state.context,
        loaded: true,
      });
    })
    .catch(() => {
      useBroadcastStore.setState({ loaded: true });
    });
  api.onChanged((enabled) => {
    useBroadcastStore.setState({ enabled });
  });
  api.onContextChanged((context) => {
    useBroadcastStore.setState({ context });
  });
}
