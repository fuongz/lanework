// The natives main loads unbundled: @parcel/watcher (FE-151). It loads
// lazily, on first use, and a missing or broken one is `null`, never a
// throw: the watcher falls back, and the app still starts.
//
// It is not bundled (`scripts/electron-bundle.mjs` lists it as external).
// `stageNativePackages` copies it into `dist/electron/node_modules`, which
// `electron-builder.yml` unpacks from the asar. Unpackaged and never built,
// Node's lookup climbs on to the node_modules bun installed.
//
// NOTE: fff and ast-grep are gone (FE-159, FE-160): the app's file and
// structural searches run on lwk. Main only: the offline MCP server and the
// plugin bundle never import this folder.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import type * as Watcher from "@parcel/watcher";

export type WatcherModule = typeof Watcher;

/**
 * Requires from this file in the bundle (CJS), from the working folder
 * where a spec loads the source as ESM and `__filename` is not defined.
 */
const nodeRequire = createRequire(
  typeof __filename === "string"
    ? __filename
    : join(process.cwd(), "native.cjs"),
);

/**
 * `name`, required from its unpacked copy when there is one.
 *
 * NOTE: Not from inside app.asar. Electron redirects a `.node` require to
 * app.asar.unpacked by itself, but a native that opens a library by a path
 * computed from its own folder cannot: dlopen() cannot read the asar
 * archive. Required from app.asar.unpacked, every path it builds is a real
 * file.
 */
function requireNative<T>(name: string): T {
  const resolved = nodeRequire.resolve(name);
  const unpacked = resolved.replace(
    `${sep}app.asar${sep}`,
    `${sep}app.asar.unpacked${sep}`,
  );
  return nodeRequire(
    unpacked !== resolved && existsSync(unpacked) ? unpacked : resolved,
  ) as T;
}

const failed = new Set<string>();

/** Logs `name`'s load failure the first time only. */
function logOnce(name: string, error: unknown): void {
  if (failed.has(name)) return;
  failed.add(name);
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[native] ${name} is unavailable: ${message}`);
}

/** A lazy, fail-soft loader: tried once, then the answer is kept. */
function lazy<T>(name: string, load: () => T): () => T | null {
  let tried = false;
  let value: T | null = null;
  return () => {
    if (tried) return value;
    tried = true;
    try {
      value = load();
    } catch (error) {
      logOnce(name, error);
      value = null;
    }
    return value;
  };
}

/** @parcel/watcher, or null when it cannot load here. */
export const loadWatcher = lazy<WatcherModule>("@parcel/watcher", () =>
  requireNative<WatcherModule>("@parcel/watcher"),
);
