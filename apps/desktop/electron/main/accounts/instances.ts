// Harness instances (FE-197): the service every spawn site asks which
// instance a conversation runs on and what that adds to its CLI's
// environment, and the stores this process keeps.
//
// NOTE: Other features import this file, not `index.ts` (the main-feature
// rule in apps/desktop/AGENTS.md). Everything a spawn asks is synchronous:
// a spawn cannot wait, and both stores are read once from small files.
//
// A default instance adds NOTHING to the environment, so a conversation on
// it runs exactly as it did before FE-195.
import {
  type AccountHarness,
  type AccountLabels,
  defaultInstanceId,
  type HarnessInstance,
  type InstanceSwitch,
  type InstanceTarget,
} from "../../../shared/accounts";
import { accountsDataDir, agentHomeDir } from "../test-seams";
import type { AccountAdapter } from "./adapter";
import { type AssignmentStore, createAssignmentStore } from "./assignments";
import { ensureProfile } from "./ensure";
import { createProfileStore, type ProfileStore } from "./profiles";
import { ACCOUNT_HARNESSES, adapterFor } from "./registry";

let store: ProfileStore | null = null;
let assignments: AssignmentStore | null = null;

/** This process's instance store, made on first use (after `userData` is set). */
export function instanceStore(): ProfileStore {
  store ??= createProfileStore({
    dataDir: accountsDataDir(),
    harnesses: ACCOUNT_HARNESSES,
    defaultDirOf: (harness) => mustAdapter(harness).defaultDir(agentHomeDir()),
  });
  return store;
}

function assignmentStore(): AssignmentStore {
  assignments ??= createAssignmentStore(accountsDataDir());
  return assignments;
}

/** @throws When the harness has no instances. */
export function mustAdapter(harness: unknown): AccountAdapter {
  const adapter = adapterFor(harness);
  if (!adapter) throw new Error("This harness has no instances");
  return adapter;
}

/** Whether `harness` has instances (Claude Code and Codex; not OpenCode). */
export function hasInstances(harness: unknown): harness is AccountHarness {
  return adapterFor(harness) !== null;
}

/** The instance with this id, of any harness; null when there is none. */
export function findInstance(id: unknown): HarnessInstance | null {
  return instanceStore().get(id);
}

/**
 * `id` as an instance of `harness`: the default when `id` is missing, names
 * no instance (it was removed) or names another harness's.
 *
 * @returns null for a harness with no instances.
 */
export function resolveInstance(
  harness: unknown,
  id?: string | null,
): HarnessInstance | null {
  if (!hasInstances(harness)) return null;
  const found = id ? findInstance(id) : null;
  if (found?.harness === harness) return found;
  return instanceStore().must(defaultInstanceId(harness));
}

/** The variables that point a harness's CLI at an instance; none for a default. */
export function envOf(instance: HarnessInstance): Record<string, string> {
  return instance.isDefault
    ? {}
    : mustAdapter(instance.harness).envFor(instance.dir);
}

/**
 * What to add to the environment of a CLI so it runs as instance `id`.
 *
 * An empty object for a default instance, an unknown id and none at all:
 * the CLI then reads its own home exactly as before FE-195.
 *
 * NOTE: The literal folder, never a realpath (see `profiles.ts`): Claude's
 * Keychain entry is named after it.
 */
export function instanceEnv(
  id: string | null | undefined,
): Record<string, string> {
  const instance = id ? findInstance(id) : null;
  return instance ? envOf(instance) : {};
}

/** What new conversations of `harness` start on; null without instances. */
export function lastPicked(harness: unknown): HarnessInstance | null {
  return hasInstances(harness) ? instanceStore().lastPicked(harness) : null;
}

/**
 * The instance a NEW conversation of `harness` starts on: `requested` when
 * it is one of the harness's, else the harness's last picked.
 *
 * @returns null for a harness with no instances.
 */
export function newConversationInstance(
  harness: unknown,
  requested?: string | null,
): string | null {
  if (!hasInstances(harness)) return null;
  const found = requested ? findInstance(requested) : null;
  if (found?.harness === harness) return found.id;
  return instanceStore().lastPicked(harness).id;
}

const conversationKey = (harness: AccountHarness, conversation: string) =>
  `${harness}:${conversation}`;
const routineKey = (routine: string) => `routine:${routine}`;

/**
 * The instance conversation `conversation` of `harness` runs on: the one it
 * was given, else the harness's default (every conversation from before
 * FE-197).
 *
 * @returns null for a harness with no instances.
 */
export function conversationInstance(
  harness: unknown,
  conversation: string | null | undefined,
): string | null {
  if (!hasInstances(harness)) return null;
  const stored = conversation
    ? assignmentStore().get(conversationKey(harness, conversation))
    : null;
  return resolveInstance(harness, stored)?.id ?? null;
}

/**
 * Remember that `conversation` runs on `id`. A default instance (or an id
 * that is not the harness's) is stored as no entry.
 *
 * @returns Whether that changed what is stored.
 */
export function assignConversation(
  harness: unknown,
  conversation: string,
  id: string | null | undefined,
): boolean {
  if (!hasInstances(harness)) return false;
  const instance = resolveInstance(harness, id);
  return assignmentStore().set(
    conversationKey(harness, conversation),
    instance && !instance.isDefault ? instance.id : null,
  );
}

/** The instance each run of routine `routine` starts on; null without instances. */
export function routineInstance(
  harness: unknown,
  routine: string,
): string | null {
  if (!hasInstances(harness)) return null;
  return (
    resolveInstance(harness, assignmentStore().get(routineKey(routine)))?.id ??
    null
  );
}

/** Remember the instance routine `routine` runs on. */
export function assignRoutine(
  harness: unknown,
  routine: string,
  id: string | null | undefined,
): void {
  if (!hasInstances(harness)) return;
  const instance = resolveInstance(harness, id);
  assignmentStore().set(
    routineKey(routine),
    instance && !instance.isDefault ? instance.id : null,
  );
}

/** Forget every conversation's and routine's claim on a removed instance. */
export function forgetAssignments(id: string): void {
  assignmentStore().forget(id);
}

/** Who the instance is signed in as. */
export function probeInstance(
  instance: HarnessInstance,
): Promise<AccountLabels> {
  return mustAdapter(instance.harness).probe(instance.dir, envOf(instance));
}

/** How long a sign-in check is trusted before `claude auth status` runs again. */
const SIGNED_IN_TTL_MS = 60_000;
const signedInCache = new Map<string, { at: number; ok: boolean }>();

/**
 * Whether the instance is signed in, so nothing is sent to one that is not
 * (Ready only, as the renderer's Account menu offers). Kept a minute: a
 * conductor starting several sessions asks once.
 */
export async function isSignedIn(instance: HarnessInstance): Promise<boolean> {
  const cached = signedInCache.get(instance.id);
  if (cached && Date.now() - cached.at < SIGNED_IN_TTL_MS) return cached.ok;
  const ok = await probeInstance(instance)
    .then((who) => who.signedIn)
    .catch(() => false);
  signedInCache.set(instance.id, { at: Date.now(), ok });
  return ok;
}

/** Make the instance's folder and links; nothing for a default. */
export function ensure(instance: HarnessInstance): Promise<void> {
  const adapter = mustAdapter(instance.harness);
  return ensureProfile(instance, adapter, adapter.defaultDir(agentHomeDir()));
}

/** Every instance other than the defaults: what a mirror into each must reach. */
export function extraInstances(harness: AccountHarness): HarnessInstance[] {
  return hasInstances(harness)
    ? instanceStore()
        .list(harness)
        .filter((instance) => !instance.isDefault)
    : [];
}

// ── Moving a live conversation (FE-197/D3) ─────────────────────────────────

/**
 * Moves one live conversation onto `instance`: the terminal registers the
 * tab's, the conversation view the chat's. Both are told the instance is
 * the target's harness's; each stores the choice itself.
 */
export type InstanceSwitcher = (
  target: InstanceTarget,
  instance: HarnessInstance,
) => Promise<InstanceSwitch>;

const switchers = new Map<"tab" | "chat", InstanceSwitcher>();

/** Called once by the feature that runs `kind`'s conversations. */
export function registerInstanceSwitcher(
  kind: "tab" | "chat",
  switcher: InstanceSwitcher,
): void {
  switchers.set(kind, switcher);
}

/** The switcher for `kind`; null before its feature registered it. */
export function switcherOf(kind: "tab" | "chat"): InstanceSwitcher | null {
  return switchers.get(kind) ?? null;
}

// ── Removing an instance with work on it ──────────────────────────────────

/**
 * Moves what still runs on an instance about to be removed onto its
 * harness's default: the terminal its tabs, the conversation view its
 * chats. Each restarts there and resumes, as a move does (D3).
 */
type RemovalListener = (
  instance: HarnessInstance,
  fallback: HarnessInstance,
) => Promise<void>;

const removalListeners: RemovalListener[] = [];

/** Called once by each feature that runs conversations on instances. */
export function onInstanceRemoval(listener: RemovalListener): void {
  removalListeners.push(listener);
}

/**
 * Move everything running on `instance` to its harness's default, before
 * its folder goes. A listener that fails does not stop the others: what it
 * left runs on the default from its next start anyway.
 */
export async function moveOffInstance(
  instance: HarnessInstance,
): Promise<void> {
  const fallback = findInstance(defaultInstanceId(instance.harness));
  if (!fallback) return;
  await Promise.all(
    removalListeners.map((listener) =>
      listener(instance, fallback).catch((error: unknown) =>
        console.error("Unable to move work off a removed account", error),
      ),
    ),
  );
  signedInCache.delete(instance.id);
}

/**
 * The instance a live tab runs on, as the terminal knows it; null for a tab
 * that is gone or a shell. Registered by the terminal.
 */
let tabInstance: (id: string) => Promise<HarnessInstance | null> = async () =>
  null;

export function registerTabInstanceReader(
  read: (id: string) => Promise<HarnessInstance | null>,
): void {
  tabInstance = read;
}

export function instanceOfTab(id: string): Promise<HarnessInstance | null> {
  return tabInstance(id);
}
