import {
  ArrowDown01Icon,
  BubbleChatAddIcon,
  Cancel01Icon,
  Clock01Icon,
  Folder01Icon,
  GitBranchIcon,
  UnfoldMoreIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { assistantRoutineKind } from "#/../shared/assistant";
import { effectiveKnobs } from "#/../shared/autonomy";
import {
  agentOfModel,
  type ComposerSettings,
  DEFAULT_SETTINGS,
  settingsFor,
} from "#/../shared/conversation";
import { harnessDisabledMessage } from "#/../shared/harness-enabled";
import type { TeamLead } from "#/../shared/orchestration";
import {
  checkRoutineInput,
  isTimeZone,
  LOOP_MINUTES_MAX,
  LOOP_MINUTES_MIN,
  ROUTINE_DEFAULTS,
  ROUTINE_PRESETS,
  type Routine,
  type RoutineAgent,
  type RoutineInput,
  type RoutinePreset,
  type RoutineSchedule,
  type RoutineWorkspace,
} from "#/../shared/routines";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import {
  ModelMenu,
  PermissionMenu,
  PILL,
} from "#/components/shared/conversation/composer.menus";
import {
  describeSchedule,
  errorText,
  isoToZoned,
  machineTimeZone,
  PRESET_LABELS,
  timeZones,
  WEEKDAY_LABELS,
  zonedToIso,
} from "#/components/shared/routines/routine-format";
import {
  routineOwner,
  useRoutineLeads,
} from "#/components/shared/routines/routine-owner";
import { RoutineTrust } from "#/components/shared/routines/routine-trust";
import { SettingsPage } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "#/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "#/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Input } from "#/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { Switch } from "#/components/ui/switch";
import { Textarea } from "#/components/ui/textarea";
import { cn } from "#/lib/utils";
import { useProjectAutonomy } from "#/stores/autonomy";
import { isHarnessEnabled } from "#/stores/harness-enabled";
import { useRoutines } from "#/stores/routines";

type ScheduleKind = RoutineSchedule["kind"];

// Simple to advanced. "Self-paced" is the word the schedule's own sentence
// uses for a loop (`describeSchedule`), so the picker and the summary agree.
const SCHEDULE_KINDS = [
  { value: "preset" as const, label: "Repeat" },
  { value: "once" as const, label: "Once" },
  { value: "loop" as const, label: "Self-paced" },
  { value: "cron" as const, label: "Cron" },
];

/** A new loop's pace when its agent says nothing (FE-172). */
const LOOP_DEFAULT_MINUTES = 60;

/** Where a run works, as the composer's pills read. */
const WORKSPACES: Record<
  RoutineWorkspace,
  { label: string; description: string; icon: typeof Folder01Icon }
> = {
  current: {
    label: "Project folder",
    description: "Works in this project's folder, as you do.",
    icon: Folder01Icon,
  },
  worktree: {
    label: "New worktree",
    description:
      "A fresh worktree per run. One the agent changed is kept for you to review.",
    icon: GitBranchIcon,
  },
};

/** OpenCode has no headless engine, so it never runs a routine. */
const NOT_HEADLESS = ["opencode"] as const;

/** The form as typed: numbers stay text until Save reads them. */
interface Draft {
  /**
   * A routine's name as saved, kept while its prompt is: there is no
   * field for it, a name is the start of the prompt.
   */
  name: string;
  /** The prompt `name` was saved with. */
  namedPrompt: string;
  prompt: string;
  agent: RoutineAgent;
  settings: ComposerSettings;
  workspace: RoutineWorkspace;
  kind: ScheduleKind;
  preset: RoutinePreset;
  /** `HH:MM`, for every preset but hourly. */
  time: string;
  /** Minutes past the hour, for hourly. */
  minute: string;
  weekday: number;
  cron: string;
  /** A `datetime-local` value, read in `timezone`. */
  once: string;
  /** A loop's pace when its agent says nothing, in minutes. */
  loop: string;
  timezone: string;
  grace: string;
  timeout: string;
  enabled: boolean;
  /** FE-234: off is read-only. */
  allowWrites: boolean;
  /** BE-53: Bash rules a run uses without asking; the Assistant sets them. */
  allowCommands: string[];
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function blankDraft(): Draft {
  const tomorrow = new Date(Date.now() + 24 * 3600_000);
  // FE-202: a new routine starts on a harness that is on.
  const agent: RoutineAgent =
    !isHarnessEnabled("claude") && isHarnessEnabled("codex")
      ? "codex"
      : "claude";
  return {
    name: "",
    namedPrompt: "",
    prompt: "",
    agent,
    settings: settingsFor(agent, DEFAULT_SETTINGS),
    workspace: "current",
    kind: "preset",
    preset: "daily",
    time: "09:00",
    minute: "0",
    weekday: 1,
    cron: "0 9 * * 1-5",
    once: `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T09:00`,
    loop: String(LOOP_DEFAULT_MINUTES),
    timezone: machineTimeZone(),
    grace: String(ROUTINE_DEFAULTS.graceMinutes),
    timeout: String(ROUTINE_DEFAULTS.timeoutMinutes),
    // FE-234: a new routine is Off until the person turns it on.
    enabled: false,
    allowWrites: false,
    allowCommands: [],
  };
}

function draftFrom(routine: Routine): Draft {
  const draft: Draft = {
    ...blankDraft(),
    name: routine.name,
    namedPrompt: routine.prompt,
    prompt: routine.prompt,
    agent: routine.agent,
    settings: routine.settings,
    workspace: routine.workspace,
    kind: routine.schedule.kind,
    timezone: routine.timezone,
    grace: String(routine.graceMinutes),
    timeout: String(routine.timeoutMinutes),
    enabled: routine.enabled,
    allowWrites: routine.allowWrites === true,
    allowCommands: routine.allowCommands ?? [],
  };
  const schedule = routine.schedule;
  if (schedule.kind === "cron") draft.cron = schedule.expr;
  if (schedule.kind === "loop") draft.loop = String(schedule.minutes);
  if (schedule.kind === "once")
    draft.once = isoToZoned(schedule.at, routine.timezone) || draft.once;
  if (schedule.kind === "preset") {
    draft.preset = schedule.preset;
    draft.minute = String(schedule.minute);
    draft.time = `${pad(schedule.hour ?? 9)}:${pad(schedule.minute)}`;
    draft.weekday = schedule.weekday ?? 1;
  }
  return draft;
}

/** How long a name taken from the prompt may be. */
const NAME_FROM_PROMPT_MAX = 60;

/**
 * A routine's name, from the start of its `prompt`: the first line
 * with words in it, cut at a word near {@link NAME_FROM_PROMPT_MAX}.
 */
function nameFromPrompt(prompt: string): string {
  const line =
    prompt
      .split("\n")
      .map((text) => text.replace(/^(\s*([#>*-]+|\d+[.)])\s+)+/, "").trim())
      .find((text) => /[\p{L}\p{N}]/u.test(text)) ?? "";
  if (line.length <= NAME_FROM_PROMPT_MAX) return line;
  const cut = line.slice(0, NAME_FROM_PROMPT_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > 20 ? cut.slice(0, space) : cut).replace(/[\s,.;:(-]+$/, "")}…`;
}

/** A whole number typed in `text`, or null. */
function wholeNumber(text: string): number | null {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

/** The control a problem belongs to, so that control can show it. */
type ProblemField =
  | "prompt"
  | "schedule"
  | "timezone"
  | "grace"
  | "timeout"
  | "model";

/** Why the draft cannot be saved, and where. */
interface Problem {
  problem: string;
  field: ProblemField;
}

/** Which control each draft key is typed in, to know what was touched. */
const FIELD_OF: Partial<Record<keyof Draft, ProblemField>> = {
  prompt: "prompt",
  agent: "model",
  settings: "model",
  kind: "schedule",
  preset: "schedule",
  time: "schedule",
  minute: "schedule",
  weekday: "schedule",
  cron: "schedule",
  once: "schedule",
  loop: "schedule",
  timezone: "timezone",
  grace: "grace",
  timeout: "timeout",
};

function scheduleProblem(problem: string): Problem {
  return { problem, field: "schedule" };
}

/** The schedule the draft describes, or why it does not. */
function readSchedule(draft: Draft): RoutineSchedule | Problem {
  if (draft.kind === "cron") {
    const expr = draft.cron.trim();
    return expr.split(/\s+/).length === 5
      ? { kind: "cron", expr }
      : scheduleProblem(
          "A cron expression has five fields: minute, hour, day, month and weekday.",
        );
  }
  if (draft.kind === "loop") {
    const minutes = wholeNumber(draft.loop);
    return minutes !== null &&
      minutes >= LOOP_MINUTES_MIN &&
      minutes <= LOOP_MINUTES_MAX
      ? { kind: "loop", minutes }
      : scheduleProblem(
          `A loop runs every ${LOOP_MINUTES_MIN} to ${LOOP_MINUTES_MAX} minutes.`,
        );
  }
  if (draft.kind === "once") {
    if (!isTimeZone(draft.timezone))
      return { problem: "Pick a known time zone.", field: "timezone" };
    const at = zonedToIso(draft.once, draft.timezone);
    return at
      ? { kind: "once", at }
      : scheduleProblem("Pick the date and time to run it.");
  }
  if (draft.preset === "hourly") {
    const minute = wholeNumber(draft.minute);
    return minute !== null && minute <= 59
      ? { kind: "preset", preset: "hourly", minute }
      : scheduleProblem("Minutes past the hour go from 0 to 59.");
  }
  const match = /^(\d{1,2}):(\d{2})/.exec(draft.time);
  if (!match) return scheduleProblem("Pick the time to run it.");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59)
    return scheduleProblem("Pick the time to run it.");
  return draft.preset === "weekly"
    ? { kind: "preset", preset: "weekly", hour, minute, weekday: draft.weekday }
    : { kind: "preset", preset: draft.preset, hour, minute };
}

/**
 * The name a routine saves with.
 *
 * NOTE: An edit that leaves the prompt alone keeps the name it had.
 */
function draftName(draft: Draft): string {
  return draft.name.trim() && draft.prompt === draft.namedPrompt
    ? draft.name
    : nameFromPrompt(draft.prompt);
}

/**
 * What Save sends, through the check main applies (`checkRoutineInput`),
 * or the first reason it cannot be sent.
 */
function readDraft(draft: Draft): { input: RoutineInput } | Problem {
  if (!draft.prompt.trim())
    return { problem: "Write the prompt it runs.", field: "prompt" };
  const name = draftName(draft);
  if (!name) return { problem: "Write the prompt it runs.", field: "prompt" };
  const schedule = readSchedule(draft);
  if ("problem" in schedule) return schedule;
  if (!isTimeZone(draft.timezone))
    return { problem: "Pick a known time zone.", field: "timezone" };
  const grace = wholeNumber(draft.grace);
  if (grace === null || grace > 7 * 24 * 60)
    return { problem: "Grace is 0 to 10080 minutes.", field: "grace" };
  const timeout = wholeNumber(draft.timeout);
  if (timeout === null || timeout < 1 || timeout > 24 * 60)
    return { problem: "Timeout is 1 to 1440 minutes.", field: "timeout" };
  // FE-202: a routine on a harness turned off stays as saved, and can be
  // saved off; to run it again, pick a model of a harness that is on.
  if (draft.enabled && !isHarnessEnabled(draft.agent))
    return {
      problem: `${harnessDisabledMessage(draft.agent)} Or pick a model of another harness.`,
      field: "model",
    };
  const input = checkRoutineInput({
    name,
    prompt: draft.prompt,
    agent: draft.agent,
    settings: draft.settings,
    workspace: draft.workspace,
    schedule,
    timezone: draft.timezone,
    graceMinutes: grace,
    timeoutMinutes: timeout,
    enabled: draft.enabled,
    allowWrites: draft.allowWrites,
    allowCommands: draft.allowCommands,
  } satisfies RoutineInput);
  return input
    ? { input }
    : { problem: "Pick a model this agent offers, then save.", field: "model" };
}

/** A routine's allowed commands (BE-53), each with its remove button. */
function AllowedCommands({
  rules,
  onChange,
}: {
  rules: string[];
  onChange: (rules: string[]) => void;
}) {
  return (
    <ul className="flex min-w-0 flex-col items-end gap-1">
      {rules.map((rule) => (
        <li key={rule} className="flex min-w-0 max-w-full items-center gap-1">
          <code className="bg-muted min-w-0 truncate rounded px-1.5 py-0.5 font-mono text-xs">
            {rule}
          </code>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            aria-label={`Remove ${rule}`}
            onClick={() => onChange(rules.filter((entry) => entry !== rule))}
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              strokeWidth={2}
              aria-hidden="true"
            />
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** A label above its field, for the fields too wide for a settings row. */
function Field({
  label,
  hint,
  htmlFor,
  after,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor: string;
  /** A line under the hint. */
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label
        htmlFor={htmlFor}
        className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium"
      >
        {label}
      </label>
      {children}
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      {after}
    </div>
  );
}

/** A small whole-number box with its unit after it. */
function MinutesInput({
  label,
  value,
  invalid,
  onChange,
}: {
  label: string;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <span className="flex items-center gap-2">
      <Input
        aria-label={label}
        aria-invalid={invalid || undefined}
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-20 text-right tabular-nums"
      />
      <span className="text-muted-foreground text-xs">min</span>
    </span>
  );
}

/** A schedule sentence as the tail of "Runs …": "Every day" reads "every day". */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * When it runs: a preset, one date-time, a loop its agent paces, or a cron
 * expression; the time zone it is read in; and a line saying what it makes
 * of them.
 */
function ScheduleEditor({
  draft,
  update,
  invalid,
  zones,
}: {
  draft: Draft;
  update: (change: Partial<Draft>) => void;
  /** Whether a field shows its problem: only once it may scold. */
  invalid: (field: ProblemField) => boolean;
  zones: readonly string[];
}) {
  const id = useId();
  const schedule = readSchedule(draft);
  const scheduleInvalid = invalid("schedule") || undefined;
  const zoneKnown = isTimeZone(draft.timezone);
  // A loop counts minutes, not clock times, so its zone means nothing;
  // but a zone that is wrong stays, so the footer's problem points somewhere.
  const showZone = draft.kind !== "loop" || !zoneKnown;
  return (
    <div className="flex flex-col gap-4 rounded-xl border px-4 py-3.5">
      <SegmentedControl
        label="Schedule kind"
        semantics="pressed"
        value={draft.kind}
        options={SCHEDULE_KINDS}
        onChange={(kind) => update({ kind })}
        className="self-start"
      />
      {draft.kind === "preset" && (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Repeats" htmlFor={`${id}-preset`}>
            <Select
              value={draft.preset}
              onValueChange={(value) =>
                update({ preset: value as RoutinePreset })
              }
            >
              <SelectTrigger id={`${id}-preset`} className="min-w-32">
                <SelectValue>
                  {(value: RoutinePreset) => PRESET_LABELS[value]}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {ROUTINE_PRESETS.map((preset) => (
                  <SelectItem key={preset} value={preset}>
                    {PRESET_LABELS[preset]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {draft.preset === "weekly" && (
            <Field label="On" htmlFor={`${id}-weekday`}>
              <Select
                value={String(draft.weekday)}
                onValueChange={(value) => update({ weekday: Number(value) })}
              >
                <SelectTrigger id={`${id}-weekday`} className="min-w-32">
                  <SelectValue>
                    {(value: string) => WEEKDAY_LABELS[Number(value)]}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {WEEKDAY_LABELS.map((label, day) => (
                    <SelectItem key={label} value={String(day)}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          {draft.preset === "hourly" ? (
            <Field label="Minutes past the hour" htmlFor={`${id}-minute`}>
              <Input
                id={`${id}-minute`}
                inputMode="numeric"
                value={draft.minute}
                aria-invalid={scheduleInvalid}
                onChange={(event) => update({ minute: event.target.value })}
                className="w-20 tabular-nums"
              />
            </Field>
          ) : (
            <Field label="At" htmlFor={`${id}-time`}>
              <Input
                id={`${id}-time`}
                type="time"
                value={draft.time}
                aria-invalid={scheduleInvalid}
                onChange={(event) => update({ time: event.target.value })}
                className="w-28 tabular-nums"
              />
            </Field>
          )}
        </div>
      )}
      {draft.kind === "once" && (
        <Field label="Run on" htmlFor={`${id}-once`}>
          <Input
            id={`${id}-once`}
            type="datetime-local"
            value={draft.once}
            aria-invalid={scheduleInvalid}
            onChange={(event) => update({ once: event.target.value })}
            className="w-56 tabular-nums"
          />
        </Field>
      )}
      {draft.kind === "loop" && (
        <Field
          label="Run again after"
          hint={`The agent picks when each next run happens, or ends the loop. This is the wait when it doesn't say: ${LOOP_MINUTES_MIN} to ${LOOP_MINUTES_MAX} minutes.`}
          htmlFor={`${id}-loop`}
        >
          <span className="flex items-center gap-2">
            <Input
              id={`${id}-loop`}
              inputMode="numeric"
              value={draft.loop}
              aria-invalid={scheduleInvalid}
              onChange={(event) => update({ loop: event.target.value })}
              className="w-20 text-right tabular-nums"
            />
            <span className="text-muted-foreground text-xs">min</span>
          </span>
        </Field>
      )}
      {draft.kind === "cron" && (
        <Field
          label="Cron expression"
          hint="Five fields: minute, hour, day of month, month, day of week."
          htmlFor={`${id}-cron`}
        >
          <Input
            id={`${id}-cron`}
            value={draft.cron}
            spellCheck={false}
            placeholder="0 9 * * 1-5"
            aria-invalid={scheduleInvalid}
            onChange={(event) => update({ cron: event.target.value })}
            className="font-mono"
          />
        </Field>
      )}
      {showZone && (
        <Field
          label="Time zone"
          hint="The clock the schedule is read in."
          htmlFor={`${id}-zone`}
        >
          <TimeZoneCombobox
            id={`${id}-zone`}
            value={draft.timezone}
            zones={zones}
            invalid={invalid("timezone")}
            onPick={(timezone) => update({ timezone })}
          />
        </Field>
      )}
      <p className="flex items-center gap-1.5 border-t pt-3 text-xs">
        <HugeiconsIcon
          icon={Clock01Icon}
          className="text-muted-foreground size-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        {"problem" in schedule ? (
          <span className="text-destructive">{schedule.problem}</span>
        ) : (
          <span className="text-foreground/80">
            Runs {lowerFirst(describeSchedule(schedule, draft.timezone))}
          </span>
        )}
      </p>
    </div>
  );
}

/**
 * A new routine starts in the project's dial permission when it has one
 * (PD-08), until the menu is used (`follow` off). The dial may land after
 * the open, so it is read on every render rather than copied into the draft.
 */
function useDialDraft(
  stored: Draft,
  slug: string | null,
  follow: boolean,
): Draft {
  const dial = useProjectAutonomy(slug);
  const permission = follow && dial ? effectiveKnobs(dial).permission : null;
  return useMemo(
    () =>
      permission
        ? { ...stored, settings: { ...stored.settings, permission } }
        : stored,
    [stored, permission],
  );
}

/**
 * New and Edit: one dialog. The prompt is written as in the chat's
 * composer, its model, permissions and workspace as pills under it. Save goes
 * through the check main applies, so what it sends is what main accepts.
 *
 * Mount it with a `key` per opening, so each one starts from its own draft.
 */
export function RoutineForm({
  routine,
  conductor,
  onClose,
  onSaved,
}: {
  /** The one to edit; absent for a new one. */
  routine?: Routine;
  /**
   * The conductor a new one is for (FE-211), by id and name: it runs in
   * that conductor's chat, on its agent, so the model, permission and
   * workspace pills are not asked. An edited routine says its own.
   */
  conductor?: { id: string; name: string };
  onClose: () => void;
  onSaved: (routine: Routine) => void;
}) {
  // Who runs it (FE-211): a conductor, in its chat, or nobody, a new chat
  // each run. The Assistant's brief and wrap are always the Assistant's.
  const builtIn = routine ? assistantRoutineKind(routine.id) !== null : false;
  const [runsAs, setRunsAs] = useState<string | null>(
    () => conductor?.id ?? routine?.conductor ?? null,
  );
  const leads = useRoutineLeads(useRoutines((state) => state.slug));
  const ownerLead = routine
    ? routineOwner({ id: routine.id, conductor: runsAs }, leads)
    : (leads.find((lead) => lead.id === runsAs) ?? null);
  const owner = builtIn || runsAs !== null;
  const ownerName = ownerLead?.name ?? conductor?.name ?? "the conductor";
  const id = useId();
  const create = useRoutines((state) => state.create);
  const save = useRoutines((state) => state.update);
  const [stored, setDraft] = useState<Draft>(() =>
    routine ? draftFrom(routine) : blankDraft(),
  );
  const slug = useRoutines((state) => state.slug);
  const [permissionPicked, setPermissionPicked] = useState(false);
  const draft = useDialDraft(
    stored,
    routine ? null : slug,
    !routine && !permissionPicked,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new form is not scolded before it is used: a field shows its problem
  // once it was changed, or everywhere once Save was tried.
  const [attempted, setAttempted] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<ProblemField>>(
    () => new Set(),
  );
  const zones = useMemo(() => timeZones(), []);
  const update = (change: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...change }));
    const fields = Object.keys(change).flatMap((key) => {
      const field = FIELD_OF[key as keyof Draft];
      return field ? [field] : [];
    });
    if (fields.some((field) => !touched.has(field)))
      setTouched((current) => new Set([...current, ...fields]));
  };
  const read = readDraft(draft);
  const invalid = (field: ProblemField) =>
    "problem" in read &&
    read.field === field &&
    (attempted || touched.has(field));
  const name = draft.prompt.trim() ? draftName(draft) : "";
  const title = routine ? "Edit routine" : "New routine";
  const message = error ?? ("problem" in read ? read.problem : null);

  const submit = async () => {
    if ("problem" in read) setAttempted(true);
    if (!("input" in read) || busy) return;
    setBusy(true);
    try {
      // The brief and wrap say nothing of it: main keeps them the
      // Assistant's. Any other says whose it is, null for nobody's.
      const input = builtIn ? read.input : { ...read.input, conductor: runsAs };
      const saved = routine
        ? await save(routine.id, input)
        : await create(input);
      setError(null);
      onSaved(saved);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? errorText(failure.message)
          : "Could not save the routine.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="flex h-[min(760px,88vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6">
            <SettingsPage
              title={title}
              description={
                owner
                  ? `Runs on a schedule in ${ownerName}'s chat, on its agent and settings.`
                  : "An agent that runs on a schedule. Each run is a new conversation in Sessions."
              }
              searchable={false}
              compact
              sections={[
                {
                  title: "Task",
                  hideTitle: true,
                  content: (
                    <div className="flex flex-col gap-3">
                      <Field
                        label="Runs as"
                        htmlFor={`${id}-runs-as`}
                        hint={
                          owner
                            ? "A hidden turn in this conductor's own chat, on its agent and settings."
                            : "A new chat on every run, with the model and permissions below."
                        }
                      >
                        <RunsAsMenu
                          id={`${id}-runs-as`}
                          leads={leads}
                          value={runsAs}
                          fixed={builtIn ? ownerLead : undefined}
                          onChange={setRunsAs}
                        />
                      </Field>
                      <Field
                        label="Prompt"
                        hint={
                          owner
                            ? "Sent to the conductor's chat on every run, as a note from Lanework."
                            : "Sent as the first message of a new conversation on every run. If there's nothing to report, the run ends quietly."
                        }
                        htmlFor={`${id}-prompt`}
                        after={
                          name && (
                            <p className="text-muted-foreground text-xs">
                              Shows as{" "}
                              <span className="text-foreground font-medium">
                                {name}
                              </span>
                            </p>
                          )
                        }
                      >
                        <PromptBox
                          id={`${id}-prompt`}
                          draft={draft}
                          update={update}
                          promptInvalid={invalid("prompt")}
                          modelInvalid={invalid("model")}
                          onPermission={() => setPermissionPicked(true)}
                          bare={owner}
                        />
                      </Field>
                      {/* Under the prompt: its model pill picks the agent whose trust this is. */}
                      {!owner && (
                        <RoutineTrust slug={slug} agent={draft.agent} />
                      )}
                    </div>
                  ),
                },
                {
                  title: "Schedule",
                  content: (
                    <ScheduleEditor
                      draft={draft}
                      update={update}
                      invalid={invalid}
                      zones={zones}
                    />
                  ),
                },
                {
                  title: "Limits",
                  rows: [
                    {
                      label: "Grace",
                      description:
                        "How late a missed run can still start, for example after the Mac slept.",
                      control: (
                        <MinutesInput
                          label="Grace in minutes"
                          value={draft.grace}
                          invalid={invalid("grace")}
                          onChange={(grace) => update({ grace })}
                        />
                      ),
                    },
                    {
                      label: "Allow writes",
                      description:
                        "Off keeps runs read-only. Commit, push, release and moving a card to done always ask.",
                      control: (
                        <Switch
                          aria-label="Allow writes"
                          checked={draft.allowWrites}
                          onCheckedChange={(allowWrites) =>
                            update({ allowWrites })
                          }
                        />
                      ),
                    },
                    ...(draft.allowCommands.length
                      ? [
                          {
                            label: "Allowed commands",
                            description:
                              "A run uses these without asking. Remove one to make it ask again.",
                            control: (
                              <AllowedCommands
                                rules={draft.allowCommands}
                                onChange={(allowCommands) =>
                                  update({ allowCommands })
                                }
                              />
                            ),
                          },
                        ]
                      : []),
                    {
                      label: "Timeout",
                      description: "A run still going after this is stopped.",
                      control: (
                        <MinutesInput
                          label="Timeout in minutes"
                          value={draft.timeout}
                          invalid={invalid("timeout")}
                          onChange={(timeout) => update({ timeout })}
                        />
                      ),
                    },
                  ],
                },
              ]}
            />
          </div>
          <footer className="flex items-center justify-end gap-2 border-t px-5 py-2.5">
            <p
              role={error ? "alert" : undefined}
              title={message ?? undefined}
              className={cn(
                // Two lines at most: a long error from main must not push
                // the buttons off.
                "mr-auto line-clamp-2 min-w-0 text-xs leading-snug",
                error ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {message}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={busy || !("input" in read)}
            >
              {busy ? "Saving…" : routine ? "Save" : "Create routine"}
            </Button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Who runs the routine (FE-211): a new chat each run, or one of the
 * project's conductors in its own chat. `fixed` (the Assistant's brief and
 * wrap) shows the owner and offers nothing else.
 */
function RunsAsMenu({
  id,
  leads,
  value,
  fixed,
  onChange,
}: {
  id: string;
  leads: readonly TeamLead[];
  value: string | null;
  fixed?: TeamLead | null;
  onChange: (conductor: string | null) => void;
}) {
  const picked = fixed ?? leads.find((lead) => lead.id === value) ?? null;
  const label = picked
    ? picked.name
    : value
      ? "A conductor that is gone"
      : "New chat each run";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        id={id}
        disabled={fixed !== undefined}
        className={cn(PILL, "self-start border data-disabled:opacity-70")}
      >
        {picked ? (
          <ConductorMark lead={picked} className="size-3.5 shrink-0" />
        ) : (
          <HugeiconsIcon
            icon={BubbleChatAddIcon}
            className="size-3.5"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        )}
        <span>{label}</span>
        {fixed === undefined && (
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className="text-muted-foreground size-3.5"
            strokeWidth={2}
            aria-hidden="true"
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="min-w-56">
        <DropdownMenuItem
          onClick={() => onChange(null)}
          className={cn(value === null && "bg-foreground/[0.08]")}
        >
          <HugeiconsIcon
            icon={BubbleChatAddIcon}
            className="size-3.5"
            strokeWidth={1.8}
          />
          New chat each run
        </DropdownMenuItem>
        {leads.length > 0 && <DropdownMenuSeparator />}
        {leads.map((lead) => (
          <DropdownMenuItem
            key={lead.id}
            onClick={() => onChange(lead.id)}
            className={cn(value === lead.id && "bg-foreground/[0.08]")}
          >
            <ConductorMark lead={lead} className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{lead.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The prompt as the chat's composer writes one: the text, then its model
 * (any CLI's, which picks the agent), permissions and workspace as pills.
 */
function PromptBox({
  id,
  draft,
  update,
  promptInvalid,
  modelInvalid,
  onPermission,
  bare = false,
}: {
  id: string;
  draft: Draft;
  /** No pills: a conductor's routine runs on the conductor's own. */
  bare?: boolean;
  update: (change: Partial<Draft>) => void;
  promptInvalid: boolean;
  /** The model can't be saved: its pill is ringed. */
  modelInvalid: boolean;
  /** The person picked a permission: the project's dial no longer leads. */
  onPermission: () => void;
}) {
  return (
    <div
      data-invalid={promptInvalid || undefined}
      className="border-input focus-within:border-ring/60 bg-background data-invalid:border-destructive data-invalid:ring-destructive/20 dark:data-invalid:ring-destructive/40 flex flex-col rounded-xl border transition-colors data-invalid:ring-2"
    >
      <Textarea
        id={id}
        value={draft.prompt}
        aria-invalid={promptInvalid || undefined}
        maxLength={20_000}
        placeholder="Read the open issues and summarise what changed since yesterday."
        onChange={(event) => update({ prompt: event.target.value })}
        className="max-h-80 min-h-32 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0 aria-invalid:ring-0 dark:bg-transparent"
      />
      <div
        hidden={bare}
        className="flex flex-wrap items-center gap-0.5 px-1.5 pb-1.5"
      >
        <span
          data-invalid={modelInvalid || undefined}
          className="data-invalid:ring-destructive/40 flex rounded-lg data-invalid:ring-2"
        >
          <ModelMenu
            side="top"
            exclude={NOT_HEADLESS}
            settings={draft.settings}
            onChange={(next) => {
              const settings = { ...draft.settings, ...next };
              const agent = agentOfModel(settings.model);
              update({
                // OpenCode is left out of the menu, so it never lands here.
                agent: agent === "opencode" ? "claude" : agent,
                settings,
              });
            }}
          />
        </span>
        <PermissionMenu
          side="top"
          permission={draft.settings.permission}
          onChange={(permission) => {
            onPermission();
            update({ settings: { ...draft.settings, permission } });
          }}
        />
        <WorkspaceMenu
          workspace={draft.workspace}
          onChange={(workspace) => update({ workspace })}
        />
      </div>
    </div>
  );
}

/** Where a run works, as a pill beside the permission one. */
function WorkspaceMenu({
  workspace,
  onChange,
}: {
  workspace: RoutineWorkspace;
  onChange: (workspace: RoutineWorkspace) => void;
}) {
  const current = WORKSPACES[workspace];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Workspace: ${current.label}`}
        className={PILL}
      >
        <HugeiconsIcon
          icon={current.icon}
          className="size-3.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span>{current.label}</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          className="text-muted-foreground size-3.5"
          strokeWidth={2}
          aria-hidden="true"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={6}
        className="flex w-[22rem] flex-col gap-1 p-1.5"
      >
        {(["current", "worktree"] as const).map((entry) => (
          <DropdownMenuItem
            key={entry}
            onClick={() => onChange(entry)}
            className={cn(
              "items-start gap-3 rounded-lg px-3 py-2.5",
              entry === workspace && "bg-foreground/[0.08]",
            )}
          >
            <HugeiconsIcon
              icon={WORKSPACES[entry].icon}
              className="mt-0.5 size-4 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                {WORKSPACES[entry].label}
              </span>
              <span className="text-muted-foreground text-xs leading-snug">
                {WORKSPACES[entry].description}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function normalizeZoneSearch(text: string): string {
  return text.trim().toLowerCase().replaceAll("_", " ");
}

/** Filterable IANA time zone picker for the routine schedule. */
function TimeZoneCombobox({
  id,
  value,
  zones,
  invalid,
  onPick,
}: {
  id: string;
  value: string;
  zones: readonly string[];
  invalid: boolean;
  onPick: (zone: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeZone, setActiveZone] = useState(value);
  const listRef = useRef<HTMLDivElement>(null);

  const allZones = useMemo(
    () => (value && !zones.includes(value) ? [value, ...zones] : zones),
    [value, zones],
  );
  const needle = normalizeZoneSearch(query);
  const matched = useMemo(
    () =>
      needle
        ? allZones.filter((zone) => normalizeZoneSearch(zone).includes(needle))
        : allZones,
    [allZones, needle],
  );

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const checked = listRef.current?.querySelector<HTMLElement>(
        '[data-slot="command-item"][data-checked="true"]',
      );
      checked?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const handleQueryChange = (nextQuery: string) => {
    setQuery(nextQuery);
    const nextNeedle = normalizeZoneSearch(nextQuery);
    const nextMatched = nextNeedle
      ? allZones.filter((zone) =>
          normalizeZoneSearch(zone).includes(nextNeedle),
        )
      : allZones;
    if (nextMatched.length > 0 && !nextMatched.includes(activeZone)) {
      setActiveZone(nextMatched[0]);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setQuery("");
          setActiveZone(value);
        }
      }}
    >
      <PopoverTrigger
        render={
          <button
            id={id}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-invalid={invalid || undefined}
            data-slot="select-trigger"
            data-size="default"
            className="border-input bg-input/20 focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 flex h-7 w-56 items-center justify-between gap-1.5 rounded-md border px-2 py-1.5 text-xs/relaxed whitespace-nowrap transition-colors outline-none focus-visible:ring-2 aria-invalid:ring-2 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5"
          >
            <span className="truncate">{value}</span>
            <HugeiconsIcon
              icon={UnfoldMoreIcon}
              strokeWidth={2}
              className="text-muted-foreground pointer-events-none size-3.5"
              aria-hidden="true"
            />
          </button>
        }
      />
      <PopoverContent
        align="start"
        className="flex max-h-(--available-height) w-64 flex-col gap-0 overflow-hidden p-0"
      >
        <Command
          shouldFilter={false}
          value={activeZone}
          onValueChange={setActiveZone}
          className="min-h-0 flex-1"
        >
          <CommandInput
            placeholder="Search time zone…"
            value={query}
            onValueChange={handleQueryChange}
          />
          <CommandList ref={listRef} className="max-h-80 min-h-0 flex-1">
            <CommandEmpty>No time zone found.</CommandEmpty>
            {matched.map((zone) => (
              <CommandItem
                key={zone}
                value={zone}
                data-checked={zone === value ? "true" : undefined}
                onSelect={() => {
                  onPick(zone);
                  setOpen(false);
                }}
              >
                <span className="truncate">{zone}</span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
