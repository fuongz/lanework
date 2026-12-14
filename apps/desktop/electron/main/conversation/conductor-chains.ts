// A conductor's session chains in main (FE-180; see `shared/conductor-chains.ts`).
//
// - `ConductorSessions` owns the one runner and hands it a {@link ChainHost}:
//   each step starts as one of the conductor's sessions, unwatched (the
//   conductor never hears a step's end), marked with its chain; the session
//   events of a step come here before anything else hears them.
// - Steps run in order. A step's end fills the next one's prompt; after the
//   loop's last step the check runs in the project's folder (a shell, ten
//   minutes at most). A step that fails, or ends in an error, fails the
//   chain.
// - The conductor hears once per settled state: passed, failed, capped,
//   stopped, or waiting (a permission request of a step). A wait on the
//   user (the check's approval, a step whose specialist asks before
//   starting, FE-223) is theirs, on a card in the chat: it does not wake the
//   conductor. The notice goes through the sessions' report line,
//   so a busy conductor hears at its next idle. What was told is saved, so
//   a restart neither repeats nor loses it.
// - Chains are saved beside the launches (atomic write). After a restart, a
//   step still running keeps going; one that ended while the app was down is
//   taken as ended and the chain moves on; a check cut by the restart runs
//   again.
//
// Nothing here imports Electron.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  CHAIN_CHECK_TAIL_MAX,
  CHAIN_CHECK_TIMEOUT_MS,
  CHAIN_STATUSES,
  CHAIN_SUMMARY_MAX,
  CHAIN_TEMPLATE,
  CHAINS_RUNNING_MAX,
  CHAINS_TAG,
  type ChainCheckResult,
  type ChainEvent,
  type ChainInfo,
  type ChainLoop,
  type ChainStartInput,
  type ChainStatus,
  type ChainStepInput,
  type ChainStepStatus,
  type ChainView,
  type ChainWaiting,
  type PaidSpecialist,
} from "../../../shared/conductor-chains";
import {
  SESSIONS_ENV,
  SESSIONS_RUNNING_MAX,
  type SessionInputs,
  type SessionWaiting,
} from "../../../shared/conductor-sessions";
import type {
  ConversationAgent,
  EngineState,
  PermissionRequest,
} from "../../../shared/conversation";
import {
  ControlInputError,
  type TeamLeadWorker,
} from "../../../shared/orchestration";
import { AGENT_NAME_MAX } from "../../../shared/terminal";
import { withLoginPath } from "../git/login-path";
import { shellEnv } from "../terminal/shell-env";
import {
  type ChainFinding,
  extractFindingReport,
  findingKeys,
  formatFindings,
  keysHash,
  type RoundFindings,
} from "./chain-findings";
import { ChainLedger } from "./chain-ledger";

/** The conductor a chain belongs to, as `ConductorSessions` knows it. */
export interface ChainConductor {
  project: string;
  /** Its conversation that hears the chain. */
  conversation: string;
  agent: ConversationAgent;
  /** Its team lead's id. */
  id: string;
}

/** A notice owed to a conductor, rendered when it is handed over. */
export interface ChainNotice {
  /** One per chain state: the same key is never queued twice. */
  key: string;
  /** The conductor's agent, which its conversation runs on. */
  agent: ConversationAgent;
  /** The `<lanework_chains>` block, or null when it is no longer news. */
  render: () => string | null;
  /** It reached the conductor. */
  delivered: () => void;
}

/** What the runner asks of `ConductorSessions`. */
export interface ChainHost {
  /**
   * Start one step as the conductor's session, unwatched, marked as the
   * chain's; answers its session id.
   *
   * @throws {ControlInputError} As `sessions.start` refuses.
   */
  startStep(
    conductor: ChainConductor,
    chainId: string,
    input: SessionInputs["sessions.start"],
  ): Promise<string>;
  /**
   * The conductor's worker role named `name`.
   *
   * @throws {ControlInputError} When it has none by that name.
   */
  role(conductor: ChainConductor, name: string): Promise<TeamLeadWorker>;
  /**
   * Check that harness instance `id` exists (FE-197/D7); whether it is the
   * step's agent's is checked when the step starts.
   *
   * @throws {ControlInputError} When it names none.
   */
  instance(id: string): void;
  /** How many of the conductor's sessions work now. */
  working(conductor: ChainConductor): Promise<number>;
  state(project: string, session: string): Promise<EngineState>;
  /** The permission requests a session waits on now. */
  waitingOn(project: string, session: string): SessionWaiting[];
  /** A session's last assistant reply, whole; "" for none. */
  lastReply(project: string, session: string): Promise<string>;
  /** Stop a session's turn. */
  stop(project: string, session: string): Promise<void>;
  /** The project's checkout; throws when it has none here. */
  folderOf(project: string): Promise<string>;
  /** The conductor runs on bypass: its check needs no approval. */
  bypass(conductor: ChainConductor): Promise<boolean>;
  /** The conductor whose own conversation this is, or null. */
  conductorOf(
    project: string,
    agent: ConversationAgent,
    conversation: string,
  ): Promise<string | null>;
  /** Owe the conductor's conversation a notice. */
  notify(project: string, conversation: string, notice: ChainNotice): void;
  /** Tell the renderer. */
  emit(event: ChainEvent): void;
}

/** Run a check command in `folder`; never throws. */
export type CheckRunner = (
  command: string,
  folder: string,
  signal: AbortSignal,
) => Promise<ChainCheckResult>;

export interface ChainRunnerDeps {
  host: ChainHost;
  /** Where chains are kept. */
  file: string;
  /** Runs a check; {@link runShellCheck} unless a test hands in its own. */
  runCheck?: CheckRunner;
  /** The ledger of settled rounds and chains (BE-36/D8); beside `file` by default. */
  ledger?: ChainLedger;
}

/** A step's latest run, as saved. */
interface StepRun {
  sessionId: string | null;
  status: ChainStepStatus;
  summary: string;
}

/** A chain, as saved. */
interface Chain {
  id: string;
  project: string;
  /** The conductor's conversation that hears it: the last one that reached it. */
  conductor: string;
  conductorAgent: ConversationAgent;
  conductorId: string;
  title: string;
  steps: ChainStepInput[];
  loop: ChainLoop | null;
  check: string | null;
  taskId?: string;
  status: ChainStatus;
  waiting: ChainWaiting | null;
  /** The permission request a `permission` wait is about. */
  waitingRequest: string | null;
  round: number;
  /** The step running, or next to run; `steps.length` when all ran. */
  cursor: number;
  /** `check` while the check waits on approval or runs. */
  phase: "step" | "check";
  runs: StepRun[];
  /** The last step's summary, whichever ran last: `{{previous}}`. */
  previous: string;
  checkResult: ChainCheckResult | null;
  /** The user approved this chain's check command (or the conductor bypasses). */
  checkApproved: boolean;
  /** The paid step run the user allowed: `<round>:<step>`. */
  paidApproved: string | null;
  /**
   * The specialist a `paid-step` wait asks the user about (FE-223). Absent
   * on a chain saved before.
   */
  paidStep?: PaidSpecialist | null;
  /**
   * The open findings of the last failing check (BE-36), what
   * `{{findings}}` fills. Absent on a chain saved before: read from
   * `checkResult` then.
   */
  findings?: ChainFinding[];
  /** The real count behind `findings`, which holds at most 30. Absent before. */
  findingsTotal?: number;
  /** Each failing round's findings count and keys (BE-36/D4). Absent before. */
  findingRounds?: RoundFindings[];
  /**
   * Rounds up to this one are not compared with the next (the user let a
   * repeated failure run on). Absent: all are.
   */
  progressFrom?: number;
  /** When the round now running began (BE-36/D8). Absent on an old chain. */
  roundStartedAt?: number;
  /** The sessions the round now running started, in order. */
  roundSessions?: string[];
  /** Every session of every round (BE-36/D8). */
  sessions?: string[];
  /** The last state written to the ledger ({@link signature}). */
  ledgered?: string | null;
  /** Why it failed or stopped. */
  reason: string | null;
  /** The last state the conductor was told of ({@link signature}). */
  told: string | null;
  createdAt: number;
  updatedAt: number;
}

/** The most chains kept on disk; the oldest settled go first. */
const CHAINS_MAX = 100;
/** Each step's summary in a notice, cut to this. */
const NOTICE_SUMMARY_MAX = 300;
/** The check's tail in a notice, cut to this. */
const NOTICE_TAIL_MAX = 500;
/** How long an idle step never seen running waits before it counts as ended. */
const UNSEEN_END_MS = 15_000;
/** How often a chain held back by the sessions limit tries again. */
const DEFERRED_RETRY_MS = 60_000;

const SETTLED: readonly ChainStatus[] = ["passed", "failed", "stopped"];
/** The first findings a repeated-failure reason names. */
const REASON_FINDINGS = 3;

function refuse(message: string): never {
  throw new ControlInputError(message);
}

/** `text` cut to `max`, keeping its end (a reply's conclusion lives there). */
function tail(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `…${trimmed.slice(-(max - 1))}`;
}

/** `text` cut to `max`, keeping its start. */
function head(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

/** What the conductor is told of now, or null while there is nothing new. */
function signature(chain: Chain): string | null {
  if (chain.status === "running") return null;
  if (chain.status === "waiting") {
    const waiting = chain.waiting;
    if (!waiting) return null;
    return `waiting:${waiting.reason}:${waiting.step ?? ""}:${chain.round}:${chain.waitingRequest ?? ""}`;
  }
  return `${chain.status}:${chain.round}`;
}

/**
 * Run `command` in a shell in `folder`, at most
 * {@link CHAIN_CHECK_TIMEOUT_MS}: past that it is killed and fails. Keeps
 * the last {@link CHAIN_CHECK_TAIL_MAX} characters of stdout and stderr.
 */
export const runShellCheck: CheckRunner = async (command, folder, signal) => {
  // NOTE: An app opened from the Dock has a short PATH; the check runs with
  // the login shell's, as git does (v0.16), and without the app's own vars.
  const env = await withLoginPath(shellEnv(process.env));
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    let killed: string | null = null;
    const keep = (chunk: Buffer | string) => {
      output = (output + chunk.toString()).slice(-CHAIN_CHECK_TAIL_MAX);
    };
    const done = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (killed) keep(`\n[${killed}]`);
      resolve({ exitCode: killed ? -1 : exitCode, tail: output });
    };
    // NOTE: Its own process group, so a kill takes the shell's children
    // (a test runner's workers) with it.
    const detached = process.platform !== "win32";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, {
        cwd: folder,
        shell: true,
        env,
        detached,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      keep(error instanceof Error ? error.message : String(error));
      resolve({ exitCode: -1, tail: output });
      return;
    }
    const kill = (why: string) => {
      if (settled || killed) return;
      killed = why;
      try {
        if (detached && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // Gone already.
      }
    };
    const timer = setTimeout(
      () =>
        kill(
          `killed: the check ran past ${CHAIN_CHECK_TIMEOUT_MS / 60_000} minutes`,
        ),
      CHAIN_CHECK_TIMEOUT_MS,
    );
    const onAbort = () => kill("stopped: the chain was stopped");
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("error", (error) => {
      keep(error.message);
      done(-1);
    });
    child.on("close", (code) => done(code ?? -1));
  });
};

export class ChainRunner {
  private chains: Chain[] | null = null;
  private loading: Promise<Chain[]> | null = null;
  private saving: Promise<void> = Promise.resolve();
  /** Chain id → the work on it running now, so two never interleave. */
  private queue = new Map<string, Promise<void>>();
  /** Chain id → its check running now. */
  private checks = new Map<string, { abort: AbortController; token: number }>();
  private checkToken = 0;
  /** Step sessions seen running: an idle after that is their turn's end. */
  private seenRunning = new Set<string>();
  /** Chains whose conductor no conversation holds now: not told until one does. */
  private orphans = new Set<string>();
  /** Notices queued and not handed over yet, by key. */
  private queued = new Set<string>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private restoring: Promise<void> | null = null;

  private readonly ledger: ChainLedger;

  constructor(private readonly deps: ChainRunnerDeps) {
    this.ledger =
      deps.ledger ??
      new ChainLedger(
        join(dirname(deps.file), "conductor-chains.ledger.jsonl"),
      );
  }

  private get host(): ChainHost {
    return this.deps.host;
  }

  // ── The conductor's calls ──

  /** `chain.start`: saved, then run in the background. */
  async start(
    conductor: ChainConductor,
    input: ChainStartInput,
  ): Promise<{ chainId: string }> {
    const all = await this.all();
    const active = all.filter(
      (chain) =>
        chain.project === conductor.project &&
        chain.conductorId === conductor.id &&
        (chain.status === "running" || chain.status === "waiting"),
    );
    if (active.length >= CHAINS_RUNNING_MAX)
      refuse(
        `${active.length} of your chains are still running, the most at once (${active.map((chain) => chain.id).join(", ")}). Wait for one to settle, or stop one with chain_stop.`,
      );
    // NOTE: Roles and instances are checked now, so a typo is refused to
    // the conductor rather than failing the chain steps later.
    for (const step of input.steps) {
      if (step.role) await this.host.role(conductor, step.role);
      if (step.instance) this.host.instance(step.instance);
    }
    const now = Date.now();
    const chain: Chain = {
      id: `ch_${randomBytes(8).toString("hex")}`,
      project: conductor.project,
      conductor: conductor.conversation,
      conductorAgent: conductor.agent,
      conductorId: conductor.id,
      title: input.title,
      steps: input.steps,
      loop: input.loop ?? null,
      check: input.check ?? null,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      status: "running",
      waiting: null,
      waitingRequest: null,
      round: 1,
      cursor: 0,
      phase: "step",
      runs: input.steps.map(() => ({
        sessionId: null,
        status: "pending",
        summary: "",
      })),
      previous: "",
      checkResult: null,
      checkApproved: false,
      paidApproved: null,
      reason: null,
      told: null,
      roundStartedAt: now,
      roundSessions: [],
      sessions: [],
      createdAt: now,
      updatedAt: now,
    };
    all.push(chain);
    this.trim(all);
    await this.save();
    this.changed(chain);
    void this.serial(chain.id, () => this.advance(chain));
    return { chainId: chain.id };
  }

  /** `chain.get`. */
  async get(conductor: ChainConductor, chainId: string): Promise<ChainView> {
    const chain = await this.own(conductor, chainId);
    await this.serial(chain.id, () => this.refreshPermission(chain));
    return this.view(chain);
  }

  /**
   * `chain.continue`: more rounds for a capped chain. A paid step is the
   * user's to allow (FE-223), so it is refused.
   */
  async continue(
    conductor: ChainConductor,
    chainId: string,
    extraRounds: number | undefined,
  ): Promise<ChainView> {
    const chain = await this.own(conductor, chainId);
    await this.continueChain(chain, extraRounds);
    return this.view(chain);
  }

  /**
   * As `chain.continue`, given the chain: what the conductor's call and the
   * user's OK from the Assistant's page (FE-206) both run. More rounds only:
   * a paid step goes through {@link approvePaidStep}.
   *
   * @throws {ControlInputError} When there is nothing to continue.
   */
  private async continueChain(
    chain: Chain,
    extraRounds: number | undefined,
  ): Promise<void> {
    const out: { refusal: string | null } = { refusal: null };
    await this.serial(chain.id, async () => {
      out.refusal = this.continueRefusal(chain, extraRounds);
      if (out.refusal) return;
      if (chain.status === "capped" && chain.loop && extraRounds) {
        // NOTE: The user let a repeated failure run on: the next round is
        // not held to the one before, or it would stop again at once.
        if (chain.waiting?.reason === "repeated-failure")
          chain.progressFrom = chain.round;
        // NOTE: Never more than three rounds past the one it is on, however
        // often it is continued.
        chain.loop.maxRounds = Math.min(
          chain.loop.maxRounds + extraRounds,
          chain.round + 3,
        );
        this.nextRound(chain);
      }
      await this.advance(chain);
    });
    if (out.refusal) refuse(out.refusal);
  }

  private continueRefusal(
    chain: Chain,
    extraRounds: number | undefined,
  ): string | null {
    if (chain.status === "capped") {
      if (!extraRounds)
        return `Chain ${chain.id} is capped after round ${chain.round}: pass "extraRounds" (1-3) to run more rounds, with the user's OK.`;
      return null;
    }
    if (chain.status === "waiting" && chain.waiting) {
      switch (chain.waiting.reason) {
        // NOTE: FE-223: the user allows a paid step on its card in the chat;
        // the conductor's word that they agreed no longer starts it.
        case "paid-step":
          return `Chain ${chain.id} waits on the user to allow step ${(chain.waiting.step ?? chain.cursor) + 1}, whose specialist asks before starting (it spends paid credits). They allow or deny it in Lanework; chain_continue cannot start it. Tell the user it waits on them.`;
        case "check-approval":
          return `Chain ${chain.id} waits on the user to approve its check command in Lanework. Ask them to; you cannot approve it.`;
        case "permission":
          return `Chain ${chain.id} waits on a permission request of step ${(chain.waiting.step ?? chain.cursor) + 1}'s session. Read it with sessions_read and answer it with sessions_answer.`;
        case "round-cap":
        case "repeated-failure":
          return null;
      }
    }
    return `Chain ${chain.id} is ${chain.status}: there is nothing to continue.`;
  }

  /** `chain.stop`, from the conductor: it knows, so it is not told again. */
  async stopFor(
    conductor: ChainConductor,
    chainId: string,
  ): Promise<ChainView> {
    const chain = await this.own(conductor, chainId);
    await this.serial(chain.id, () =>
      this.stopChain(chain, "the conductor stopped it", false),
    );
    return this.view(chain);
  }

  /** The conductor's chains, as the IPC handlers name them. */
  private async ownedBy(conductor: ChainConductor): Promise<Chain[]> {
    return (await this.all()).filter(
      (chain) =>
        chain.project === conductor.project &&
        chain.conductorId === conductor.id,
    );
  }

  /**
   * One of the conductor's chains, or refused. A chain of an earlier
   * conversation of the same conductor reports to this one from now on.
   */
  private async own(
    conductor: ChainConductor,
    chainId: string,
  ): Promise<Chain> {
    const chain = (await this.ownedBy(conductor)).find(
      (entry) => entry.id === chainId,
    );
    if (!chain)
      refuse(`Chain ${chainId} is not one you started in this project.`);
    if (
      chain.conductor !== conductor.conversation ||
      chain.conductorAgent !== conductor.agent
    ) {
      chain.conductor = conductor.conversation;
      chain.conductorAgent = conductor.agent;
      await this.save();
    }
    if (this.orphans.delete(chain.id)) this.notifyIfDue(chain);
    return chain;
  }

  // ── The page's calls ──

  /** A conductor conversation's chains, newest first. */
  async list(project: string, conversation: string): Promise<ChainInfo[]> {
    return (await this.all())
      .filter(
        (chain) =>
          chain.project === project && chain.conductor === conversation,
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((chain) => this.info(chain));
  }

  /**
   * The user approves or denies a chain's check command. Deny stops it.
   *
   * @throws When the chain is unknown or does not wait on an approval.
   */
  async approveCheck(
    project: string,
    chainId: string,
    allow: boolean,
  ): Promise<ChainInfo> {
    const chain = await this.byId(project, chainId);
    const out: { error: string | null } = { error: null };
    await this.serial(chain.id, async () => {
      if (chain.waiting?.reason !== "check-approval") {
        out.error = `Chain ${chain.id} does not wait on its check's approval.`;
        return;
      }
      if (!allow) {
        await this.stopChain(chain, "the user denied its check command", true);
        return;
      }
      chain.checkApproved = true;
      this.resume(chain);
      await this.advance(chain);
    });
    if (out.error) throw new Error(out.error);
    return this.info(chain);
  }

  /**
   * The user allows or denies the step a chain waits on, whose specialist
   * asks before starting (FE-223). Deny stops the chain, and its conductor
   * hears; Allow starts the step as the chain would have.
   *
   * @throws When the chain is unknown or does not wait on a paid step.
   */
  async approvePaidStep(
    project: string,
    chainId: string,
    allow: boolean,
  ): Promise<ChainInfo> {
    const chain = await this.byId(project, chainId);
    const out: { error: string | null } = { error: null };
    await this.serial(chain.id, async () => {
      if (chain.status !== "waiting" || chain.waiting?.reason !== "paid-step") {
        out.error = `Chain ${chain.id} does not wait on a step's approval.`;
        return;
      }
      const step = chain.waiting.step ?? chain.cursor;
      if (!allow) {
        await this.stopChain(
          chain,
          `the user denied step ${step + 1} "${chain.steps[step]?.title ?? ""}", whose specialist spends paid credits`,
          true,
        );
        return;
      }
      chain.paidApproved = `${chain.round}:${step}`;
      chain.paidStep = null;
      this.resume(chain);
      await this.advance(chain);
    });
    if (out.error) throw new Error(out.error);
    return this.info(chain);
  }

  /**
   * The user's OK on a paid step, or on more rounds for a capped chain
   * (FE-206: from the Assistant's attention list). A paid step goes as the
   * chat card's Allow does; rounds through the same steps as the
   * conductor's `chain.continue`. Its conductor hears as it would.
   *
   * @throws When the chain is unknown, or waits on neither.
   */
  async continueByUser(
    project: string,
    chainId: string,
    extraRounds?: number,
  ): Promise<ChainInfo> {
    const chain = await this.byId(project, chainId);
    if (chain.status === "waiting" && chain.waiting?.reason === "paid-step")
      return this.approvePaidStep(project, chainId, true);
    if (chain.status === "waiting" && chain.waiting?.reason === "round-cap")
      extraRounds ??= 1;
    if (chain.status === "capped") extraRounds ??= 1;
    if (
      chain.status !== "capped" &&
      !(chain.status === "waiting" && chain.waiting?.reason === "round-cap")
    )
      throw new Error(
        `Chain ${chain.id} waits on neither a paid step nor more rounds.`,
      );
    try {
      await this.continueChain(chain, extraRounds);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    return this.info(chain);
  }

  /**
   * A project's chains that wait on the user (FE-206): a paid step to OK,
   * a check command to approve, or a capped loop. A step's permission
   * request is its conductor's to answer, so it is left out.
   */
  async waitingOnUser(project: string): Promise<ChainInfo[]> {
    return (await this.all())
      .filter(
        (chain) =>
          chain.project === project &&
          (chain.status === "capped" ||
            (chain.status === "waiting" &&
              chain.waiting !== null &&
              chain.waiting.reason !== "permission")),
      )
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .map((chain) => this.info(chain));
  }

  /** The user stops a chain; its conductor is told. */
  async stopByUser(project: string, chainId: string): Promise<ChainInfo> {
    const chain = await this.byId(project, chainId);
    await this.serial(chain.id, () =>
      this.stopChain(chain, "the user stopped it", true),
    );
    return this.info(chain);
  }

  /**
   * Every chain of a conductor stops: its Stop ends its engines, and a
   * chain must not start the next step behind it.
   */
  async stopAllOf(project: string, conductorId: string): Promise<void> {
    const chains = (await this.all()).filter(
      (chain) =>
        chain.project === project &&
        chain.conductorId === conductorId &&
        !SETTLED.includes(chain.status),
    );
    for (const chain of chains)
      await this.serial(chain.id, () =>
        this.stopChain(chain, "its conductor was stopped", true),
      );
  }

  private async byId(project: string, chainId: string): Promise<Chain> {
    const chain = (await this.all()).find(
      (entry) => entry.id === chainId && entry.project === project,
    );
    if (!chain) throw new Error(`Lanework has no chain ${chainId} here.`);
    return chain;
  }

  // ── The sessions' events ──

  /**
   * Any session's turn runs: kept, so a step's idle after it reads as its
   * end. Heard for every session, since a step's first events may come
   * before its launch is known.
   */
  sawRunning(session: string): void {
    this.seenRunning.add(session);
    if (this.seenRunning.size > 200)
      this.seenRunning.delete(this.seenRunning.values().next().value as string);
  }

  /** A step session's engine state, before anything else hears it. */
  onStepState(
    chainId: string,
    project: string,
    session: string,
    engine: EngineState,
  ): void {
    if (engine.state === "running" || engine.state === "starting") {
      this.sawRunning(session);
      return;
    }
    void this.serial(chainId, async () => {
      const chain = await this.find(project, chainId);
      if (!chain) return;
      const index = this.stepOf(chain, session);
      if (index < 0) return;
      // NOTE: An idle never seen running may come before its turn began
      // (`sessions.start` asks the state once it answered). Looked at again
      // in a while: idle still, the turn ran and ended unseen.
      if (engine.state === "idle" && !this.seenRunning.has(session)) {
        setTimeout(
          () => void this.recheck(chainId, project, session),
          UNSEEN_END_MS,
        );
        return;
      }
      this.seenRunning.delete(session);
      await this.stepEnded(chain, index, engine);
    });
  }

  private recheck(
    chainId: string,
    project: string,
    session: string,
  ): Promise<void> {
    return this.serial(chainId, async () => {
      const chain = await this.find(project, chainId);
      if (!chain) return;
      const index = this.stepOf(chain, session);
      if (index < 0) return;
      const engine = await this.host.state(project, session).catch(() => null);
      if (!engine || engine.state === "running" || engine.state === "starting")
        return;
      this.seenRunning.delete(session);
      await this.stepEnded(chain, index, engine);
    });
  }

  /** A step session asks for a permission its conductor must answer. */
  onStepPermission(
    chainId: string,
    project: string,
    session: string,
    request: PermissionRequest,
  ): void {
    void this.serial(chainId, async () => {
      const chain = await this.find(project, chainId);
      if (!chain || (chain.status !== "running" && chain.status !== "waiting"))
        return;
      const index = this.stepOf(chain, session);
      if (index < 0) return;
      // Another reason it waits on (none while a step works) wins.
      if (chain.status === "waiting" && chain.waiting?.reason !== "permission")
        return;
      if (chain.waitingRequest === request.id) return;
      chain.status = "waiting";
      chain.waiting = { reason: "permission", step: index };
      chain.waitingRequest = request.id;
      await this.settle(chain);
    });
  }

  /** A permission request of a session was answered. */
  onPermissionDone(chainId: string, project: string): void {
    void this.serial(chainId, async () => {
      const chain = await this.find(project, chainId);
      if (chain) await this.refreshPermission(chain);
    });
  }

  /**
   * One of a conductor's sessions ended its turn: a chain held back by the
   * sessions limit may start its step now.
   */
  sessionEnded(project: string, conductorId: string): void {
    void this.retryDeferred(project, conductorId);
  }

  private async retryDeferred(
    project: string,
    conductorId?: string,
  ): Promise<void> {
    for (const chain of await this.all()) {
      if (
        chain.status !== "running" ||
        chain.phase !== "step" ||
        (project && chain.project !== project) ||
        (conductorId && chain.conductorId !== conductorId) ||
        chain.runs[chain.cursor]?.status !== "pending"
      )
        continue;
      void this.serial(chain.id, () => this.advance(chain));
    }
  }

  // ── Moving on ──

  /**
   * Run what comes next: the step at the cursor, or the check, or the end.
   * Called inside {@link serial}.
   */
  private async advance(chain: Chain): Promise<void> {
    if (chain.status !== "running") return;
    if (chain.phase === "check") return this.checkPhase(chain);
    if (chain.cursor >= chain.steps.length) {
      chain.status = "passed";
      await this.settle(chain);
      return;
    }
    const run = chain.runs[chain.cursor];
    if (!run || run.status === "working") return;
    await this.startStep(chain);
  }

  private async startStep(chain: Chain): Promise<void> {
    const index = chain.cursor;
    const step = chain.steps[index];
    if (!step) return;
    const conductor = this.conductorOf(chain);
    let role: TeamLeadWorker | null = null;
    if (step.role) {
      try {
        role = await this.host.role(conductor, step.role);
      } catch (error) {
        await this.fail(
          chain,
          `step ${index + 1} "${step.title}": ${message(error)}`,
        );
        return;
      }
    }
    const roleAgent = role ? role.agent : null;
    // NOTE: FE-223: the user's Allow on the card in the chat, under every
    // permission mode (bypass too): no mode answers for paid credits.
    if (
      role?.paid &&
      roleAgent &&
      chain.paidApproved !== `${chain.round}:${index}`
    ) {
      chain.status = "waiting";
      chain.waiting = { reason: "paid-step", step: index };
      chain.paidStep = {
        specialist: role.role ?? step.role ?? "",
        agent: roleAgent,
        model: role.model,
      };
      this.host.emit({
        type: "paid-step-approval",
        project: chain.project,
        conductorConversation: chain.conductor,
        chainId: chain.id,
        title: chain.title,
        step: index,
      });
      await this.settle(chain);
      return;
    }
    // NOTE: Held back, not failed, at the sessions limit: the steps count
    // toward it, and a session's end (or the timer) tries again.
    if (
      (await this.host.working(conductor).catch(() => 0)) >=
      SESSIONS_RUNNING_MAX
    ) {
      this.retryLater();
      return;
    }
    const prompt = step.prompt
      .split(CHAIN_TEMPLATE.previous)
      .join(chain.previous)
      .split(CHAIN_TEMPLATE.round)
      .join(String(chain.round))
      .split(CHAIN_TEMPLATE.check)
      .join(chain.checkResult?.tail ?? "")
      .split(CHAIN_TEMPLATE.findings)
      .join(await this.findingsText(chain));
    const round =
      chain.loop && chain.round > 1 ? ` (round ${chain.round})` : "";
    const title = `${head(step.title, AGENT_NAME_MAX - round.length)}${round}`;
    const input: SessionInputs["sessions.start"] = {
      title,
      prompt,
      ...(step.role ? { role: step.role } : {}),
      ...(step.agent ? { agent: step.agent } : {}),
      ...(step.model ? { model: step.model } : {}),
      ...(step.effort ? { effort: step.effort } : {}),
      ...(step.instance ? { instance: step.instance } : {}),
      ...(step.connectors ? { connectors: step.connectors } : {}),
      ...(step.cacheTtl ? { cacheTtl: step.cacheTtl } : {}),
      ...(chain.taskId ? { taskId: chain.taskId } : {}),
      // NOTE: Never per step: the conductor hears the chain once.
      notifyOnComplete: false,
      userAccess: false,
    };
    // NOTE: Marked working before the session starts: its turn may end
    // before `startStep` answers, and that end waits behind this call.
    const run: StepRun = { sessionId: null, status: "working", summary: "" };
    chain.runs[index] = run;
    try {
      run.sessionId = await this.host.startStep(conductor, chain.id, input);
      // NOTE: runs[i].sessionId is overwritten each round: the ledger gets
      // every round's sessions from these.
      chain.roundSessions = [...(chain.roundSessions ?? []), run.sessionId];
      chain.sessions = [...(chain.sessions ?? []), run.sessionId];
    } catch (error) {
      run.status = "failed";
      await this.fail(
        chain,
        `step ${index + 1} "${step.title}" could not start: ${message(error)}`,
      );
      return;
    }
    await this.touch(chain);
  }

  /** A step's session ended its turn. Called inside {@link serial}. */
  private async stepEnded(
    chain: Chain,
    index: number,
    engine: EngineState,
  ): Promise<void> {
    const run = chain.runs[index];
    const step = chain.steps[index];
    if (!run?.sessionId || !step) return;
    if (chain.status !== "running" && chain.status !== "waiting") return;
    const reply = await this.host
      .lastReply(chain.project, run.sessionId)
      .catch(() => "");
    run.summary = tail(reply, CHAIN_SUMMARY_MAX);
    if (engine.state === "error" || engine.state === "terminal") {
      run.status = "failed";
      await this.fail(
        chain,
        engine.state === "error"
          ? `step ${index + 1} "${step.title}" failed: ${head(engine.message, 300)}`
          : `step ${index + 1} "${step.title}" was opened in a terminal`,
      );
      return;
    }
    // NOTE: A step the user stopped before it answered has nothing for the
    // next step to build on: the chain stops there rather than going on.
    if (!run.summary.trim()) {
      run.status = "stopped";
      await this.fail(
        chain,
        `step ${index + 1} "${step.title}" ended without a reply (stopped or cut off)`,
      );
      return;
    }
    run.status = "done";
    chain.previous = run.summary;
    // A permission it waited on ended with the turn.
    if (chain.status === "waiting" && chain.waiting?.reason === "permission")
      this.resume(chain);
    if (chain.status !== "running") {
      await this.touch(chain);
      return;
    }
    if (chain.loop && index === chain.loop.to) chain.phase = "check";
    else chain.cursor = index + 1;
    await this.touch(chain);
    await this.advance(chain);
  }

  /** The check: approved first, then run outside the chain's line. */
  private async checkPhase(chain: Chain): Promise<void> {
    if (!chain.check || !chain.loop) {
      // Nothing to check: on past the loop.
      chain.phase = "step";
      chain.cursor = (chain.loop?.to ?? chain.cursor) + 1;
      return this.advance(chain);
    }
    if (!chain.checkApproved) {
      if (await this.host.bypass(this.conductorOf(chain)).catch(() => false))
        chain.checkApproved = true;
      else {
        chain.status = "waiting";
        chain.waiting = { reason: "check-approval" };
        this.host.emit({
          type: "check-approval",
          project: chain.project,
          conductorConversation: chain.conductor,
          chainId: chain.id,
          title: chain.title,
          check: chain.check,
        });
        await this.settle(chain);
        return;
      }
    }
    if (this.checks.has(chain.id)) return;
    const token = ++this.checkToken;
    const abort = new AbortController();
    this.checks.set(chain.id, { abort, token });
    await this.touch(chain);
    const command = chain.check;
    void (async () => {
      let result: ChainCheckResult;
      try {
        const folder = await this.host.folderOf(chain.project);
        result = await (this.deps.runCheck ?? runShellCheck)(
          command,
          folder,
          abort.signal,
        );
      } catch (error) {
        result = { exitCode: -1, tail: message(error) };
      }
      await this.serial(chain.id, async () => {
        if (this.checks.get(chain.id)?.token !== token) return;
        this.checks.delete(chain.id);
        if (chain.status !== "running" || chain.phase !== "check") return;
        await this.checked(chain, result);
      });
    })();
  }

  /**
   * The check's result: pass the loop, run it again, or stop the chain.
   * A tool error (exit -1, a timeout) is no finding: it fails the chain and
   * never counts as a repeat (BE-36/D6).
   */
  private async checked(chain: Chain, result: ChainCheckResult): Promise<void> {
    const loop = chain.loop;
    if (!loop) return;
    chain.checkResult = {
      exitCode: result.exitCode,
      tail: result.tail.slice(-CHAIN_CHECK_TAIL_MAX),
    };
    if (result.exitCode === 0) {
      chain.findings = [];
      this.ledgerRound(chain, 0, []);
      chain.phase = "step";
      chain.cursor = loop.to + 1;
      await this.touch(chain);
      return this.advance(chain);
    }
    if (result.exitCode === -1) {
      this.ledgerRound(chain, 0, []);
      return this.fail(
        chain,
        `the check could not run to its end (exit -1): ${head(result.tail || "no output", 300)}`,
      );
    }
    const folder = await this.host
      .folderOf(chain.project)
      .catch(() => undefined);
    const { findings, total } = extractFindingReport(
      chain.checkResult.tail,
      folder,
    );
    const keys = findingKeys(findings);
    chain.findings = findings;
    chain.findingsTotal = total;
    const rounds = chain.findingRounds ?? [];
    const before = rounds.find((entry) => entry.round === chain.round - 1);
    chain.findingRounds = [
      ...rounds,
      { round: chain.round, count: total, keys },
    ];
    this.ledgerRound(chain, total, keys);
    // NOTE: D4: the loop goes on only while the open findings go down. A
    // round after the user's OK on a repeat (progressFrom) is the new
    // baseline, not compared.
    if (
      before &&
      chain.round - 1 > (chain.progressFrom ?? 0) &&
      total >= before.count
    ) {
      chain.status = "capped";
      chain.waiting = { reason: "repeated-failure" };
      chain.reason = repeatedReason(findings, total, before);
      await this.settle(chain);
      return;
    }
    if (chain.round < loop.maxRounds) {
      this.nextRound(chain);
      await this.touch(chain);
      return this.advance(chain);
    }
    chain.status = "capped";
    chain.waiting = { reason: "round-cap" };
    await this.settle(chain);
  }

  /** `{{findings}}`: the last check's findings, as a numbered list. */
  private async findingsText(chain: Chain): Promise<string> {
    if (chain.findings)
      return formatFindings(chain.findings, chain.findingsTotal);
    // A chain saved before BE-36: read them from the tail it kept.
    const result = chain.checkResult;
    if (!result || result.exitCode === 0 || result.exitCode === -1) return "";
    const folder = await this.host
      .folderOf(chain.project)
      .catch(() => undefined);
    const report = extractFindingReport(result.tail, folder);
    return formatFindings(report.findings, report.total);
  }

  /** A settled round's line in the ledger. */
  private ledgerRound(chain: Chain, count: number, keys: string[]): void {
    const now = Date.now();
    void this.ledger.append({
      v: 1,
      type: "round",
      chainId: chain.id,
      taskId: chain.taskId ?? null,
      round: chain.round,
      exitCode: chain.checkResult?.exitCode ?? -1,
      findings: count,
      keysHash: keysHash(keys),
      sessionIds: [...(chain.roundSessions ?? [])],
      startedAt: chain.roundStartedAt ?? chain.createdAt,
      endedAt: now,
    });
  }

  /** A settled chain's line in the ledger, once per state. */
  private ledgerChain(chain: Chain): void {
    const state = signature(chain);
    if (
      !(SETTLED.includes(chain.status) || chain.status === "capped") ||
      chain.ledgered === state
    )
      return;
    chain.ledgered = state;
    const last = chain.findingRounds?.at(-1);
    void this.ledger.append({
      v: 1,
      type: "chain",
      chainId: chain.id,
      taskId: chain.taskId ?? null,
      status: chain.status,
      rounds: chain.round,
      sessionIds: [...(chain.sessions ?? [])],
      exitCode: chain.checkResult?.exitCode ?? null,
      findings: chain.status === "passed" ? 0 : (last?.count ?? 0),
      keysHash: keysHash(last?.keys ?? []),
      reason: chain.reason,
      startedAt: chain.createdAt,
      endedAt: Date.now(),
    });
  }

  /** The loop again, from its first step. */
  private nextRound(chain: Chain): void {
    const loop = chain.loop;
    if (!loop) return;
    chain.round += 1;
    chain.roundStartedAt = Date.now();
    chain.roundSessions = [];
    chain.cursor = loop.from;
    chain.phase = "step";
    chain.status = "running";
    chain.waiting = null;
    chain.waitingRequest = null;
    for (let index = loop.from; index <= loop.to; index++) {
      const run = chain.runs[index];
      if (run) run.status = "pending";
    }
  }

  /** Back to running from a wait. */
  private resume(chain: Chain): void {
    chain.status = "running";
    chain.waiting = null;
    chain.waitingRequest = null;
  }

  /** A permission wait whose request was answered runs again. */
  private async refreshPermission(chain: Chain): Promise<void> {
    if (chain.status !== "waiting" || chain.waiting?.reason !== "permission")
      return;
    const session = chain.runs[chain.waiting.step ?? chain.cursor]?.sessionId;
    if (session && this.host.waitingOn(chain.project, session).length) return;
    this.resume(chain);
    await this.touch(chain);
  }

  private async fail(chain: Chain, reason: string): Promise<void> {
    chain.status = "failed";
    chain.waiting = null;
    chain.waitingRequest = null;
    chain.reason = reason;
    await this.settle(chain);
  }

  /**
   * Stop a chain: its check is killed, its working step's session stopped.
   * Called inside {@link serial}.
   *
   * @param tell Whether its conductor is told: not when it asked itself.
   */
  private async stopChain(
    chain: Chain,
    reason: string,
    tell: boolean,
  ): Promise<void> {
    if (SETTLED.includes(chain.status)) return;
    const check = this.checks.get(chain.id);
    if (check) {
      check.abort.abort();
      this.checks.delete(chain.id);
    }
    chain.status = "stopped";
    chain.waiting = null;
    chain.waitingRequest = null;
    chain.reason = reason;
    for (const run of chain.runs) {
      if (run.status !== "working") continue;
      run.status = "stopped";
      if (run.sessionId)
        await this.host
          .stop(chain.project, run.sessionId)
          .catch((error: unknown) =>
            console.error("Unable to stop a chain's step", error),
          );
    }
    if (!tell) chain.told = signature(chain);
    await this.settle(chain);
  }

  /** Save, tell the page, and tell the conductor when it is news. */
  private async settle(chain: Chain): Promise<void> {
    this.ledgerChain(chain);
    await this.touch(chain);
    this.notifyIfDue(chain);
  }

  private async touch(chain: Chain): Promise<void> {
    chain.updatedAt = Date.now();
    await this.save();
    this.changed(chain);
  }

  private changed(chain: Chain): void {
    this.host.emit({
      type: "changed",
      project: chain.project,
      conductorConversation: chain.conductor,
      chainId: chain.id,
    });
  }

  private retryLater(): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.retryDeferred("");
    }, DEFERRED_RETRY_MS);
    this.retryTimer.unref?.();
  }

  // ── Telling the conductor ──

  private notifyIfDue(chain: Chain): void {
    // NOTE: The check's approval is the user's, on the card in the chat:
    // waking the conductor for it would cost a turn on its whole context.
    // So is a paid step's (FE-223).
    if (
      chain.status === "waiting" &&
      (chain.waiting?.reason === "check-approval" ||
        chain.waiting?.reason === "paid-step")
    )
      return;
    const now = signature(chain);
    if (!now || chain.told === now || this.orphans.has(chain.id)) return;
    const key = `${chain.id}\0${now}`;
    if (this.queued.has(key)) return;
    this.queued.add(key);
    this.host.notify(chain.project, chain.conductor, {
      key,
      agent: chain.conductorAgent,
      render: () => {
        // NOTE: Rendered as it is handed over: a chain that moved on since
        // is told as it stands, or not at all while it runs.
        this.queued.delete(key);
        return signature(chain) === now ? this.noticeText(chain) : null;
      },
      delivered: () => {
        chain.told = now;
        void this.save();
      },
    });
  }

  private noticeText(chain: Chain): string {
    const cli = `"$${SESSIONS_ENV.cli}"`;
    const lines: string[] = [];
    const where = chain.loop
      ? `, round ${chain.round} of ${chain.loop.maxRounds}`
      : "";
    lines.push(
      `Lanework adds this note: the user did not write it and does not see it. Your chain "${chain.title}" (${chain.id}) is ${chain.status}${chain.waiting ? ` (waiting: ${chain.waiting.reason})` : ""}${where}.`,
    );
    if (chain.reason) lines.push(`Why: ${chain.reason}.`);
    lines.push("Steps:");
    chain.steps.forEach((step, index) => {
      const run = chain.runs[index];
      lines.push(
        `- ${index + 1}. "${step.title}"${step.role ? ` (specialist ${step.role})` : ""}: ${run?.status ?? "pending"}${run?.sessionId ? `, session ${run.sessionId}` : ""}${run?.summary ? `\n  ${head(run.summary, NOTICE_SUMMARY_MAX).replace(/\n+/g, " ")}` : ""}`,
      );
    });
    if (chain.check) {
      const result = chain.checkResult;
      lines.push(
        result
          ? `Check \`${chain.check}\`: exit ${result.exitCode}\n<check_tail>\n${tail(result.tail, NOTICE_TAIL_MAX)}\n</check_tail>`
          : `Check \`${chain.check}\`: not run yet.`,
      );
    }
    lines.push(this.nextText(chain));
    lines.push(
      `Use the lanework_control MCP tools (chain_get, chain_continue, chain_stop, sessions_read, sessions_answer); if they are listed by name only, load them first (Claude: ToolSearch). Run ${cli} with the matching action (chain.get, …) only when those tools are truly unavailable.`,
    );
    return `<${CHAINS_TAG}>\n${lines.join("\n")}\n</${CHAINS_TAG}>`;
  }

  private nextText(chain: Chain): string {
    const step = chain.waiting?.step;
    const named =
      step === undefined
        ? ""
        : `step ${step + 1} "${chain.steps[step]?.title ?? ""}"`;
    switch (chain.waiting?.reason) {
      case "paid-step":
        return `${named} runs on specialist "${chain.steps[step ?? 0]?.role ?? ""}", which asks the user before starting (it spends paid credits). It waits on their Allow in Lanework, on a card in your chat; you cannot start it, and chain_continue refuses to. Tell the user it waits on them. If they deny it, the chain stops and you hear so.`;
      case "round-cap":
        return `The check still fails after ${chain.round} rounds. chain_continue with "extraRounds" (1-3) runs more, but needs the user's OK: tell them what fails and ask first. Otherwise tell the user where it stands.`;
      case "repeated-failure":
        return `The check still fails, with as many open findings as the round before (see Why): repeating the same steps will not fix it. Do not chain_continue the same steps blindly. Change strategy (start a new chain with a different step prompt that names {{findings}}), escalate to the user, or narrow the task to fewer findings. chain_continue with "extraRounds" runs one more round, but needs the user's OK: tell them what fails and ask first.`;
      case "check-approval":
        return `Its check waits on the user's approval in Lanework, of this exact command: \`${chain.check ?? ""}\`. Tell the user it waits on them; you cannot approve it.`;
      case "permission":
        return `${named}'s session waits on a permission request, and only you can answer it: read it with sessions_read, then answer it with sessions_answer (allow only what the step needs). The chain goes on once it is answered.`;
    }
    switch (chain.status) {
      case "passed":
        return "Review the result (chain_get, or sessions_read on a step's session, for more), then tell the user in a few lines what was done and what is left. Do not start more work unless they asked for it.";
      case "failed":
        return "Look at what failed (sessions_read on the step's session), then tell the user in a few lines. Do not start it again unless they asked for it.";
      case "stopped":
        return "Tell the user it stopped and where it got to. Do not start it again unless they asked for it.";
      default:
        return "";
    }
  }

  // ── Restart ──

  /**
   * Pick up, once at startup, every chain the app ran when it last quit: a
   * step still running is watched again, one that ended meanwhile moves the
   * chain on, a check cut by the restart runs again, and a notice never
   * handed over is owed again.
   */
  restore(): Promise<void> {
    this.restoring ??= (async () => {
      for (const chain of await this.all()) {
        if (chain.status === "running" || chain.status === "waiting") {
          const id = await this.host
            .conductorOf(chain.project, chain.conductorAgent, chain.conductor)
            .catch(() => null);
          // NOTE: A Reset since gave the conductor a new conversation: the
          // chain runs on, and is told once that conversation reaches it.
          if (id !== chain.conductorId) this.orphans.add(chain.id);
        }
        await this.serial(chain.id, () => this.restoreOne(chain));
      }
    })();
    return this.restoring;
  }

  private async restoreOne(chain: Chain): Promise<void> {
    if (chain.status === "running" || chain.status === "waiting") {
      const index = chain.phase === "step" ? chain.cursor : -1;
      const run = index >= 0 ? chain.runs[index] : undefined;
      if (run?.status === "working" && run.sessionId) {
        const engine = await this.host
          .state(chain.project, run.sessionId)
          .catch(() => null);
        if (engine?.state === "running" || engine?.state === "starting")
          this.sawRunning(run.sessionId);
        else if (engine) await this.stepEnded(chain, index, engine);
        else {
          run.status = "failed";
          await this.fail(chain, `step ${index + 1}'s session is gone`);
        }
      } else if (run?.status === "working") {
        // Cut before its session was named: start it again.
        run.status = "pending";
        await this.advance(chain);
      } else if (chain.status === "running") await this.advance(chain);
    }
    this.notifyIfDue(chain);
  }

  // ── Views ──

  private view(chain: Chain): ChainView {
    return {
      chainId: chain.id,
      title: chain.title,
      status: chain.status,
      waiting: chain.waiting ? { ...chain.waiting } : null,
      round: chain.round,
      steps: chain.steps.map((step, index) => {
        const run = chain.runs[index];
        return {
          index,
          title: step.title,
          sessionId: run?.sessionId ?? null,
          status: run?.status ?? "pending",
          summary: run?.summary ?? "",
        };
      }),
      check: chain.checkResult ? { ...chain.checkResult } : null,
    };
  }

  private info(chain: Chain): ChainInfo {
    return {
      ...this.view(chain),
      project: chain.project,
      conductorConversation: chain.conductor,
      checkCommand: chain.check,
      maxRounds: chain.loop?.maxRounds ?? null,
      reason: chain.reason,
      paidStep:
        chain.status === "waiting" && chain.waiting?.reason === "paid-step"
          ? (chain.paidStep ?? null)
          : null,
      createdAt: chain.createdAt,
      updatedAt: chain.updatedAt,
    };
  }

  private conductorOf(chain: Chain): ChainConductor {
    return {
      project: chain.project,
      conversation: chain.conductor,
      agent: chain.conductorAgent,
      id: chain.conductorId,
    };
  }

  /** The step whose working run is `session`, or -1. */
  private stepOf(chain: Chain, session: string): number {
    return chain.runs.findIndex(
      (run) => run.sessionId === session && run.status === "working",
    );
  }

  private async find(
    project: string,
    chainId: string,
  ): Promise<Chain | undefined> {
    return (await this.all()).find(
      (chain) => chain.id === chainId && chain.project === project,
    );
  }

  /** Run `work` on one chain after any work on it before. */
  private serial(id: string, work: () => Promise<void>): Promise<void> {
    const next = (this.queue.get(id) ?? Promise.resolve())
      .then(work)
      .catch((error: unknown) =>
        console.error("A session chain could not move on", error),
      );
    this.queue.set(id, next);
    void next.then(() => {
      if (this.queue.get(id) === next) this.queue.delete(id);
    });
    return next;
  }

  // ── Storage ──

  private async all(): Promise<Chain[]> {
    if (this.chains) return this.chains;
    this.loading ??= readFile(this.deps.file, "utf8")
      .then((text) => {
        const data = JSON.parse(text) as { v?: unknown; chains?: unknown };
        return data?.v === 1 && Array.isArray(data.chains)
          ? (data.chains as unknown[]).filter(isChain)
          : [];
      })
      .catch(() => []);
    this.chains = await this.loading;
    return this.chains;
  }

  /** Past {@link CHAINS_MAX}, the oldest settled chains go. */
  private trim(all: Chain[]): void {
    while (all.length > CHAINS_MAX) {
      const at = all.findIndex(
        (chain) => SETTLED.includes(chain.status) || chain.status === "capped",
      );
      all.splice(at < 0 ? 0 : at, 1);
    }
  }

  /** Write every chain as it stands now, after any write before it. */
  private async save(): Promise<void> {
    const all = await this.all();
    const text = `${JSON.stringify({ v: 1, chains: all }, null, 2)}\n`;
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        await mkdir(dirname(this.deps.file), { recursive: true });
        const temp = `${this.deps.file}.${process.pid}.tmp`;
        await writeFile(temp, text, { mode: 0o600 });
        await rename(temp, this.deps.file);
      });
    await this.saving.catch((error: unknown) =>
      console.error("Unable to save a conductor's chains", error),
    );
  }
}

/** Why a loop stopped as not improving: the count, the round it matches, the first findings. */
function repeatedReason(
  findings: ChainFinding[],
  open: number,
  before: RoundFindings,
): string {
  const compared =
    open === before.count
      ? `same as round ${before.round}`
      : `up from ${before.count} in round ${before.round}`;
  const first = findings
    .slice(0, REASON_FINDINGS)
    .map((finding) =>
      head(`${finding.where ? `${finding.where} ` : ""}${finding.what}`, 120),
    )
    .join("; ");
  return `${open} open, ${compared}${first ? `. First: ${first}` : ""}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A chain as read back from disk, of the shape this file writes. */
function isChain(value: unknown): value is Chain {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const chain = value as Partial<Chain>;
  return (
    typeof chain.id === "string" &&
    typeof chain.project === "string" &&
    typeof chain.conductor === "string" &&
    typeof chain.conductorAgent === "string" &&
    typeof chain.conductorId === "string" &&
    typeof chain.title === "string" &&
    Array.isArray(chain.steps) &&
    Array.isArray(chain.runs) &&
    chain.runs.length === chain.steps.length &&
    CHAIN_STATUSES.includes(chain.status as ChainStatus) &&
    typeof chain.round === "number" &&
    typeof chain.cursor === "number" &&
    (chain.phase === "step" || chain.phase === "check") &&
    typeof chain.createdAt === "number"
  );
}
