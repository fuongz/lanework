// The agent tabs to reopen after a restart (FE-183): which ones were open,
// kept in `<home>/agent-tabs.json` (`agentTabsPath`).
//
// - Written while tabs change, not only at quit: a crash or a forced quit
//   still leaves the list as it last was. The quit itself writes it once more,
//   then freezes it, so the tabs the quit kills are not written away.
// - The list read at launch is the OFFER. It stays in every write until it is
//   answered (Reopen or Not now), so a second quit before anybody answered
//   does not lose it.
// - Ids only: a conversation's id, project key and folder. Nothing a CLI
//   wrote, and never in a CLI's own config.
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { isInstanceId } from "../../../shared/accounts";
import {
  isAgentSessionIdOf,
  isTerminalAgent,
  type TerminalAgent,
  type TerminalSession,
} from "../../../shared/terminal";

/** Bumped when the file's shape changes; any other version reads empty. */
const FILE_VERSION = 1;
/** A burst of changes (a spawn, its bind, its first write) is one write. */
const WRITE_DELAY_MS = 500;
/** More than a window could hold: 8 agents in each of many projects. */
const MAX_TABS = 64;

/** One agent tab as the file keeps it. */
export interface SavedTab {
  project: string;
  agent: TerminalAgent;
  /** Its conversation; null for a tab nobody typed into yet. */
  resume: string | null;
  /** Where it ran, or null for the home folder. */
  folder: string | null;
  /**
   * The harness instance it ran on (FE-197); null for its harness's default
   * or a harness without instances. Absent in a file from before FE-197.
   */
  instance?: string | null;
}

export interface SavedTabs {
  savedAt: number;
  tabs: SavedTab[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The tabs of a parsed file worth keeping; a malformed one is dropped.
 *
 * NOTE: Checked as strictly as a spawn checks: the id is put on a command
 * line by the host, which checks its shape once more.
 */
function cleanTabs(value: unknown): SavedTab[] {
  if (!Array.isArray(value)) return [];
  const tabs: SavedTab[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { project, agent, resume, folder, instance } = entry;
    if (typeof project !== "string" || !project || project.length > 200)
      continue;
    if (!isTerminalAgent(agent)) continue;
    if (resume !== null && !isAgentSessionIdOf(agent, resume)) continue;
    if (folder !== null && typeof folder !== "string") continue;
    tabs.push({
      project,
      agent,
      resume,
      folder,
      instance: isInstanceId(instance) ? instance : null,
    });
  }
  return tabs.slice(0, MAX_TABS);
}

/** The file's list; a missing, corrupt or other-version file reads as none. */
export function readSavedTabs(file: string): SavedTabs | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(parsed) || parsed.version !== FILE_VERSION) return null;
    const tabs = cleanTabs(parsed.tabs);
    const savedAt =
      typeof parsed.savedAt === "number" && Number.isFinite(parsed.savedAt)
        ? parsed.savedAt
        : 0;
    return tabs.length > 0 ? { savedAt, tabs } : null;
  } catch {
    return null;
  }
}

/** Atomic: a temp file, then a rename, so a crash never leaves half a list. */
function writeSavedTabs(file: string, tabs: SavedTab[]): void {
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      temp,
      JSON.stringify({ version: FILE_VERSION, savedAt: Date.now(), tabs }),
      { mode: 0o600 },
    );
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    console.error("Could not save the open agent tabs", error);
  }
}

/** The live agent tabs of a host listing, in its tab order. */
export function agentTabsOf(sessions: TerminalSession[]): SavedTab[] {
  return sessions.flatMap((session) =>
    session.kind === "shell" || session.exit
      ? []
      : [
          {
            project: session.project,
            agent: session.kind,
            resume: session.resume,
            folder: session.cwd,
            instance: session.instance ?? null,
          },
        ],
  );
}

/** Live tabs first, then the unanswered offer's, one per conversation. */
function merged(live: SavedTab[], offer: SavedTab[]): SavedTab[] {
  const seen = new Set<string>();
  const out: SavedTab[] = [];
  for (const tab of [...live, ...offer]) {
    if (tab.resume !== null) {
      const key = `${tab.agent}:${tab.resume}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(tab);
  }
  return out.slice(0, MAX_TABS);
}

export interface TabKeeperOptions {
  file: string;
  /**
   * Every tab the pty host runs, or null when no host is running: a host
   * that is not there has nothing to say, and the list is left as it was.
   */
  list: () => Promise<TerminalSession[] | null>;
}

/**
 * Keeps `<home>/agent-tabs.json` in step with the open agent tabs.
 *
 * Read once, when made: that list is the offer.
 */
export function createTabKeeper(options: TabKeeperOptions) {
  let offer: SavedTabs | null = readSavedTabs(options.file);
  let frozen = false;
  let timer: NodeJS.Timeout | null = null;
  /** Saves in order: a slow listing must not land after a newer one. */
  let chain: Promise<void> = Promise.resolve();

  function save(): Promise<void> {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const next = chain.then(async () => {
      if (frozen) return;
      const sessions = await options.list().catch(() => null);
      // Checked again: the quit may have frozen it while the host answered.
      if (sessions === null || frozen) return;
      writeSavedTabs(
        options.file,
        merged(agentTabsOf(sessions), offer?.tabs ?? []),
      );
    });
    chain = next.catch(() => undefined);
    return next;
  }

  return {
    /** The list read at launch, until it is answered. */
    offer: (): SavedTabs | null => offer,
    /** The offer was answered: later writes hold the live tabs only. */
    answer(): Promise<void> {
      offer = null;
      if (frozen) return Promise.resolve();
      // Written now, with or without a host: a list nobody runs is empty.
      const next = chain.then(async () => {
        if (frozen) return;
        const sessions = await options.list().catch(() => null);
        if (!frozen) writeSavedTabs(options.file, agentTabsOf(sessions ?? []));
      });
      chain = next.catch(() => undefined);
      return next;
    },
    /** A tab opened, closed, moved or changed conversation: write soon. */
    changed(): void {
      if (frozen || timer) return;
      timer = setTimeout(() => void save(), WRITE_DELAY_MS);
      timer.unref?.();
    },
    /** Write it now, as the quit does before it stops every tab. */
    save,
    /**
     * Stop writing, for good: quitting stops the tabs, and their ending must
     * not empty the list they are reopened from.
     */
    freeze(): void {
      frozen = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export type TabKeeper = ReturnType<typeof createTabKeeper>;
