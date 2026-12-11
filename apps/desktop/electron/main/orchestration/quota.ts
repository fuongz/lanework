// The quota a run's choices carry (BE-02/D6), and when a limited worker
// resumes (D3a).
//
// - Usage: read from the samples Lanework already records for the forecast
//   (`terminal/usage-history.ts`); nothing here asks a provider anything.
// - Near its limit: any live window at NEAR_LIMIT_PERCENT or more.
// - Tier pick: a standard or heavy task leaves a near-limit agent for another
//   agent with room; a light one ignores quota.
// - Harness instances (FE-197/D7): each one's own quota, read in main with
//   its own credential through the source handed in (`accounts/quota.ts`).
//
// Everything but the usage source and the instances' reading is pure, for
// `quota.test.ts`. Nothing here imports Electron: both sources are handed in
// by a module that may.
import type {
  AccountWindow,
  HarnessInstance,
  InstanceQuota,
} from "../../../shared/accounts";
import type { ConversationAgent } from "../../../shared/conversation";
import type {
  ChoiceUsage,
  RunInstance,
  Tier,
  WorkerChoice,
} from "../../../shared/orchestration";
import {
  ANTIGRAVITY_QUOTA_GROUPS,
  type AntigravityQuotaGroup,
  FORECAST_AGENTS,
  FORECAST_WINDOWS,
  type ForecastAgent,
  type ForecastWindow,
  historyKey,
  type UsageHistory,
  WINDOW_MINUTES,
} from "../../../shared/usage-forecast";

/** A window used this much, in percent, counts as near its limit. */
export const NEAR_LIMIT_PERCENT = 90;
/** How long after a limit's reset a limited worker resumes (D3a). */
export const RESUME_MARGIN_MS = 30_000;
/** The longest an auto-resume timer is armed for (D3a). */
export const RESUME_TIMER_MAX_MS = 24 * 60 * 60_000;

// ─── Usage ──────────────────────────────────────────────────────────────────

let source: (() => UsageHistory) | null = null;

/**
 * Hand in where the recorded usage is read from.
 *
 * NOTE: `usageHistoryNow` imports Electron and the run engine must not, so
 * main's Jev module (`jev/index.ts`) hands it in when it loads. Until then
 * every choice's usage is unknown.
 */
export function setUsageSource(read: (() => UsageHistory) | null): void {
  source = read;
}

/** The recorded usage now; empty when there is no source, or it failed. */
export function usageNow(): UsageHistory {
  try {
    return source?.() ?? {};
  } catch {
    return {};
  }
}

// NOTE: OpenCode Go's windows are recorded for Reports and the forecast
// (BE-32), but worker picking keeps treating its usage as unknown, as before.
const isForecastAgent = (agent: ConversationAgent): agent is ForecastAgent =>
  agent !== "opencode" &&
  (FORECAST_AGENTS as readonly string[]).includes(agent);

/** The quota group an Antigravity model id draws on (BE-25): Gemini, or Claude and GPT. */
export function antigravityGroupOf(
  model: string | null | undefined,
): AntigravityQuotaGroup | null {
  if (!model) return null;
  const id = model.replace(/^agy:/, "").toLowerCase();
  if (id.startsWith("gemini")) return "gemini";
  if (/^(claude|gpt)/.test(id)) return "claude-gpt";
  return null;
}

/**
 * An agent's usage windows from the newest sample of each one, or null when
 * its usage is not read for worker picking (OpenCode, or no sample yet).
 *
 * Antigravity meters two groups apart. Given the `model` it runs, that
 * model's group is read; without one (or one of unknown group) each window
 * is the fuller of the two groups, so a near-limit group is never hidden.
 *
 * NOTE: A sample whose window reset since (`resetsAt` passed) says nothing
 * of the window now, so it is left out.
 */
export function agentUsage(
  history: UsageHistory,
  agent: ConversationAgent,
  now: number,
  model?: string | null,
): ChoiceUsage[] | null {
  if (!isForecastAgent(agent)) return null;
  const groups: (AntigravityQuotaGroup | null)[] =
    agent === "antigravity"
      ? [antigravityGroupOf(model)].flatMap((group) =>
          group ? [group] : [...ANTIGRAVITY_QUOTA_GROUPS],
        )
      : [null];
  const usage: ChoiceUsage[] = [];
  for (const window of FORECAST_WINDOWS) {
    let fullest: ChoiceUsage | null = null;
    for (const group of groups) {
      const samples = history[historyKey(agent, window, null, group)];
      if (!samples?.length) continue;
      const newest = samples.reduce((last, sample) =>
        sample.at > last.at ? sample : last,
      );
      if (newest.resetsAt !== null && newest.resetsAt <= now) continue;
      if (!fullest || newest.usedPercent > fullest.usedPercent)
        fullest = {
          windowMinutes: WINDOW_MINUTES[window],
          usedPercent: newest.usedPercent,
          resetsAt: newest.resetsAt,
        };
    }
    if (fullest) usage.push(fullest);
  }
  return usage.length ? usage : null;
}

/**
 * An instance's quota windows (FE-197/D7) as a choice's usage, or null when
 * none was read. A window that reset since says nothing of now: left out.
 */
export function instanceWindows(
  windows: Partial<Record<ForecastWindow, AccountWindow>>,
  now: number,
): ChoiceUsage[] | null {
  const usage: ChoiceUsage[] = [];
  for (const window of FORECAST_WINDOWS) {
    const entry = windows[window];
    if (!entry) continue;
    if (entry.resetsAt !== null && entry.resetsAt <= now) continue;
    usage.push({
      windowMinutes: WINDOW_MINUTES[window],
      usedPercent: entry.usedPercent,
      resetsAt: entry.resetsAt,
    });
  }
  return usage.length ? usage : null;
}

/** Whether any window is at {@link NEAR_LIMIT_PERCENT} or more. */
export function isNearLimit(usage: readonly ChoiceUsage[] | null): boolean {
  return (usage ?? []).some((entry) => entry.usedPercent >= NEAR_LIMIT_PERCENT);
}

/** `choices` with their agent's usage and whether it is near its limit. */
export function withQuota(
  choices: readonly WorkerChoice[],
  history: UsageHistory,
  now: number,
): WorkerChoice[] {
  const byAgent = new Map<string, ChoiceUsage[] | null>();
  return choices.map((choice) => {
    // Antigravity's quota is by the model's group, the others' by agent.
    const group =
      choice.agent === "antigravity" ? antigravityGroupOf(choice.model) : null;
    const key = `${choice.agent}:${group ?? ""}`;
    if (!byAgent.has(key))
      byAgent.set(key, agentUsage(history, choice.agent, now, choice.model));
    const usage = byAgent.get(key) ?? null;
    return { ...choice, usage, nearLimit: isNearLimit(usage) };
  });
}

const windowName = (minutes: number) =>
  minutes === 300 ? "5h" : minutes === 10080 ? "week" : `${minutes}m`;

/** A window as a few words: `5h 93%`. */
const windowText = (entry: ChoiceUsage) =>
  `${windowName(entry.windowMinutes)} ${Math.round(entry.usedPercent)}%`;

/** An agent's usage in a few words, or `usage unknown`. */
export function usageText(usage: readonly ChoiceUsage[] | null): string {
  return usage?.length ? usage.map(windowText).join(", ") : "usage unknown";
}

/**
 * One short line per choice, for the lead's `list`:
 * `claude:claude-opus-5-5 5h 93%, week 41%, near limit`.
 */
export function quotaLines(choices: readonly WorkerChoice[]): string[] {
  return choices.map(
    (choice) =>
      `${choice.agent}:${choice.model} ${usageText(choice.usage ?? null)}${choice.nearLimit ? ", near limit" : ""}`,
  );
}

/** Where the harness instances and each one's own quota are read. */
export interface InstanceSource {
  all: () => HarnessInstance[];
  quota: (instance: HarnessInstance) => Promise<InstanceQuota>;
}

/** How long one instance's quota is waited on before it reads as unknown. */
export const INSTANCE_QUOTA_WAIT_MS = 5_000;

/**
 * Every harness instance with its own quota (FE-197/D7). One whose reading
 * fails, or takes longer than `waitMs`, reads as unknown.
 */
export async function readInstances(
  source: InstanceSource,
  waitMs = INSTANCE_QUOTA_WAIT_MS,
): Promise<RunInstance[]> {
  const all = source.all();
  const readings = await Promise.all(
    all.map((each) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        source.quota(each),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), waitMs);
        }),
      ])
        .catch(() => null)
        .finally(() => clearTimeout(timer));
    }),
  );
  const now = Date.now();
  return all.map((each, index): RunInstance => {
    const reading = readings[index] ?? null;
    const usage = reading?.signedIn
      ? instanceWindows(reading.windows, now)
      : null;
    return {
      id: each.id,
      agent: each.harness,
      displayName: each.displayName,
      isDefault: each.isDefault,
      signedIn: reading ? reading.signedIn : null,
      usage,
      nearLimit: isNearLimit(usage),
    };
  });
}

/**
 * One short line per harness instance (FE-197/D7), for the lead's `list`:
 * `instance claude-a1b2 "Claude Code - Personal" 5h 93%, week 41%, near limit`.
 */
export function instanceQuotaLines(
  instances: readonly RunInstance[],
): string[] {
  return instances.map((instance) => {
    const head = `instance ${instance.id} "${instance.displayName}"`;
    if (instance.signedIn === false) return `${head} signed out`;
    return `${head} ${usageText(instance.usage)}${instance.nearLimit ? ", near limit" : ""}`;
  });
}

// ─── The tier pick (D6) ─────────────────────────────────────────────────────

/** A model a tier may run on. */
export interface QuotaCandidate {
  agent: ConversationAgent;
  model: string;
}

/**
 * The tier's pick, moved off a near-limit agent when another one has room.
 *
 * @param preferred The model the tier picked.
 * @param alternatives The comparable model of every other agent the run
 *   allows, best first; the preferred one's agent is skipped.
 * @param usageOf An agent's usage now; null when unknown, which never counts
 *   as room.
 * @returns The pick, and why it moved or stayed; reason null when quota
 *   played no part.
 */
export function quotaPick<T extends QuotaCandidate>(
  tier: Tier,
  preferred: T,
  alternatives: readonly T[],
  usageOf: (agent: ConversationAgent) => ChoiceUsage[] | null,
): { pick: T; reason: string | null } {
  if (tier === "light") return { pick: preferred, reason: null };
  const usage = usageOf(preferred.agent);
  if (!isNearLimit(usage)) return { pick: preferred, reason: null };
  const near = `${preferred.agent} is near its usage limit (${usageText(usage)})`;
  for (const other of alternatives) {
    if (other.agent === preferred.agent) continue;
    const room = usageOf(other.agent);
    if (room === null || isNearLimit(room)) continue;
    return {
      pick: other,
      reason: `${near}, so this ${tier} task runs on ${other.agent}:${other.model} (${usageText(room)}).`,
    };
  }
  return {
    pick: preferred,
    reason: `${near} and no other agent has room, so this ${tier} task stays on ${preferred.agent}:${preferred.model}; it may stop on the limit.`,
  };
}

// ─── Auto-resume (D3a) ──────────────────────────────────────────────────────

/** Whether a task limited until `resumeAt` may resume at `now`. */
export function resumeDue(resumeAt: number, now: number): boolean {
  return now >= resumeAt + RESUME_MARGIN_MS;
}

/**
 * How long to arm a limited task's timer for: until its reset plus
 * {@link RESUME_MARGIN_MS}, at least 0, at most {@link RESUME_TIMER_MAX_MS}.
 * A reset further off is reached in steps: the timer fires early, finds the
 * task not {@link resumeDue}, and is armed again. Null when the reset is
 * unknown: nothing is armed.
 */
export function resumeDelay(
  resumeAt: number | null,
  now: number,
): number | null {
  if (resumeAt === null) return null;
  return Math.min(
    RESUME_TIMER_MAX_MS,
    Math.max(0, resumeAt + RESUME_MARGIN_MS - now),
  );
}
