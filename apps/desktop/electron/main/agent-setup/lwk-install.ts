// Installs `lwk` (FE-152) at `~/.lanew/bin/lwk`: a symlink to this build's
// `dist/electron/bin/lwk-<arch>`, the released standalone Rust kit that
// `scripts/fetch-lwk.mjs` fetches (pinned in `lwk.lock.json`) and
// `electron-builder.yml` unpacks from the asar. lwk asks the app's
// `kit.sock` first and otherwise runs its own engine, so it needs nothing
// else from the app bundle.
//
// - A link, not a copy and not a shell shim: a shim's `sh` would cost a
//   passthrough (`lwk git status`) its start-up time.
// - Replaced atomically (a new link, then a rename), so an agent running
//   lwk meanwhile sees the old one or the new one, never none.
//
// NOTE: Rewritten on every launch, like `lanework-control`
// (`../../control/install.ts`): the bundle moves with every update or move
// of the app; the link's own path never does. No Electron.
import { existsSync } from "node:fs";
import { mkdir, readlink, rename, rm, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join, sep } from "node:path";
import { appHomeDir } from "../paths";

/** `~/.lanew/bin/lwk`: what an agent or a person runs. */
export function lwkPath(): string {
  return join(appHomeDir(), "bin", "lwk");
}

/** A dev build's own lwk, from `LANEWORK_TEST_LWK`; null in every other. */
let devBinary: string | null = null;

/**
 * Run a dev build on an lwk of the developer's choosing (FE-153): one built
 * from the kit's repo (`cargo build --release` there) before it is released
 * and pinned in `lwk.lock.json`. Main calls it once at start with
 * `testEnv("LANEWORK_TEST_LWK")`, which a packaged build never honours.
 *
 * NOTE: Not an Electron import here: main hands the value in, as the rest of
 * this file takes no Electron.
 */
export function setDevLwk(path: string | undefined): void {
  devBinary = path && isAbsolute(path) ? path : null;
}

/** The dev build's own lwk (`LANEWORK_TEST_LWK`), or null. */
export function devLwk(): string | null {
  return devBinary;
}

/**
 * This build's lwk for `arch`, outside the asar archive; in a dev build,
 * `LANEWORK_TEST_LWK`'s when set ({@link setDevLwk}).
 *
 * @param mainDir The main bundle's folder, `dist/electron/main`.
 */
export function lwkBinaryPath(
  mainDir: string = __dirname,
  arch: string = process.arch,
): string {
  if (devBinary && mainDir === __dirname && arch === process.arch)
    return devBinary;
  return join(mainDir, "..", "bin", `lwk-${arch}`).replace(
    `${sep}app.asar${sep}`,
    `${sep}app.asar.unpacked${sep}`,
  );
}

/**
 * Point `~/.lanew/bin/lwk` at this build's binary.
 *
 * Cheap, so every launch does it; a link already right is left alone.
 *
 * @returns The link's path, or null when this build has no lwk (a dev run
 *   before `bun run build`, or a platform it is not built for).
 */
export async function installLwk(
  binary: string = lwkBinaryPath(),
): Promise<string | null> {
  if (process.platform === "win32" || !existsSync(binary)) return null;
  const path = lwkPath();
  if ((await readlink(path).catch(() => null)) === binary) return path;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.lanework-${process.pid}.tmp`;
  await rm(temp, { force: true });
  try {
    await symlink(binary, temp);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return path;
}
