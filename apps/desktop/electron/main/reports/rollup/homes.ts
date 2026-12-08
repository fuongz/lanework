// Where the transcripts are: each harness's homes (the default one and every
// account instance's) and the files in them. Read-only.
import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { CLAUDE_SUBAGENT_FILE } from "../../transcripts/jsonl";

/** One place a harness keeps its conversations. */
export interface Home {
  agent: "claude" | "codex";
  /** The instance's id; "" for the harness's default account. */
  instance: string;
  /** Claude's `CLAUDE_CONFIG_DIR`, Codex's `CODEX_HOME`. */
  dir: string;
}

/** What the scan reads this run. */
export interface Sources {
  homes: Home[];
  /** OpenCode's data folder, or null. */
  opencodeDir: string | null;
  /** Antigravity's history roots (BE-25): `conversations/*.db` live under them. */
  antigravityRoots?: string[];
}

/** One transcript file to look at. */
export interface Candidate {
  path: string;
  agent: "claude" | "codex";
  instance: string;
}

/** The app's own homes: loaded here, as they pull in Electron. */
export async function appSources(): Promise<Sources> {
  const { claudeDir, codexHome } = await import("../../agent-home");
  const { agentHomeDir } = await import("../../test-seams");
  const { extraInstances } = await import("../../accounts/instances");
  const { opencodeDataDirOf } = await import(
    "../../terminal/opencode-sessions"
  );
  const home = agentHomeDir();
  const homes: Home[] = [
    { agent: "claude", instance: "", dir: claudeDir(home) },
    { agent: "codex", instance: "", dir: codexHome(home) },
  ];
  for (const agent of ["claude", "codex"] as const)
    for (const instance of extraInstances(agent))
      homes.push({ agent, instance: instance.id, dir: instance.dir });
  const { antigravityHistoryRoots } = await import("./antigravity");
  return {
    homes,
    opencodeDir: opencodeDataDirOf(home),
    antigravityRoots: await antigravityHistoryRoots(home),
  };
}

async function names(folder: string): Promise<string[]> {
  return readdir(folder, { recursive: true }).catch(() => [] as string[]);
}

/** Claude's: `projects/<folder>/<id>.jsonl` and the sub-agents under `<id>/subagents/`. */
export function claudeFile(name: string): boolean {
  const parts = name.split(/[\\/]/);
  const base = parts.at(-1) ?? "";
  if (parts.length === 2) return base.endsWith(".jsonl");
  return parts.includes("subagents") && CLAUDE_SUBAGENT_FILE.test(base);
}

/** Codex's: `sessions/YYYY/MM/DD/rollout-*.jsonl`, and the archived ones. */
export function codexFile(name: string): boolean {
  const base = name.split(/[\\/]/).at(-1) ?? "";
  return base.startsWith("rollout-") && base.endsWith(".jsonl");
}

/**
 * Every transcript in `homes`.
 *
 * NOTE: An instance's `projects/` and `sessions/` are links to the default
 * home's (the chats are shared, FE-197), so a folder seen twice by its real
 * path is read once, under the first home that has it: the default. The
 * files cannot say which account wrote them.
 */
export async function candidates(homes: readonly Home[]): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const home of homes) {
    const roots =
      home.agent === "claude"
        ? [["projects", claudeFile] as const]
        : ([
            ["sessions", codexFile],
            ["archived_sessions", codexFile],
          ] as const);
    for (const [folder, keep] of roots) {
      const root = join(home.dir, folder);
      const resolved = await realpath(root).catch(() => null);
      if (!resolved || seen.has(resolved)) continue;
      seen.add(resolved);
      for (const name of await names(root))
        if (keep(name))
          out.push({
            path: join(root, name),
            agent: home.agent,
            instance: home.instance,
          });
    }
  }
  return out;
}

/** A file's size and mtime (ms), or null. */
export async function look(
  path: string,
): Promise<{ size: number; mtime: number } | null> {
  const info = await stat(path).catch(() => null);
  return info?.isFile()
    ? { size: info.size, mtime: Math.floor(info.mtimeMs) }
    : null;
}
