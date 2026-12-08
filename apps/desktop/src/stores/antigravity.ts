import { useEffect } from "react";
import { create } from "zustand";
import { findDesktopSurface } from "#/server/desktop";
import type {
  AgyCredentialsInput,
  AgyLoginView,
  AgyMcpPrefs,
  AgySignInStatus,
  AgyState,
  DesktopAntigravityApi,
} from "../../shared/antigravity-setup";
import type { DesktopHarnessApi } from "../../shared/harness";
import { useInstances } from "./instances";

/**
 * Antigravity's install and sign-in, as main last reported them (BE-25).
 * The install is one; each instance signs in on its own.
 *
 * NOTE: Main owns every fact, the key included: the renderer sends a key
 * once, to `saveCredentials`, and never reads one back.
 */
interface AntigravityState {
  state: AgyState | null;
  /** Each instance's sign-in, by instance id. */
  signIns: Record<string, AgySignInStatus>;
  /** Each instance's browser sign-in in flight, by instance id. */
  logins: Record<string, AgyLoginView>;
  /** Which Lanework servers a session gets; null until read. */
  mcp: AgyMcpPrefs | null;
  error: string | null;
  setMcp: (key: keyof AgyMcpPrefs, on: boolean) => Promise<void>;
  /** Read the install and the sign-in of every instance named. */
  load: (instanceIds: readonly string[]) => Promise<void>;
  installScript: () => Promise<void>;
  cancelInstall: () => Promise<void>;
  startLogin: (
    instanceId: string,
    method: "google" | "enterprise",
    gcp?: { project: string; location: string },
  ) => Promise<void>;
  submitCode: (instanceId: string, code: string) => Promise<void>;
  cancelLogin: (instanceId: string) => Promise<void>;
  saveCredentials: (input: AgyCredentialsInput) => Promise<boolean>;
  signOut: (instanceId: string) => Promise<void>;
}

function surface(): DesktopAntigravityApi | undefined {
  return (
    findDesktopSurface("harness") as
      | (DesktopHarnessApi & { antigravity?: DesktopAntigravityApi })
      | undefined
  )?.antigravity;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** The view of an instance with no sign-in running. */
export function idleLogin(instanceId: string): AgyLoginView {
  return { instanceId, state: "idle" };
}

export const useAntigravity = create<AntigravityState>((set) => {
  /** Run a call, keep its answer, and turn a failure into the page's error. */
  async function run<T>(
    call: (api: DesktopAntigravityApi) => Promise<T>,
    apply: (value: T) => (state: AntigravityState) => Partial<AntigravityState>,
    fallback: string,
  ): Promise<boolean> {
    const api = surface();
    if (!api) return false;
    try {
      const patch = apply(await call(api));
      set((state) => ({ ...patch(state), error: null }));
      return true;
    } catch (error) {
      set({ error: message(error, fallback) });
      return false;
    }
  }
  const keepSignIn =
    (signIn: AgySignInStatus) => (state: AntigravityState) => ({
      signIns: { ...state.signIns, [signIn.instanceId]: signIn },
    });
  const keepLogin = (login: AgyLoginView) => (state: AntigravityState) => ({
    logins: { ...state.logins, [login.instanceId]: login },
  });
  /** Who the instance list says it is: refresh it after a sign-in changed. */
  const refreshLabel = (instanceId: string) =>
    void useInstances.getState().probe(instanceId);
  return {
    state: null,
    signIns: {},
    logins: {},
    mcp: null,
    error: null,
    setMcp: async (key, on) => {
      await run(
        (api) => api.setMcpPref(key, on),
        (mcp) => () => ({ mcp }),
        "Could not save that.",
      );
    },
    load: async (instanceIds) => {
      await run(
        (api) => api.mcpPrefs(),
        (mcp) => () => ({ mcp }),
        "Could not read the Lanework settings.",
      );
      await run(
        (api) => api.state(),
        (state) => () => ({ state }),
        "Could not read Antigravity.",
      );
      await Promise.all(
        instanceIds.map((instanceId) =>
          run(
            (api) => api.signInStatus(instanceId),
            keepSignIn,
            "Could not read the sign-in.",
          ),
        ),
      );
    },
    installScript: async () => {
      await run(
        (api) => api.installScript(),
        (state) => () => ({ state }),
        "Could not run Google's install script.",
      );
    },
    cancelInstall: async () => {
      await run(
        (api) => api.cancelInstall(),
        (state) => () => ({ state }),
        "Could not cancel.",
      );
    },
    startLogin: async (instanceId, method, gcp) => {
      await run(
        (api) => api.startLogin(instanceId, method, gcp),
        keepLogin,
        "Could not start the sign-in.",
      );
    },
    submitCode: async (instanceId, code) => {
      await run(
        (api) => api.submitCode(instanceId, code),
        keepLogin,
        "Could not send the code.",
      );
    },
    cancelLogin: async (instanceId) => {
      await run(
        (api) => api.cancelLogin(instanceId),
        keepLogin,
        "Could not stop the sign-in.",
      );
    },
    saveCredentials: async (input) => {
      const saved = await run(
        (api) => api.saveCredentials(input),
        keepSignIn,
        "Could not save the sign-in.",
      );
      if (saved) refreshLabel(input.instanceId);
      return saved;
    },
    signOut: async (instanceId) => {
      const done = await run(
        (api) => api.signOut(instanceId),
        keepSignIn,
        "Could not sign out.",
      );
      if (done) refreshLabel(instanceId);
    },
  };
});

/**
 * Read Antigravity once and follow every push of main's, while mounted.
 *
 * `instanceIds` are the instances to read the sign-in of. A finished browser
 * sign-in re-reads it: main pushes the view, the token is a file only main
 * can see.
 */
export function useAntigravityWatch(instanceIds: readonly string[]): void {
  const load = useAntigravity((state) => state.load);
  const key = instanceIds.join(" ");
  useEffect(() => {
    const api = surface();
    if (!api) return;
    const ids = key ? key.split(" ") : [];
    const stopState = api.onChanged((state) =>
      useAntigravity.setState({ state }),
    );
    const stopLogin = api.onLoginChanged((login) => {
      useAntigravity.setState((state) => ({
        logins: { ...state.logins, [login.instanceId]: login },
      }));
      if (login.state === "done" || login.state === "failed") {
        void load([login.instanceId]);
        void useInstances.getState().probe(login.instanceId);
      }
    });
    void load(ids);
    return () => {
      stopState();
      stopLogin();
    };
  }, [load, key]);
}
