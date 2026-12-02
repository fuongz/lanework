// The instances each harness has (FE-195, FE-197), and the one each
// harness's new conversations start on: its last picked.
//
// NOTE: The store keeps labels and ids, never a token: `profiles.json` in
// the accounts folder. The default instance is not stored; it is the
// harness's own home, always there, and its id is the harness's name.
// FE-195's `active` reads back as the last picked: there is no app-wide
// active account any more (FE-197/D2a).
//
// Node only, no Electron: `instances.ts` passes in the folders, so a spec
// can drive the store against a fake data folder.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  lstat,
  mkdir,
  readdir,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import {
  type AccountHarness,
  cleanProfileLabel,
  DEFAULT_PROFILE_ID,
  DEFAULT_PROFILE_LABEL,
  defaultInstanceId,
  type HarnessInstance,
  instanceDisplayName,
  isInstanceId,
} from "../../../shared/accounts";

interface StoredProfile {
  id: string;
  label: string;
}

interface StoredHarness {
  /** The instance new conversations start on; the default's id until set. */
  lastPicked: string;
  /** FE-195's renamed Default label, kept as read; never shown as a name. */
  defaultLabel: string | null;
  profiles: StoredProfile[];
}

type StoreState = Partial<Record<AccountHarness, StoredHarness>>;

export interface ProfileStoreOptions {
  /** Where `profiles.json` and every profile's folder live. */
  dataDir: string;
  /** The harnesses that have accounts (`registry.ts`). */
  harnesses: readonly AccountHarness[];
  /** A harness's own home: the default instance's folder. */
  defaultDirOf: (harness: AccountHarness) => string;
}

export type ProfileStore = ReturnType<typeof createProfileStore>;

/** What the file holds, kept only where it reads as a store would write it. */
function parseState(
  raw: unknown,
  harnesses: readonly AccountHarness[],
): StoreState {
  const state: StoreState = {};
  const all =
    raw && typeof raw === "object"
      ? (raw as { harnesses?: unknown }).harnesses
      : null;
  if (!all || typeof all !== "object") return state;
  for (const harness of harnesses) {
    const entry = (all as Record<string, unknown>)[harness];
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const profiles: StoredProfile[] = [];
    for (const item of Array.isArray(e.profiles) ? e.profiles : []) {
      const id = (item as { id?: unknown } | null)?.id;
      const label = cleanProfileLabel((item as { label?: unknown }).label);
      if (
        !isInstanceId(id) ||
        id === DEFAULT_PROFILE_ID ||
        (harnesses as readonly string[]).includes(id) ||
        !label ||
        profiles.some((p) => p.id === id)
      )
        continue;
      profiles.push({ id, label });
    }
    // FE-195 wrote `active`; FE-197 reads it as the first last-picked.
    const picked = e.lastPicked ?? e.active;
    const lastPicked =
      isInstanceId(picked) && profiles.some((p) => p.id === picked)
        ? picked
        : defaultInstanceId(harness);
    state[harness] = {
      lastPicked,
      defaultLabel: cleanProfileLabel(e.defaultLabel),
      profiles,
    };
  }
  return state;
}

/**
 * Delete an instance's folder without following a link out of it.
 *
 * Each entry is `lstat`ed: a link is unlinked, never its target; a real
 * folder (one the CLI made inside the profile) is emptied the same way, then
 * removed.
 */
async function removeTree(path: string): Promise<void> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return;
  if (!info.isDirectory()) {
    await unlink(path);
    return;
  }
  for (const name of await readdir(path)) await removeTree(join(path, name));
  await rmdir(path);
}

export function createProfileStore(options: ProfileStoreOptions) {
  const file = join(options.dataDir, "profiles.json");
  let state: StoreState | null = null;
  let writing: Promise<void> = Promise.resolve();

  /**
   * The store, read once, synchronously: `instanceEnv` answers a spawn that
   * cannot wait, and the file is a few hundred bytes.
   */
  function load(): StoreState {
    if (state) return state;
    try {
      state = parseState(
        JSON.parse(readFileSync(file, "utf8")),
        options.harnesses,
      );
    } catch {
      // None yet, or unreadable: only the defaults, each its harness's pick.
      state = {};
    }
    return state;
  }

  function entry(harness: AccountHarness): StoredHarness {
    const all = load();
    all[harness] ??= {
      lastPicked: defaultInstanceId(harness),
      defaultLabel: null,
      profiles: [],
    };
    return all[harness];
  }

  /** Write the store; writes run one after another, last one wins. */
  function save(): Promise<void> {
    const text = `${JSON.stringify({ v: 2, harnesses: load() }, null, 2)}\n`;
    const next = writing.then(async () => {
      await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(temp, text, { mode: 0o600 });
      await rename(temp, file);
    });
    writing = next.catch(() => {});
    return next;
  }

  // NOTE: Never `realpath` an instance's folder, nor the data folder above
  // it: Claude names an account's Keychain entry after the LITERAL
  // `CLAUDE_CONFIG_DIR` it is given, so a resolved path (`/private/var/…`
  // for `/var/…`, a moved home behind a link) reads as another, signed-out
  // account. The path is joined, never resolved, from here to the spawn.
  const dirOf = (harness: AccountHarness, id: string) =>
    join(options.dataDir, harness, id);

  function defaultInstance(harness: AccountHarness): HarnessInstance {
    return {
      id: defaultInstanceId(harness),
      harness,
      label: DEFAULT_PROFILE_LABEL,
      displayName: instanceDisplayName(harness, DEFAULT_PROFILE_LABEL, true),
      isDefault: true,
      dir: options.defaultDirOf(harness),
    };
  }

  /** The harness's instances: the default first, then in the order added. */
  function list(harness: AccountHarness): HarnessInstance[] {
    return [
      defaultInstance(harness),
      ...entry(harness).profiles.map((p) => ({
        id: p.id,
        harness,
        label: p.label,
        displayName: instanceDisplayName(harness, p.label, false),
        isDefault: false,
        dir: dirOf(harness, p.id),
      })),
    ];
  }

  /** Every harness's instances, in {@link list}'s order, harness by harness. */
  function all(): HarnessInstance[] {
    return options.harnesses.flatMap(list);
  }

  /**
   * The instance with this id, of any harness; null when there is none.
   *
   * NOTE: Ids are unique across harnesses: a default's is its harness's
   * name, and `add` mints none that another harness has.
   */
  function get(id: unknown): HarnessInstance | null {
    if (!isInstanceId(id)) return null;
    return all().find((instance) => instance.id === id) ?? null;
  }

  /** @throws When there is no instance with this id. */
  function must(id: unknown): HarnessInstance {
    const instance = get(id);
    if (!instance) throw new Error("No such harness instance");
    return instance;
  }

  /** What new conversations of `harness` start on; the default until picked. */
  function lastPicked(harness: AccountHarness): HarnessInstance {
    const id = entry(harness).lastPicked;
    const instance = get(id);
    return instance?.harness === harness ? instance : defaultInstance(harness);
  }

  async function add(
    harness: AccountHarness,
    label: unknown,
  ): Promise<HarnessInstance> {
    const clean = cleanProfileLabel(label);
    if (!clean) throw new Error("A harness instance needs a label");
    const own = entry(harness);
    let id: string;
    do id = randomBytes(5).toString("hex");
    while (get(id));
    own.profiles.push({ id, label: clean });
    await save();
    return must(id);
  }

  async function renameInstance(
    id: unknown,
    label: unknown,
  ): Promise<HarnessInstance> {
    const instance = must(id);
    if (instance.isDefault)
      throw new Error(
        "The default instance is named after its harness and cannot be renamed",
      );
    const clean = cleanProfileLabel(label);
    if (!clean) throw new Error("A harness instance needs a label");
    const stored = entry(instance.harness).profiles.find(
      (p) => p.id === instance.id,
    );
    if (stored) stored.label = clean;
    await save();
    return must(instance.id);
  }

  /**
   * Remove an instance and its folder; the default cannot be removed.
   *
   * The folder goes first: when that fails, the instance stays listed rather
   * than leaving a folder nobody can find. A removed last pick hands over to
   * the default. Conversations that named it run on the default from their
   * next start (`instances.ts` resolves an unknown id so).
   */
  async function remove(id: unknown): Promise<HarnessInstance> {
    const instance = must(id);
    if (instance.isDefault)
      throw new Error("The default instance cannot be removed");
    const { harness } = instance;
    // Only ever a folder this store made: `<dataDir>/<harness>/<id>`.
    const rel = relative(options.dataDir, instance.dir);
    if (rel !== join(harness, instance.id) || isAbsolute(rel))
      throw new Error(
        "Refusing to remove a folder outside the accounts folder",
      );
    await removeTree(instance.dir);
    const own = entry(harness);
    own.profiles = own.profiles.filter((p) => p.id !== instance.id);
    if (own.lastPicked === instance.id)
      own.lastPicked = defaultInstanceId(harness);
    await save();
    return instance;
  }

  /** @returns Whether the harness's pick changed. */
  async function setLastPicked(id: unknown): Promise<boolean> {
    const instance = must(id);
    const own = entry(instance.harness);
    if (own.lastPicked === instance.id) return false;
    own.lastPicked = instance.id;
    await save();
    return true;
  }

  return {
    list,
    all,
    get,
    must,
    lastPicked,
    add,
    rename: renameInstance,
    remove,
    setLastPicked,
  };
}
