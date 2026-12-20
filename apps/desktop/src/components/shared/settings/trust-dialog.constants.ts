import type { SetupAgent } from "#/../shared/agent-setup";

/**
 * The CLIs that ask whether a folder is trusted.
 *
 * NOTE: OpenCode asks no such question (FE-104), and Antigravity's config is
 * only ever read (FE-249/D9), so neither is offered.
 */
export type TrustAgent = Exclude<SetupAgent, "opencode" | "antigravity">;

export const TRUST_NAME: Record<TrustAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
};

/** Every CLI whose folder trust is shown, in {@link TRUST_NAME}'s order. */
export const TRUST_AGENTS = Object.keys(TRUST_NAME) as readonly TrustAgent[];
