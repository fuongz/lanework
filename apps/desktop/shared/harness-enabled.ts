// Which harnesses the user works with (FE-202): one Enabled switch per agent
// CLI. A disabled one offers nothing new: no update notices, no models in a
// picker, no new session, and Lanework stops writing its entries into that
// CLI's config. Its past sessions stay listed and readable (D2).
import type { LaneworkMcpAgent } from "./auth";
import { HARNESS_AGENTS, type HarnessAgent } from "./harness";

/**
 * The `harnesses` row of the app database's settings.
 *
 * Only what the user chose. An agent missing from `enabled` follows the
 * default (D3): enabled when its CLI is installed.
 */
export interface HarnessesSetting {
  enabled?: Partial<Record<HarnessAgent, boolean>>;
}

/** The settings key the row is kept under. */
export const HARNESSES_SETTING_KEY = "harnesses";

/**
 * The stored row, checked: only known agents, only booleans. Anything else
 * is dropped, so it reads as never chosen.
 */
export function checkHarnessesSetting(raw: unknown): HarnessesSetting {
  const saved =
    raw && typeof raw === "object"
      ? (raw as { enabled?: unknown }).enabled
      : undefined;
  if (!saved || typeof saved !== "object") return {};
  const enabled: Partial<Record<HarnessAgent, boolean>> = {};
  for (const agent of HARNESS_AGENTS) {
    const value = (saved as Record<string, unknown>)[agent];
    if (typeof value === "boolean") enabled[agent] = value;
  }
  return Object.keys(enabled).length ? { enabled } : {};
}

/**
 * Each agent's effective switch.
 *
 * A stored choice wins; otherwise enabled when the CLI is installed, and
 * when it is not yet known (`undefined`, before the first probe answered).
 *
 * NOTE: Unknown reads as enabled so nothing the user relies on disappears
 * for the seconds a launch takes to probe its shell.
 */
export function effectiveHarnesses(
  setting: HarnessesSetting,
  installed: Partial<Record<HarnessAgent, boolean>>,
): Record<HarnessAgent, boolean> {
  return Object.fromEntries(
    HARNESS_AGENTS.map((agent) => [
      agent,
      setting.enabled?.[agent] ?? installed[agent] ?? true,
    ]),
  ) as Record<HarnessAgent, boolean>;
}

/** The harness an MCP config entry belongs to. */
export function harnessOfMcpAgent(agent: LaneworkMcpAgent): HarnessAgent {
  return agent === "claude-code" ? "claude" : agent;
}

/** The MCP agent for a harness, or null when the harness has no MCP config. */
export function mcpAgentOfHarness(
  agent: HarnessAgent,
): LaneworkMcpAgent | null {
  switch (agent) {
    case "claude":
      return "claude-code";
    case "codex":
    case "opencode":
      return agent;
    default:
      return null;
  }
}

/** What starting something new with a disabled harness answers. */
export function harnessDisabledMessage(agent: HarnessAgent): string {
  const name =
    agent === "claude"
      ? "Claude Code"
      : agent === "codex"
        ? "Codex"
        : agent === "opencode"
          ? "OpenCode"
          : "Antigravity";
  return `${name} is turned off in Settings › Harness. Turn it on to start a new session with it.`;
}

/** What turning off the last enabled harness answers. */
export const LAST_HARNESS_MESSAGE =
  "Keep at least one harness on. Turn another one on first.";

export const harnessEnabledChannels = {
  get: "harness-enabled:get",
  set: "harness-enabled:set",
  /** Main → renderer: a switch changed. Carries `Record<HarnessAgent, boolean>`. */
  changed: "harness-enabled:changed",
} as const;

export interface DesktopHarnessEnabledApi {
  /** Each harness's effective switch, defaults applied (D3). */
  get: () => Promise<Record<HarnessAgent, boolean>>;
  /**
   * Turn one harness on or off, and answer every switch.
   *
   * @throws When it would turn off the last enabled harness.
   */
  set: (
    agent: HarnessAgent,
    enabled: boolean,
  ) => Promise<Record<HarnessAgent, boolean>>;
  onChanged: (
    listener: (enabled: Record<HarnessAgent, boolean>) => void,
  ) => () => void;
}
