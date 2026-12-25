import { useEffect } from "react";
import { create } from "zustand";
import { readStored, writeStored } from "#/lib/stored";
import type {
  LaneworkMcpAgent,
  LaneworkMcpAuth,
  LaneworkMcpEntry,
  LaneworkMcpStatus,
} from "../../shared/auth";
import type { HarnessAgent } from "../../shared/harness";
import { harnessOfMcpAgent } from "../../shared/harness-enabled";
import { useEnabledHarnesses } from "./harness-enabled";
import { useSession } from "./session";

export const MCP_AGENTS = [
  "claude-code",
  "codex",
  "opencode",
] as const satisfies readonly LaneworkMcpAgent[];

/** The command each agent's CLI goes by on the PATH. */
export const MCP_CLI: Record<LaneworkMcpAgent, string> = {
  "claude-code": "claude",
  codex: "codex",
  opencode: "opencode",
};

/**
 * What signs an agent's CLI in to the `lanework` server from a terminal.
 *
 * NOTE: OpenCode names it `mcp auth`, not `mcp login`.
 */
export const MCP_LOGIN_COMMAND: Record<LaneworkMcpAgent, string> = {
  "claude-code": "claude mcp login lanework",
  codex: "codex mcp login lanework",
  opencode: "opencode mcp auth lanework",
};

/** The `lanework` entry in `agent`'s own config, as `status` reads it. */
export function mcpEntry(
  status: LaneworkMcpStatus | null | undefined,
  agent: LaneworkMcpAgent,
): LaneworkMcpEntry | undefined {
  if (!status) return undefined;
  switch (agent) {
    case "claude-code":
      return status.claude;
    case "codex":
      return status.codex;
    case "opencode":
      return status.opencode;
  }
}

/** What a row shows: the CLI's answer, or that one is on its way. */
export type McpAuthView = LaneworkMcpAuth | "checking" | "installing" | "login";

/**
 * Whether an answer needs the user.
 *
 * The island comes up for these.
 */
export const needsAttention = (auth: LaneworkMcpAuth | undefined): boolean =>
  auth === "needs-login" || auth === "failed";

/** Fingerprint of an agent's install state so dismissing survives until state changes. */
export function installStateKey(
  status: LaneworkMcpStatus | null,
  agent: LaneworkMcpAgent,
): string | null {
  if (!status) return null;
  const entry = mcpEntry(status, agent);
  if (!entry) return null;
  return `${status.want ?? ""}:${entry.installed}:${entry.ours}:${entry.mode ?? ""}:${entry.unreadable}`;
}

/**
 * Enabled agents with no `lanework` MCP entry while signed in to the cloud.
 *
 * Leaves non-ours `lanework` entries, unreadable configs, and disabled
 * harnesses alone (FE-264).
 */
export function unconnectedAgents(
  status: LaneworkMcpStatus | null,
  enabled?: Readonly<Record<HarnessAgent, boolean>>,
): LaneworkMcpAgent[] {
  if (status?.want !== "cloud") return [];
  return MCP_AGENTS.filter((agent) => {
    if (enabled && !(enabled[harnessOfMcpAgent(agent)] ?? true)) return false;
    const entry = mcpEntry(status, agent);
    return !!entry && !entry.installed && !entry.unreadable;
  });
}

/**
 * Agents whose `lanework` entry is ours and points at the cloud.
 *
 * Given `enabled`, only the harnesses turned on (FE-202): one turned off is
 * neither checked nor asked to sign in.
 */
export function cloudAgents(
  status: LaneworkMcpStatus | null,
  enabled?: Readonly<Record<HarnessAgent, boolean>>,
): LaneworkMcpAgent[] {
  return MCP_AGENTS.filter((agent) => {
    if (enabled && !(enabled[harnessOfMcpAgent(agent)] ?? true)) return false;
    const entry = mcpEntry(status, agent);
    return !!entry?.ours && entry.mode === "cloud";
  });
}

/**
 * Whether Claude Code, Codex and OpenCode are signed in to the cloud Lanework
 * MCP.
 *
 * Read by Settings › Agents and the sign-in island.
 *
 * NOTE: `settled` is the last answer and survives a re-check, so a check that
 * runs while the island is up does not make it blink. `view` is what a row
 * shows right now, "checking" included.
 */
interface McpAuthState {
  status: LaneworkMcpStatus | null;
  view: Partial<Record<LaneworkMcpAgent, McpAuthView>>;
  settled: Partial<Record<LaneworkMcpAgent, LaneworkMcpAuth>>;
  /** When a login from this window last finished signed in (epoch ms). */
  signedInAt: Partial<Record<LaneworkMcpAgent, number>>;
  /**
   * An answer the user waved away.
   *
   * The island stays off until the answer changes.
   */
  dismissed: Partial<Record<LaneworkMcpAgent, LaneworkMcpAuth>>;
  /** Agents triggered to prompt for connecting to the cloud board (FE-264). */
  installPrompted: Partial<Record<LaneworkMcpAgent, boolean>>;
  /** State fingerprints dismissed for install prompts (FE-264). */
  dismissedInstall: Partial<Record<LaneworkMcpAgent, string>>;
  loadStatus: () => Promise<void>;
  setStatus: (status: LaneworkMcpStatus) => void;
  check: (agent: LaneworkMcpAgent) => Promise<void>;
  /** Add the `lanework` MCP entry and immediately start login (FE-264). */
  connect: (
    agent: LaneworkMcpAgent,
  ) => Promise<LaneworkMcpAuth | "cancelled" | "install-failed">;
  /** "cancelled" when the user stopped it: no error to show. */
  login: (agent: LaneworkMcpAgent) => Promise<LaneworkMcpAuth | "cancelled">;
  /** Stop the login running; its `login` answers "cancelled". */
  cancelLogin: (agent: LaneworkMcpAgent) => void;
  dismiss: (agent: LaneworkMcpAgent) => void;
  promptInstall: (agents: readonly LaneworkMcpAgent[]) => void;
  dismissInstall: (agent: LaneworkMcpAgent) => void;
}

const DISMISSED_INSTALL_KEY = "lanework.mcp.dismissed-install";

function readDismissedInstall(): Partial<Record<LaneworkMcpAgent, string>> {
  const raw = readStored(DISMISSED_INSTALL_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Partial<Record<LaneworkMcpAgent, string>> = {};
    for (const agent of MCP_AGENTS) {
      const value = (parsed as Record<string, unknown>)[agent];
      if (typeof value === "string") out[agent] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function writeDismissedInstall(
  next: Partial<Record<LaneworkMcpAgent, string>>,
): void {
  writeStored(DISMISSED_INSTALL_KEY, JSON.stringify(next));
}

const surface = () => window.desktop?.laneworkMcp;

/** Agents whose running login the user stopped. */
const stopped = new Set<LaneworkMcpAgent>();

export const useMcpAuth = create<McpAuthState>((set, get) => {
  const answer = (agent: LaneworkMcpAgent, auth: LaneworkMcpAuth) =>
    set((state) => ({
      view: { ...state.view, [agent]: auth },
      settled: { ...state.settled, [agent]: auth },
    }));
  return {
    status: null,
    view: {},
    settled: {},
    signedInAt: {},
    dismissed: {},
    installPrompted: {},
    dismissedInstall: readDismissedInstall(),
    loadStatus: async () => {
      const api = surface();
      if (!api) return;
      const status = await api.status().catch(() => null);
      if (status) get().setStatus(status);
    },
    setStatus: (status) => {
      // An agent that is no longer on the cloud has nothing to sign in to.
      const keep = new Set(cloudAgents(status));
      const only = <T>(record: Partial<Record<LaneworkMcpAgent, T>>) =>
        Object.fromEntries(
          Object.entries(record).filter(([agent]) =>
            keep.has(agent as LaneworkMcpAgent),
          ),
        ) as Partial<Record<LaneworkMcpAgent, T>>;
      set((state) => {
        const nextPrompted = { ...state.installPrompted };
        let nextDismissedInstall = state.dismissedInstall;
        let changedDismissed = false;
        for (const agent of MCP_AGENTS) {
          const entry = mcpEntry(status, agent);
          if (entry?.installed) {
            delete nextPrompted[agent];
            if (agent in nextDismissedInstall) {
              const { [agent]: _, ...rest } = nextDismissedInstall;
              nextDismissedInstall = rest;
              changedDismissed = true;
            }
          }
        }
        if (changedDismissed) writeDismissedInstall(nextDismissedInstall);
        return {
          status,
          view: only(state.view),
          settled: only(state.settled),
          installPrompted: nextPrompted,
          dismissedInstall: nextDismissedInstall,
        };
      });
    },
    check: async (agent) => {
      const api = surface();
      const now = get().view[agent];
      if (!api || now === "checking" || now === "installing" || now === "login")
        return;
      set((state) => ({ view: { ...state.view, [agent]: "checking" } }));
      answer(agent, await api.auth(agent).catch(() => "unknown" as const));
    },
    connect: async (agent) => {
      const api = surface();
      if (!api) return "install-failed";
      set((state) => ({ view: { ...state.view, [agent]: "installing" } }));
      try {
        const nextStatus = await api.install(agent);
        get().setStatus(nextStatus);
      } catch {
        set((state) => {
          const { [agent]: _, ...rest } = state.view;
          return { view: rest };
        });
        return "install-failed";
      }
      return get().login(agent);
    },
    login: async (agent) => {
      const api = surface();
      if (!api) return "unknown";
      stopped.delete(agent);
      set((state) => ({ view: { ...state.view, [agent]: "login" } }));
      const auth = await api.login(agent).catch(() => "unknown" as const);
      answer(agent, auth);
      if (stopped.delete(agent) && auth !== "signed-in") return "cancelled";
      if (auth === "signed-in")
        set((state) => ({
          signedInAt: { ...state.signedInAt, [agent]: Date.now() },
        }));
      return auth;
    },
    cancelLogin: (agent) => {
      if (get().view[agent] !== "login") return;
      stopped.add(agent);
      void surface()
        ?.cancelLogin(agent)
        .catch(() => {});
    },
    dismiss: (agent) => {
      const auth = get().settled[agent];
      if (auth)
        set((state) => ({ dismissed: { ...state.dismissed, [agent]: auth } }));
    },
    promptInstall: (agents) => {
      if (agents.length === 0) return;
      set((state) => {
        let changed = false;
        const next = { ...state.installPrompted };
        for (const agent of agents) {
          if (!next[agent]) {
            next[agent] = true;
            changed = true;
          }
        }
        return changed ? { installPrompted: next } : state;
      });
    },
    dismissInstall: (agent) => {
      const key = installStateKey(get().status, agent);
      if (!key) return;
      set((state) => {
        const next = { ...state.dismissedInstall, [agent]: key };
        writeDismissedInstall(next);
        return { dismissedInstall: next };
      });
    },
  };
});

/** How often the shell asks again while the app is open. */
const EVERY_MS = 10 * 60_000;
/**
 * The shortest gap between two checks on window focus.
 *
 * Coming back to the window asks again, but not more than once a minute.
 */
const FOCUS_GAP_MS = 60_000;

/**
 * Keep the answers fresh while the shell is mounted.
 *
 * Asks on launch, when the session or the entries change, every
 * {@link EVERY_MS}, and on focus. A token that expired, or a login finished
 * in a terminal, shows up without a visit to Settings.
 *
 * NOTE: Codex answers from the token it holds, without reaching the server.
 * A token the server revoked reads as signed in until Codex finds out.
 * Claude Code's check does reach the server.
 */
export function useMcpAuthWatch(): void {
  const kind = useSession((state) => state.session?.principal.kind);
  const loadStatus = useMcpAuth((state) => state.loadStatus);
  const check = useMcpAuth((state) => state.check);
  const enabled = useEnabledHarnesses();
  const cloudKey = useMcpAuth((state) =>
    cloudAgents(state.status, enabled).join(","),
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read when the session changes
  useEffect(() => {
    void loadStatus();
  }, [kind, loadStatus]);

  useEffect(() => {
    if (!cloudKey) return;
    const agents = cloudKey.split(",") as LaneworkMcpAgent[];
    let last = 0;
    const all = () => {
      if (!navigator.onLine) return;
      last = Date.now();
      for (const agent of agents) void check(agent);
    };
    all();
    const timer = window.setInterval(all, EVERY_MS);
    const onFocus = () => {
      if (Date.now() - last >= FOCUS_GAP_MS) all();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", all);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", all);
    };
  }, [cloudKey, check]);
}
