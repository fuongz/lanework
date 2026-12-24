// Whether a project's folder is ready for an agent to work its board:
// checked in the background each time a project is opened or switched to.

/** How much a failed check matters. */
export type ReadinessLevel = "blocker" | "warning" | "info";

/** One check of the report. */
export type ReadinessId =
  | "folder"
  | "remote"
  | "board"
  | "agents-md"
  | "claude-md"
  | "claude-mcp"
  | "codex-mcp"
  | "opencode-mcp"
  | "hook"
  | "legacy-reviews";

/**
 * A file the app offers to change in the project's folder (FE-30/D5).
 *
 * NOTE: only these three, only in the folder, and only after the diff was
 * shown. `~/.claude.json` and Codex's `config.toml` are the user's own and get
 * an instruction instead.
 */
const READINESS_FIXES = ["agents-md", "claude-md", "mcp-json"] as const;
export type ReadinessFix = (typeof READINESS_FIXES)[number];

export function isReadinessFix(value: unknown): value is ReadinessFix {
  return READINESS_FIXES.includes(value as ReadinessFix);
}

/** What a check that writes no file offers instead: a dialog or a page. */
export type ReadinessAction =
  | "link-folder"
  | "import-cards"
  | "agent-settings"
  | "link-board";

export interface ReadinessCheck {
  id: ReadinessId;
  level: ReadinessLevel;
  ok: boolean;
  title: string;
  /** What is wrong and what to do about it; empty when `ok`. */
  detail: string;
  fix: ReadinessFix | null;
  action: ReadinessAction | null;
  /** Names of the other boards linked to this remote. */
  linkedTo?: string;
}

export interface ReadinessReport {
  slug: string;
  /** The primary folder that was checked, for display; null when none. */
  folder: string | null;
  checkedAt: string;
  /**
   * Only the checks that apply: nothing about the folder's files when there
   * is no folder, nothing about Codex on a machine that has never run it.
   */
  checks: ReadinessCheck[];
}

/** What a fix would write, shown before anything is written. */
export interface ReadinessPreview {
  fix: ReadinessFix;
  /** The file's name inside the folder, e.g. `AGENTS.md`. */
  file: string;
  /** The file as it is now; null when it does not exist yet. */
  before: string | null;
  after: string;
}

export type ReadinessLinkResult =
  | { done: true; report: ReadinessReport; unlinked: string[] }
  | { done: false; linked: string };

export const readinessChannels = {
  check: "readiness:check",
  linkBoard: "readiness:link-board",
  preview: "readiness:preview",
  apply: "readiness:apply",
} as const;

export interface DesktopReadinessApi {
  /** Main reads the origin; the renderer cannot supply a repo or path. */
  linkBoard: (slug: string, replace: boolean) => Promise<ReadinessLinkResult>;
  check: (slug: string) => Promise<ReadinessReport>;
  preview: (slug: string, fix: ReadinessFix) => Promise<ReadinessPreview>;
  /**
   * Write the previewed change.
   *
   * @param before The file as the preview showed it.
   * @throws When the file has changed since the preview; nothing is written.
   */
  apply: (
    slug: string,
    fix: ReadinessFix,
    before: string | null,
  ) => Promise<ReadinessReport>;
}
