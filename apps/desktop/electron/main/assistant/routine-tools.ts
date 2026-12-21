// The project Assistant's routine tools (FE-234/D8a): `routines_list`,
// `routines_create`, `routines_update` and `routines_set_enabled`, as main
// answers them.
//
// - They reach the routines only through {@link RoutineAdmin}, which
//   `routines/` hands over (`setRoutineAdmin`): its create and update are the
//   Routines page's own, so the caps and the schedule checks refuse here the
//   same way, and their message goes back to the agent as is.
// - A routine saved here is ALWAYS Off: `enabled: true` on create or update
//   is refused. Turning one on goes only through `routines_set_enabled`,
//   whose approval prompt is the user's own consent in that chat: the
//   `manage_routine` row of the policy is locked to always-ask, so no
//   setting or project rule answers it for them.
// - Nothing runs at create time: a routine's first run waits for its first
//   slot (a Test run is the page's).
import {
  assistantRoutineId,
  assistantRoutineKind,
  ROUTINE_OUTPUT_RULE,
  ROUTINE_SILENCE_RULE,
  type RoutineToolView,
} from "../../../shared/assistant";
import type {
  SessionInputs,
  SessionResults,
} from "../../../shared/conductor-sessions";
import { allModels, type ComposerSettings } from "../../../shared/conversation";
import {
  allowCommandsError,
  checkRoutineInput,
  isTimeZone,
  ROUTINE_DEFAULTS,
  type Routine,
  type RoutineInput,
  type RoutineSchedule,
} from "../../../shared/routines";
import { routineById } from "../routines";
import { namesOf } from "./project";

/** The routines' side of these tools: what `routines/` makes available. */
export interface RoutineAdmin {
  /** A project's routines, by its slug. */
  list(slug: string): Routine[];
  /** As the page's create: the caps and the schedule checks throw. */
  create(slug: string, input: RoutineInput): Routine;
  /** As the page's update. */
  update(id: string, input: RoutineInput): Routine;
  /** As the page's switch. */
  setEnabled(id: string, enabled: boolean): Routine;
}

let admin: RoutineAdmin | null = null;

/** Hand the tools the routines' create, update and switch; null takes it back. */
export function setRoutineAdmin(next: RoutineAdmin | null): void {
  admin = next;
}

/** Sonnet at medium: what a routine made here runs on unless named. */
const ROUTINE_SETTINGS = {
  model: "claude-sonnet-5-5",
  effort: "medium",
  fast: false,
  permission: "manual",
} as const;

/** The efforts a routine made here may name (BE-53). */
const ROUTINE_EFFORTS = ["low", "medium", "high"] as const;

/** Models a routine never runs on (BE-53/D1): routines stay cheap. */
const COSTLY_MODEL = /opus|fable/i;

/** The agents a routine made here may run on (BE-56/D3). */
type ToolAgent = "claude" | "antigravity";

/**
 * The models `models_list` offers `agent` for a routine, its preferred one
 * first: Claude's current ones but Opus and Fable (BE-53/D1), any of agy's
 * (BE-56/D1).
 */
function offeredModels(agent: ToolAgent): string[] {
  const listed = allModels().filter(
    (entry) =>
      entry.agent === agent &&
      !entry.legacy &&
      !(agent === "claude" && COSTLY_MODEL.test(entry.id)),
  );
  return [
    ...listed.filter((entry) => entry.preferred),
    ...listed.filter((entry) => !entry.preferred),
  ].map((entry) => entry.id);
}

/** `model`, checked for a routine on `agent`; the refusal names the offer. */
function modelChecked(model: string, agent: ToolAgent): string {
  if (agent === "claude" && COSTLY_MODEL.test(model))
    throw new Error(
      `${model} is not allowed for a routine: Opus and Fable are left out so routines stay cheap. Use claude-sonnet-5-5 or claude-haiku-5-5.`,
    );
  const offered = offeredModels(agent);
  if (!offered.includes(model))
    throw new Error(
      offered.length
        ? `${model} is not a model models_list offers for ${AGENT_NAMES[agent]}. Use one of: ${offered.join(", ")}.`
        : `${AGENT_NAMES[agent]} lists no models here: is it on and signed in?`,
    );
  return model;
}

const AGENT_NAMES: Record<ToolAgent, string> = {
  claude: "Claude",
  antigravity: "Antigravity",
};

/** The model a routine on `agent` runs on when none is named. */
function defaultModelOf(agent: ToolAgent): string {
  if (agent === "claude") return ROUTINE_SETTINGS.model;
  const first = offeredModels(agent)[0];
  if (!first)
    throw new Error(
      "Antigravity lists no models here: is it on and signed in?",
    );
  return first;
}

function effortChecked(effort: string): ComposerSettings["effort"] {
  if (!(ROUTINE_EFFORTS as readonly string[]).includes(effort))
    throw new Error(`effort must be one of ${ROUTINE_EFFORTS.join(", ")}.`);
  return effort as ComposerSettings["effort"];
}

/**
 * `base` with the model and effort the call names, checked for `agent`.
 *
 * @param switched The agent changed: with no model named, `agent`'s default.
 */
function settingsOf(
  base: ComposerSettings,
  fields: { model?: string; effort?: string },
  agent: ToolAgent,
  switched = false,
): ComposerSettings {
  return {
    ...base,
    ...(fields.model !== undefined
      ? { model: modelChecked(fields.model, agent) }
      : switched
        ? { model: defaultModelOf(agent) }
        : {}),
    ...(fields.effort !== undefined
      ? { effort: effortChecked(fields.effort) }
      : {}),
  };
}

/** The allowed commands, checked (BE-53/D3); the refusal says why. */
function allowChecked(rules: string[]): string[] {
  const error = allowCommandsError(rules);
  if (error) throw new Error(`${error}.`);
  return rules.map((rule) => rule.trim());
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const two = (value: number) => String(value).padStart(2, "0");

/** A schedule in a few words, for the agent to read back. */
function scheduleText(schedule: RoutineSchedule): string {
  switch (schedule.kind) {
    case "cron":
      return `cron ${schedule.expr}`;
    case "once":
      return `once at ${schedule.at}`;
    case "loop":
      return `self-paced, ${schedule.minutes} minutes by default`;
    case "preset": {
      const time = `${two(schedule.hour ?? 0)}:${two(schedule.minute)}`;
      if (schedule.preset === "hourly")
        return `hourly at minute ${two(schedule.minute)}`;
      if (schedule.preset === "weekly")
        return `weekly on ${WEEKDAYS[schedule.weekday ?? 0]} at ${time}`;
      return `${schedule.preset === "weekdays" ? "Monday to Friday" : "daily"} at ${time}`;
    }
  }
}

function viewOf(routine: Routine): RoutineToolView {
  return {
    id: routine.id,
    name: routine.name,
    schedule: scheduleText(routine.schedule),
    timezone: routine.timezone,
    enabled: routine.enabled,
    allowWrites: routine.allowWrites === true,
    agent: routine.agent,
    model: routine.settings.model,
    effort: routine.settings.effort,
    allowCommands: routine.allowCommands ?? [],
    nextRunAt: routine.enabled ? routine.nextRunAt : null,
  };
}

/** The prompt, with the output and silence rules once. */
function withRules(prompt: string): string {
  const text = prompt.trim();
  return text.includes(ROUTINE_OUTPUT_RULE)
    ? text
    : `${text}\n\n${ROUTINE_OUTPUT_RULE}\n${ROUTINE_SILENCE_RULE}`;
}

/** The routine's own input, as the page would send it. */
function inputOf(routine: Routine): RoutineInput {
  const {
    id: _id,
    project: _project,
    nextRunAt: _next,
    createdAt: _created,
    updatedAt: _updated,
    conductor: _conductor,
    ...rest
  } = routine;
  return rest;
}

function checked(candidate: RoutineInput): RoutineInput {
  const input = checkRoutineInput(candidate);
  if (!input)
    throw new Error(
      'The routine does not check. A schedule is {"kind":"preset","preset":"hourly|daily|weekdays|weekly","hour","minute","weekday"}, {"kind":"cron","expr":"m h d M w"} or {"kind":"once","at":"<ISO date-time with offset>"}; hour 0 to 23, minute 0 to 59, weekday 0 to 6; the name and prompt are not empty.',
    );
  return input;
}

function adminOf(): RoutineAdmin {
  if (!admin) throw new Error("Routines are not available here.");
  return admin;
}

/** The zone a routine of this project is read in unless one is named. */
function zoneOf(slug: string): string {
  return (
    routineById(assistantRoutineId("brief", slug))?.timezone ??
    (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
  );
}

/** A routine of `slug`, or why not. */
function ownedBy(slug: string, id: string): Routine {
  const routine = routineById(id);
  if (!routine || routine.project !== slug)
    throw new Error("This project has no routine with that id.");
  return routine;
}

function zoneChecked(zone: string | undefined, slug: string): string {
  const named = zone ?? zoneOf(slug);
  if (!isTimeZone(named))
    throw new Error(
      `${named} is not an IANA time zone, e.g. Asia/Ho_Chi_Minh.`,
    );
  return named;
}

type ToolCall =
  | { action: "routines.list"; input: SessionInputs["routines.list"] }
  | { action: "routines.create"; input: SessionInputs["routines.create"] }
  | { action: "routines.update"; input: SessionInputs["routines.update"] }
  | {
      action: "routines.set_enabled";
      input: SessionInputs["routines.set_enabled"];
    };

/**
 * One `routines.*` call of `project`'s Assistant.
 *
 * @throws With the message the agent is told: a refusal, or a cap or a
 *   schedule check from the routines themselves.
 */
export async function routineToolCall(
  project: string,
  call: ToolCall,
): Promise<SessionResults[ToolCall["action"]]> {
  const { slug } = await namesOf(project);
  const routines = adminOf();
  switch (call.action) {
    case "routines.list":
      return { routines: routines.list(slug).map(viewOf) };
    case "routines.create": {
      const fields = call.input;
      if (fields.enabled === true)
        throw new Error(
          "A new routine is always saved Off. Save it, then call routines_set_enabled when the user asked for it to be on.",
        );
      if (!fields.name || !fields.prompt || !fields.schedule)
        throw new Error("name, prompt and schedule are required.");
      const agent = fields.agent ?? "claude";
      const input = checked({
        name: fields.name,
        prompt: withRules(fields.prompt),
        agent,
        settings: settingsOf(
          { ...ROUTINE_SETTINGS },
          fields,
          agent,
          agent !== "claude",
        ),
        workspace: "current",
        schedule: fields.schedule as unknown as RoutineSchedule,
        timezone: zoneChecked(fields.timezone, slug),
        graceMinutes: ROUTINE_DEFAULTS.graceMinutes,
        timeoutMinutes: ROUTINE_DEFAULTS.timeoutMinutes,
        enabled: false,
        allowWrites: fields.allowWrites === true,
        allowCommands: allowChecked(fields.allowCommands ?? []),
      });
      const routine = routines.create(slug, input);
      return {
        routine: viewOf(routine),
        note: "Saved Off. Nothing ran. When the user asks to turn it on, call routines_set_enabled: its first run is then its first slot.",
      };
    }
    case "routines.update": {
      const { id, ...fields } = call.input;
      if (fields.enabled !== undefined)
        throw new Error(
          "routines_update never turns a routine on or off: use routines_set_enabled.",
        );
      const before = ownedBy(slug, id);
      if (assistantRoutineKind(before.id))
        throw new Error(
          "The Assistant's morning brief and evening wrap are edited on the Routines page.",
        );
      // NOTE: A Codex routine (made on the page) keeps Codex unless the call
      // names an agent; its model is then not this tool's to check.
      const agent = fields.agent ?? before.agent;
      const switched = agent !== before.agent;
      if (
        agent === "codex" &&
        (fields.model !== undefined || fields.effort !== undefined)
      )
        throw new Error(
          "This routine runs on Codex: its model and effort are edited on the Routines page.",
        );
      const input = checked({
        ...inputOf(before),
        agent,
        ...(fields.name !== undefined ? { name: fields.name } : {}),
        ...(fields.prompt !== undefined
          ? { prompt: withRules(fields.prompt) }
          : {}),
        ...(fields.schedule !== undefined
          ? { schedule: fields.schedule as unknown as RoutineSchedule }
          : {}),
        ...(fields.timezone !== undefined
          ? { timezone: zoneChecked(fields.timezone, slug) }
          : {}),
        ...(fields.allowWrites !== undefined
          ? { allowWrites: fields.allowWrites }
          : {}),
        ...(agent !== "codex" &&
        (switched || fields.model !== undefined || fields.effort !== undefined)
          ? { settings: settingsOf(before.settings, fields, agent, switched) }
          : {}),
        // [] clears them.
        ...(fields.allowCommands !== undefined
          ? { allowCommands: allowChecked(fields.allowCommands) }
          : {}),
      });
      const routine = routines.update(before.id, input);
      return {
        routine: viewOf(routine),
        note: routine.enabled
          ? "Saved. It is on: the next run is at nextRunAt."
          : "Saved. It stays Off.",
      };
    }
    case "routines.set_enabled": {
      const before = ownedBy(slug, call.input.id);
      const routine = routines.setEnabled(before.id, call.input.enabled);
      return {
        routine: viewOf(routine),
        note: routine.enabled
          ? "It is on. Tell the user in one line that it is on and when it first runs (nextRunAt, in its zone). Nothing runs now."
          : "It is off.",
      };
    }
  }
}
