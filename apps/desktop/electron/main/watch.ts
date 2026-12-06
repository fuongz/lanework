// One way for main to watch a folder or a file (FE-151): @parcel/watcher when
// it loads, node:fs `watch` when it does not.
//
// Event names, from each backend:
//
// | WatchEvent | @parcel/watcher | node:fs watch                              |
// | ---------- | --------------- | ------------------------------------------ |
// | `create`   | `create`        | `rename`, and the path is there afterwards |
// | `update`   | `update`        | `change`                                   |
// | `delete`   | `delete`        | `rename`, and the path is gone afterwards  |
//
// Every caller today reads only the NAME, as it did from fs.watch, so the
// type is a hint, never a promise: FSEvents folds a burst into one event and
// node:fs cannot tell a move in from a create.
import {
  existsSync,
  type FSWatcher,
  realpathSync,
  statSync,
  watch,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  matchesGlob,
  relative,
  sep,
} from "node:path";
import { loadWatcher, type WatcherModule } from "./native";
import { trace } from "./startup-trace";

export interface WatchEvent {
  type: "create" | "update" | "delete";
  /**
   * The path written, relative to the watched folder (a file's own watch:
   * its base name), as fs.watch names it. The watched folder itself is its
   * base name. Null when the OS did not say (node:fs only).
   */
  name: string | null;
  /** `name` joined to the path as given, or null with it. */
  path: string | null;
}

export interface WatchOptions {
  /** The whole tree, rather than the folder's own entries. */
  recursive?: boolean;
  /**
   * Paths relative to the folder, or globs, whose events are dropped. A path
   * drops everything under it too.
   */
  ignore?: string[];
  /** Called once when the watch fails. It is closed by then. */
  onError?: (error: Error) => void;
  /**
   * Called once when the watch is listening: every write after it is
   * reported. Never after a close or a failure.
   *
   * NOTE: @parcel/watcher subscribes asynchronously, so `watchPath`
   * returning is not that moment.
   */
  onReady?: () => void;
  /**
   * False: the node:fs fallback does not keep the process alive, as
   * `FSWatcher.unref()` did. @parcel/watcher's thread never does.
   */
  persistent?: boolean;
}

export interface Watch {
  /** Stops it. Safe to call twice, and before the watch is up. */
  close(): void;
}

/**
 * Watch `path` and call `onChange` with what was written, a batch at a time.
 *
 * A file is watched on its own, through node:fs, whichever backend loads.
 *
 * NOTE: Not through its folder, as @parcel/watcher would have it. On macOS
 * an FSEvents stream (parcel's, and node:fs's for a folder) says nothing of
 * the appends to a file a process keeps open until it closes it; Codex
 * appends to its rollouts that way. A file's own watch is kqueue, and sees
 * every write (FE-31).
 *
 * @returns The watch, or null when `path` is not there (yet): the caller
 *   waits for it, as it did on fs.watch's ENOENT. Never throws, and a throw
 *   from `onChange` is logged, not passed on.
 */
export function watchPath(
  path: string,
  options: WatchOptions,
  onChange: (events: WatchEvent[]) => void,
): Watch | null {
  let isFile: boolean;
  try {
    isFile = statSync(path).isFile();
  } catch {
    return null;
  }
  const ignored = ignoreFilter(options.ignore);
  const deliver = (events: WatchEvent[]) => {
    const kept = events.filter(
      (event) => event.name === null || !ignored(event.name),
    );
    if (kept.length === 0) return;
    try {
      onChange(kept);
    } catch (error) {
      console.error(`[watch] ${path}: a change handler threw`, error);
    }
  };
  const parcel = isFile ? null : loadWatcher();
  if (parcel) return parcelWatch(parcel, path, options, deliver);
  try {
    return fsWatch(path, isFile, options, deliver);
  } catch {
    // Gone between the stat and the watch.
    return null;
  }
}

/** True for a name `ignore` drops. */
function ignoreFilter(ignore: string[] | undefined): (name: string) => boolean {
  if (!ignore?.length) return () => false;
  const globs = ignore.filter((entry) => /[*?[{]/.test(entry));
  const paths = ignore
    .filter((entry) => !globs.includes(entry))
    .map((entry) => entry.replace(/[\\/]+$/, ""));
  return (name) =>
    paths.some((entry) => name === entry || name.startsWith(entry + sep)) ||
    globs.some((glob) => matchesGlob(name, glob));
}

/** The node:fs watch: `rename` read as create or delete by a look. */
function fsWatch(
  path: string,
  isFile: boolean,
  options: WatchOptions,
  deliver: (events: WatchEvent[]) => void,
): Watch {
  const root = isFile ? dirname(path) : path;
  let closed = false;
  const watcher: FSWatcher = watch(
    path,
    {
      recursive: !isFile && options.recursive === true,
      persistent: options.persistent !== false,
    },
    (event, file) => {
      if (closed) return;
      const name = file === null ? null : String(file);
      const full = name === null ? null : join(root, name);
      deliver([
        {
          type:
            event === "change"
              ? "update"
              : full !== null && existsSync(full)
                ? "create"
                : "delete",
          name,
          path: full,
        },
      ]);
    },
  );
  const close = () => {
    if (closed) return;
    closed = true;
    watcher.close();
  };
  watcher.on("error", (error) => {
    if (closed) return;
    close();
    options.onError?.(error);
  });
  // node:fs listens from the call; told on a later tick, as parcel is.
  queueMicrotask(() => {
    if (!closed) options.onReady?.();
  });
  return { close };
}

/**
 * The tail of every @parcel/watcher subscribe and unsubscribe, run one at a
 * time (BE-12).
 *
 * NOTE: Its backend is shared, and dropped whenever it has no subscription
 * left. An unsubscribe that runs while another path's subscribe is still in
 * flight drops it between the two: the new subscription resolves, then never
 * reports a thing. In order, the unsubscribe drops it and the subscribe
 * starts a fresh one.
 */
let parcelQueue: Promise<unknown> = Promise.resolve();
/** The op running now, settled either way; null when none is. */
let running: Promise<void> | null = null;
let quitting = false;
/** The unsubscribes of the subscriptions still up, swept at quit. */
const live = new Set<() => Promise<void>>();

function inOrder<T>(op: () => Promise<T>): Promise<T> {
  const start = (): Promise<T> => {
    // See `quitWatches`.
    if (quitting) return Promise.reject(new Error("The app is quitting"));
    const work = op();
    const settled: Promise<void> = work.then(
      () => {
        if (running === settled) running = null;
      },
      () => {
        if (running === settled) running = null;
      },
    );
    running = settled;
    return work;
  };
  const run = parcelQueue.then(start, start);
  parcelQueue = run.catch(() => undefined);
  return run;
}

/**
 * Ends every @parcel/watcher subscription before the process exits (BE-22):
 * no op starts in the queue after it; the one running settles, then each
 * subscription still up is unsubscribed, one at a time.
 *
 * NOTE: parcel calls into JS from its own threads: an op's promise, and a
 * subscription's events. One that lands once exit has begun throws into a
 * dying environment, and N-API aborts the process (`napi_throw`, SIGABRT):
 * the closes made at quit queued unsubscribes that ran after exit, and a
 * subscription left up took an event during teardown.
 *
 * @returns What to wait for before exiting (it never rejects), or null when
 *   nothing is running or subscribed.
 */
export function quitWatches(): Promise<void> | null {
  quitting = true;
  if (!running && live.size === 0) return null;
  return (async () => {
    // The queue's tail settles after the subscribed handler of its last op
    // ran, so a subscription just made is in `live` by then.
    await parcelQueue;
    await null;
    for (const unsubscribe of [...live]) {
      live.delete(unsubscribe);
      await unsubscribe().catch(() => undefined);
    }
  })();
}

/**
 * @parcel/watcher's watch. It is always recursive: a plain watch keeps the
 * folder's own entries, and the folder itself.
 *
 * NOTE: `subscribe` is async. A close before it settles unsubscribes once it
 * does; a subscribe that fails falls back to node:fs. Both go through
 * `inOrder`.
 */
function parcelWatch(
  parcel: WatcherModule,
  path: string,
  options: WatchOptions,
  deliver: (events: WatchEvent[]) => void,
): Watch {
  // Its events carry the real path (`/private/tmp`, not `/tmp`).
  let real = path;
  try {
    real = realpathSync(path);
  } catch {
    // Gone already: subscribe fails, and the fallback says so.
  }
  let closed = false;
  let fallback: Watch | null = null;
  let unsubscribe: (() => Promise<void>) | null = null;
  const fail = (error: Error) => {
    if (closed) return;
    close();
    options.onError?.(error);
  };
  const close = () => {
    if (closed) return;
    closed = true;
    trace(`watch close ${path} subscribed=${unsubscribe !== null}`);
    fallback?.close();
    // At quit, `quitWatches` sweeps it instead.
    if (unsubscribe && !quitting) {
      live.delete(unsubscribe);
      void inOrder(unsubscribe).catch(() => undefined);
    }
  };
  inOrder(() => {
    trace(`watch subscribe ${path}`);
    return parcel.subscribe(
      path,
      (error, events) => {
        if (closed) return;
        if (error) return fail(error);
        const out: WatchEvent[] = [];
        for (const event of events) {
          const name =
            event.path === real ? basename(path) : relative(real, event.path);
          if (!name || name.startsWith("..") || isAbsolute(name)) continue;
          if (
            !options.recursive &&
            event.path !== real &&
            dirname(event.path) !== real
          )
            continue;
          out.push({
            type: event.type,
            name,
            path: event.path === real ? path : join(path, name),
          });
        }
        if (out.length > 0) deliver(out);
      },
      options.ignore?.length ? { ignore: options.ignore } : undefined,
    );
  }).then(
    (subscription) => {
      trace(`watch subscribed ${path} closed=${closed}`);
      unsubscribe = () => {
        trace(`watch unsubscribe ${path}`);
        return subscription.unsubscribe().then(
          () => trace(`watch unsubscribed ${path}`),
          (error: unknown) => {
            trace(`watch unsubscribe failed ${path}: ${String(error)}`);
            throw error;
          },
        );
      };
      if (quitting) live.add(unsubscribe);
      else if (closed) void inOrder(unsubscribe).catch(() => undefined);
      else {
        live.add(unsubscribe);
        options.onReady?.();
      }
    },
    (error: unknown) => {
      trace(`watch subscribe failed ${path}: ${String(error)}`);
      if (closed || quitting) return;
      try {
        fallback = fsWatch(
          path,
          false,
          { ...options, onError: fail },
          (events) => {
            if (!closed) deliver(events);
          },
        );
      } catch {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    },
  );
  return { close };
}
