// How a run worker's own checkout is prepared before the worker starts
// (BE-63): git-ignored files to copy into it, and a command that installs the
// project's dependencies. Kept per project in the app, never in the repo.

/** One project's worker setup, as the user saved it. */
export interface WorktreeSetup {
  /** Project-relative paths or globs; only git-ignored files are copied. */
  copy: string[];
  /** Run in the new checkout; null: nothing runs. */
  command: string | null;
  /** How long the command may take, 1 to 60. */
  timeoutMinutes: number;
}

/** What Settings shows for one project. */
export interface WorktreeSetupState {
  /** Null until the user saved one. */
  setup: WorktreeSetup | null;
  /**
   * A command that fits the project's lockfile, or null.
   *
   * NOTE: Only ever offered: it runs once the user saved it (BE-63/D5).
   */
  suggestion: string | null;
}

export const SETUP_COPY_MAX = 50;
export const SETUP_TIMEOUT_DEFAULT = 10;
export const SETUP_TIMEOUT_MIN = 1;
export const SETUP_TIMEOUT_MAX = 60;
export const SETUP_COMMAND_MAX = 2_000;
const COPY_ENTRY_MAX = 500;
const PROJECTS_MAX = 1_000;

/** Why `entry` cannot be copied, in words for the user; null when it can. */
export function copyEntryError(entry: string): string | null {
  if (!entry.trim()) return "Enter a path.";
  if (entry.length > COPY_ENTRY_MAX) return "This path is too long.";
  if (entry.includes("\0")) return "A path cannot hold a NUL character.";
  if (entry.includes("\\")) return "Use / between folders, not \\.";
  if (entry.startsWith("/") || /^[A-Za-z]:/.test(entry))
    return "Use a path relative to the project, not an absolute one.";
  if (entry.startsWith("~"))
    return "Use a path inside the project, not your home folder.";
  const parts = entry.split("/");
  if (parts.includes("..")) return "A path cannot leave the project with “..”.";
  if (parts.some((part) => part.toLowerCase() === ".git"))
    return "Git’s own folder cannot be copied.";
  return null;
}

/** A setup off the wire or the disk; null when any part of it is wrong. */
export function checkWorktreeSetup(value: unknown): WorktreeSetup | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { copy, command, timeoutMinutes } = value as Record<string, unknown>;
  if (!Array.isArray(copy) || copy.length > SETUP_COPY_MAX) return null;
  const entries: string[] = [];
  for (const entry of copy) {
    if (typeof entry !== "string" || copyEntryError(entry)) return null;
    entries.push(entry.trim());
  }
  if (command !== null && typeof command !== "string") return null;
  const line = command?.trim() || null;
  if (line && (line.length > SETUP_COMMAND_MAX || line.includes("\0")))
    return null;
  const minutes =
    typeof timeoutMinutes === "number" && Number.isFinite(timeoutMinutes)
      ? Math.round(timeoutMinutes)
      : SETUP_TIMEOUT_DEFAULT;
  return {
    copy: [...new Set(entries)],
    command: line,
    timeoutMinutes: Math.min(
      SETUP_TIMEOUT_MAX,
      Math.max(SETUP_TIMEOUT_MIN, minutes),
    ),
  };
}

/** Every project's setup, by project key; what cannot be read is dropped. */
export function checkWorktreeSetups(
  value: unknown,
): Record<string, WorktreeSetup> {
  const out: Record<string, WorktreeSetup> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [project, raw] of Object.entries(value).slice(0, PROJECTS_MAX)) {
    const setup = checkWorktreeSetup(raw);
    if (setup) out[project] = setup;
  }
  return out;
}

/** Each lockfile and the install that follows it exactly, first match wins. */
const LOCKFILE_COMMANDS: readonly (readonly [string, string])[] = [
  ["bun.lock", "bun install --frozen-lockfile"],
  ["bun.lockb", "bun install --frozen-lockfile"],
  ["pnpm-lock.yaml", "pnpm install --frozen-lockfile"],
  ["yarn.lock", "yarn install --frozen-lockfile"],
  ["package-lock.json", "npm ci"],
  ["Cargo.lock", "cargo fetch"],
  ["uv.lock", "uv sync --frozen"],
];

/** The setup command for a checkout whose top holds these files, or null. */
export function suggestSetupCommand(lockfiles: string[]): string | null {
  return (
    LOCKFILE_COMMANDS.find(([name]) => lockfiles.includes(name))?.[1] ?? null
  );
}
