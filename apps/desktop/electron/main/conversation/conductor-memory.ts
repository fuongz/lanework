// A conductor's memory of one project (FE-128, see
// `shared/conductor-sessions.ts`): one JSON file per conductor × project,
// `<project folder>/conductors/<id>/memory.json` (`paths.ts`).
//
// - Main writes the ledger: a session's entry as `sessions.start` starts it,
//   and again each time one of its turns ends.
// - Main also writes the runs: one entry per orchestration run the conductor
//   led, once, when the run finished or was stopped (FE-131).
// - The conductor adds to its notes with `memory.append` and replaces them
//   with `memory.write`; the user may edit
//   them from the conductor's settings (`leads.saveMemoryNotes`). Both go
//   through the one store here, so neither overwrites the other's write.
//
// Every write to one file waits on the one before it (read, change, write),
// and lands whole: a temporary file renamed over the old one.
//
// BE-62: only a missing file reads as an empty memory. A file that cannot be
// read (bad JSON, a permission, an I/O error) keeps what it has: every write
// to it is refused with an error naming the file, and only the user's "start
// over" replaces it, after copying it to `<name>.broken-<YYYY-MM-DD>`. The
// notes carry a version, `notesUpdatedAt`: `memory.write` must pass the one
// `memory.read` gave, so two conversations cannot erase each other's notes.
//
// NOTE: Nothing here is ever put into a prompt by main: the conductor reads
// its memory with `memory.read` when it wants to, so no conversation's prompt
// prefix changes between its turns.
//
// Nothing here imports Electron: `index.ts` hands in where each file lives.

import {
  type ConductorLedgerEntry,
  type ConductorMemory,
  type ConductorRunEntry,
  emptyConductorMemory,
  MEMORY_LEDGER_MAX,
  MEMORY_NOTES_MAX,
  MEMORY_RUN_ERROR_MAX,
  MEMORY_RUN_TASKS_MAX,
  MEMORY_RUNS_MAX,
  MEMORY_SUMMARY_MAX,
  normalizeConductorMemory,
  staleNotesMessage,
} from "../../../shared/conductor-sessions";
import {
  keepBrokenCopy,
  localDate,
  readJsonFile,
  UnreadableFileError,
  writeJsonFile,
} from "../json-file";

export interface ConductorMemoryDeps {
  /**
   * The memory file of conductor `conductorId` in `project`.
   *
   * @throws When the project is not known here, or the id is not a lead's.
   */
  fileOf: (project: string, conductorId: string) => Promise<string>;
}

/** A ledger entry as main hands it in; the store stamps `updatedAt`. */
export type LedgerUpdate = Omit<ConductorLedgerEntry, "updatedAt">;

/** What a write to the notes returns. */
export interface NotesWritten {
  notesLength: number;
  updatedAt: number;
  /** The version of the notes just kept. */
  notesUpdatedAt: number;
}

/** A `memory.write` whose version is not the notes' current one. */
export class StaleNotesError extends Error {
  constructor(
    readonly current: number,
    what?: string,
  ) {
    super(staleNotesMessage(current, what));
    this.name = "StaleNotesError";
  }
}

/**
 * What lets {@link ConductorMemoryStore.writeNotes} replace the notes:
 * the version the writer read, or the user's "start over" on a file that
 * cannot be read (it is copied aside first).
 */
export type NotesGuard =
  | { expectedNotesUpdatedAt: number }
  | { startOver: true };

/** `text` with today's date in front, unless it starts with a date already. */
export function stampNote(text: string, now: Date = new Date()): string {
  return /^\d{4}-\d{2}-\d{2}\b/.test(text) ? text : `${localDate(now)} ${text}`;
}

export class ConductorMemoryStore {
  /** File → the last write queued on it. */
  private chains = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: ConductorMemoryDeps) {}

  /**
   * The whole memory; an empty one when nothing was written yet.
   *
   * @throws {UnreadableFileError} When the file exists and cannot be read.
   */
  async read(project: string, conductorId: string): Promise<ConductorMemory> {
    const file = await this.deps.fileOf(project, conductorId);
    // After any write already queued, so a read never misses one.
    return this.queue(file, () => load(file));
  }

  /**
   * Replace the notes wholesale; "" clears them. The ledger is kept.
   *
   * @throws When `notes` is longer than {@link MEMORY_NOTES_MAX}; with
   *   {@link StaleNotesError} when the notes changed since the version in
   *   `guard`; with {@link UnreadableFileError} when the file cannot be read
   *   (`startOver` copies a broken one aside and starts a fresh memory, and is
   *   refused on a file that reads fine). Nothing is written then.
   */
  async writeNotes(
    project: string,
    conductorId: string,
    notes: string,
    guard: NotesGuard,
  ): Promise<NotesWritten> {
    const clean = notes.trim();
    if (clean.length > MEMORY_NOTES_MAX)
      throw new Error(
        `Notes are longer than ${MEMORY_NOTES_MAX} characters: keep what matters.`,
      );
    const file = await this.deps.fileOf(project, conductorId);
    return this.queue(file, async () => {
      if ("startOver" in guard) {
        try {
          await load(file);
        } catch (error) {
          if (!(error instanceof UnreadableFileError) || !error.broken)
            throw error;
          await keepBrokenCopy(file);
          return keep(file, emptyConductorMemory(), clean);
        }
        throw new Error(
          "The memory file reads fine now: reload it, and change the notes from there.",
        );
      }
      const memory = await load(file);
      if (memory.notesUpdatedAt !== guard.expectedNotesUpdatedAt)
        throw new StaleNotesError(memory.notesUpdatedAt);
      return keep(file, memory, clean);
    });
  }

  /**
   * Add `text` to the notes on a new line, stamped with today's date; the
   * rest stays, the ledger too.
   *
   * @throws When `text` is empty, or the notes would grow past
   *   {@link MEMORY_NOTES_MAX}, or with {@link UnreadableFileError} when the
   *   file cannot be read; nothing is written then.
   */
  async appendNotes(
    project: string,
    conductorId: string,
    text: string,
  ): Promise<NotesWritten> {
    const clean = text.trim();
    if (!clean) throw new Error("Nothing to add: the text is empty.");
    const line = stampNote(clean);
    const file = await this.deps.fileOf(project, conductorId);
    return this.queue(file, async () => {
      const memory = await load(file);
      const notes = memory.notes ? `${memory.notes}\n${line}` : line;
      if (notes.length > MEMORY_NOTES_MAX)
        throw new Error(
          `Notes would be ${notes.length} characters, more than ${MEMORY_NOTES_MAX}: nothing was added. Read them with memory.read and rewrite them shorter with memory.write.`,
        );
      return keep(file, memory, notes);
    });
  }

  /**
   * Add a session's ledger entry, or update the one it has, and put it
   * first. The oldest falls off past {@link MEMORY_LEDGER_MAX}.
   */
  async record(
    project: string,
    conductorId: string,
    update: LedgerUpdate,
  ): Promise<void> {
    const file = await this.deps.fileOf(project, conductorId);
    await this.queue(file, async () => {
      const memory = await load(file);
      const updatedAt = Date.now();
      const entry: ConductorLedgerEntry = {
        ...update,
        summary: update.summary.slice(0, MEMORY_SUMMARY_MAX),
        updatedAt,
      };
      if (!entry.taskId) delete entry.taskId;
      await save(file, {
        ...memory,
        ledger: [
          entry,
          ...memory.ledger.filter(
            (other) => other.sessionId !== update.sessionId,
          ),
        ].slice(0, MEMORY_LEDGER_MAX),
        updatedAt,
      });
    });
  }

  /**
   * Add a finished or stopped run, or replace the one it has, and put it
   * first. The oldest falls off past {@link MEMORY_RUNS_MAX}.
   */
  async recordRun(
    project: string,
    conductorId: string,
    entry: ConductorRunEntry,
  ): Promise<void> {
    const file = await this.deps.fileOf(project, conductorId);
    await this.queue(file, async () => {
      const memory = await load(file);
      const kept: ConductorRunEntry = {
        ...entry,
        tasks: entry.tasks.slice(0, MEMORY_RUN_TASKS_MAX).map((task) => {
          const { error, ...rest } = task;
          return error
            ? { ...rest, error: error.slice(0, MEMORY_RUN_ERROR_MAX) }
            : rest;
        }),
      };
      await save(file, {
        ...memory,
        runs: [
          kept,
          ...memory.runs.filter((other) => other.runId !== entry.runId),
        ].slice(0, MEMORY_RUNS_MAX),
        updatedAt: Date.now(),
      });
    });
  }

  /** Run `task` once every task queued on `file` before it is done. */
  private queue<T>(file: string, task: () => Promise<T>): Promise<T> {
    const before = this.chains.get(file) ?? Promise.resolve();
    const next = before.catch(() => {}).then(task);
    this.chains.set(file, next);
    // Forget a chain nothing was queued on since, so the map stays small.
    const forget = () => {
      if (this.chains.get(file) === next) this.chains.delete(file);
    };
    next.then(forget, forget);
    return next;
  }
}

/**
 * The file's memory; an empty one only when there is no file.
 *
 * @throws {UnreadableFileError} When it exists and cannot be read.
 */
async function load(file: string): Promise<ConductorMemory> {
  const raw = await readJsonFile(file);
  return raw === undefined
    ? emptyConductorMemory()
    : normalizeConductorMemory(raw);
}

/** Save `memory` with `notes` as its notes, and a new notes version. */
async function keep(
  file: string,
  memory: ConductorMemory,
  notes: string,
): Promise<NotesWritten> {
  const updatedAt = Date.now();
  // Strictly after the old one, so two writes in one millisecond differ.
  const notesUpdatedAt = Math.max(updatedAt, memory.notesUpdatedAt + 1);
  await save(file, { ...memory, notes, updatedAt, notesUpdatedAt });
  return { notesLength: notes.length, updatedAt, notesUpdatedAt };
}

const save = writeJsonFile;
