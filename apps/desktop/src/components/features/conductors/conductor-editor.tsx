// The conductor editor (FE-88, FE-95), drawn in the rail's New/Edit
// conductor dialog. Settings no longer has a page for conductors (FE-95).

import {
  AiChipIcon,
  Brain02Icon,
  FlashIcon,
  Flowchart01Icon,
  Idea01Icon,
  Layers01Icon,
  MagicWand01Icon,
  Robot02Icon,
  Shield01Icon,
  SparklesIcon,
  Target02Icon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";
import type { ReactNode } from "react";
import {
  type AgentModel,
  agentOfModel,
  compactsAt,
  DEFAULT_SETTINGS,
  modelName,
} from "#/../shared/conversation";
import { harnessDisabledMessage } from "#/../shared/harness-enabled";
import {
  CONDUCTOR_DEFAULTS,
  CONDUCTOR_INSTRUCTIONS,
  freeLeadId,
  type LeadIcon,
  type LeadSource,
  leadSlug,
  parseTeamLead,
  type TeamLead,
  type TeamLeadInput,
} from "#/../shared/orchestration";
import { useInstanceChoice } from "#/components/shared/accounts/instance-picker";
import {
  ModelMenu,
  PermissionMenu,
} from "#/components/shared/conversation/composer.menus";
import {
  COMPACT_WINDOW_DESCRIPTION,
  COMPACT_WINDOW_KEYWORDS,
  CompactEnvLine,
  CompactWindowSelect,
  useCompactEnv,
} from "#/components/shared/settings/compact-window";
import type { SettingsSectionSpec } from "#/components/shared/settings/settings-page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { isHarnessEnabled } from "#/stores/harness-enabled";

export const ICONS: Record<LeadIcon, typeof Robot02Icon> = {
  Robot02Icon,
  Brain02Icon,
  Flowchart01Icon,
  Target02Icon,
  Shield01Icon,
  MagicWand01Icon,
  SparklesIcon,
  Wrench01Icon,
  Layers01Icon,
  Idea01Icon,
  FlashIcon,
  AiChipIcon,
};

/** `Robot02Icon` → `Robot`: the name a person reads in the icon picker. */
export const iconLabel = (icon: LeadIcon) =>
  icon.replace(/\d*Icon$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");

export const SOURCE_LABELS: Record<LeadSource, string> = {
  personal: "Personal",
  repo: "This repo",
};

/** A lead's name as an id (shared with main's `conductors.create`). */
export const slugify = leadSlug;

/**
 * The page's working copy of a lead: checks as typed, one per line. Its
 * workers carry their roles (FE-179) and its input the tool policy; the
 * Specialists page edits only the workers that have a role.
 */
export interface Draft {
  input: TeamLeadInput;
  checks: string;
  /** False while the id still follows the name. */
  idEdited: boolean;
  /** The personal lead being edited, by id; null for a new one. */
  editing: string | null;
}

export function draftFrom(
  lead: TeamLead,
  editing: string | null,
  overrides?: Partial<TeamLeadInput>,
): Draft {
  // FE-206: a copy is never the Assistant; only an edit keeps the flag.
  const { source: _source, assistant, voice, appearance, ...input } = lead;
  return {
    input: {
      ...input,
      // The voice (FE-212) and the chat's look (FE-216) are the
      // Assistant's: a copy leaves them behind.
      ...(editing !== null && assistant
        ? {
            assistant,
            ...(voice ? { voice } : {}),
            ...(appearance ? { appearance } : {}),
          }
        : {}),
      // Own copies: the Specialists and Tool policy pages edit these (FE-179).
      workers: lead.workers.map((worker) => ({
        ...worker,
        ...(worker.contextFiles
          ? { contextFiles: [...worker.contextFiles] }
          : {}),
      })),
      ...(lead.toolPolicy
        ? { toolPolicy: { deny: [...lead.toolPolicy.deny] } }
        : {}),
      ...overrides,
    },
    checks: lead.checks.join("\n"),
    idEdited: editing !== null,
    editing,
  };
}

export function blankDraft(all: readonly AgentModel[]): Draft {
  // FE-202: a new conductor starts on a harness that is on.
  const on = all.filter((m) => isHarnessEnabled(m.agent));
  const models = on.length ? on : all;
  const model =
    models.find((m) => m.id === "claude-opus-5-5") ??
    models.find((m) => !m.legacy) ??
    models[0];
  const agent = model?.agent ?? "claude";
  const id = model?.id ?? "claude-opus-5-5";
  return {
    input: {
      id: "",
      name: "",
      icon: "Robot02Icon",
      lead: { agent, model: id, effort: null },
      instructions: CONDUCTOR_INSTRUCTIONS,
      contextFiles: [],
      ...CONDUCTOR_DEFAULTS,
      workers: [...CONDUCTOR_DEFAULTS.workers],
      checks: [...CONDUCTOR_DEFAULTS.checks],
      toolPolicy: undefined,
      jev: null,
      permission: null,
    },
    checks: "",
    idEdited: false,
    editing: null,
  };
}

/**
 * The draft as `parseTeamLead` and `savePersonal` take it: an empty tool
 * policy is none at all (FE-179).
 */
export const inputOf = (draft: Draft): TeamLeadInput => {
  const { toolPolicy, ...input } = draft.input;
  return {
    ...input,
    ...(toolPolicy?.deny.length ? { toolPolicy } : {}),
    checks: draft.checks
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  };
};

/** The first free `base`, `base-2`, `base-3`… among `taken`. */
export const freeId = freeLeadId;

/** One labelled line inside a `content` card, drawn like a settings row. */
function _Field({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-8 px-3.5 py-2.5">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
          {label}
        </span>
        {description ? (
          <span className="text-muted-foreground text-xs leading-relaxed">
            {description}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function _ModelSelect({
  value,
  models,
  label,
  onPick,
}: {
  value: string;
  models: readonly AgentModel[];
  label: string;
  onPick: (model: AgentModel) => void;
}) {
  const options = models.filter((model) => !model.legacy || model.id === value);
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        const model = models.find((m) => m.id === next);
        if (model) onPick(model);
      }}
    >
      <SelectTrigger aria-label={label} className="min-w-36">
        <SelectValue>
          {(current: string) => modelName(current) ?? current}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((model) => (
          <SelectItem key={model.id} value={model.id}>
            {model.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The lead's model pill, with Account › when its harness has more than one
 * (FE-197): the account the conductor's own conversation starts on, kept
 * on the conductor; none is the default. A project's conductor has none.
 */
function LeadModelMenu({
  instance,
  onInstance,
  ...props
}: Parameters<typeof ModelMenu>[0] & {
  instance: string | null;
  onInstance: ((id: string | null) => void) | null;
}) {
  const { choice } = useInstanceChoice({
    harness: agentOfModel(props.settings.model),
    value: instance,
    onValue: onInstance ?? undefined,
  });
  return <ModelMenu {...props} account={onInstance ? choice : null} />;
}

/**
 * A conductor's own compact limit (FE-258/D2), over the app's; with its
 * environment line under it when its CLI's variable is set (D6).
 */
function ConductorCompactSelect({
  agent,
  value,
  onChange,
}: {
  agent: "claude" | "antigravity";
  value: TeamLeadInput["compactWindow"];
  onChange: (value: TeamLeadInput["compactWindow"]) => void;
}) {
  const env = useCompactEnv();
  return (
    <CompactWindowSelect
      label="Compact at"
      inherit
      value={value}
      onChange={onChange}
      env={env}
      agents={[agent]}
    />
  );
}

function ConductorCompactEnv({ agent }: { agent: "claude" | "antigravity" }) {
  const env = useCompactEnv();
  return <CompactEnvLine env={env} agents={[agent]} />;
}

/**
 * A conductor draft's editor, as sections the dialog lays out on its pages
 * (FE-95): `Model` (the composer's model and permission pills).
 *
 * `problem` is main's own check (`parseTeamLead`) run on every edit, so
 * Save stays off with the reason shown; `parsed` is what Save sends.
 */
export function conductorEditor({
  draft,
  setDraft,
  takenIds,
  source = "personal",
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  takenIds: Set<string>;
  /** Whose file it is: a repo conductor is checked as one (FE-166). */
  source?: LeadSource;
}): {
  sections: SettingsSectionSpec[];
  problem: string | null;
  parsed: TeamLeadInput | null;
} {
  const { input } = draft;
  const update = (change: Partial<TeamLeadInput>) =>
    setDraft({ ...draft, input: { ...input, ...change } });

  // Main's own check, run on every edit: Save waits until it passes.
  let problem: string | null = null;
  let parsed: TeamLeadInput | null = null;
  try {
    const { source: _source, ...rest } = parseTeamLead(inputOf(draft), source);
    parsed = rest;
  } catch (failure) {
    problem = failure instanceof Error ? failure.message : String(failure);
  }
  if (!problem && draft.editing === null && takenIds.has(input.id))
    problem = `Another conductor already uses the id “${input.id}”.`;

  const sections: SettingsSectionSpec[] = [
    {
      title: "Model",
      rows: [
        {
          label: "Model",
          // FE-202: kept as saved, but said to be unavailable while its
          // harness is off; the pill offers the enabled ones.
          description: isHarnessEnabled(input.lead.agent)
            ? "What it thinks and replies with, and how hard."
            : `${harnessDisabledMessage(input.lead.agent)} Or pick a model of another harness.`,
          keywords: "lead model effort cli claude codex",
          // The composer's own pill (FE-95): the same model and effort a
          // conversation picks, shown the same way, with its Account ›.
          control: (
            <span className="flex min-w-0 items-center gap-1.5">
              <LeadModelMenu
                instance={input.instance ?? null}
                onInstance={
                  source === "repo"
                    ? null
                    : (instance) => update({ instance: instance ?? undefined })
                }
                side="bottom"
                fast={false}
                settings={{
                  ...DEFAULT_SETTINGS,
                  model: input.lead.model,
                  effort: input.lead.effort ?? DEFAULT_SETTINGS.effort,
                }}
                onChange={(next) =>
                  update({
                    lead: {
                      ...input.lead,
                      ...(next.model
                        ? { model: next.model, agent: agentOfModel(next.model) }
                        : {}),
                      ...(next.effort ? { effort: next.effort } : {}),
                    },
                    // Another CLI's account does not carry over.
                    ...(next.model &&
                    agentOfModel(next.model) !== input.lead.agent
                      ? { instance: undefined }
                      : {}),
                  })
                }
              />
            </span>
          ),
        },
        // FE-258/D11: Claude and Antigravity conductors only; Codex keeps
        // its own limit and OpenCode has no such variable.
        ...(compactsAt(input.lead.agent)
          ? [
              {
                label: "Compact at",
                description: COMPACT_WINDOW_DESCRIPTION,
                keywords: COMPACT_WINDOW_KEYWORDS,
                control: (
                  <ConductorCompactSelect
                    agent={input.lead.agent}
                    value={input.compactWindow}
                    onChange={(compactWindow) => {
                      const { compactWindow: _old, ...rest } = input;
                      setDraft({
                        ...draft,
                        input: compactWindow
                          ? { ...rest, compactWindow }
                          : rest,
                      });
                    }}
                  />
                ),
                preview: <ConductorCompactEnv agent={input.lead.agent} />,
              },
            ]
          : []),
        {
          label: "Permissions",
          description: "What it may do without asking.",
          keywords: "permission permissions mode supervised auto bypass",
          control: (
            <PermissionMenu
              side="bottom"
              permission={input.permission ?? DEFAULT_SETTINGS.permission}
              onChange={(permission) => update({ permission })}
            />
          ),
        },
      ],
    },
  ];

  return { sections, problem, parsed };
}
