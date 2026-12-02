// An instance's folder (FE-195, FE-197): its own private entries, and a link
// to the default home for everything else.
//
// NOTE: Node only, no Electron. Safe to run again and again: each run makes
// what is missing, points a stale link back at the default home, and drops a
// link whose entry the default home no longer has, or that names a private
// entry (FE-197/D6: an older instance linked `auth.lock` and the model
// caches). Only ever the LINK is removed, never what it points at: the
// default home's file stays. In the default home it only makes the
// adapter's missing skeleton entries (an empty folder, a `{}` file) and
// never changes one that is there. A real file or folder in the instance is
// the CLI's own and may be the credential, so it is kept, except a shared
// runtime lock the adapter names (`replaceableShared`), as t3code's
// `CodexHomeLayout.ts` does.
import {
  lstat,
  mkdir,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { HarnessInstance } from "../../../shared/accounts";
import type { AccountAdapter } from "./adapter";

/** What sits at `path`, links not followed; null when nothing does. */
async function lstatOrNull(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

/** Whether `target` is the default home or inside it. */
const insideDefault = (target: string, defaultDir: string) =>
  target === defaultDir || target.startsWith(`${defaultDir}${sep}`);

/**
 * Whether a real `thread-writer-locks` folder in an instance may still guard
 * a live writer: Codex deletes a thread's lock when it lets go, so one that
 * is left may belong to a CLI still running. Such a folder is kept until a
 * later run finds it empty (t3code's rule).
 */
async function holdsLiveLocks(folder: string): Promise<boolean> {
  const names = await readdir(folder).catch(() => [] as string[]);
  return names.some(
    (name) => name.endsWith(".lock") && name !== ".coordination.lock",
  );
}

/**
 * Make the instance's folder and its links to the default home.
 *
 * Does nothing for a default instance: it IS the default home.
 */
export async function ensureProfile(
  profile: HarnessInstance,
  adapter: AccountAdapter,
  defaultDir: string,
): Promise<void> {
  if (profile.isDefault) return;
  const dir = profile.dir;
  const home = resolve(defaultDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const entry of adapter.sharedSkeleton ?? []) {
    const path = join(home, entry);
    if (entry.endsWith("/")) await mkdir(path, { recursive: true });
    else
      await writeFile(path, "{}\n", { flag: "wx" }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        },
      );
  }
  const shared = new Set(await adapter.sharedEntries(home));
  for (const name of [...shared])
    if (adapter.privateEntry(name) || adapter.localEntry?.(name))
      shared.delete(name);

  // A private entry must be the instance's own file: a link there (made
  // before FE-197) goes, and the CLI makes its own on next use.
  for (const name of await readdir(dir)) {
    if (!adapter.privateEntry(name)) continue;
    const link = join(dir, name);
    if ((await lstatOrNull(link))?.isSymbolicLink()) await unlink(link);
  }

  const replaceable = new Set(adapter.replaceableShared ?? []);
  for (const name of shared) {
    const link = join(dir, name);
    const target = join(home, name);
    const there = await lstatOrNull(link);
    if (there && !there.isSymbolicLink()) {
      if (!replaceable.has(name)) continue;
      if (there.isDirectory() && (await holdsLiveLocks(link))) {
        console.warn(
          `[accounts] ${link} still holds a live lock; it is linked on a later run.`,
        );
        continue;
      }
      // NOTE: `lstat` said a real entry, inside the instance: `rm` does not
      // follow links within it.
      await rm(link, { recursive: true, force: true });
    } else if (there) {
      if ((await readlink(link)) === target) continue;
      await unlink(link);
    }
    // Windows links a folder as a junction, which needs no privilege.
    const type =
      process.platform === "win32" &&
      (await stat(target).catch(() => null))?.isDirectory()
        ? "junction"
        : undefined;
    await symlink(target, link, type);
  }

  // A link into the default home whose entry is gone, or now stays per
  // instance.
  for (const name of await readdir(dir)) {
    if (shared.has(name)) continue;
    const link = join(dir, name);
    const there = await lstatOrNull(link);
    if (!there?.isSymbolicLink()) continue;
    if (insideDefault(resolve(dir, await readlink(link)), home))
      await unlink(link);
  }

  await adapter.seed?.(dir, home);
}
