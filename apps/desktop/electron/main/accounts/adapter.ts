// What a harness must say for Lanework to run more than one instance of it
// (FE-195, FE-197). One file per harness implements it; `registry.ts` lists
// them.
//
// NOTE: Node only, no Electron, so a spec can drive an adapter against a fake
// home.
import { readdir } from "node:fs/promises";
import type { AccountHarness, AccountLabels } from "../../../shared/accounts";

/** The command that signs a profile in, chosen in main and never by a page. */
export interface LoginCommand {
  file: string;
  args: string[];
  env: Record<string, string>;
}

export interface AccountAdapter {
  harness: AccountHarness;
  /**
   * Clean up what the harness keeps outside the instance folder once the
   * instance is removed (agy's private profile, BE-25). Never the default's.
   */
  onRemove?(instance: { id: string; isDefault: boolean }): Promise<void>;
  /** The harness's own home: the default instance, never moved or rewritten. */
  defaultDir(home: string): string;
  /** The variables that point the CLI at an instance's folder. */
  envFor(profileDir: string): Record<string, string>;
  /**
   * Whether an entry stays per instance: the credential and what guards or
   * derives from it. Never linked; a link found at such a name is removed
   * (the link only, never what it points at) so the CLI makes its own.
   */
  privateEntry(name: string): boolean;
  /**
   * Whether an entry is the instance's alone and left as it is: neither
   * linked nor removed (Finder's `.DS_Store`, a CLI's scratch folders).
   */
  localEntry?(name: string): boolean;
  /**
   * Shared runtime entries the CLI may make inside an instance before its
   * link exists (lock folders). A real one found there is replaced by the
   * link, since it must guard the shared state; see `ensure.ts` for the
   * live-lock exception.
   */
  replaceableShared?: readonly string[];
  /**
   * The default home's entries an instance links to: its listing minus the
   * private and local ones.
   */
  sharedEntries(defaultDir: string): Promise<string[]>;
  /**
   * Shared entries made in the default home when it lacks them, before the
   * links: otherwise the CLI makes its own inside the profile and the chats
   * (or the Stop hook) split off. A name ending in `/` is a folder; any other
   * is a file started as `{}`.
   */
  sharedSkeleton?: string[];
  /**
   * The CLI's sign-in.
   *
   * @param env What {@link envFor} gives, or nothing for the Default: its
   *   home is the CLI's own, and pointing the CLI at it by name can change
   *   where it looks (Claude's Keychain entry is named after the folder).
   */
  loginCommand(profileDir: string, env: Record<string, string>): LoginCommand;
  /** Who the profile is signed in as; `env` as for {@link loginCommand}. */
  probe(
    profileDir: string,
    env: Record<string, string>,
  ): Promise<AccountLabels>;
  /**
   * Fill a new profile's own files from the default home, after its links
   * are made: what must stay per profile but should not start empty.
   */
  seed?(profileDir: string, defaultDir: string): Promise<void>;
  /** The profile's quota windows, when the harness reports them. */
  usage?(profileDir: string): Promise<unknown>;
}

/**
 * The default home's entries an instance links to: all but the adapter's
 * private and local ones.
 *
 * @returns Nothing when the default home does not exist yet.
 */
export async function linkedEntries(
  defaultDir: string,
  adapter: Pick<AccountAdapter, "privateEntry" | "localEntry">,
): Promise<string[]> {
  const names = await readdir(defaultDir).catch(() => [] as string[]);
  return names
    .filter(
      (name) => !adapter.privateEntry(name) && !adapter.localEntry?.(name),
    )
    .sort();
}
