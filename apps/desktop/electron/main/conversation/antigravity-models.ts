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
  EFFORTS,
  type Effort,
} from "../../../shared/conversation";
import type { ConfigOption } from "../acp/schema";

const DEFAULT_EFFORTS: readonly Effort[] = ["low", "medium", "high"];

const isEffort = (value: unknown): value is Effort =>
  typeof value === "string" && (EFFORTS as readonly string[]).includes(value);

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

/** The session option that picks the thinking level (`thought_level`). */
export function thoughtOption(
  options: readonly ConfigOption[],
): ConfigOption | null {
  return (
    options.find((option) => option.id === "thought_level") ??
    options.find((option) => option.category === "thought_level") ??
    null
  );
}

/** The Lanework effort levels `options`'s `thought_level` offers. */
export function effortsOf(options: readonly ConfigOption[]): Effort[] {
  const option = thoughtOption(options);
  if (!option) return [];
  const offered = new Set(option.values.map((entry) => entry.value));
  return EFFORTS.filter((level) => offered.has(level));
}

/** `effort` clamped to `levels`: itself if present, else nearest lower, else lowest. */
export function effortWithin(
  levels: readonly Effort[],
  effort: Effort,
): Effort {
  if (levels.length === 0 || levels.includes(effort)) return effort;
  const at = EFFORTS.indexOf(effort);
  const below = levels.filter((level) => EFFORTS.indexOf(level) < at);
  return below.at(-1) ?? levels[0] ?? effort;
}

/** What a probe returns: the initial options and per-model `thought_level`s. */
export interface AntigravityOptionsProbe {
  options: ConfigOption[];
  effortsByModel?: Readonly<Record<string, readonly Effort[]>>;
}

/**
 * agy's `model` option as the picker's models: `agy:<value>`, the current
 * one preferred. A value that would not make a valid id is left out.
 *
 * Each model carries the `thought_level` efforts agy offers for it (learned
 * from the probe, the active session's options, or previously known models),
 * falling back to `low`/`medium`/`high` when agy exposes `thought_level`.
 */
export function antigravityModelsOf(
  options: readonly ConfigOption[],
  known: readonly AgentModel[] = [],
  effortsByModel?: Readonly<Record<string, readonly Effort[]>>,
): AgentModel[] {
  const option = modelOption(options);
  if (!option) return [];
  const hasThought = thoughtOption(options) !== null;
  const currentEfforts = effortsOf(options);
  const prior = new Map(known.map((entry) => [entry.id, entry.efforts]));
  const seen = new Set<string>();
  const out: AgentModel[] = [];
  for (const value of option.values) {
    const id = `${ANTIGRAVITY_MODEL_PREFIX}${value.value}`;
    if (!ANTIGRAVITY_MODEL_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const probed = effortsByModel?.[value.value]?.filter(isEffort);
    const remembered = prior.get(id)?.filter(isEffort);
    const efforts = probed?.length
      ? probed
      : value.value === option.currentValue && currentEfforts.length
        ? currentEfforts
        : remembered?.length
          ? remembered
          : hasThought
            ? [...DEFAULT_EFFORTS]
            : [];
    out.push({
      id,
      label: value.name.trim().slice(0, 80) || value.value,
      agent: "antigravity",
      ...(value.group ? { group: value.group.slice(0, 80) } : {}),
      ...(value.value === option.currentValue ? { preferred: true } : {}),
      efforts,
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
    const efforts = Array.isArray(model.efforts)
      ? model.efforts.filter(isEffort)
      : [];
    return [
      {
        id: model.id,
        label: model.label.slice(0, 80),
        agent: "antigravity",
        ...(typeof model.group === "string" ? { group: model.group } : {}),
        ...(model.preferred === true ? { preferred: true } : {}),
        efforts,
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
  probe: () => Promise<ConfigOption[] | AntigravityOptionsProbe>;
  /** Told every list that differs from the last. */
  onChange: (models: AgentModel[]) => void;
}

/** The list, learned from sessions and kept; probed when nothing is known. */
export function createAntigravityModels(deps: AntigravityModelsDeps) {
  let known: AgentModel[] = deps.cache.get();
  let probing: Promise<AgentModel[]> | null = null;
  let probed = false;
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
      take(antigravityModelsOf(options, known));
    },
    /**
     * The list: as known, or asked of agy when nothing is (or `fresh`), or
     * once on upgrade when cached models carry no efforts yet.
     * A failed probe answers what is known.
     */
    async read(fresh = false): Promise<AgentModel[]> {
      const needsEfforts =
        !probed &&
        known.length > 0 &&
        known.every((entry) => !entry.efforts?.length);
      if (known.length && !fresh && !needsEfforts) return known;
      probing ??= deps
        .probe()
        .then((result) => {
          probed = true;
          const options = Array.isArray(result) ? result : result.options;
          const effortsByModel = Array.isArray(result)
            ? undefined
            : result.effortsByModel;
          take(antigravityModelsOf(options, known, effortsByModel));
          return known;
        })
        .catch(() => {
          probed = true;
          return known;
        })
        .finally(() => {
          probing = null;
        });
      return probing;
    },
  };
}
