// The settings each conversation last ran with from chat, and the last ones
// used anywhere (FE-62/D9), as one JSON file under the app's userData.
// Nothing here imports Electron.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  ANTIGRAVITY_MODEL_ID,
  agentOfModel,
  type ComposerSettings,
  type ConversationAgent,
  checkSettings,
  DEFAULT_SETTINGS,
  EFFORTS,
  type Effort,
  type ModelPick,
  type NewChatConfig,
  type NewChatDefaults,
  type NewChatPick,
  OPENCODE_MODEL_ID,
} from "../../../shared/conversation";
import { isAgentSessionId, isAgentSessionIdOf } from "../../../shared/terminal";

/** Conversations remembered, at most; the oldest go first. */
const KEEP = 500;

/**
 * Settings off the file, kept while their model may still be listed.
 *
 * NOTE: An OpenCode model is known only once its service has listed it
 * (FE-104), which may be after the file is read. One that is a
 * `provider/model` is kept as it was written, and checked again by
 * {@link checkSettings} each time it is handed out.
 */
function stored(value: unknown): ComposerSettings | null {
  const settings = checkSettings(value);
  if (settings) return settings;
  const v = (value ?? {}) as Record<string, unknown>;
  if (typeof v.model !== "string" || !OPENCODE_MODEL_ID.test(v.model))
    return null;
  const rest = checkSettings({ ...v, model: DEFAULT_SETTINGS.model });
  return rest ? { ...rest, model: v.model } : null;
}

const AGENTS: readonly ConversationAgent[] = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
];

function isAgent(value: unknown): value is ConversationAgent {
  return (
    typeof value === "string" && (AGENTS as readonly string[]).includes(value)
  );
}

function isEffortValue(value: unknown): value is Effort {
  return (
    typeof value === "string" && (EFFORTS as readonly string[]).includes(value)
  );
}

function storedModelId(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  if (OPENCODE_MODEL_ID.test(value) || ANTIGRAVITY_MODEL_ID.test(value))
    return value;
  const checked = checkSettings({ ...DEFAULT_SETTINGS, model: value });
  return checked ? checked.model : null;
}

function storedModelPick(value: unknown): ModelPick | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const model = storedModelId(v.model);
  if (!model || !isEffortValue(v.effort)) return null;
  return { model, effort: v.effort };
}

function storedNewChatPick(value: unknown): NewChatPick | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const model = storedModelId(v.model);
  if (!model || !isEffortValue(v.effort)) return null;
  const agent = isAgent(v.agent) ? v.agent : agentOfModel(model);
  return { agent, model, effort: v.effort };
}

/** What the settings file holds. */
interface Stored {
  last: ComposerSettings | null;
  /** By conversation id, least recently used first. */
  conversations: Record<string, ComposerSettings>;
  /** Remembered new-chat pick per project (FE-256). */
  projects: Record<string, NewChatPick>;
  /** Project default agent+model+effort per project (FE-256). */
  projectDefaults: Record<string, NewChatPick>;
  /** Harness default model+effort per harness (FE-256). */
  harnesses: Partial<Record<ConversationAgent, ModelPick>>;
}

function defaultsOf(value: Stored): NewChatDefaults {
  return {
    harnesses: { ...value.harnesses },
    projects: { ...value.projectDefaults },
    remembered: { ...value.projects },
  };
}

/**
 * The composer settings remembered per conversation, kept in `file`.
 *
 * Writes are queued one after another; a failed write leaves the memory
 * copy answering this run.
 */
export function createSettingsStore(file: string) {
  let cache: Stored | null = null;
  let writing: Promise<void> = Promise.resolve();

  async function load(): Promise<Stored> {
    if (cache) return cache;
    const empty: Stored = {
      last: null,
      conversations: {},
      projects: {},
      projectDefaults: {},
      harnesses: {},
    };
    try {
      const value = JSON.parse(await readFile(file, "utf8")) as Partial<Stored>;
      const conversations: Record<string, ComposerSettings> = {};
      for (const [id, settings] of Object.entries(value.conversations ?? {})) {
        const checked = stored(settings);
        if (
          (isAgentSessionId(id) || isAgentSessionIdOf("opencode", id)) &&
          checked
        )
          conversations[id] = checked;
      }
      const projects: Record<string, NewChatPick> = {};
      for (const [project, pick] of Object.entries(value.projects ?? {})) {
        const checked = storedNewChatPick(pick);
        if (project && checked) projects[project] = checked;
      }
      const projectDefaults: Record<string, NewChatPick> = {};
      for (const [project, pick] of Object.entries(
        value.projectDefaults ?? {},
      )) {
        const checked = storedNewChatPick(pick);
        if (project && checked) projectDefaults[project] = checked;
      }
      const harnesses: Partial<Record<ConversationAgent, ModelPick>> = {};
      for (const [agent, pick] of Object.entries(value.harnesses ?? {})) {
        const checked = storedModelPick(pick);
        if (isAgent(agent) && checked) harnesses[agent] = checked;
      }
      cache = {
        last: stored(value.last),
        conversations,
        projects,
        projectDefaults,
        harnesses,
      };
    } catch {
      cache = empty;
    }
    return cache;
  }

  function persist(value: Stored): void {
    writing = writing
      .then(async () => {
        await mkdir(dirname(file), { recursive: true });
        const temp = `${file}.${process.pid}.tmp`;
        await writeFile(temp, JSON.stringify(value));
        await rename(temp, file);
      })
      .catch(() => {
        // The memory copy still answers this run.
      });
  }

  return {
    async of(id: string): Promise<ComposerSettings | null> {
      return checkSettings((await load()).conversations[id]);
    },
    async last(): Promise<ComposerSettings> {
      return checkSettings((await load()).last) ?? DEFAULT_SETTINGS;
    },
    async remember(id: string, settings: ComposerSettings): Promise<void> {
      const value = await load();
      const conversations = { ...value.conversations };
      delete conversations[id];
      conversations[id] = settings;
      const ids = Object.keys(conversations);
      for (const old of ids.slice(0, Math.max(0, ids.length - KEEP)))
        delete conversations[old];
      cache = { ...value, last: settings, conversations };
      persist(cache);
    },
    async newChatDefaults(): Promise<NewChatDefaults> {
      return defaultsOf(await load());
    },
    async newChatConfig(project: string): Promise<NewChatConfig> {
      const value = await load();
      return {
        remembered: value.projects[project] ?? null,
        projectDefault: value.projectDefaults[project] ?? null,
        harnesses: { ...value.harnesses },
        last: checkSettings(value.last) ?? DEFAULT_SETTINGS,
      };
    },
    async recordNewChatStart(
      project: string,
      settings: ComposerSettings,
    ): Promise<void> {
      const value = await load();
      const projects = {
        ...value.projects,
        [project]: {
          agent: agentOfModel(settings.model),
          model: settings.model,
          effort: settings.effort,
        },
      };
      cache = { ...value, projects };
      persist(cache);
    },
    async setProjectDefault(
      project: string,
      pick: NewChatPick | null,
    ): Promise<NewChatDefaults> {
      const value = await load();
      const projectDefaults = { ...value.projectDefaults };
      const projects = { ...value.projects };
      if (pick) projectDefaults[project] = pick;
      else delete projectDefaults[project];
      // Setting or changing a project default clears its remembered pick (FE-256).
      delete projects[project];
      cache = { ...value, projectDefaults, projects };
      persist(cache);
      return defaultsOf(cache);
    },
    async setHarnessDefault(
      agent: ConversationAgent,
      pick: ModelPick | null,
    ): Promise<NewChatDefaults> {
      const value = await load();
      const harnesses = { ...value.harnesses };
      if (pick) harnesses[agent] = pick;
      else delete harnesses[agent];
      cache = { ...value, harnesses };
      persist(cache);
      return defaultsOf(cache);
    },
    async clearModelDefaults(modelId: string): Promise<NewChatDefaults> {
      const value = await load();
      const harnesses = { ...value.harnesses };
      for (const agent of AGENTS) {
        if (harnesses[agent]?.model === modelId) delete harnesses[agent];
      }
      const projectDefaults = { ...value.projectDefaults };
      for (const [project, pick] of Object.entries(projectDefaults)) {
        if (pick.model === modelId) delete projectDefaults[project];
      }
      cache = { ...value, harnesses, projectDefaults };
      persist(cache);
      return defaultsOf(cache);
    },
    async clearHarnessDefaults(
      agent: ConversationAgent,
    ): Promise<NewChatDefaults> {
      const value = await load();
      const harnesses = { ...value.harnesses };
      delete harnesses[agent];
      const projectDefaults = { ...value.projectDefaults };
      for (const [project, pick] of Object.entries(projectDefaults)) {
        if (pick.agent === agent) delete projectDefaults[project];
      }
      cache = { ...value, harnesses, projectDefaults };
      persist(cache);
      return defaultsOf(cache);
    },
    flushed: () => writing,
  };
}
