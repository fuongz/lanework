// Connectors (FE-166): the MCP servers an agent can reach from a project,
// and where each one comes from.
//
// Contracts and constants only: no I/O, no Node or Electron.

export const CONNECTOR_AGENTS = [
  "claude",
  "codex",
  "opencode",
  // FE-249: read from `~/.gemini/config`, never written.
  "antigravity",
] as const;
export type ConnectorAgent = (typeof CONNECTOR_AGENTS)[number];

export const CONNECTOR_SOURCES = [
  "user",
  "project",
  "local",
  "plugin",
  "claude-ai",
] as const;
export type ConnectorSource = (typeof CONNECTOR_SOURCES)[number];

/** Where else a connector is set up (FE-249): another agent, or scope. */
export type ConnectorPlace = { agent: ConnectorAgent; source: ConnectorSource };

export type Connector = {
  name: string;
  agent: ConnectorAgent;
  source: ConnectorSource;
  transport?: "stdio" | "http" | "sse";
  /**
   * A claude.ai connector's state from the last account scan: `failed` when
   * it could not connect (FE-249), `unknown` before any scan or for a status
   * the scan could not read.
   */
  auth?: "ok" | "needs-auth" | "failed" | "unknown";
  /**
   * The status `claude mcp list` gave when it is not `ok`, as it said it
   * (query strings and secrets taken out): `Failed to connect — …`.
   */
  error?: string;
  /** This is Lanework's own server. */
  lanework: boolean;
  /** The same name set up in another agent or another scope (FE-249). */
  alsoIn?: ConnectorPlace[];
  /** Other connectors that reach the same host or run the same program. */
  sameTarget?: (ConnectorPlace & { name: string })[];
  /** This agent's wider scopes whose entry of this name this one hides. */
  hides?: ConnectorSource[];
};

export type ConnectorInventory = {
  agent: ConnectorAgent;
  connectors: Connector[];
  /** ISO 8601: when the config files were last read. */
  scannedAt: string;
  /** ISO 8601: when the account scan last ran; absent if it never did. */
  accountScannedAt?: string;
  error?: string;
};

// ─── IPC ────────────────────────────────────────────────────────────────────

export const connectorsChannels = {
  /** The cached inventory; cheap. */
  inventory: "connectors:inventory",
  /** Run the expensive account scan, then return the new inventory. */
  refresh: "connectors:refresh",
} as const;

/** The slice of `window.desktop` that reaches connectors. */
export interface DesktopConnectorsApi {
  inventory: (
    project: string,
    agent: ConnectorAgent,
  ) => Promise<ConnectorInventory>;
  refresh: (
    project: string,
    agent: ConnectorAgent,
  ) => Promise<ConnectorInventory>;
}
