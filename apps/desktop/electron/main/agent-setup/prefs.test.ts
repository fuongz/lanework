// Run with `bun test ./electron/main/agent-setup/prefs.test.ts`.
// BE-62: a prefs file that cannot be read keeps its choices.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { UnreadableFileError } from "../json-file";
import {
  setKitMcpPref,
  setToolsetPref,
  TOOLSET_DEFAULTS,
  toolsetFor,
} from "./prefs";

let home: string;
const previous = process.env.LANEWORK_HOME;

before(async () => {
  home = await mkdtemp(join(tmpdir(), "lanework-prefs-"));
  process.env.LANEWORK_HOME = home;
});

after(async () => {
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;
  await rm(home, { recursive: true, force: true });
});

test("a broken prefs file reads as the defaults but refuses every change", async () => {
  const file = join(home, "agent-setup.json");
  await writeFile(file, "{not json");
  assert.equal(await toolsetFor("codex"), TOOLSET_DEFAULTS.codex);
  await assert.rejects(setToolsetPref("codex", "full"), UnreadableFileError);
  await assert.rejects(setKitMcpPref("codex", true), UnreadableFileError);
  assert.equal(await readFile(file, "utf8"), "{not json");
});

test("concurrent changes do not lose each other", async () => {
  await rm(join(home, "agent-setup.json"), { force: true });
  await Promise.all([
    setToolsetPref("codex", "full"),
    setKitMcpPref("claude-code", true),
  ]);
  const stored = JSON.parse(
    await readFile(join(home, "agent-setup.json"), "utf8"),
  );
  assert.equal(stored.mcpToolset.codex, "full");
  assert.equal(stored.kitMcp["claude-code"], true);
});
