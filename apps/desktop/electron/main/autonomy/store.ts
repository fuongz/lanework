// Each project's autonomy dial (PD-08), read from and written to
// `<project folder>/autonomy.json`.
//
// - Read on every get, not cached: the file is a few bytes, and an edit by
//   hand is seen at once without a watcher.
// - Writes are atomic (a temp file, then a rename), 0600 as the permission
//   rules are, and one at a time per file.
// - Clearing the dial deletes the file, so "not set" has one shape on disk,
//   unless the Assistant's policy is kept there too (FE-206).
// - The file also holds the project Assistant's autonomy policy, under
//   `assistant`: only the rows that differ from the defaults. The dial and
//   the policy are written through one queue, each keeping the other.
//
// NOTE: Electron-free, so it can be driven under plain Node.

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type AssistantPolicy,
  parseAssistantPolicy,
  policyOverrides,
  readAssistantPolicy,
} from "../../../shared/assistant";
import {
  type AutonomySettings,
  checkAutonomySettings,
} from "../../../shared/autonomy";
import { autonomyFile } from "../paths";

export interface AutonomyStoreDeps {
  /** The project's own folder under `<home>/projects`. */
  folderOf: (project: string) => Promise<string>;
  /** A project's dial changed. */
  changed: (project: string) => void;
  /** A project's Assistant policy changed (FE-206). */
  policyChanged?: (project: string) => void;
}

type Raw = Record<string, unknown>;

const isMissing = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** Write `text` to `file` through a temp file and a rename. */
async function writeAtomic(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, text, { mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export class AutonomyStore {
  /** By file: its writes, one after another. */
  private writes = new Map<string, Promise<void>>();

  constructor(private readonly deps: AutonomyStoreDeps) {}

  private async file(project: string): Promise<string> {
    return autonomyFile(await this.deps.folderOf(project));
  }

  /**
   * The file as JSON, or null when it is missing or does not parse.
   *
   * NOTE: A file that cannot be read or parsed reads as not set, never as a
   * guess: the dial only ever loosens what an agent may do, so a broken file
   * must fall back to the agent's own settings.
   */
  private async read(file: string): Promise<Raw | null> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if (!isMissing(error)) console.error(`Could not read ${file}`, error);
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Raw)
        : null;
    } catch (error) {
      console.error(`Could not read ${file}`, error);
      return null;
    }
  }

  /** Read, change and write `project`'s file, after every earlier write. */
  private async update(
    project: string,
    change: (raw: Raw | null) => Raw | null,
  ): Promise<void> {
    const file = await this.file(project);
    const run = (this.writes.get(file) ?? Promise.resolve()).then(async () => {
      const next = change(await this.read(file));
      if (next && Object.keys(next).length)
        await writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
      else await rm(file, { force: true });
    });
    this.writes.set(
      file,
      run.catch(() => {}),
    );
    await run;
  }

  /** `project`'s dial, or null when it is not set. */
  async get(project: string): Promise<AutonomySettings | null> {
    const file = await this.file(project);
    await this.writes.get(file);
    return checkAutonomySettings(await this.read(file));
  }

  /**
   * Store `project`'s dial, or clear it for null. The Assistant's policy in
   * the same file stays as it is.
   *
   * @returns What was stored, overrides equal to the level dropped.
   * @throws When `input` is neither null nor a dial with a known level.
   */
  async set(project: string, input: unknown): Promise<AutonomySettings | null> {
    const settings = input === null ? null : checkAutonomySettings(input);
    if (input !== null && !settings)
      throw new Error("That autonomy level is not known.");
    await this.update(project, (raw) => {
      const assistant = raw?.assistant;
      return {
        ...(settings ?? {}),
        ...(assistant !== undefined ? { assistant } : {}),
      };
    });
    this.deps.changed(project);
    return settings;
  }

  /**
   * `project`'s Assistant policy (FE-206): the defaults with the stored rows
   * on top; a bad row reads as its default, a locked row as `always_ask`.
   */
  async getPolicy(project: string): Promise<AssistantPolicy> {
    const file = await this.file(project);
    await this.writes.get(file);
    return readAssistantPolicy((await this.read(file))?.assistant);
  }

  /**
   * Store `project`'s Assistant policy; the dial in the same file stays.
   *
   * @returns What was stored, every row filled in.
   * @throws {AssistantPolicyError} On an unknown row or level, or a locked
   *   row set to anything but `always_ask`.
   */
  async setPolicy(project: string, input: unknown): Promise<AssistantPolicy> {
    const policy = parseAssistantPolicy(input);
    const rows = policyOverrides(policy);
    await this.update(project, (raw) => {
      const { assistant: _old, ...rest } = raw ?? {};
      return Object.keys(rows).length ? { ...rest, assistant: rows } : rest;
    });
    this.deps.policyChanged?.(project);
    return policy;
  }
}
