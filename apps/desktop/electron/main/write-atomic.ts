// An atomic write for the main process's private files: write a temporary
// file in the target's own folder, then rename it over the target, so a
// reader never sees half a file and a crash leaves the old one whole.
// NOTE: Not every private file goes through here yet; some stores still
// roll their own temp-and-rename.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Write `contents` to `file` whole or not at all, readable only by its
 * owner (0o600, forced past any umask the write ran under).
 *
 * @param dirMode The mode for the folder made for it, when it is missing;
 *   the filesystem's default when unset.
 * @throws What the filesystem said; the temporary file is gone by then.
 */
export async function writeAtomic(
  file: string,
  contents: string | Buffer,
  dirMode?: number,
): Promise<void> {
  await mkdir(
    dirname(file),
    dirMode === undefined
      ? { recursive: true }
      : { recursive: true, mode: dirMode },
  );
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, contents, { mode: 0o600 });
    await chmod(temp, 0o600).catch(() => {});
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
