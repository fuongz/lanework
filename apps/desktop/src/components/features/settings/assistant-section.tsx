import { AiChat02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  ASSISTANT_ACTION_COPY,
  ASSISTANT_ACTIONS,
  ASSISTANT_LEVEL_COPY,
  ASSISTANT_LEVELS,
  ASSISTANT_VOICE_COPY,
  type AssistantAction,
  type AssistantLevel,
  assistantVoice,
  isLockedAction,
} from "#/../shared/assistant";
import {
  ASSISTANT_VOICES,
  type AssistantVoice,
} from "#/../shared/orchestration";
import type { Project } from "#/../shared/projects";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  SETTINGS_BUTTON,
  SettingsCard,
  SettingsPage,
  type SettingsRowSpec,
  type SettingsSectionSpec,
} from "#/components/shared/settings/settings-page";
import { SettingsScope } from "#/components/shared/settings/settings-scope";
import { buttonVariants } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Input } from "#/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { Switch } from "#/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import {
  type AssistantRoutine,
  useAssistantPolicy,
  useAssistantSchedule,
  useAssistantStore,
} from "#/stores/assistant";
import { useSettingsProject } from "#/stores/settings-project";

const TITLE = "Assistant";

const DESCRIPTION =
  "How the project's Assistant talks, what it may do on its own, and when it checks in with you.";

const LOCKED_HINT = "Lanework always asks you first. This can't be changed.";

const isLevel = (value: unknown): value is AssistantLevel =>
  ASSISTANT_LEVELS.includes(value as AssistantLevel);

const isVoice = (value: unknown): value is AssistantVoice =>
  ASSISTANT_VOICES.includes(value as AssistantVoice);

/**
 * How the project's Assistant talks (FE-212), saved on the Assistant
 * itself: its next turn hears the new voice.
 */
function useAssistantVoice(project: Project) {
  const key = project.id ?? project.slug;
  const leads = useTeamLeads(key);
  const lead = leads?.leads.find((entry) => entry.assistant) ?? null;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (voice: AssistantVoice) => {
    const surface = window.desktop?.leads;
    if (!lead || !surface) return;
    const { source: _source, ...input } = lead;
    setSaving(true);
    setError(null);
    await surface
      .savePersonal(key, { ...input, voice })
      .catch((failure: unknown) =>
        setError(failure instanceof Error ? failure.message : String(failure)),
      );
    setSaving(false);
  };
  return {
    voice: lead ? assistantVoice(lead) : null,
    saving,
    error,
    save,
  };
}

/** The voice menu: each voice with what it sounds like. */
function VoiceSelect({
  voice,
  busy,
  onPick,
}: {
  voice: AssistantVoice;
  busy: boolean;
  onPick: (voice: AssistantVoice) => void;
}) {
  return (
    <Select
      value={voice}
      disabled={busy}
      onValueChange={(next) => {
        if (isVoice(next)) onPick(next);
      }}
    >
      <SelectTrigger aria-label="Voice">
        <SelectValue>
          {(current: AssistantVoice) => ASSISTANT_VOICE_COPY[current].label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {ASSISTANT_VOICES.map((entry) => (
          <SelectItem key={entry} value={entry}>
            {ASSISTANT_VOICE_COPY[entry].label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function NoProject() {
  return (
    <SettingsCard>
      <Empty className="py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HugeiconsIcon icon={AiChat02Icon} strokeWidth={1.8} />
          </EmptyMedia>
          <EmptyTitle>No projects yet</EmptyTitle>
          <EmptyDescription>
            Add a project to set up its Assistant.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Link
            to="/settings/projects"
            className={cn(buttonVariants({ size: "lg" }), SETTINGS_BUTTON)}
          >
            Open Projects
          </Link>
        </EmptyContent>
      </Empty>
    </SettingsCard>
  );
}

/** One row's level menu; a locked row shows its level, fixed, and why. */
function LevelSelect({
  action,
  level,
  busy,
  onPick,
}: {
  action: AssistantAction;
  level: AssistantLevel;
  busy: boolean;
  onPick: (level: AssistantLevel) => void;
}) {
  const label = ASSISTANT_ACTION_COPY[action].label;
  if (isLockedAction(action))
    return (
      <Tooltip>
        {/* A span takes the hover: a disabled control does not. */}
        <TooltipTrigger render={<span className="inline-flex" />}>
          <Select value="always_ask" disabled>
            <SelectTrigger aria-label={`${label}: ${LOCKED_HINT}`}>
              <SelectValue>{ASSISTANT_LEVEL_COPY.always_ask}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="always_ask">
                {ASSISTANT_LEVEL_COPY.always_ask}
              </SelectItem>
            </SelectContent>
          </Select>
        </TooltipTrigger>
        <TooltipContent className="max-w-56">{LOCKED_HINT}</TooltipContent>
      </Tooltip>
    );
  return (
    <Select
      value={level}
      disabled={busy}
      onValueChange={(next) => {
        if (isLevel(next)) onPick(next);
      }}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue>
          {(current: AssistantLevel) => ASSISTANT_LEVEL_COPY[current]}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {ASSISTANT_LEVELS.map((entry) => (
          <SelectItem key={entry} value={entry}>
            {ASSISTANT_LEVEL_COPY[entry]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A time and an on/off switch, for the brief or the wrap. */
function RoutineControl({
  label,
  routine,
  onChange,
}: {
  label: string;
  routine: AssistantRoutine;
  onChange: (routine: AssistantRoutine) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <Input
        type="time"
        aria-label={`${label} time`}
        value={routine.time}
        disabled={!routine.enabled}
        onChange={(event) => {
          if (event.target.value)
            onChange({ ...routine, time: event.target.value });
        }}
        className="w-28 tabular-nums"
      />
      <Switch
        aria-label={label}
        checked={routine.enabled}
        onCheckedChange={(enabled) => onChange({ ...routine, enabled })}
      />
    </div>
  );
}

function ProjectAssistant({ project }: { project: Project }) {
  const policy = useAssistantPolicy(project.slug);
  const error = useAssistantStore(
    (state) => state.errors[`policy:${project.slug}`],
  );
  const save = useAssistantStore((state) => state.setPolicy);
  const [busy, setBusy] = useState(false);
  const {
    schedule,
    error: scheduleError,
    save: plan,
  } = useAssistantSchedule(project.slug);
  const voice = useAssistantVoice(project);

  const pick = async (action: AssistantAction, level: AssistantLevel) => {
    if (!policy) return;
    setBusy(true);
    await save(project.slug, { ...policy, [action]: level });
    setBusy(false);
  };

  const sections: SettingsSectionSpec[] = [];
  if (voice.voice)
    sections.push({
      title: "Personality",
      rows: [
        {
          label: "Voice",
          description:
            voice.error ?? ASSISTANT_VOICE_COPY[voice.voice].description,
          keywords: `assistant voice personality tone ${ASSISTANT_VOICES.join(" ")}`,
          control: (
            <VoiceSelect
              voice={voice.voice}
              busy={voice.saving}
              onPick={(next) => void voice.save(next)}
            />
          ),
        },
      ],
    });
  if (error)
    sections.push({
      title: "Error",
      hideTitle: true,
      content: (
        <p role="alert" className="text-destructive text-[13px]">
          {error}
        </p>
      ),
    });
  if (!policy) {
    if (!error)
      sections.push({
        title: "Reading",
        hideTitle: true,
        content: (
          <ListSkeleton
            label={`Reading ${project.name}’s Assistant policy`}
            rows={ASSISTANT_ACTIONS.length}
            className="px-0"
          />
        ),
      });
  } else
    sections.push({
      title: "What it may do",
      rows: ASSISTANT_ACTIONS.map(
        (action): SettingsRowSpec => ({
          label: ASSISTANT_ACTION_COPY[action].label,
          description: ASSISTANT_ACTION_COPY[action].description,
          keywords: `assistant autonomy policy level ${ASSISTANT_LEVELS.map((entry) => ASSISTANT_LEVEL_COPY[entry]).join(" ")}${isLockedAction(action) ? " locked always ask" : ""}`,
          control: (
            <LevelSelect
              action={action}
              level={policy[action]}
              busy={busy}
              onPick={(level) => void pick(action, level)}
            />
          ),
        }),
      ),
    });
  if (scheduleError)
    sections.push({
      title: "Check-ins error",
      hideTitle: true,
      content: (
        <p role="alert" className="text-destructive text-[13px]">
          {scheduleError}
        </p>
      ),
    });
  if (schedule)
    sections.push({
      title: "Check-ins",
      rows: [
        {
          label: "Morning brief",
          description: "What changed, what waits on you, and what is next.",
          keywords: "assistant brief morning daily time schedule",
          control: (
            <RoutineControl
              label="Morning brief"
              routine={schedule.brief}
              onChange={(routine) => plan("brief", routine)}
            />
          ),
        },
        {
          label: "Evening wrap",
          description:
            "What got done today. It marks the end of the day in the chat.",
          keywords: "assistant wrap evening daily summary time schedule",
          control: (
            <RoutineControl
              label="Evening wrap"
              routine={schedule.wrap}
              onChange={(routine) => plan("wrap", routine)}
            />
          ),
        },
      ],
    });

  return (
    <SettingsPage
      scope={<SettingsScope />}
      title={TITLE}
      description={DESCRIPTION}
      sections={sections}
    />
  );
}

/**
 * Settings › Assistant: the picked project's Assistant (FE-206). One level
 * per kind of action, read and written through `policy:get` and
 * `policy:set`; Commit, Push, Release and Move to done always ask. Below it,
 * when the Assistant checks in: the morning brief and the evening wrap.
 *
 * Always one project: the policy is kept per project, so the scope row has
 * no "All projects".
 */
export function AssistantSection() {
  const project = useSettingsProject();
  if (!project)
    return (
      <SettingsPage
        scope={<SettingsScope />}
        title={TITLE}
        description={DESCRIPTION}
        sections={[
          { title: "No project", hideTitle: true, content: <NoProject /> },
        ]}
      />
    );
  // Keyed by slug: picking another project starts from its own read.
  return <ProjectAssistant key={project.slug} project={project} />;
}
