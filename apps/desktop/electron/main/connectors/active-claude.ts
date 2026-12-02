// A Claude instance, as the connector views read it (FE-195, FE-197).
import { join } from "node:path";
import { envOf, lastPicked, resolveInstance } from "../accounts/instances";
import { type AgentHome, agentHome } from "../agent-home";
import { agentHomeDir } from "../test-seams";
import { type ClaudeAccountRef, DEFAULT_ACCOUNT } from "./account";

/**
 * The agents' home as Claude instance `instance` sees it: its own
 * `.claude.json`, and its key and env for the claude.ai connector scan.
 *
 * @param instance Left out, Claude's last picked instance: what a new
 *   conversation would run on, as no conversation is named.
 */
export function activeClaude(instance?: string | null): {
  where: AgentHome;
  account: ClaudeAccountRef;
} {
  const where = agentHome(agentHomeDir());
  const found =
    instance === undefined
      ? lastPicked("claude")
      : resolveInstance("claude", instance);
  if (!found || found.isDefault) return { where, account: DEFAULT_ACCOUNT };
  return {
    where: { ...where, claudeJson: join(found.dir, ".claude.json") },
    account: { key: found.id, env: envOf(found) },
  };
}
