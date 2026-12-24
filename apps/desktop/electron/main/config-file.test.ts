import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeFileAtomic } from "./config-file";

// BE-71: the checkpoint hook's shim is rewritten on every launch while a Stop
// hook may be running it, so the write must never expose a partial file.

async function folder(): Promise<string> {
  return mkdtemp(join(tmpdir(), "lanework-atomic-"));
}

test("writes the text with exactly the mode asked, whatever the umask", async () => {
  const dir = await folder();
  try {
    const path = join(dir, "lanework-hook.sh");
    await writeFileAtomic(path, "#!/bin/sh\nexit 0\n", 0o700);
    assert.equal(await readFile(path, "utf8"), "#!/bin/sh\nexit 0\n");
    assert.equal((await stat(path)).mode & 0o777, 0o700);
    assert.deepEqual(await readdir(dir), ["lanework-hook.sh"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("two overlapping writers each finish, and leave no temp file", async () => {
  const dir = await folder();
  try {
    const path = join(dir, "lanework-hook.sh");
    await Promise.all([
      writeFileAtomic(path, "a\n", 0o700),
      writeFileAtomic(path, "b\n", 0o700),
    ]);
    assert.ok(["a\n", "b\n"].includes(await readFile(path, "utf8")));
    assert.deepEqual(await readdir(dir), ["lanework-hook.sh"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed write throws and leaves no temp file", async () => {
  const dir = await folder();
  try {
    // A non-empty folder at the path: the rename over it fails.
    const path = join(dir, "lanework-hook.sh");
    await mkdir(join(path, "inner"), { recursive: true });
    await assert.rejects(writeFileAtomic(path, "x", 0o700));
    assert.deepEqual(await readdir(dir), ["lanework-hook.sh"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
