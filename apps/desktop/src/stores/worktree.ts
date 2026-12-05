import { create } from "zustand";
import { ipcMessage } from "#/lib/ipc-error";
import { projectKeyOf } from "#/lib/project-key";
import { readStored, writeStored } from "#/lib/stored";
import { desktopSurface } from "#/server/desktop";
import { useBoard } from "#/stores/board";
import { type NotifyMessage, notify } from "#/stores/notify";
import type { AgentFileMarks } from "../../shared/terminal";
import {
  type BranchList,
  type CommitChange,
  type CommitMode,
  type CommitSummary,
  refusalOf,
  SYNC_CANCELLED_MESSAGE,
  type SyncAction,
  type SyncProgress,
  type WorktreePatch,
  type WorktreeState,
} from "../../shared/worktree";

/**
 * The local repository's Changes and History screens.
 *
 * Refreshed on entry, on window focus, after every action and on request.
 * Never on a timer and never by a file watcher (FE-22/D10): a folder edited in
 * another app changes when the person comes back to this one, which is when
 * the focus refresh runs.
 */

const SYNC_LOADING: Record<SyncAction, string> = {
  fetch: "Fetching…",
  pull: "Pulling…",
  "pull-rebase": "Pulling…",
  push: "Pushing…",
  "force-push": "Force pushing…",
};

/** A failed sync's title; git's own words go under it, in the panel. */
const SYNC_FAILED: Record<SyncAction, string> = {
  fetch: "Fetch failed",
  pull: "Pull failed",
  "pull-rebase": "Pull failed",
  push: "Push failed",
  "force-push": "Force push failed",
};

/**
 * A sync's progress as the toast's second line: "Writing objects 62%, 850.00
 * KiB/s", or the step alone while git counts nothing.
 */
export function progressWords(progress: SyncProgress): string {
  const step =
    progress.percent === null
      ? `${progress.phase}…`
      : `${progress.phase} ${progress.percent}%`;
  return progress.rate ? `${step}, ${progress.rate}` : step;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The success title of a sync; `toPush` is what was unpushed before it. */
function syncTitle(action: SyncAction, toPush: number, remote: string): string {
  switch (action) {
    case "fetch":
      return "Fetched";
    case "pull":
      return "Pulled";
    case "pull-rebase":
      return "Pulled and rebased";
    case "push":
    case "force-push": {
      const verb = action === "push" ? "Pushed" : "Force pushed";
      return toPush > 0
        ? `${verb} ${plural(toPush, "commit")} to ${remote}`
        : `${verb} to ${remote}`;
    }
  }
}

export type DiffStyle = "split" | "unified";

const STYLE_KEY = "lanework:diff-style";

/**
 * The diff style this viewer last picked.
 *
 * A per-viewer convenience, so storage failing only costs the default.
 * Unified by default (owner's call, 2026-09-26, over FE-22/D4's Split): one
 * column reads the way a commit is read, and Split stays one click away.
 */
function readStyle(): DiffStyle {
  return readStored(STYLE_KEY) === "split" ? "split" : "unified";
}

/**
 * Tickets, so a slow answer about one project cannot land on another.
 *
 * NOTE: Per read, not one for the store. A status refresh finishing late must
 * not throw away the patch that was asked for after it.
 */
const ticket = { status: 0, patch: 0, history: 0, commit: 0, branches: 0 };
/**
 * The agent marks' own ticket.
 *
 * A slow scan must not land on a later one.
 */
let marksTicket = 0;
/** The slug and key the marks were last asked by, until it moves (FE-209). */
let marksAsked: { slug: string; key: string } | null = null;

/** What a project's screens held when another project was opened. */
type Snapshot = Pick<
  WorktreeStore,
  | "state"
  | "patch"
  | "message"
  | "history"
  | "historyMore"
  | "historyRead"
  | "commit"
>;

/**
 * The screens of the projects left most recently.
 *
 * Coming back to one shows it at once and reads it again underneath
 * (stale-while-revalidate).
 *
 * NOTE: Swapped whole on a project change, never merged. A project with no
 * snapshot starts empty, not with the last project's history under its name.
 * Capped, because a patch can be large.
 */
const snapshots = new Map<string, Snapshot>();
const SNAPSHOT_LIMIT = 8;

/** The branch list each project last answered, for the rail's first paint. */
const branchCache = new Map<string, BranchList | null>();

interface WorktreeStore {
  slug: string | null;
  state: WorktreeState | null;
  loading: boolean;
  /** Why the last read failed, or null. */
  error: string | null;
  /** The action running now, by name, so its button can say so. */
  busy: string | null;
  /** Why the last action failed; `error` is for reads. */
  actionError: string | null;
  patch: WorktreePatch | null;
  patchError: string | null;
  /**
   * The file the list last pointed at.
   *
   * `at` changes so the same file scrolls into view again.
   */
  focus: { path: string; at: number } | null;
  diffStyle: DiffStyle;
  message: string;

  history: CommitSummary[];
  historyMore: boolean;
  /** Whether the first page has answered, so an empty list means none. */
  historyRead: boolean;
  historyLoading: boolean;
  historyError: string | null;
  commit: CommitChange | null;
  commitError: string | null;
  /**
   * The rail's branch switcher, by project.
   *
   * Kept apart from `state`: the rail shows the branch on every screen, and
   * reading it is `for-each-ref`, not a full `git status`. The status belongs
   * to the Changes screen, which needs the files.
   */
  branches: { slug: string; list: BranchList | null } | null;
  switching: string | null;
  switchError: string | null;
  /**
   * Which agent conversations edited each changed file, by path.
   *
   * Since HEAD's commit (FE-39/D2, D3); null until read.
   * Read after every status, never awaited by it: scanning transcripts is
   * slower than `git status`, and the list does not wait for its marks.
   */
  agentMarks: AgentFileMarks | null;
  loadAgentMarks: () => Promise<void>;
  /**
   * The linked folder Init Git is running in, by index, or null (FE-124).
   *
   * One at a time per window: the button is disabled while it is set.
   */
  initializing: number | null;
  /** Why Init Git last failed, and in which folder; null after a success. */
  initError: { folder: number; message: string } | null;

  open: (slug: string) => Promise<void>;
  refresh: () => Promise<void>;
  /**
   * Forget the git gate's answer for the repository and ask again in the
   * native prompt (FE-102). The caller reads again after.
   */
  askAgain: (slug: string, folder?: number) => Promise<void>;
  /**
   * Read the status alone, without the patch, for the rail's `+/−` badge.
   *
   * NOTE: Yields to a full `refresh`. If one is running, or starts while this
   * one is out, this answer is dropped rather than landing on a newer one.
   */
  peek: (slug: string) => Promise<void>;
  focusFile: (path: string) => void;
  setDiffStyle: (style: DiffStyle) => void;
  setMessage: (message: string) => void;
  clearActionError: () => void;
  stage: (paths: string[]) => Promise<void>;
  unstage: (paths: string[]) => Promise<void>;
  restore: (paths: string[]) => Promise<void>;
  /**
   * Commit what `mode` takes in.
   *
   * @param fallback The message when the box is empty.
   * @param message The whole message, written elsewhere (the rail's Commit…
   *   dialog), used as is instead of the box's. The box is cleared on success
   *   either way: what it held went into the commit or was replaced.
   * @returns Whether the commit landed.
   */
  commitChanges: (
    mode: CommitMode,
    fallback: string,
    message?: string,
  ) => Promise<boolean>;
  /**
   * Fetch, pull or push.
   *
   * The action's name is `busy` while it runs.
   *
   * @param remote For Fetch From and Push To; the default remote otherwise.
   */
  sync: (action: SyncAction, remote?: string) => Promise<void>;
  /**
   * Where the running sync stands, from git's progress lines; null when none
   * runs. Starts as "Connecting" with no percent, before git says anything.
   */
  syncProgress: SyncProgress | null;
  /** Stop the running fetch, pull or push. */
  cancelSync: () => void;
  openHistory: (slug: string) => Promise<void>;
  moreHistory: () => Promise<void>;
  openCommit: (slug: string, sha: string) => Promise<void>;
  loadBranches: (slug: string) => Promise<void>;
  switchBranch: (slug: string, name: string) => Promise<boolean>;
  /**
   * `git init` in the project's linked folder `folder` (FE-124).
   *
   * On the primary folder the new status lands in `state`; the caller reads
   * the Files store again either way.
   *
   * @returns Whether the repository was created.
   */
  initRepo: (slug: string, folder: number) => Promise<boolean>;
}

export const useWorktree = create<WorktreeStore>((set, get) => {
  /**
   * Make `slug` the project the screens show.
   *
   * Keeps what the one being left holds, and puts back what this one held
   * last time (or nothing).
   *
   * NOTE: Every ticket moves, so an answer still out for the project being
   * left lands nowhere: not on this one, and not in its snapshot.
   */
  function enter(slug: string) {
    const current = get();
    if (current.slug === slug) return;
    if (current.slug) {
      snapshots.delete(current.slug);
      snapshots.set(current.slug, {
        state: current.state,
        patch: current.patch,
        message: current.message,
        history: current.history,
        historyMore: current.historyMore,
        historyRead: current.historyRead,
        commit: current.commit,
      });
      while (snapshots.size > SNAPSHOT_LIMIT)
        snapshots.delete(snapshots.keys().next().value as string);
    }
    ticket.status++;
    ticket.patch++;
    ticket.history++;
    ticket.commit++;
    marksTicket++;
    const kept = snapshots.get(slug);
    set({
      slug,
      state: kept?.state ?? null,
      patch: kept?.patch ?? null,
      message: kept?.message ?? "",
      history: kept?.history ?? [],
      historyMore: kept?.historyMore ?? false,
      historyRead: kept?.historyRead ?? false,
      commit: kept?.commit ?? null,
      loading: false,
      historyLoading: false,
      // An action out for the project being left answers into nothing (its
      // slug check drops it), so its `busy` would never clear here.
      busy: null,
      focus: null,
      error: null,
      patchError: null,
      historyError: null,
      commitError: null,
      actionError: null,
      // Another project's conversations: never shown under this one's files.
      agentMarks: null,
      initializing: null,
      initError: null,
    });
  }

  async function loadPatch() {
    const { slug, state } = get();
    if (!slug || state?.kind !== "ready") {
      set({ patch: null, patchError: null });
      return;
    }
    const mine = ++ticket.patch;
    try {
      const patch = await desktopSurface("worktree").patch(slug);
      if (mine !== ticket.patch) return;
      set({ patch, patchError: null });
    } catch (error) {
      if (mine !== ticket.patch) return;
      set({ patchError: ipcMessage(error, "The diff could not be read.") });
    }
  }

  /**
   * Run one write, take the status it answers, then re-read the patch.
   *
   * @param name The action's name, shown as `busy`.
   * @returns Whether the write landed on the project still open.
   */
  async function act(
    name: string,
    call: (slug: string) => Promise<WorktreeState>,
  ): Promise<boolean> {
    const { slug, busy } = get();
    if (!slug || busy) return false;
    set({ busy: name, actionError: null });
    try {
      const state = await call(slug);
      if (get().slug !== slug) return false;
      ticket.status++;
      set({ state, busy: null, error: null });
      void get().loadAgentMarks();
      await loadPatch();
      return true;
    } catch (error) {
      if (get().slug !== slug) return false;
      set({
        busy: null,
        actionError: ipcMessage(error, "That did not work."),
      });
      // The action may have half-happened (a hook that failed after staging),
      // so what is on screen is re-read rather than trusted.
      void get().refresh();
      return false;
    }
  }

  /**
   * Run `act` under one toast: loading, then the result.
   *
   * `act` keeps its failure in `actionError` rather than throwing, so it is
   * turned back into a rejection here. A run that ended without either (the
   * project changed under it) closes the toast instead of claiming a result.
   *
   * @param success Titles for the toast once the action landed.
   * @param failed The title of a failure. Git's message is its description,
   *   not its title: as a title it was cut to one line in the pill, with
   *   nothing to open to read the rest.
   */
  function toasted(
    loading: NotifyMessage,
    run: () => Promise<boolean>,
    success: () => { title: string; description?: string; meta?: string },
    failed: string,
    onId?: (id: string) => void,
  ): Promise<boolean> {
    let landed = false;
    const settled = run().then((done) => {
      landed = done;
      if (done) return;
      const reason = get().actionError;
      if (reason) throw new Error(reason);
    });
    const id = notify.promise(settled, {
      loading,
      success: () => success(),
      error: (error) => {
        const reason = error instanceof Error ? error.message : undefined;
        // Stopped on purpose is not a failure to read about.
        if (reason === SYNC_CANCELLED_MESSAGE) return { title: "Cancelled" };
        return { title: failed, description: reason };
      },
    });
    onId?.(id);
    return settled.then(
      () => {
        if (!landed) notify.dismiss(id);
        return landed;
      },
      (error: unknown) => {
        // Runs after the toast settled as an error: a cancel reads as news,
        // not as a failure.
        if (error instanceof Error && error.message === SYNC_CANCELLED_MESSAGE)
          notify.update(id, { type: "info" });
        return false;
      },
    );
  }

  return {
    slug: null,
    state: null,
    loading: false,
    error: null,
    busy: null,
    actionError: null,
    patch: null,
    patchError: null,
    focus: null,
    diffStyle: readStyle(),
    message: "",
    history: [],
    historyMore: false,
    historyRead: false,
    historyLoading: false,
    historyError: null,
    commit: null,
    commitError: null,
    branches: null,
    switching: null,
    switchError: null,
    agentMarks: null,
    initializing: null,
    initError: null,

    loadAgentMarks: async () => {
      const { slug, state } = get();
      const surface = window.desktop?.terminal;
      if (!slug || state?.kind !== "ready" || !surface) return;
      const mine = ++marksTicket;
      // The session store files a project's conversations under its key, the
      // cloud id or the slug when it has none, as `useProjectKey` names it
      // (FE-209): asked by the slug, a synced project lists none of them.
      const key = projectKeyOf(useBoard.getState().projects, slug) ?? slug;
      marksAsked = { slug, key };
      try {
        const agentMarks = await surface.agentFilesForWorktree(key);
        if (mine !== marksTicket) return;
        set({ agentMarks });
      } catch {
        // No marks is the honest answer: the files are still listed.
        if (mine === marksTicket) set({ agentMarks: null });
      }
    },

    open: async (slug) => {
      enter(slug);
      await get().refresh();
    },

    refresh: async () => {
      const { slug } = get();
      if (!slug) return;
      const mine = ++ticket.status;
      set({ loading: true });
      try {
        const state = await desktopSurface("worktree").status(slug);
        if (mine !== ticket.status) return;
        set({ state, loading: false, error: null });
        void get().loadAgentMarks();
        await loadPatch();
      } catch (error) {
        if (mine !== ticket.status) return;
        set({
          loading: false,
          error: ipcMessage(error, "The repository could not be read."),
        });
      }
    },

    peek: async (slug) => {
      enter(slug);
      if (get().loading) return;
      const seen = ticket.status;
      try {
        const state = await desktopSurface("worktree").status(slug);
        if (seen !== ticket.status || get().slug !== slug || get().loading)
          return;
        set({ state, error: null });
      } catch {
        // No badge; the Changes screen says why when opened.
      }
    },

    focusFile: (path) => set({ focus: { path, at: Date.now() } }),

    setDiffStyle: (diffStyle) => {
      set({ diffStyle });
      // Remembering is a convenience; the toggle already happened.
      writeStored(STYLE_KEY, diffStyle);
    },

    setMessage: (message) => set({ message }),
    clearActionError: () => set({ actionError: null }),

    stage: async (paths) => {
      await act("stage", (slug) =>
        desktopSurface("worktree").stage(slug, paths),
      );
    },
    unstage: async (paths) => {
      await act("unstage", (slug) =>
        desktopSurface("worktree").unstage(slug, paths),
      );
    },
    restore: async (paths) => {
      await act("restore", (slug) =>
        desktopSurface("worktree").restore(slug, paths),
      );
    },

    commitChanges: async (mode, fallback, explicit) => {
      // The placeholder is the message when the box is empty (FE-22/D9). It
      // is what the button promised; refusing to commit would surprise.
      const message = explicit?.trim() || get().message.trim() || fallback;
      const done = await toasted(
        "Committing…",
        () =>
          act("commit", (slug) =>
            desktopSurface("worktree").commit(slug, message, mode),
          ),
        () => {
          const { state } = get();
          const branch = state?.kind === "ready" ? state.branch.name : null;
          return {
            title: branch ? `Committed to ${branch}` : "Committed",
            description: message.split("\n")[0],
          };
        },
        "Commit failed",
      );
      if (done) {
        set({ message: "" });
        // A new commit is the top of History; drop the old first page so the
        // next visit reads it again rather than showing it missing.
        ticket.history++;
        set({ history: [], historyMore: false });
      }
      return done;
    },

    sync: async (action, remote) => {
      const before = get().state;
      const toPush =
        before?.kind === "ready"
          ? Math.max(before.unpushed, before.branch.ahead ?? 0)
          : 0;
      const where = remote ?? "origin";
      const slug = get().slug;
      const surface = desktopSurface("worktree");
      let toast: string | null = null;
      set({
        syncProgress: slug
          ? { slug, action, phase: "Connecting", percent: null, rate: null }
          : null,
      });
      // git's progress, onto the button and the toast as it comes.
      const off = surface.onSyncProgress((progress) => {
        if (progress.slug !== get().slug) return;
        set({ syncProgress: progress });
        if (toast)
          notify.update(toast, {
            description: progressWords(progress),
            progress: progress.percent === null ? null : progress.percent / 100,
          });
      });
      const done = await toasted(
        {
          title: SYNC_LOADING[action],
          description: "Connecting…",
          action: {
            label: "Cancel",
            onClick: () => {
              get().cancelSync();
              return { title: "Cancelling…", action: undefined };
            },
          },
        },
        () => act(action, (slug) => surface.sync(slug, action, remote ?? null)),
        () => ({
          title: syncTitle(action, toPush, where),
          meta: remote,
        }),
        SYNC_FAILED[action],
        (id) => {
          toast = id;
        },
      ).finally(() => {
        off();
        set({ syncProgress: null });
        // Stopped on purpose: the toast says so, the commit box need not.
        if (get().actionError === SYNC_CANCELLED_MESSAGE)
          set({ actionError: null });
      });
      // A pull brings commits in, and every sync moves the remote refs that
      // say which commits are unpushed; History's first page is read again on
      // its next visit rather than shown stale.
      if (done) {
        ticket.history++;
        set({ history: [], historyMore: false });
      }
    },

    syncProgress: null,

    cancelSync: () => {
      const slug = get().slug;
      if (!slug || !get().syncProgress) return;
      void desktopSurface("worktree")
        .cancelSync(slug)
        .catch(() => {
          // Nothing running any more: the sync ended on its own.
        });
    },

    openHistory: async (slug) => {
      enter(slug);
      const mine = ++ticket.history;
      set({ historyLoading: true, historyError: null });
      try {
        const page = await desktopSurface("worktree").log(slug, 0);
        if (mine !== ticket.history) return;
        // A kept list that still starts with this page keeps the pages
        // scrolled in after it: re-reading the first hundred must not cut a
        // long list back to a hundred. Anything else (a new commit, a rewrite)
        // is read from the top again.
        const kept = get().history;
        const same =
          kept.length > page.commits.length &&
          page.commits.every((commit, at) => kept[at]?.sha === commit.sha);
        set(
          same
            ? {
                history: [...page.commits, ...kept.slice(page.commits.length)],
                historyLoading: false,
                historyRead: true,
              }
            : {
                history: page.commits,
                historyMore: page.more,
                historyLoading: false,
                historyRead: true,
              },
        );
      } catch (error) {
        if (mine !== ticket.history) return;
        set({
          historyLoading: false,
          historyRead: true,
          historyError: ipcMessage(error, "The history could not be read."),
        });
      }
    },

    moreHistory: async () => {
      const { slug, history, historyMore, historyLoading } = get();
      if (!slug || !historyMore || historyLoading) return;
      const mine = ++ticket.history;
      set({ historyLoading: true });
      try {
        const page = await desktopSurface("worktree").log(slug, history.length);
        if (mine !== ticket.history) return;
        set({
          history: [...history, ...page.commits],
          historyMore: page.more,
          historyLoading: false,
        });
      } catch (error) {
        if (mine !== ticket.history) return;
        set({
          historyLoading: false,
          historyError: ipcMessage(error, "The history could not be read."),
        });
      }
    },

    openCommit: async (slug, sha) => {
      const mine = ++ticket.commit;
      if (get().commit?.commit.sha !== sha)
        set({ commit: null, commitError: null });
      try {
        const commit = await desktopSurface("worktree").show(slug, sha);
        if (mine !== ticket.commit) return;
        set({ commit, commitError: null });
      } catch (error) {
        if (mine !== ticket.commit) return;
        set({
          commitError: ipcMessage(error, "That commit could not be read."),
        });
      }
    },

    loadBranches: async (slug) => {
      const mine = ++ticket.branches;
      if (get().branches?.slug !== slug && branchCache.has(slug))
        set({ branches: { slug, list: branchCache.get(slug) ?? null } });
      try {
        const list = await desktopSurface("worktree").branches(slug);
        branchCache.set(slug, list);
        if (mine !== ticket.branches) return;
        set({ branches: { slug, list } });
      } catch {
        // No branch to show is the honest answer; the rail keeps its label.
        branchCache.set(slug, null);
        if (mine !== ticket.branches) return;
        set({ branches: { slug, list: null } });
      }
    },

    askAgain: async (slug, folder) => {
      await desktopSurface("worktree")
        .askAgain(slug, folder)
        .catch(() => {});
    },

    initRepo: async (slug, folder) => {
      if (get().initializing !== null) return false;
      set({ initializing: folder, initError: null });
      try {
        const state = await desktopSurface("worktree").init(slug, folder);
        if (get().slug !== slug) return true;
        set({ initializing: null });
        if (folder === 0) {
          // A new repository: no history, no branches yet. What this project
          // held is dropped, not kept beside the new status.
          snapshots.delete(slug);
          branchCache.delete(slug);
          ticket.status++;
          ticket.history++;
          set({
            state,
            error: null,
            history: [],
            historyMore: false,
            historyRead: false,
            commit: null,
          });
          void get().loadAgentMarks();
          void get().loadBranches(slug);
          await loadPatch();
        }
        return true;
      } catch (error) {
        if (get().slug !== slug) return false;
        const message = ipcMessage(
          error,
          "The git repository was not created.",
        );
        // NOTE: The repository was made, but the git gate held back reading
        // it (a hook from the user's init template). That is the screen's
        // read error, with its Ask again, not a failed Init Git.
        if (refusalOf(message)) {
          set({ initializing: null });
          if (folder === 0) {
            ticket.status++;
            set({ state: null, error: message });
          }
          return true;
        }
        set({ initializing: null, initError: { folder, message } });
        // The folder may have changed underneath (linked elsewhere, made a
        // repository from a terminal); what the screen offers is read again.
        if (folder === 0) void get().refresh();
        return false;
      }
    },

    switchBranch: async (slug, name) => {
      if (get().switching) return false;
      set({ switching: name, switchError: null });
      try {
        const state = await desktopSurface("worktree").switchBranch(slug, name);
        set({ switching: null });
        await get().loadBranches(slug);
        // NOTE: Another branch is another working tree and another history.
        // What the screens hold for this project is dropped and read again,
        // not patched: a diff from the old branch under the new name would lie.
        snapshots.delete(slug);
        if (get().slug === slug) {
          ticket.status++;
          ticket.history++;
          set({
            state,
            focus: null,
            history: [],
            historyMore: false,
            historyRead: false,
            commit: null,
          });
          void get().loadAgentMarks();
          await loadPatch();
          void get()
            .openHistory(slug)
            .catch(() => {});
        }
        return true;
      } catch (error) {
        set({
          switching: null,
          switchError: ipcMessage(
            error,
            "That branch could not be checked out.",
          ),
        });
        return false;
      }
    },
  };
});

// NOTE: Asked before the project list arrived, the marks went by the slug: a
// synced project's key moves to its cloud id once the list lands, so they are
// read once more then (FE-209). Only when the key moved, so no loop.
useBoard.subscribe((board, before) => {
  if (board.projects === before.projects || !marksAsked) return;
  const { slug } = marksAsked;
  if (useWorktree.getState().slug !== slug) return;
  if ((projectKeyOf(board.projects, slug) ?? slug) === marksAsked.key) return;
  void useWorktree.getState().loadAgentMarks();
});

/**
 * How staged a list row is, from the files it stands for.
 *
 * @param files One file, or everything under a folder.
 */
export function stagedTally(
  files: { staged: "none" | "partial" | "full" }[],
): "none" | "partial" | "full" {
  if (!files.length) return "none";
  const full = files.filter((file) => file.staged === "full").length;
  if (full === files.length) return "full";
  return full > 0 || files.some((file) => file.staged === "partial")
    ? "partial"
    : "none";
}
