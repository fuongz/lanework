// Claude Code's instances (FE-195, FE-197): an instance is a
// `CLAUDE_CONFIG_DIR`. The chats in `projects/` are linked, so a conversation
// resumes on any instance (FE-197/D3).
//
// NOTE: Claude keeps the credential in two places a profile owns:
//
// - On macOS, the Keychain entry named after the config folder
//   (`claudeKeychainService(profileDir)`). The Default's entry has no
//   suffix, which is why the Default never gets `CLAUDE_CONFIG_DIR`.
// - `.credentials.json` in the folder, where there is no Keychain.
//
// `.claude.json` stays per profile too: it holds `oauthAccount`, the signed-in
// account. It also holds the user-scope MCP servers and each project's trust,
// so a new profile's copy starts without the Lanework server until `seed`
// mirrors it in (`agent-setup/claude-profile.ts`).
import type { AccountLabels } from "../../../shared/accounts";
import { claudeDir } from "../agent-home";
import { mirrorClaudeProfile } from "../agent-setup/claude-profile";
import { claudeAuth } from "../terminal/agents";
import { type AccountAdapter, linkedEntries } from "./adapter";

/** `.claude.json` and the backups Claude writes beside it. */
const isClaudeJson = (name: string) => name.startsWith(".claude.json");

export const claudeAdapter: AccountAdapter = {
  harness: "claude",
  defaultDir: (home) => claudeDir(home),
  envFor: (profileDir) => ({ CLAUDE_CONFIG_DIR: profileDir }),
  privateEntry: (name) => name === ".credentials.json" || isClaudeJson(name),
  localEntry: (name) => name === ".DS_Store",
  sharedEntries: (defaultDir) => linkedEntries(defaultDir, claudeAdapter),
  // The chats, and `settings.json`, where the Stop hook lives.
  sharedSkeleton: ["projects/", "settings.json"],
  // `/login` in the interactive CLI, as the card decided: the browser
  // sign-in, with a TTY to paste the code into when the callback cannot land.
  loginCommand: (_profileDir, env) => ({
    file: "claude",
    args: ["/login"],
    env,
  }),
  // Lanework's MCP entries and the trusted folders, from the default
  // `.claude.json`; the Stop hook comes with the linked `settings.json`.
  seed: mirrorClaudeProfile,
  async probe(_profileDir, env): Promise<AccountLabels> {
    const auth = await claudeAuth(env);
    return {
      agent: "claude",
      signedIn: auth.loggedIn,
      email: auth.loggedIn ? auth.email : null,
      org: auth.loggedIn ? auth.org : null,
      plan: auth.loggedIn ? auth.plan : null,
    };
  },
};
