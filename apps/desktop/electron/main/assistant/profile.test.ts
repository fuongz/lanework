// Run with `bun test ./electron/main/assistant/profile.test.ts`.
// BE-62: the Assistant's profile keeps its notes through a bad read, and a
// stale `memory_write` with about "you" is refused.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { StaleNotesError } from "../conversation/conductor-memory";
import { UnreadableFileError } from "../json-file";
import { AssistantProfileStore, profileVersion } from "./profile";

let dir: string;
let file: string;
let store: AssistantProfileStore;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "lanework-profile-"));
  file = join(dir, "profile.json");
  store = new AssistantProfileStore(() => file);
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the Assistant's profile", () => {
  test("a broken file survives an append and the assistant's write", async () => {
    await writeFile(file, "{oops");
    await assert.rejects(store.append("x"), UnreadableFileError);
    await assert.rejects(
      store.write("x", { expectedProfileUpdatedAt: 0 }, true),
      UnreadableFileError,
    );
    assert.equal(await readFile(file, "utf8"), "{oops");
  });

  test("the user's save copies a broken file aside, then replaces it", async () => {
    await writeFile(file, "{oops");
    await store.write("fresh", { byUser: true });
    const copies = (await readdir(dir)).filter((name) =>
      name.startsWith("profile.json.broken-"),
    );
    assert.equal(copies.length, 1);
    assert.equal((await store.read()).text, "fresh");
  });

  test("a stale version is refused and names profile.profileUpdatedAt", async () => {
    await writeFile(file, JSON.stringify({ text: "", enabled: true }));
    const read = profileVersion(await store.read());
    assert.equal(read, 0);
    const a = await store.write(
      "one",
      { expectedProfileUpdatedAt: read },
      true,
    );
    await assert.rejects(
      store.write("two", { expectedProfileUpdatedAt: read }, true),
      (error: unknown) =>
        error instanceof StaleNotesError &&
        error.message.includes(`now profile.profileUpdatedAt ${a.updatedAt}`),
    );
    assert.equal((await store.read()).text, "one");
  });

  test("turning it off keeps the version", async () => {
    const before = profileVersion(await store.read());
    await store.setEnabled(false);
    assert.equal(profileVersion(await store.read()), before);
  });
});
