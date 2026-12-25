import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import type { HarnessAgent } from "../../shared/harness";
import { LEAD_REF_PATTERN } from "../../shared/orchestration";
import {
  ROUTINE_RUNS_KEPT,
  type Routine,
  type RoutineRun,
  type RoutineRunStatus,
} from "../../shared/routines";
import {
  AGENT_SESSION_LIMIT,
  type AgentCard,
  type AgentSession,
  type AgentSubagent,
  isAgentSessionIdOf,
  isSessionAgent,
  type SessionLauncher,
} from "../../shared/terminal";
import { explainOpenError } from "../local-store/backup";
import { SqlStore } from "../local-store/db";
import { openDatabase } from "../local-store/driver";
import { sessionStorePath } from "../main/paths";
import { migrate } from "./schema";
import {
  type IngestSave,
  type IngestState,
  type LegacyMarks,
  type SessionFields,
  type SessionOrigin,
  SessionStoreError,
  type SessionUpsert,
  type StoredSession,
} from "./types";

export interface OpenOptions {
  /** Default {@link sessionStorePath}. `:memory:` works for a throwaway one. */
  path?: string;
  /**
   * How long a writer waits on another's lock before `SQLITE_BUSY`, in ms.
   *
   * Default 5000.
   */
  busyTimeoutMs?: number;
}

/**
 * A conversation's key: `agent:id`, as the rail and the marks name it.
 * Antigravity's (BE-25) is `antigravity:<uuid>`: a new prefix, so no key
 * stored before it changes meaning.
 */
export function sessionKey(agent: HarnessAgent, id: string): string {
  return `${agent}:${id}`;
}

/** The agent and id in `key`, or null when it is not one of ours. */
export function parseSessionKey(
  key: string,
): { agent: HarnessAgent; id: string } | null {
  const at = key.indexOf(":");
  if (at < 0) return null;
  const agent = key.slice(0, at);
  const id = key.slice(at + 1);
  return isSessionAgent(agent) && isAgentSessionIdOf(agent, id)
    ? { agent, id }
    : null;
}

interface SessionRow {
  key: string;
  agent: HarnessAgent;
  cli_id: string;
  project: string | null;
  folder: string | null;
  cli_title: string;
  name: string | null;
  origin: SessionOrigin;
  created_at: string;
  updated_at: string;
  pinned_at: number | null;
  unread_at: number | null;
  conductor_id: string | null;
  conductor_project: string | null;
  archived_at: string | null;
  working: number;
  card_board: string | null;
  card_id: string | null;
  bg_running: number;
  bg_total: number;
  source_path: string | null;
  source_size: number | null;
  source_mtime: number | null;
  source_offset: number | null;
  ingest_state: string | null;
  launched_by_conductor: string | null;
  launched_by_project: string | null;
  launched_user_access: number;
  former_conductor_id: string | null;
  former_conductor_project: string | null;
}

/**
 * The columns a CLI write sets: every one but Lanework's marks.
 *
 * NOTE: `name`, `pinned_at`, `conductor_*`, `archived_at` and `launched_by_*`
 * are left out on purpose. A Pull or an ingest writes through
 * {@link UPSERT_SQL} alone, so it cannot reset a name, a pin, a conductor, an
 * archive or who started it, whatever it read.
 */
const CLI_COLUMNS = [
  "key",
  "agent",
  "cli_id",
  "project",
  "folder",
  "cli_title",
  "origin",
  "created_at",
  "updated_at",
  "working",
  "card_board",
  "card_id",
  "bg_running",
  "bg_total",
  "source_path",
  "source_size",
  "source_mtime",
  "source_offset",
  "ingest_state",
] as const;

type CliRow = Pick<SessionRow, (typeof CLI_COLUMNS)[number]>;

/** Set once, at insert: who a row is and where it came from. */
const INSERT_ONLY = new Set<string>(["key", "agent", "cli_id", "origin"]);

const UPSERT_SQL = `INSERT INTO agent_session (${CLI_COLUMNS.join(", ")})
  VALUES (${CLI_COLUMNS.map(() => "?").join(", ")})
  ON CONFLICT(key) DO UPDATE SET ${CLI_COLUMNS.filter(
    (column) => !INSERT_ONLY.has(column),
  )
    .map((column) => `${column} = excluded.${column}`)
    .join(", ")}`;

/** What the rail reads of a row; every one is in `agent_session_rail`. */
const RAIL_COLUMNS =
  "key, agent, cli_id, cli_title, name, updated_at, pinned_at, unread_at, conductor_id, working, card_board, card_id, bg_running, bg_total, launched_by_conductor, launched_by_project, launched_user_access, former_conductor_id";

type RailRow = Pick<
  SessionRow,
  | "key"
  | "agent"
  | "cli_id"
  | "cli_title"
  | "name"
  | "updated_at"
  | "pinned_at"
  | "unread_at"
  | "conductor_id"
  | "working"
  | "card_board"
  | "card_id"
  | "bg_running"
  | "bg_total"
  | "launched_by_conductor"
  | "launched_by_project"
  | "launched_user_access"
  | "former_conductor_id"
>;

/**
 * A project's rail: every pinned and conductor row, every row a conductor
 * started or let go (FE-210: its panel lists them all), then the newest
 * `limit` of the rest, archived ones left out.
 *
 * NOTE: Both halves walk `agent_session_rail` and stop there; the second
 * stops after `limit` rows, however many the project has.
 */
const RAIL_SQL = `SELECT ${RAIL_COLUMNS} FROM agent_session
  WHERE project = ? AND archived_at IS NULL
    AND (pinned_at IS NOT NULL OR conductor_id IS NOT NULL
      OR launched_by_conductor IS NOT NULL OR former_conductor_id IS NOT NULL)
  UNION ALL
  SELECT * FROM (
    SELECT ${RAIL_COLUMNS} FROM agent_session
    WHERE project = ? AND archived_at IS NULL
      AND pinned_at IS NULL AND conductor_id IS NULL
      AND launched_by_conductor IS NULL AND former_conductor_id IS NULL
    ORDER BY updated_at DESC
    LIMIT ?
  )
  ORDER BY updated_at DESC, key`;

interface SubagentRow {
  session_key: string;
  sub_id: string;
  title: string;
  type: string | null;
  updated_at: string;
  working: number;
}

function toSubagent(row: SubagentRow): AgentSubagent {
  return {
    id: row.sub_id,
    title: row.title,
    type: row.type,
    updatedAt: row.updated_at,
    working: Boolean(row.working),
  };
}

function toCard(
  row: Pick<SessionRow, "card_board" | "card_id">,
): AgentCard | null {
  return row.card_board && row.card_id
    ? { boardId: row.card_board, card: row.card_id }
    : null;
}

/** Who started a row with `sessions.start`, or null for the user. */
function launchedByOf(
  row: Pick<
    SessionRow,
    "launched_by_conductor" | "launched_by_project" | "launched_user_access"
  >,
): SessionLauncher | null {
  return row.launched_by_conductor && row.launched_by_project
    ? {
        conductor: row.launched_by_conductor,
        project: row.launched_by_project,
        userAccess: Boolean(row.launched_user_access),
      }
    : null;
}

function toAgentSession(
  row: RailRow,
  subagents: AgentSubagent[],
): AgentSession {
  const launchedBy = launchedByOf(row);
  return {
    id: row.cli_id,
    agent: row.agent,
    title: row.name ?? row.cli_title,
    cliTitle: row.cli_title,
    updatedAt: row.updated_at,
    pinnedAt: row.pinned_at === null ? null : Number(row.pinned_at),
    unreadAt: row.unread_at === null ? null : Number(row.unread_at),
    conductor: row.conductor_id,
    ...(row.former_conductor_id
      ? { formerConductor: row.former_conductor_id }
      : {}),
    working: Boolean(row.working),
    card: toCard(row),
    subagents,
    background: {
      running: Number(row.bg_running),
      total: Number(row.bg_total),
    },
    ...(launchedBy ? { launchedBy } : {}),
  };
}

function toStored(row: SessionRow, subagents: AgentSubagent[]): StoredSession {
  return {
    key: row.key,
    agent: row.agent,
    id: row.cli_id,
    project: row.project,
    folder: row.folder,
    cliTitle: row.cli_title,
    origin: row.origin,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    working: Boolean(row.working),
    card: toCard(row),
    background: {
      running: Number(row.bg_running),
      total: Number(row.bg_total),
    },
    sourcePath: row.source_path,
    name: row.name,
    pinnedAt: row.pinned_at === null ? null : Number(row.pinned_at),
    unreadAt: row.unread_at === null ? null : Number(row.unread_at),
    conductor:
      row.conductor_id && row.conductor_project
        ? { id: row.conductor_id, project: row.conductor_project }
        : null,
    archivedAt: row.archived_at,
    launchedBy: launchedByOf(row),
    formerConductor:
      row.former_conductor_id && row.former_conductor_project
        ? { id: row.former_conductor_id, project: row.former_conductor_project }
        : null,
    subagents,
  };
}

/** `value` when given, else `current`: `undefined` keeps, `null` clears. */
function pick<T>(value: T | undefined, current: T): T {
  return value === undefined ? current : value;
}

function numberOrNull(value: number | null): number | null {
  return value === null ? null : Number(value);
}

interface RoutineRow {
  id: string;
  project: string;
  name: string;
  prompt: string;
  agent: Routine["agent"];
  settings: string;
  workspace: Routine["workspace"];
  schedule: string;
  timezone: string;
  grace_minutes: number;
  timeout_minutes: number;
  enabled: number;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
  conductor: string | null;
  allow_writes: number;
  allow_commands: string | null;
  failures: number;
  skip_notified: number;
  moved_to: string | null;
}

interface RoutineRunRow {
  id: string;
  routine_id: string;
  trigger: RoutineRun["trigger"];
  scheduled_for: string;
  started_at: string | null;
  ended_at: string | null;
  status: RoutineRunStatus;
  agent: RoutineRun["agent"];
  conversation: string | null;
  worktree: string | null;
  error: string | null;
  note: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cached_tokens: number | null;
  cost_usd: number | null;
  skip_reason: RoutineRun["skipReason"];
  approval_expires_at: string | null;
  created_at: string;
}

function toRoutine(row: RoutineRow): Routine {
  return {
    id: row.id,
    project: row.project,
    name: row.name,
    prompt: row.prompt,
    agent: row.agent,
    settings: JSON.parse(row.settings) as Routine["settings"],
    workspace: row.workspace,
    schedule: JSON.parse(row.schedule) as Routine["schedule"],
    timezone: row.timezone,
    graceMinutes: Number(row.grace_minutes),
    timeoutMinutes: Number(row.timeout_minutes),
    enabled: Boolean(row.enabled),
    nextRunAt: row.next_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.conductor ? { conductor: row.conductor } : {}),
    ...(row.allow_writes ? { allowWrites: true } : {}),
    ...allowCommandsOf(row.allow_commands),
    ...(row.failures ? { failures: Number(row.failures) } : {}),
    ...(row.skip_notified ? { skipNotified: true } : {}),
    ...(row.moved_to ? { movedTo: row.moved_to } : {}),
  };
}

/** The allowed commands a row holds (BE-53), or nothing when none. */
function allowCommandsOf(text: string | null): { allowCommands?: string[] } {
  if (!text) return {};
  try {
    const rules: unknown = JSON.parse(text);
    return Array.isArray(rules) && rules.length
      ? { allowCommands: rules.filter((rule) => typeof rule === "string") }
      : {};
  } catch {
    return {};
  }
}

function toRoutineRun(row: RoutineRunRow): RoutineRun {
  return {
    id: row.id,
    routineId: row.routine_id,
    trigger: row.trigger,
    scheduledFor: row.scheduled_for,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status,
    agent: row.agent,
    conversation: row.conversation,
    worktree: row.worktree,
    error: row.error,
    skipReason: row.skip_reason ?? null,
    approvalExpiresAt: row.approval_expires_at ?? null,
    note: row.note ?? null,
    tokens:
      row.input_tokens === null && row.output_tokens === null
        ? null
        : {
            input: Number(row.input_tokens ?? 0),
            output: Number(row.output_tokens ?? 0),
            cached: Number(row.cached_tokens ?? 0),
          },
    costUSD: row.cost_usd === null ? null : Number(row.cost_usd),
  };
}

/** The fields of a run {@link SessionStore.updateRoutineRun} may change. */
export type RoutineRunPatch = Partial<
  Pick<
    RoutineRun,
    | "status"
    | "startedAt"
    | "endedAt"
    | "conversation"
    | "worktree"
    | "error"
    | "note"
    | "tokens"
    | "costUSD"
    | "skipReason"
    | "approvalExpiresAt"
  >
>;

const RUN_PATCH_COLUMNS: Record<keyof RoutineRunPatch, string> = {
  status: "status",
  startedAt: "started_at",
  endedAt: "ended_at",
  conversation: "conversation",
  worktree: "worktree",
  error: "error",
  note: "note",
  tokens: "",
  costUSD: "cost_usd",
  skipReason: "skip_reason",
  approvalExpiresAt: "approval_expires_at",
};

/** A patch's `column = ?` pairs, `tokens` as its three columns. */
function runPatchSets(
  patch: RoutineRunPatch,
): [column: string, value: string | number | null][] {
  const sets: [string, string | number | null][] = [];
  for (const key of Object.keys(patch) as (keyof RoutineRunPatch)[]) {
    if (!(key in RUN_PATCH_COLUMNS) || patch[key] === undefined) continue;
    if (key === "tokens") {
      const tokens = patch.tokens ?? null;
      sets.push(["input_tokens", tokens?.input ?? null]);
      sets.push(["output_tokens", tokens?.output ?? null]);
      sets.push(["cached_tokens", tokens?.cached ?? null]);
    } else sets.push([RUN_PATCH_COLUMNS[key], patch[key] ?? null]);
  }
  return sets;
}

function invalid(message: string): never {
  throw new SessionStoreError("invalid", message);
}

/**
 * `fields` laid over the CLI columns a row has.
 *
 * NOTE: A new transcript path drops the read position with it: an offset
 * into one file says nothing about another.
 */
function withFields(row: CliRow, fields: SessionFields): CliRow {
  const card = pick(fields.card, toCard(row));
  const sourcePath = pick(fields.sourcePath, row.source_path);
  const moved = sourcePath !== row.source_path;
  return {
    ...row,
    folder: pick(fields.folder, row.folder),
    cli_title: pick(fields.cliTitle, row.cli_title),
    updated_at: pick(fields.updatedAt, row.updated_at),
    working:
      fields.working === undefined ? row.working : fields.working ? 1 : 0,
    card_board: card?.boardId ?? null,
    card_id: card?.card ?? null,
    bg_running: fields.background?.running ?? row.bg_running,
    bg_total: fields.background?.total ?? row.bg_total,
    source_path: sourcePath,
    source_size: moved ? null : row.source_size,
    source_mtime: moved ? null : row.source_mtime,
    source_offset: moved ? null : row.source_offset,
    ingest_state: moved ? null : row.ingest_state,
  };
}

/** A row nothing has been said about yet but who it is. */
function blankRow(
  agent: HarnessAgent,
  id: string,
  origin: SessionOrigin,
  now: string,
): CliRow {
  return {
    key: sessionKey(agent, id),
    agent,
    cli_id: id,
    project: null,
    folder: null,
    cli_title: "",
    origin,
    created_at: now,
    updated_at: now,
    working: 0,
    card_board: null,
    card_id: null,
    bg_running: 0,
    bg_total: 0,
    source_path: null,
    source_size: null,
    source_mtime: null,
    source_offset: null,
    ingest_state: null,
  };
}

/**
 * One connection to Lanework's session store (FE-112).
 *
 * The rail reads it, a Pull and the transcript watcher write it, and the
 * renderer's rename, pin, conductor and archive land in it. The CLI's own
 * files are only ever read.
 *
 * NOTE: Synchronous, like the binding under it: a rail read is one indexed
 * query, cheaper than a hop to a worker and back.
 *
 * NOTE: Every write of more than one statement runs under `BEGIN IMMEDIATE`,
 * for the reason the local board's do (`local-store/store.ts`).
 */
export class SessionStore extends SqlStore {
  protected closedError(): Error {
    return new SessionStoreError("closed", "session store is closed");
  }

  /**
   * Run `fn` as one write: every store write it makes commits together, or
   * none does.
   */
  transaction<T>(fn: () => T): T {
    return this.write(fn);
  }

  #row(key: string): SessionRow | undefined {
    return this.get<SessionRow>(
      "SELECT * FROM agent_session WHERE key = ?",
      key,
    );
  }

  #put(row: CliRow): void {
    this.run(UPSERT_SQL, ...CLI_COLUMNS.map((column) => row[column]));
  }

  #subagents(key: string): AgentSubagent[] {
    return this.all<SubagentRow>(
      "SELECT * FROM agent_subagent WHERE session_key = ? ORDER BY updated_at DESC, sub_id",
      key,
    ).map(toSubagent);
  }

  #now(): string {
    return new Date().toISOString();
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  /**
   * What `project`'s rail lists, newest first.
   *
   * Every pinned row and every conductor's own, however old, and the newest
   * `limit` of the rest; never an archived one. As the shared
   * {@link AgentSession}: `title` is the Lanework name, else the CLI's.
   */
  listRail(project: string, limit = AGENT_SESSION_LIMIT): AgentSession[] {
    const rows = this.all<RailRow>(
      RAIL_SQL,
      project,
      project,
      Math.max(0, Math.floor(limit)),
    );
    if (!rows.length) return [];
    const subagents = new Map<string, AgentSubagent[]>();
    for (const row of this.all<SubagentRow>(
      `SELECT * FROM agent_subagent
        WHERE session_key IN (SELECT value FROM json_each(?))
        ORDER BY session_key, updated_at DESC, sub_id`,
      JSON.stringify(rows.map((row) => row.key)),
    )) {
      const list = subagents.get(row.session_key) ?? [];
      list.push(toSubagent(row));
      subagents.set(row.session_key, list);
    }
    return rows.map((row) => toAgentSession(row, subagents.get(row.key) ?? []));
  }

  /** One row, marks and all, or null when there is none. */
  getSession(key: string): StoredSession | null {
    const row = this.#row(key);
    return row ? toStored(row, this.#subagents(key)) : null;
  }

  hasSession(key: string): boolean {
    return (
      this.get("SELECT 1 AS found FROM agent_session WHERE key = ?", key) !==
      undefined
    );
  }

  /**
   * How many live conversations a turn runs in now, and how many have a
   * background task running: what the resource log notes beside each sample
   * (FE-115).
   */
  activityCounts(): { working: number; background: number } {
    const row = this.get<{
      working: number | null;
      background: number | null;
    }>(
      "SELECT SUM(working) AS working, SUM(bg_running > 0) AS background FROM agent_session WHERE archived_at IS NULL",
    );
    return {
      working: Number(row?.working ?? 0),
      background: Number(row?.background ?? 0),
    };
  }

  /**
   * The Claude rows still counting a background task whose transcript has
   * sat still since before `before` (epoch ms): nothing will write them again.
   */
  stuckBackground(
    before: number,
  ): { key: string; project: string; folder: string; file: string }[] {
    return this.all<{
      key: string;
      project: string;
      folder: string;
      source_path: string;
    }>(
      `SELECT key, project, folder, source_path FROM agent_session
        WHERE bg_running > 0 AND agent = 'claude' AND source_mtime < ?
          AND project IS NOT NULL AND folder IS NOT NULL
          AND source_path IS NOT NULL`,
      before,
    ).map((row) => ({
      key: row.key,
      project: row.project,
      folder: row.folder,
      file: row.source_path,
    }));
  }

  /**
   * Stop counting background tasks on `keys` (their tasks read as lost).
   *
   * @returns How many rows changed.
   */
  clearBackground(keys: readonly string[]): number {
    if (keys.length === 0) return 0;
    return this.write(() =>
      this.run(
        `UPDATE agent_session SET bg_running = 0
          WHERE bg_running > 0 AND key IN (SELECT value FROM json_each(?))`,
        JSON.stringify(keys),
      ),
    );
  }

  /** How far `key`'s transcript has been read; null when there is no row. */
  getIngestState<T = unknown>(key: string): IngestState<T> | null {
    const row = this.#row(key);
    if (!row) return null;
    let state: T | null = null;
    if (row.ingest_state !== null) {
      try {
        state = JSON.parse(row.ingest_state) as T;
      } catch {
        // Unreadable reads as never read: the next ingest starts over.
        return {
          path: row.source_path,
          size: null,
          mtime: null,
          offset: null,
          state: null,
        };
      }
    }
    return {
      path: row.source_path,
      size: numberOrNull(row.source_size),
      mtime: numberOrNull(row.source_mtime),
      offset: numberOrNull(row.source_offset),
      state,
    };
  }

  // ── CLI writes ────────────────────────────────────────────────────────────

  /**
   * Write what a CLI says about a conversation, adding the row if it is new.
   *
   * Lanework's marks (name, pin, conductor, archive) are never touched, nor
   * a row's `origin` once set. A stub {@link importLegacyMarks} made takes
   * the conversation's own start as its `createdAt`.
   *
   * @throws When the agent or the id is not one a CLI writes, or there is no
   *   project.
   */
  upsertSession(input: SessionUpsert): void {
    if (!isSessionAgent(input.agent)) invalid("an agent is required");
    if (!isAgentSessionIdOf(input.agent, input.id))
      invalid("a conversation id is required");
    if (!input.project) invalid("a project is required");
    const key = sessionKey(input.agent, input.id);
    this.write(() => {
      const now = this.#now();
      const current = this.#row(key);
      const base =
        current ??
        blankRow(input.agent, input.id, input.origin ?? "pulled", now);
      const next = withFields(base, input);
      next.project = input.project;
      if (!current || current.project === null)
        next.created_at = input.createdAt ?? base.created_at;
      this.#put(next);
    });
  }

  /**
   * Save how far `key`'s transcript has been read, and what that read found,
   * in one write.
   *
   * @returns False when there is no such row.
   */
  saveIngest(key: string, save: IngestSave): boolean {
    return this.write(() => {
      const current = this.#row(key);
      if (!current) return false;
      const next = withFields(current, save.fields ?? {});
      next.source_size = save.size;
      next.source_mtime = save.mtime;
      next.source_offset = save.offset;
      next.ingest_state =
        save.state === undefined ? null : JSON.stringify(save.state);
      this.#put(next);
      return true;
    });
  }

  /**
   * Replace `key`'s sub-agents with `list`.
   *
   * @returns False when there is no such row.
   */
  setSubagents(key: string, list: readonly AgentSubagent[]): boolean {
    return this.write(() => {
      if (!this.hasSession(key)) return false;
      this.run("DELETE FROM agent_subagent WHERE session_key = ?", key);
      for (const sub of list)
        this.run(
          `INSERT INTO agent_subagent (session_key, sub_id, title, type, updated_at, working)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(session_key, sub_id) DO UPDATE SET
              title = excluded.title, type = excluded.type,
              updated_at = excluded.updated_at, working = excluded.working`,
          key,
          sub.id,
          sub.title,
          sub.type,
          sub.updatedAt,
          sub.working ? 1 : 0,
        );
      return true;
    });
  }

  /**
   * Drop a conversation from Lanework, its sub-agents with it.
   *
   * The CLI's transcript stays where it is; a later Pull of that CLI finds
   * it again.
   *
   * @returns False when there was no such row.
   */
  removeSession(key: string): boolean {
    return this.run("DELETE FROM agent_session WHERE key = ?", key) > 0;
  }

  // ── Marks ─────────────────────────────────────────────────────────────────

  /**
   * Name a conversation in Lanework; null or empty goes back to the CLI's
   * title.
   *
   * The name is stored as given: main cleans it first (`cleanAgentName`).
   *
   * @returns False when there is no such row.
   */
  setName(key: string, name: string | null): boolean {
    return (
      this.run(
        "UPDATE agent_session SET name = ? WHERE key = ?",
        name || null,
        key,
      ) > 0
    );
  }

  /**
   * Pin a conversation, or unpin it.
   *
   * Pinning one already pinned keeps the time it was first pinned, so it
   * holds its place.
   *
   * @param at Epoch ms; default now.
   * @returns False when there is no such row.
   */
  setPinned(key: string, pinned: boolean, at = Date.now()): boolean {
    return (
      this.run(
        pinned
          ? "UPDATE agent_session SET pinned_at = COALESCE(pinned_at, ?) WHERE key = ?"
          : "UPDATE agent_session SET pinned_at = NULL WHERE key = ?",
        ...(pinned ? [at, key] : [key]),
      ) > 0
    );
  }

  /**
   * Mark a conversation unread or read.
   *
   * Marking one already unread keeps the time it was first marked, so
   * oldest-first ordering stays stable.
   *
   * @param at Epoch ms; default now.
   * @returns False when there is no such row.
   */
  setUnread(key: string, unread: boolean, at = Date.now()): boolean {
    return (
      this.run(
        unread
          ? "UPDATE agent_session SET unread_at = COALESCE(unread_at, ?) WHERE key = ?"
          : "UPDATE agent_session SET unread_at = NULL WHERE key = ?",
        ...(unread ? [at, key] : [key]),
      ) > 0
    );
  }

  /**
   * Make `key` a conductor's own conversation in a project, or let it go.
   *
   * One per conductor per project (FE-95): the one it had there before is
   * let go in the same write.
   *
   * @returns False when there is no such row.
   * @throws When `conductor` is not a team lead's id and a project.
   */
  setConductor(
    key: string,
    conductor: { id: string; project: string } | null,
  ): boolean {
    if (
      conductor &&
      (!LEAD_REF_PATTERN.test(conductor.id) || !conductor.project)
    )
      invalid("a valid conductor is required");
    return this.write(() => {
      if (!this.hasSession(key)) return false;
      // A conversation let go keeps who it was the conductor's (FE-210):
      // the conductor's panel still lists it.
      if (conductor)
        this.run(
          "UPDATE agent_session SET former_conductor_id = conductor_id, former_conductor_project = conductor_project, conductor_id = NULL, conductor_project = NULL WHERE conductor_id = ? AND conductor_project = ? AND key <> ?",
          conductor.id,
          conductor.project,
          key,
        );
      if (conductor)
        this.run(
          "UPDATE agent_session SET conductor_id = ?, conductor_project = ?, former_conductor_id = NULL, former_conductor_project = NULL WHERE key = ?",
          conductor.id,
          conductor.project,
          key,
        );
      else
        this.run(
          "UPDATE agent_session SET former_conductor_id = COALESCE(conductor_id, former_conductor_id), former_conductor_project = COALESCE(conductor_project, former_conductor_project), conductor_id = NULL, conductor_project = NULL WHERE key = ?",
          key,
        );
      return true;
    });
  }

  /**
   * Note the conductor that started `key` with `sessions.start` (FE-128),
   * and whether the user may work in it, or clear both. The rail lists such
   * a conversation read-only until `userAccess`; the conductor's own view too.
   *
   * @returns False when there is no such row.
   * @throws When `launchedBy` is not a team lead's id and a project.
   */
  setLaunchedBy(key: string, launchedBy: SessionLauncher | null): boolean {
    if (
      launchedBy &&
      (!LEAD_REF_PATTERN.test(launchedBy.conductor) || !launchedBy.project)
    )
      invalid("a valid conductor is required");
    return (
      this.run(
        "UPDATE agent_session SET launched_by_conductor = ?, launched_by_project = ?, launched_user_access = ? WHERE key = ?",
        launchedBy?.conductor ?? null,
        launchedBy?.project ?? null,
        launchedBy?.userAccess ? 1 : 0,
        key,
      ) > 0
    );
  }

  /**
   * Let the user work in `key`, a session a conductor started, or take
   * that back (`sessions.access`).
   *
   * @returns False when there is no such row, or no conductor started it:
   *   a session the user started is theirs already.
   */
  setUserAccess(key: string, userAccess: boolean): boolean {
    return (
      this.run(
        "UPDATE agent_session SET launched_user_access = ? WHERE key = ? AND launched_by_conductor IS NOT NULL",
        userAccess ? 1 : 0,
        key,
      ) > 0
    );
  }

  /**
   * Hand every conversation of project `from` to project `to` (FE-142): a
   * local board synced to the cloud keeps its rail under the cloud board's
   * id.
   *
   * NOTE: A conductor's own conversation moves only when `to` has none for
   * that conductor yet: one per conductor per project. The one left behind
   * still lists under `from`.
   *
   * @returns How many rows now list under `to` that did not before.
   */
  moveProject(from: string, to: string): number {
    if (!from || !to || from === to) return 0;
    return this.write(() => {
      this.run(
        `UPDATE agent_session SET conductor_project = ?
          WHERE conductor_project = ?
            AND NOT EXISTS (
              SELECT 1 FROM agent_session AS other
              WHERE other.conductor_id = agent_session.conductor_id
                AND other.conductor_project = ?
            )`,
        to,
        from,
        to,
      );
      this.run(
        "UPDATE agent_session SET launched_by_project = ? WHERE launched_by_project = ?",
        to,
        from,
      );
      this.run(
        "UPDATE agent_session SET former_conductor_project = ? WHERE former_conductor_project = ?",
        to,
        from,
      );
      return this.run(
        "UPDATE agent_session SET project = ? WHERE project = ?",
        to,
        from,
      );
    });
  }

  /**
   * Archive a conversation in Lanework, or bring it back.
   *
   * Archiving drops the pin (FE-72/D3) and keeps the name, for when it comes
   * back.
   *
   * @param at ISO; default now.
   * @returns False when there is no such row.
   */
  setArchived(key: string, archived: boolean, at = this.#now()): boolean {
    return (
      this.run(
        archived
          ? "UPDATE agent_session SET archived_at = COALESCE(archived_at, ?), pinned_at = NULL, unread_at = NULL WHERE key = ?"
          : "UPDATE agent_session SET archived_at = NULL WHERE key = ?",
        ...(archived ? [at, key] : [key]),
      ) > 0
    );
  }

  // ── Routines (FE-99) ───────────────────────────────────────────────────

  /** A project's routines, by name. */
  listRoutines(project: string): Routine[] {
    return this.all<RoutineRow>(
      "SELECT * FROM routine WHERE project = ? ORDER BY name COLLATE NOCASE, id",
      project,
    ).map(toRoutine);
  }

  /** Every routine, for the scheduler. */
  allRoutines(): Routine[] {
    return this.all<RoutineRow>("SELECT * FROM routine").map(toRoutine);
  }

  getRoutine(id: string): Routine | null {
    const row = this.get<RoutineRow>("SELECT * FROM routine WHERE id = ?", id);
    return row ? toRoutine(row) : null;
  }

  /** Insert `routine`, or replace the row with its id. */
  saveRoutine(routine: Routine): void {
    this.write(() => {
      this.run(
        `INSERT INTO routine (id, project, name, prompt, agent, settings,
           workspace, schedule, timezone, grace_minutes, timeout_minutes,
           enabled, next_run_at, created_at, updated_at, conductor,
           allow_writes, allow_commands, failures, skip_notified, moved_to)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           project = excluded.project, name = excluded.name,
           prompt = excluded.prompt, agent = excluded.agent,
           settings = excluded.settings, workspace = excluded.workspace,
           schedule = excluded.schedule, timezone = excluded.timezone,
           grace_minutes = excluded.grace_minutes,
           timeout_minutes = excluded.timeout_minutes,
           enabled = excluded.enabled, next_run_at = excluded.next_run_at,
           updated_at = excluded.updated_at, conductor = excluded.conductor,
           allow_writes = excluded.allow_writes,
           allow_commands = excluded.allow_commands,
           failures = excluded.failures,
           skip_notified = excluded.skip_notified,
           moved_to = excluded.moved_to`,
        routine.id,
        routine.project,
        routine.name,
        routine.prompt,
        routine.agent,
        JSON.stringify(routine.settings),
        routine.workspace,
        JSON.stringify(routine.schedule),
        routine.timezone,
        routine.graceMinutes,
        routine.timeoutMinutes,
        routine.enabled ? 1 : 0,
        routine.nextRunAt,
        routine.createdAt,
        routine.updatedAt,
        routine.conductor ?? null,
        routine.allowWrites ? 1 : 0,
        routine.allowCommands?.length
          ? JSON.stringify(routine.allowCommands)
          : null,
        routine.failures ?? 0,
        routine.skipNotified ? 1 : 0,
        routine.movedTo ?? null,
      );
    });
  }

  /** Whether Pause all is on (FE-234). */
  routinesPausedAll(): boolean {
    return (
      this.get<{ value: string }>(
        "SELECT value FROM routine_meta WHERE key = 'paused_all'",
      )?.value === "1"
    );
  }

  setRoutinesPausedAll(paused: boolean): void {
    this.run(
      `INSERT INTO routine_meta (key, value) VALUES ('paused_all', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      paused ? "1" : "0",
    );
  }

  /** Runs started at or after `sinceIso`, across every routine. */
  countRoutineRunsStartedSince(sinceIso: string): number {
    return Number(
      this.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM routine_run WHERE started_at >= ?",
        sinceIso,
      )?.n ?? 0,
    );
  }

  /** Set only the next slot, leaving `updated_at` alone. */
  setRoutineNextRun(id: string, nextRunAt: string | null): boolean {
    return (
      this.run(
        "UPDATE routine SET next_run_at = ? WHERE id = ?",
        nextRunAt,
        id,
      ) > 0
    );
  }

  /** Delete it and, by cascade, its runs. */
  removeRoutine(id: string): boolean {
    return this.run("DELETE FROM routine WHERE id = ?", id) > 0;
  }

  /** Its runs, newest first. */
  listRoutineRuns(routineId: string, limit = ROUTINE_RUNS_KEPT) {
    return this.all<RoutineRunRow>(
      "SELECT * FROM routine_run WHERE routine_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
      routineId,
      Math.max(1, Math.min(limit, ROUTINE_RUNS_KEPT)),
    ).map(toRoutineRun);
  }

  getRoutineRun(id: string): RoutineRun | null {
    const row = this.get<RoutineRunRow>(
      "SELECT * FROM routine_run WHERE id = ?",
      id,
    );
    return row ? toRoutineRun(row) : null;
  }

  /** Every `queued` or `running` run, oldest first. */
  activeRoutineRuns(): RoutineRun[] {
    return this.all<RoutineRunRow>(
      "SELECT * FROM routine_run WHERE status IN ('queued', 'running') ORDER BY created_at, id",
    ).map(toRoutineRun);
  }

  /**
   * Add `run`, then drop the routine's runs past
   * {@link ROUTINE_RUNS_KEPT}, oldest first, never an active one.
   */
  addRoutineRun(run: RoutineRun, createdAt = this.#now()): void {
    this.write(() => {
      this.run(
        `INSERT INTO routine_run (id, routine_id, trigger, scheduled_for,
           started_at, ended_at, status, agent, conversation, worktree, error,
           note, input_tokens, output_tokens, cached_tokens, cost_usd,
           skip_reason, approval_expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        run.id,
        run.routineId,
        run.trigger,
        run.scheduledFor,
        run.startedAt,
        run.endedAt,
        run.status,
        run.agent,
        run.conversation,
        run.worktree,
        run.error,
        run.note,
        run.tokens?.input ?? null,
        run.tokens?.output ?? null,
        run.tokens?.cached ?? null,
        run.costUSD,
        run.skipReason,
        run.approvalExpiresAt,
        createdAt,
      );
      this.run(
        `DELETE FROM routine_run WHERE routine_id = ?
           AND status NOT IN ('queued', 'running')
           AND id NOT IN (
             SELECT id FROM routine_run WHERE routine_id = ?
             ORDER BY created_at DESC, id DESC LIMIT ?
           )`,
        run.routineId,
        run.routineId,
        ROUTINE_RUNS_KEPT,
      );
    });
  }

  /**
   * Change some of a run's fields.
   *
   * @returns The run as it is now, or null when there is no such run.
   */
  updateRoutineRun(id: string, patch: RoutineRunPatch) {
    const sets = runPatchSets(patch);
    if (sets.length > 0)
      this.run(
        `UPDATE routine_run SET ${sets
          .map(([column]) => `${column} = ?`)
          .join(", ")} WHERE id = ?`,
        ...sets.map(([, value]) => value),
        id,
      );
    return this.getRoutineRun(id);
  }

  /**
   * Carry `agent-sessions.json`'s marks over (FE-24, FE-25, FE-95).
   *
   * A conversation with no row yet gets a stub: origin `pulled`, no project
   * and no transcript, so no rail lists it until a Pull fills it in.
   *
   * NOTE: A mark the store already has wins over the legacy one, so a
   * second run never undoes a rename or a pin made since. Run it once all
   * the same: a mark cleared since (an unpin, a name reset) would come back.
   * A conductor is carried over only when no other row holds it in that
   * project.
   *
   * @returns How many usable marks it read. A key that is not `agent:id`
   *   with a valid id, or a mark with nothing usable in it, is skipped.
   */
  importLegacyMarks(marks: LegacyMarks): number {
    return this.write(() => {
      const now = this.#now();
      let count = 0;
      for (const [key, mark] of Object.entries(marks)) {
        const parsed = parseSessionKey(key);
        if (!parsed || !mark || typeof mark !== "object") continue;
        const name =
          typeof mark.name === "string" && mark.name ? mark.name : null;
        const pinnedAt =
          typeof mark.pinnedAt === "number" && Number.isFinite(mark.pinnedAt)
            ? mark.pinnedAt
            : null;
        const conductor =
          typeof mark.conductor?.id === "string" &&
          LEAD_REF_PATTERN.test(mark.conductor.id) &&
          typeof mark.conductor.project === "string" &&
          mark.conductor.project
            ? mark.conductor
            : null;
        if (name === null && pinnedAt === null && conductor === null) continue;
        if (!this.hasSession(key))
          this.#put(blankRow(parsed.agent, parsed.id, "pulled", now));
        this.run(
          "UPDATE agent_session SET name = COALESCE(name, ?), pinned_at = COALESCE(pinned_at, ?) WHERE key = ?",
          name,
          pinnedAt,
          key,
        );
        if (conductor)
          this.run(
            `UPDATE agent_session SET conductor_id = ?, conductor_project = ?
              WHERE key = ? AND conductor_id IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM agent_session
                  WHERE conductor_id = ? AND conductor_project = ?
                )`,
            conductor.id,
            conductor.project,
            key,
            conductor.id,
            conductor.project,
          );
        count += 1;
      }
      return count;
    });
  }
}

/**
 * Open Lanework's session store, `<home>/lw.db`.
 *
 * It creates the file and its folder when absent, and opens it in WAL mode
 * with a busy timeout and foreign keys on, migrated to the current schema.
 *
 * NOTE: A new folder is created 0700 and a new file 0600, as the local
 * board's (FE-78/D8): conversation titles are first prompts, and other users
 * on the machine have no business reading them.
 */
export function openSessionStore(options: OpenOptions = {}): SessionStore {
  const path = options.path ?? sessionStorePath();
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
  }
  const db = openDatabase(path);
  try {
    db.exec(
      `PRAGMA busy_timeout = ${Math.max(0, options.busyTimeoutMs ?? 5000)}`,
    );
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db);
  } catch (error) {
    db.close();
    throw explainOpenError(path, error);
  }
  return new SessionStore(db, path);
}
