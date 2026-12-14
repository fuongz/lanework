// A conductor's session chains (FE-180): steps it hands to sessions one after
// another, with an optional loop closed by a shell check.
//
// A conductor calls `chain.start` (`chain_start`) with up to
// {@link CHAIN_STEPS_MAX} steps. Main starts each step as one of the
// conductor's sessions, in order, its prompt filled from the step before
// ({@link CHAIN_TEMPLATE}). With a `loop`, after its last step main runs
// `check` in the project's folder: exit 0 passes the loop, anything else
// runs it again from `loop.from`, at most `maxRounds` times. The conductor
// hears once, when the chain passes, fails, is capped, is stopped or starts
// waiting on someone; never one step at a time.
//
// The user approves a chain's check command before it first runs (unless
// the conductor runs on bypass), and a step on a specialist that asks before
// starting (a paid one) waits on the user's Allow, on a card in the chat
// (FE-223); the conductor cannot start it.
//
// NOTE: Shapes, limits and validators only. Imported by the CLI bundle, the
// preload and the renderer, so no Node or Electron.

import {
  ANTIGRAVITY_MODEL_ID,
  EFFORTS,
  type Effort,
  OPENCODE_MODEL_ID,
} from "./conversation";
import type { HarnessAgent } from "./harness";
import {
  ControlInputError,
  controlConnectors,
  controlEffort,
  controlInstance,
  controlObject,
  controlSpecialist,
  controlText,
  MODEL_ID_PATTERN,
  PROMPT_MAX,
} from "./orchestration";
import { AGENT_NAME_MAX, SESSION_AGENTS } from "./terminal";

/** The most steps one chain takes. */
export const CHAIN_STEPS_MAX = 8;
/** The most rounds a loop takes on start; `chain.continue` adds up to 3 more. */
export const CHAIN_ROUNDS_MAX = 3;
/** The longest a check command may be. */
export const CHAIN_CHECK_MAX = 500;
/** The longest a chain's title may be. */
export const CHAIN_TITLE_MAX = 120;
/** The most chains one conductor may have running or waiting at once. */
export const CHAINS_RUNNING_MAX = 2;
/** A step's summary: its session's last reply, cut to this. */
export const CHAIN_SUMMARY_MAX = 1500;
/** What a check's output keeps: the last characters of stdout and stderr. */
export const CHAIN_CHECK_TAIL_MAX = 2000;
/** How long a check may run before it is killed and counts as failed. */
export const CHAIN_CHECK_TIMEOUT_MS = 10 * 60 * 1000;
/** The hidden block main sends a conductor when a chain needs its eyes. */
export const CHAINS_TAG = "lanework_chains";

/**
 * What a step's prompt may name, filled in as the step starts: the step
 * before's summary (empty for the first), the 1-based round, and the tail
 * of the last check's output (empty before any), and `{{findings}}` (BE-36):
 * what Lanework read out of that output, as a numbered list of up to
 * {@link CHAIN_FINDINGS_MAX} findings, each "file:line: what" (empty before
 * any check). `{{check}}` stays for the raw tail.
 */
export const CHAIN_TEMPLATE = {
  previous: "{{previous}}",
  round: "{{round}}",
  check: "{{check}}",
  findings: "{{findings}}",
} as const;

/** The most findings Lanework reads out of one failing check (BE-36). */
export const CHAIN_FINDINGS_MAX = 30;

/** A chain id main picks: `ch_` and 16 hex digits. */
export const CHAIN_ID_PATTERN = /^ch_[a-f0-9]{16}$/;

export const CHAIN_STATUSES = [
  "running",
  "waiting",
  "passed",
  "failed",
  "capped",
  "stopped",
] as const;
export type ChainStatus = (typeof CHAIN_STATUSES)[number];

/** Who a waiting chain waits on, and for what. */
export const CHAIN_WAIT_REASONS = [
  /**
   * The next step's specialist asks the user before starting (it spends
   * paid credits): only the user's Allow in Lanework starts it (FE-223).
   */
  "paid-step",
  /** The loop used its rounds: chain.continue with extraRounds. */
  "round-cap",
  /**
   * Not a tool error: the check failed again with its open findings not
   * fewer than the round before (BE-36/D6). Status is `capped`;
   * chain.continue with extraRounds still runs more, with the user's OK.
   */
  "repeated-failure",
  /** The user has not approved the check command yet. */
  "check-approval",
  /** A step's session waits on a permission request the conductor answers. */
  "permission",
] as const;
export type ChainWaitReason = (typeof CHAIN_WAIT_REASONS)[number];

export interface ChainWaiting {
  reason: ChainWaitReason;
  /** The step it waits at, 0-based; absent for the check. */
  step?: number;
}

export const CHAIN_STEP_STATUSES = [
  "pending",
  "working",
  "done",
  "failed",
  "stopped",
] as const;
export type ChainStepStatus = (typeof CHAIN_STEP_STATUSES)[number];

/** One step as `chain.get` shows it: its latest run. */
export interface ChainStepView {
  index: number;
  title: string;
  /** The session of its latest run; null before it first started. */
  sessionId: string | null;
  status: ChainStepStatus;
  /** Its session's last reply, at most {@link CHAIN_SUMMARY_MAX} characters. */
  summary: string;
}

/** The last check's result: its exit code and the tail of its output. */
export interface ChainCheckResult {
  /** -1 when it could not run or was killed on its timeout. */
  exitCode: number;
  /** At most {@link CHAIN_CHECK_TAIL_MAX} characters, stdout and stderr. */
  tail: string;
}

/** A chain as `chain.get` answers it. */
export interface ChainView {
  chainId: string;
  title: string;
  status: ChainStatus;
  waiting: ChainWaiting | null;
  /** The round it is on, 1-based. */
  round: number;
  steps: ChainStepView[];
  check: ChainCheckResult | null;
}

/**
 * How long a session's prompt cache lives (BE-26): `"5m"` is the default,
 * `"1h"` for a session that waits longer than 5 minutes between turns.
 */
export type CacheTtl = "5m" | "1h";

export const CACHE_TTLS: readonly CacheTtl[] = ["5m", "1h"];

/**
 * Check a `cacheTtl`: `"5m"` or `"1h"`; anything else fails.
 *
 * @throws {ControlInputError} On any other value.
 */
export function parseCacheTtl(value: unknown, label = "cacheTtl"): CacheTtl {
  if (
    typeof value !== "string" ||
    !(CACHE_TTLS as readonly string[]).includes(value)
  )
    throw new ControlInputError(`${label} must be "5m" or "1h"`);
  return value as CacheTtl;
}

/** One step as `chain.start` takes it. */
export interface ChainStepInput {
  title: string;
  /** May name {@link CHAIN_TEMPLATE}'s placeholders. */
  prompt: string;
  /**
   * One of the conductor's specialists (`specialist`, or its alias `role`
   * on input; FE-223); never with `agent` or `model`.
   */
  role?: string;
  agent?: HarnessAgent;
  model?: string;
  effort?: Effort;
  /**
   * The harness instance its session runs on (FE-197/D7), as on
   * `sessions.start`; allowed with a role. Absent: the agent's default.
   */
  instance?: string;
  /**
   * The conductor's connectors its session may use (FE-227/D1), as on
   * `sessions.start`. Absent: none.
   */
  connectors?: string[];
  /** As on `sessions.start`: `"1h"` for a step that waits long between turns. Absent: 5m. */
  cacheTtl?: CacheTtl;
}

/** The steps `from`..`to` (0-based, inclusive) run again until the check passes. */
export interface ChainLoop {
  from: number;
  to: number;
  maxRounds: number;
}

export interface ChainStartInput {
  title: string;
  steps: ChainStepInput[];
  loop?: ChainLoop;
  /** The shell command closing the loop; given exactly when `loop` is. */
  check?: string;
  taskId?: string;
}

function fail(message: string): never {
  throw new ControlInputError(message);
}

const TASK_ID = /^[A-Z]{2,5}-\d{1,5}$/;

function wholeNumber(
  value: unknown,
  label: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    fail(`${label} must be a whole number from ${min} to ${max}`);
  return value;
}

/** One line, whitespace folded. */
function line(value: unknown, label: string, max: number): string {
  return controlText(value, label, max).replace(/\s+/g, " ");
}

function chainStep(value: unknown, index: number): ChainStepInput {
  const label = `steps[${index}]`;
  const step = controlObject(
    value,
    [
      "title",
      "prompt",
      "specialist",
      "role",
      "agent",
      "model",
      "effort",
      "instance",
      "connectors",
      "cacheTtl",
    ],
    label,
  );
  const out: ChainStepInput = {
    title: line(step.title, `${label}.title`, AGENT_NAME_MAX),
    prompt: controlText(step.prompt, `${label}.prompt`, PROMPT_MAX),
  };
  const specialist = controlSpecialist(step.specialist, step.role, `${label}.`);
  if (specialist !== undefined) {
    // NOTE: A specialist fixes its agent and model, as on sessions.start;
    // here naming either is refused outright, so a chain reads the same
    // later. Kept as `role`, the name the conductor's workers store.
    if (step.agent !== undefined || step.model !== undefined)
      fail(
        `${label} names a specialist: leave "agent" and "model" out, the specialist sets them`,
      );
    out.role = specialist;
  }
  if (step.agent !== undefined) {
    if (
      typeof step.agent !== "string" ||
      !(SESSION_AGENTS as readonly string[]).includes(step.agent)
    )
      fail(`${label}.agent must be one of ${SESSION_AGENTS.join(", ")}`);
    out.agent = step.agent as HarnessAgent;
  }
  if (step.model !== undefined) {
    const pattern =
      out.agent === "opencode"
        ? OPENCODE_MODEL_ID
        : out.agent === "antigravity"
          ? ANTIGRAVITY_MODEL_ID
          : MODEL_ID_PATTERN;
    if (typeof step.model !== "string" || !pattern.test(step.model))
      fail(
        out.agent === "opencode"
          ? `${label}.model must be an OpenCode model id (provider/model)`
          : out.agent === "antigravity"
            ? `${label}.model must be an Antigravity model id (agy:<id>)`
            : `${label}.model must be a model id; leave it out for the conductor's`,
      );
    out.model = step.model;
  }
  if (step.effort !== undefined)
    out.effort = controlEffort(step.effort, `${label}.effort`);
  if (step.instance !== undefined)
    out.instance = controlInstance(step.instance, `${label}.instance`);
  if (step.connectors !== undefined)
    out.connectors = controlConnectors(step.connectors, `${label}.connectors`);
  if (step.cacheTtl !== undefined)
    out.cacheTtl = parseCacheTtl(step.cacheTtl, `${label}.cacheTtl`);
  return out;
}

/**
 * Check `chain.start`'s input (the fields are checked already): 1 to
 * {@link CHAIN_STEPS_MAX} steps, a loop inside them, and a check exactly
 * when there is a loop.
 *
 * @throws {ControlInputError} On a bad value.
 */
export function parseChainStart(
  input: Record<string, unknown>,
): ChainStartInput {
  const title = line(input.title, "title", CHAIN_TITLE_MAX);
  if (
    !Array.isArray(input.steps) ||
    input.steps.length < 1 ||
    input.steps.length > CHAIN_STEPS_MAX
  )
    fail(`steps must list 1 to ${CHAIN_STEPS_MAX} steps`);
  const steps = input.steps.map(chainStep);
  const out: ChainStartInput = { title, steps };
  if (input.loop !== undefined) {
    const loop = controlObject(input.loop, ["from", "to", "maxRounds"], "loop");
    const last = CHAIN_STEPS_MAX - 1;
    const from = wholeNumber(loop.from, "loop.from", 0, last);
    const to = wholeNumber(loop.to, "loop.to", 0, last);
    if (from > to) fail("loop.from must not come after loop.to");
    if (to >= steps.length)
      fail(
        `loop.to must name one of the steps: 0 to ${steps.length - 1} (0-based)`,
      );
    out.loop = {
      from,
      to,
      maxRounds:
        loop.maxRounds === undefined
          ? CHAIN_ROUNDS_MAX
          : wholeNumber(loop.maxRounds, "loop.maxRounds", 1, CHAIN_ROUNDS_MAX),
    };
  }
  if (input.check !== undefined) {
    if (!out.loop)
      fail('check goes with loop: leave it out, or add "loop" it closes');
    out.check = controlText(input.check, "check", CHAIN_CHECK_MAX);
  } else if (out.loop)
    fail(
      "loop needs check: the shell command whose exit 0 ends the loop (at most 500 characters)",
    );
  if (input.taskId !== undefined) {
    if (typeof input.taskId !== "string" || !TASK_ID.test(input.taskId))
      fail('taskId must be a board task id such as "FE-98"');
    out.taskId = input.taskId;
  }
  return out;
}

/** A chain id `chain.start` returned. */
export function parseChainId(value: unknown): string {
  if (typeof value !== "string" || !CHAIN_ID_PATTERN.test(value))
    fail("chainId must be a chain id from chain_start");
  return value;
}

/** `chain.continue`'s optional extra rounds (1-3). */
export function parseExtraRounds(value: unknown): { extraRounds?: number } {
  if (value === undefined) return {};
  return {
    extraRounds: wholeNumber(value, "extraRounds", 1, CHAIN_ROUNDS_MAX),
  };
}

/** `--help`'s lines for the chain actions. */
export const CHAIN_HELP = {
  "chain.start": `  chain.start {"title":"Fix and verify","steps":[{"title":"Fix","prompt":"...",
               "specialist":"producer"},{"title":"Review","prompt":"Review: {{previous}}",
               "agent":"${SESSION_AGENTS.join("|")}","model":"<model id>",
               "effort":"${EFFORTS.join("|")}","instance":"<instance id>"}],"loop":{"from":0,"to":1,"maxRounds":${CHAIN_ROUNDS_MAX}},
               "check":"bun test","taskId":"FE-98"}
            Conductors only. Run 1-${CHAIN_STEPS_MAX} steps as your sessions, one
            after another, and return {chainId} at once. A prompt may name
            {{previous}} (the step before's last reply, cut to
            ${CHAIN_SUMMARY_MAX} characters), {{round}}, {{check}} (the tail of
            the last check's output) and {{findings}} (what Lanework read
            out of it: a numbered list, at most ${CHAIN_FINDINGS_MAX}). A step with "specialist" ("role" is
            its old name) may not name "agent" or "model"; a specialist
            that asks the user before starting waits on their Allow in
            Lanework, which you cannot give. "instance" (any step, as on sessions.start)
            picks the account it runs on. "loop" (0-based steps, from <= to) runs
            again until "check" (a shell command in the project's folder,
            at most ${CHAIN_CHECK_MAX} characters, required with loop and only
            then) exits 0, at most maxRounds (1-${CHAIN_ROUNDS_MAX}) rounds. The user
            approves the check before it first runs. You hear ONCE, when it
            passes, fails, is capped, stops or waits on someone; not per
            step. At most ${CHAINS_RUNNING_MAX} chains at once; their steps count
            toward your working sessions.`,
  "chain.get": `  chain.get {"chainId":"ch_..."}
            Where a chain stands: status (running, waiting, passed,
            failed, capped, stopped), what it waits on, its round, each
            step's session, status and summary, and the last check.`,
  "chain.continue": `  chain.continue {"chainId":"ch_...","extraRounds":1}
            Only with the user's OK. Give a capped chain 1-${CHAIN_ROUNDS_MAX} more
            rounds ("extraRounds"). It never starts a step whose
            specialist asks the user before starting: only the user's
            Allow in Lanework does.`,
  "chain.stop": `  chain.stop {"chainId":"ch_..."}
            Stop a chain: its running step's session is stopped and no
            further step starts.`,
} as const;

// ─── The renderer's side ────────────────────────────────────────────────────

export const chainChannels = {
  /** A conductor conversation's chains, newest first. */
  list: "conductors:chains-list",
  /** The user approves or denies a chain's check command. */
  approveCheck: "conductors:chains-approve-check",
  /**
   * The user allows or denies a step whose specialist asks before starting
   * (FE-223).
   */
  approvePaidStep: "conductors:chains-approve-paid-step",
  /** The user stops a chain. */
  stop: "conductors:chains-stop",
  /** Main → renderer: a {@link ChainEvent}. */
  event: "conductors:chains-event",
} as const;

/**
 * A specialist that asks the user before starting (FE-223), as its approval
 * card names it.
 */
export interface PaidSpecialist {
  /** Its name, as the conductor's worker stores it (`role`). */
  specialist: string;
  agent: HarnessAgent;
  model: string;
}

/** A chain as the page lists it: {@link ChainView} and what it runs. */
export interface ChainInfo extends ChainView {
  project: string;
  conductorConversation: string;
  /** The check command; null for a chain without a loop. */
  checkCommand: string | null;
  /** Rounds it may run before it is capped; null without a loop. */
  maxRounds: number | null;
  /** Why it failed or stopped; null otherwise. */
  reason: string | null;
  /** The specialist a `paid-step` wait asks the user about; null otherwise. */
  paidStep: PaidSpecialist | null;
  createdAt: number;
  updatedAt: number;
}

/** Main → renderer. */
export type ChainEvent =
  /** A chain's check waits on the user's approval of this exact command. */
  | {
      type: "check-approval";
      project: string;
      conductorConversation: string;
      chainId: string;
      title: string;
      check: string;
    }
  /**
   * A chain's step waits on the user's Allow: its specialist asks before
   * starting (FE-223).
   */
  | {
      type: "paid-step-approval";
      project: string;
      conductorConversation: string;
      chainId: string;
      title: string;
      step: number;
    }
  /** A chain moved on: list its conductor's chains again. */
  | {
      type: "changed";
      project: string;
      conductorConversation: string;
      chainId: string;
    }
  /**
   * A `sessions.start` waiting on the user's Allow came or went (FE-223):
   * list that conductor conversation's paid starts again.
   *
   * NOTE: On the chains' channel, not one of its own: the chat and the
   * Assistant's feed already follow it.
   */
  | {
      type: "paid-start";
      project: string;
      conductorConversation: string;
      approvalId: string;
    };

/** A conductor's chains in the renderer (`window.desktop.conductors.chains`). */
export interface DesktopChainsApi {
  list: (
    project: string,
    conductorConversation: string,
  ) => Promise<ChainInfo[]>;
  /** Deny stops the chain. */
  approveCheck: (
    project: string,
    chainId: string,
    allow: boolean,
  ) => Promise<ChainInfo>;
  /** The step a chain waits on, allowed or denied (FE-223); deny stops it. */
  approvePaidStep: (
    project: string,
    chainId: string,
    allow: boolean,
  ) => Promise<ChainInfo>;
  stop: (project: string, chainId: string) => Promise<ChainInfo>;
  onEvent: (listener: (event: ChainEvent) => void) => () => void;
}
