// What a Claude account profile's own `.claude.json` needs from the default
// one (FE-195): Lanework's MCP entries and the folders the user trusts.
//
// NOTE: A profile folder links every entry of the default home but its
// credential and `.claude.json` (`accounts/claude.ts`). `.claude.json` holds
// the signed-in account, so it stays per profile; it also holds the
// user-scope MCP servers and each project's trust, which a new profile would
// start without. This mirrors only those, from the default file into the
// profile's:
// - `mcpServers.lanework` and `mcpServers["lanework-kit"]`, Lanework's own
//   entries, made the same as the default's (removed when it has none).
//   Every other server is the profile's.
// - `projects[*].hasTrustDialogAccepted: true` where the profile's record
//   has no answer of its own. A trust taken back is written by `setTrust`
//   into both files; it is never mirrored here, so a folder the user trusted
//   in a tab running as the profile stays trusted there.
//
// The Stop hook needs nothing: it lives in `settings.json`, which the profile
// links to the default home's.
//
// Electron-free and never writes the default home: it reads the default
// `.claude.json` and writes only the profile's, never through a link.
import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { updateConfigFile } from "../config-file";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Lanework's entries in Claude's `mcpServers`. */
const OUR_SERVERS = ["lanework", "lanework-kit"] as const;

/** `.claude.json` keeps every project's history: it can be large. */
const CLAUDE_JSON_MAX = 32 * 1024 * 1024;

/**
 * The default home's `.claude.json`, from its folder.
 *
 * Inside the folder when `CLAUDE_CONFIG_DIR` names it, else beside it
 * (`~/.claude.json` for `~/.claude`), as `agent-home.ts` resolves it.
 */
export function defaultClaudeJson(defaultDir: string): string {
  return process.env.CLAUDE_CONFIG_DIR
    ? join(defaultDir, ".claude.json")
    : join(dirname(defaultDir), ".claude.json");
}

/** A profile's `.claude.json`: always inside its folder. */
export const profileClaudeJson = (profileDir: string) =>
  join(profileDir, ".claude.json");

/** The parsed file; null when it is missing, too big or not an object. */
async function readJson(path: string): Promise<Json | null> {
  try {
    const text = await readFile(path, "utf8");
    if (text.length > CLAUDE_JSON_MAX) return null;
    const parsed: unknown = text.trim() ? JSON.parse(text) : {};
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * `profile` with the default's entries and trust mirrored in.
 *
 * @returns null when nothing changes.
 */
export function mirroredClaudeJson(profile: Json, from: Json): Json | null {
  let changed = false;
  const servers = isObject(profile.mcpServers) ? { ...profile.mcpServers } : {};
  const theirs = isObject(from.mcpServers) ? from.mcpServers : {};
  for (const name of OUR_SERVERS) {
    const want = theirs[name];
    if (want === undefined) {
      if (name in servers) {
        delete servers[name];
        changed = true;
      }
      continue;
    }
    if (JSON.stringify(servers[name]) === JSON.stringify(want)) continue;
    servers[name] = structuredClone(want);
    changed = true;
  }
  const projects = isObject(profile.projects) ? { ...profile.projects } : {};
  const trusted = isObject(from.projects) ? from.projects : {};
  for (const [folder, record] of Object.entries(trusted)) {
    if (!isObject(record) || record.hasTrustDialogAccepted !== true) continue;
    const own = projects[folder];
    if (isObject(own) && typeof own.hasTrustDialogAccepted === "boolean")
      continue;
    projects[folder] = {
      ...(isObject(own) ? own : {}),
      hasTrustDialogAccepted: true,
    };
    changed = true;
  }
  if (!changed) return null;
  return { ...profile, mcpServers: servers, projects };
}

/**
 * Bring a profile's `.claude.json` in line with the default one: Lanework's
 * MCP entries and the trusted folders. Safe to run again and again.
 *
 * Nothing when the default file cannot be read, when the profile's is not a
 * JSON object (never overwritten), or when it is a link: that would write
 * through it into somebody else's file.
 */
export async function mirrorClaudeProfile(
  profileDir: string,
  defaultDir: string,
): Promise<void> {
  const from = await readJson(defaultClaudeJson(defaultDir));
  if (!from) return;
  const path = profileClaudeJson(profileDir);
  const there = await lstat(path).catch(() => null);
  if (there && !there.isFile()) return;
  await updateConfigFile(
    path,
    (text) => {
      if (text !== null && text.length > CLAUDE_JSON_MAX) return null;
      let parsed: unknown = {};
      try {
        parsed = text?.trim() ? JSON.parse(text) : {};
      } catch {
        return null;
      }
      if (!isObject(parsed)) return null;
      const next = mirroredClaudeJson(parsed, from);
      return next ? `${JSON.stringify(next, null, 2)}\n` : null;
    },
    0o600,
  );
}

/** Told after Lanework wrote the default `.claude.json`. */
let written: (() => void) | null = null;

/** Hear Lanework's writes to the default `.claude.json` (one listener). */
export function onClaudeJsonWritten(listener: () => void): void {
  written = listener;
}

/** Lanework just wrote the default `.claude.json`: profiles may follow. */
export function claudeJsonWritten(): void {
  try {
    written?.();
  } catch (error) {
    console.error("[agent-setup] mirroring .claude.json failed:", error);
  }
}
