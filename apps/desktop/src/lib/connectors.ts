// Connectors as a conductor sees them (FE-166): the inventory grouped by where
// each one comes from, which a conductor's agent can use, and the names its
// prompt lists.

import {
  CONNECTOR_SOURCES,
  type Connector,
  type ConnectorAgent,
  type ConnectorInventory,
  type ConnectorSource,
} from "#/../shared/connectors";
import { AGENT_LABELS } from "#/../shared/conversation";
import type { LeadConnectors } from "#/../shared/orchestration";

// NOTE: What a conductor's prompt names lives in shared/ (BE-17/D4), so main
// lists the same connectors when the Assistant starts a conductor.
export {
  allowedConnectors,
  CONNECTORS_PROMPT_MAX,
  enabledConnectorNames,
} from "#/../shared/conductor-prompt";

export const CONNECTOR_SOURCE_LABELS: Record<ConnectorSource, string> = {
  user: "Your config",
  project: "This project",
  local: "Local to you",
  plugin: "Plugins",
  "claude-ai": "Claude.ai account",
};

/** How one connector stands for a conductor on `agent`. */
export type ConnectorState =
  /** The agent cannot use it; `reason` says why. */
  { kind: "unavailable"; reason: string } | { kind: "on" } | { kind: "off" };

export interface ConnectorRow {
  connector: Connector;
  state: ConnectorState;
}

export interface ConnectorGroup {
  source: ConnectorSource;
  label: string;
  rows: ConnectorRow[];
}

/** Why `agent` cannot use `connector`, or null when it can. */
export function unavailableReason(
  connector: Connector,
  agent: ConnectorAgent,
): string | null {
  if (connector.agent === agent) return null;
  return `It is set up for ${AGENT_LABELS[connector.agent]}; this conductor runs on ${AGENT_LABELS[agent]}.`;
}

/**
 * The inventory as groups, one per source that has any connector, in the
 * order of {@link CONNECTOR_SOURCES}; each group's rows by name.
 *
 * Lanework's own servers are left out: they are always on and no switch
 * could change them.
 */
export function connectorGroups(
  inventory: ConnectorInventory,
  agent: ConnectorAgent,
  enabled: ReadonlySet<string>,
): ConnectorGroup[] {
  return CONNECTOR_SOURCES.flatMap((source) => {
    const rows = inventory.connectors
      .filter((connector) => connector.source === source && !connector.lanework)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((connector): ConnectorRow => {
        const reason = unavailableReason(connector, agent);
        const state: ConnectorState = reason
          ? { kind: "unavailable", reason }
          : enabled.has(connector.name)
            ? { kind: "on" }
            : { kind: "off" };
        return { connector, state };
      });
    return rows.length
      ? [{ source, label: CONNECTOR_SOURCE_LABELS[source], rows }]
      : [];
  });
}

/** `enabled` with `name` switched on or off. */
export function withConnector(
  enabled: readonly string[],
  name: string,
  on: boolean,
): LeadConnectors {
  return withConnectors(enabled, [name], on);
}

/**
 * `enabled` with every one of `names` switched on or off at once: a group's
 * switch, or Disable all / Enable all.
 */
export function withConnectors(
  enabled: readonly string[],
  names: readonly string[],
  on: boolean,
): LeadConnectors {
  const touched = new Set(names);
  const rest = enabled.filter((entry) => !touched.has(entry));
  return { enabled: on ? [...rest, ...touched] : rest };
}

/** The rows a switch can change: those the agent can use. */
export function switchable(rows: readonly ConnectorRow[]): ConnectorRow[] {
  return rows.filter(
    (row) => row.state.kind === "on" || row.state.kind === "off",
  );
}
