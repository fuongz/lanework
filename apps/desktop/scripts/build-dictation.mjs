// Builds the dictation helper: compiles `native/dictation/main.swift` into
// `dist/electron/bin/`, where main spawns it. Shared by `build-electron.mjs`
// and `dev.mjs`, like `electron-bundle.mjs`.
//
// macOS only. Where `swiftc` is missing it warns and does not fail. The
// composer hides its microphone when the helper is absent, so such a build
// only lacks dictation. In CI it fails instead: releases went out without a
// microphone because the runner's Xcode was too old and this only warned.
import { spawnSync } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, "native/dictation/main.swift");

/**
 * The oldest macOS the app runs on (Electron's `LSMinimumSystemVersion`).
 * Fixed, so every machine compiles the same thing: by default swiftc targets
 * the macOS it runs on, and what fails in CI would pass on a newer Mac.
 */
const MACOS_TARGET = "13.0";

/** The file's modification time in ms, or `0` when it does not exist. */
const mtime = (path) =>
  stat(path).then(
    (found) => found.mtimeMs,
    () => 0,
  );

export async function buildDictation(outdir = "dist/electron") {
  if (process.platform !== "darwin") return;
  const output = join(root, outdir, "bin/lanework-dictation");
  // Only when the source changed: a dev restart should not wait on swiftc.
  if ((await mtime(output)) >= (await mtime(source))) return;
  await mkdir(dirname(output), { recursive: true });
  const result = spawnSync(
    "xcrun",
    [
      "swiftc",
      "-O",
      "-swift-version",
      "5",
      "-target",
      `${process.arch === "x64" ? "x86_64" : "arm64"}-apple-macos${MACOS_TARGET}`,
      source,
      "-o",
      output,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  if (!result.error && result.status === 0) return;
  const reason =
    "lanework-dictation was not built (swiftc unavailable or failed)";
  if (process.env.CI)
    throw new Error(
      `${reason}. It needs the macOS 26 SDK: check DEVELOPER_DIR in the workflow.`,
    );
  console.warn(`${reason}; the composer will have no microphone.`);
}
