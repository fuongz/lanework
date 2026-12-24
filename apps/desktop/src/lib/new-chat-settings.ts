import {
  AGENT_LABELS,
  type AgentModel,
  allModels,
  type ComposerSettings,
  type ConversationAgent,
  DEFAULT_SETTINGS,
  defaultModel,
  effortFor,
  modelName,
  type NewChatConfig,
  type NewChatPick,
} from "../../shared/conversation";
import type { HarnessAccount, HarnessAgent } from "../../shared/harness";

/** The order a new chat tries the harnesses in. */
const AGENT_ORDER = Object.keys(AGENT_LABELS) as ConversationAgent[];

export interface NewChatAvailability {
  models: readonly AgentModel[];
  hiddenModels: readonly string[];
  shownModels: readonly string[];
  enabledHarnesses: Record<HarnessAgent, boolean>;
  /** Undefined until the harness probe has answered. */
  installedHarnesses?: Partial<Record<HarnessAgent, boolean>>;
  accounts?: Partial<Record<HarnessAgent, HarnessAccount>>;
}

export interface ResolvedNewChatSettings {
  settings: ComposerSettings;
  notice: string | null;
}

export function checkModelAvailability(
  agent: ConversationAgent,
  model: string,
  availability: NewChatAvailability,
): string | null {
  if (!model) return `${AGENT_LABELS[agent]} has no available model`;
  if (availability.enabledHarnesses[agent] === false) {
    return `${AGENT_LABELS[agent]} is turned off`;
  }
  if (availability.installedHarnesses?.[agent] === false) {
    return `${AGENT_LABELS[agent]} is not installed`;
  }
  const account = availability.accounts?.[agent];
  if (account && account.signedIn === false) {
    return `${AGENT_LABELS[agent]} is signed out`;
  }
  const entry = availability.models.find((m) => m.id === model);
  if (!entry) {
    // Before OpenCode / Antigravity lists load, we may not have their entries yet.
    const agentHasModels = availability.models.some((m) => m.agent === agent);
    if (agentHasModels) {
      return `${modelName(model) ?? model} is unavailable`;
    }
    return null;
  }
  const offered = entry.legacy
    ? availability.shownModels.includes(entry.id)
    : !availability.hiddenModels.includes(entry.id);
  if (!offered) {
    return `${entry.label} is hidden`;
  }
  return null;
}

/**
 * Resolve starting settings for a plain new chat in one project (FE-256):
 * last pick > project default > harness default > CLI default > any other
 * model that harness offers, the last used first. Only then the next harness.
 * Fast mode and permission stay app-wide last used.
 */
export function newChatSettings(
  config: NewChatConfig,
  availability: NewChatAvailability,
): ResolvedNewChatSettings {
  const skippedReasons: string[] = [];

  const tryPick = (
    label: string,
    pick: NewChatPick | null | undefined,
  ): ComposerSettings | null => {
    if (!pick) return null;
    const reason = checkModelAvailability(pick.agent, pick.model, availability);
    if (reason) {
      skippedReasons.push(`${label} skipped: ${reason}`);
      return null;
    }
    return {
      ...config.last,
      model: pick.model,
      effort: effortFor(pick.model, pick.effort),
    };
  };

  // 1. Last pick for this project
  const fromLastPick = tryPick("Last pick", config.remembered);
  if (fromLastPick) {
    return { settings: fromLastPick, notice: null };
  }

  // 2. Project default
  const fromProjectDefault = tryPick("Project default", config.projectDefault);
  if (fromProjectDefault) {
    return {
      settings: fromProjectDefault,
      notice: skippedReasons[0] ?? null,
    };
  }

  // 3. The first harness with a model to offer (or fall back to
  // DEFAULT_SETTINGS). Its default hidden leaves its other models.
  for (const agent of AGENT_ORDER) {
    const configured = config.harnesses[agent];
    const listed = availability.models.filter((entry) => entry.agent === agent);
    const model = [
      configured?.model,
      defaultModel(agent),
      ...listed.filter((entry) => entry.preferred).map((entry) => entry.id),
      ...listed
        .filter((entry) => entry.id === config.last.model)
        .map((entry) => entry.id),
      ...listed.map((entry) => entry.id),
    ].find(
      (id) => id && checkModelAvailability(agent, id, availability) === null,
    );
    if (model) {
      const effort = configured?.effort ?? config.last.effort;
      return {
        settings: {
          ...config.last,
          model,
          effort: effortFor(model, effort),
        },
        notice: skippedReasons[0] ?? null,
      };
    }
  }

  const fallbackModel = allModels()[0]?.id ?? DEFAULT_SETTINGS.model;
  return {
    settings: {
      ...config.last,
      model: fallbackModel,
      effort: effortFor(fallbackModel, config.last.effort),
    },
    notice: skippedReasons[0] ?? null,
  };
}
