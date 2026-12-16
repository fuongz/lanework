// Keep the Mac awake for a phone (BE-43, plan 2.6): with the opt-in setting
// on, the gateway holds a power-save blocker while at least one phone socket
// is open, and lets go the moment the last one closes, the setting goes off,
// the kill switch is pressed or the app quits.
//
// NOTE: Electron-free: `start` and `stop` are passed in (index.ts gives
// `powerSaveBlocker.start("prevent-app-suspension")` and `.stop(id)`), so the
// rule is unit-tested with a fake. "prevent-app-suspension" keeps the system
// from sleeping; the display still dims and locks as usual.

export interface KeepAwakeDeps {
  /** Take the blocker; returns its id. */
  start: () => number;
  /** Release the blocker of `id`. */
  stop: (id: number) => void;
}

export interface KeepAwake {
  /**
   * Hold the blocker exactly when `enabled` and `sockets > 0`. Idempotent:
   * a second call with the same answer starts or stops nothing.
   */
  update(state: { enabled: boolean; sockets: number }): void;
  /** Let go now, whatever the state (kill switch, quit). */
  release(): void;
  /** Whether the blocker is held now. */
  readonly held: boolean;
}

export function createKeepAwake(deps: KeepAwakeDeps): KeepAwake {
  let id: number | null = null;

  const release = (): void => {
    if (id === null) return;
    const current = id;
    id = null;
    try {
      deps.stop(current);
    } catch {
      console.error("[mobile] keep-awake release failed");
    }
  };

  return {
    update({ enabled, sockets }) {
      const want = enabled && sockets > 0;
      if (want && id === null) {
        try {
          id = deps.start();
        } catch {
          // NOTE: A blocker that cannot be taken only means the Mac may sleep;
          // the gateway keeps serving.
          console.error("[mobile] keep-awake start failed");
          id = null;
        }
      } else if (!want) {
        release();
      }
    },
    release,
    get held() {
      return id !== null;
    },
  };
}
