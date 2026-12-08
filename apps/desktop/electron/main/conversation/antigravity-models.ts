// Antigravity's models (BE-25/D22): what agy lists for the signed-in
// account, read from a session's `model` config option, each id given the
// `agy:` prefix so a Claude or GPT model served through agy still runs on
// agy.
//
// The list is learned from every session an engine opens, and kept in the
// app database so the picker has it before agy runs again. `probe` opens a
// throwaway session only when nothing is known yet.
//
// Nothing imports Electron.
import {
  type AgentModel,
  ANTIGRAVITY_MODEL_ID,
  ANTIGRAVITY_MODEL_PREFIX,
} from "../../../shared/conversation";
import type { ConfigOption } from "../acp/schema";

/** The session option that picks the model. */
export function modelOption(
  options: readonly ConfigOption[],
): ConfigOption | null {
  return (
    options.find((option) => option.id === "model") ??
    options.find((option) => option.category === "model") ??
    null
  );
}

/**
 * agy's `model` option as the picker's models: `agy:<value>`, the current
 * one preferred. A value that would not make a valid id is left out.
 *
 * NOTE: No efforts: agy's thinking levels are a per-model option of their
 * own, not Lanework's effort, so the picker offers none.
 */
export function antigravityModelsOf(
  options: readonly ConfigOption[],
): AgentModel[] {
  const option = modelOption(options);
  if (!option) return [];
  const seen = new Set<string>();
  const out: AgentModel[] = [];
  for (const value of option.values) {
    const id = `${ANTIGRAVITY_MODEL_PREFIX}${value.value}`;
    if (!ANTIGRAVITY_MODEL_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: value.name.trim().slice(0, 80) || value.value,
      agent: "antigravity",
      ...(value.group ? { group: value.group.slice(0, 80) } : {}),
      ...(value.value === option.currentValue ? { preferred: true } : {}),
      efforts: [],
      fast: false,
    });
  }
  return out;
}

/** A kept list, as the app database has it, checked entry by entry. */
export function keptAntigravityModels(raw: unknown): AgentModel[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): AgentModel[] => {
    const model = entry as Partial<AgentModel> | null;
    if (
      model?.agent !== "antigravity" ||
      typeof model.id !== "string" ||
      !ANTIGRAVITY_MODEL_ID.test(model.id) ||
      typeof model.label !== "string"
    )
      return [];
    return [
      {
        id: model.id,
        label: model.label.slice(0, 80),
        agent: "antigravity",
        ...(typeof model.group === "string" ? { group: model.group } : {}),
        ...(model.preferred === true ? { preferred: true } : {}),
        efforts: [],
        fast: false,
      },
    ];
  });
}

/** What {@link createAntigravityModels} needs from main. */
export interface AntigravityModelsDeps {
  /** The kept list in the app database. */
  cache: { get: () => AgentModel[]; set: (value: AgentModel[]) => void };
  /**
   * Open a throwaway session and read its config options.
   *
   * @throws When agy is missing, signed out, or fails.
   */
  probe: () => Promise<ConfigOption[]>;
  /** Told every list that differs from the last. */
  onChange: (models: AgentModel[]) => void;
}

/** The list, learned from sessions and kept; probed when nothing is known. */
export function createAntigravityModels(deps: AntigravityModelsDeps) {
  let known: AgentModel[] = deps.cache.get();
  let probing: Promise<AgentModel[]> | null = null;
  const take = (models: AgentModel[]) => {
    if (!models.length) return;
    if (JSON.stringify(models) === JSON.stringify(known)) return;
    known = models;
    deps.cache.set(models);
    deps.onChange(models);
  };
  return {
    /** The list as known now, without asking agy. */
    now: (): AgentModel[] => known,
    /** Learn the list from a session's config options. */
    learn(options: readonly ConfigOption[]): void {
      take(antigravityModelsOf(options));
    },
    /**
     * The list: as known, or asked of agy when nothing is (or `fresh`).
     * A failed probe answers what is known.
     */
    async read(fresh = false): Promise<AgentModel[]> {
      if (known.length && !fresh) return known;
      probing ??= deps
        .probe()
        .then((options) => {
          take(antigravityModelsOf(options));
          return known;
        })
        .catch(() => known)
        .finally(() => {
          probing = null;
        });
      return probing;
    },
  };
}
