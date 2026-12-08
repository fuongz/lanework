// Antigravity's instances (BE-25, after FE-195/FE-197): an instance is a
// private `GEMINI_HOME` of its own, `<app home>/antigravity/profiles/<id>`.
//
// NOTE: The account registry (`accounts/registry.ts`) lists this adapter
// next to Claude's and Codex's. Unlike them it links nothing from a default
// home: agy keeps its sign-in and its conversations inside the profile, and
// Lanework never writes into the user's `~/.gemini`. The folder the registry
// itself makes (`<accounts>/antigravity/<id>`) stays an empty marker.
import { existsSync } from "node:fs";
import { basename } from "node:path";
import type { HarnessInstance } from "../../../shared/accounts";
import type { AccountAdapter } from "../accounts/adapter";
import { removeInstanceData, signInStatus } from "../antigravity/login";
import {
  AGY_APP_DATA_NAME,
  AGY_DEFAULT_INSTANCE_ID,
  profileDir,
  resolveAgyBinary,
} from "../antigravity/paths";
import { AGY_DEFAULT_AUTH, prepareProfile } from "../antigravity/profile";
import { clearAntigravityUsage } from "../terminal/usage";

/** An adapter that also cleans up after a removed instance. */
export type AntigravityAdapter = AccountAdapter & {
  /**
   * Delete the removed instance's private profile, kept key and usage home
   * (never the default's, never `~/.gemini`). Called once, after what ran
   * on it moved to the default.
   */
  onRemove(instance: Pick<HarnessInstance, "id" | "isDefault">): Promise<void>;
};

/** The instance id an instance folder names: the last part of its path. */
const idOf = (dir: string) => basename(dir);

export const antigravityAdapter: AntigravityAdapter = {
  harness: "antigravity",
  // The default instance's profile, like every other instance's, is Lanework's.
  defaultDir: () => profileDir(AGY_DEFAULT_INSTANCE_ID),
  envFor: (dir) => ({ GEMINI_HOME: profileDir(idOf(dir)) }),
  privateEntry: () => true,
  sharedEntries: async () => [],
  // A new instance gets its profile now, so it exists before its first
  // sign-in. An existing one is left alone: its `settings.json` names the
  // method the user chose.
  async seed(dir) {
    const instanceId = idOf(dir);
    if (existsSync(profileDir(instanceId))) return;
    await prepareProfile({ instanceId, auth: AGY_DEFAULT_AUTH });
  },
  // Settings signs agy in itself (browser code or key); this is only the
  // terminal fallback the registry asks for.
  // NOTE: the sign-in goes into the profile (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE`),
  // never the keyring entry the user's own `agy` and every profile share.
  loginCommand: (dir) => ({
    file: resolveAgyBinary()?.path ?? "agy",
    args: [
      "acp",
      "--login",
      "--gemini-dir",
      profileDir(idOf(dir)),
      "--app-data-dir",
      AGY_APP_DATA_NAME,
    ],
    env: {
      GEMINI_HOME: profileDir(idOf(dir)),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    },
  }),
  async probe(dir) {
    const status = await signInStatus(idOf(dir)).catch(() => null);
    return {
      agent: "antigravity",
      signedIn: !!status?.signedIn,
      email: null,
      org: null,
      plan: status?.signedIn ? status.label : null,
    };
  },
  async onRemove(instance) {
    if (instance.isDefault) return;
    await removeInstanceData(instance.id);
    clearAntigravityUsage(instance.id);
  },
};
