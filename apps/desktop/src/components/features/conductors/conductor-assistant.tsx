// The Assistant's own pages in its settings dialog (FE-206, FE-212): how it
// talks, saved with the rest of the dialog, and what it may do on its own,
// saved as each level is picked. Its brief and wrap are routines, set on the
// Routines page and the chat's Routines tab.
import { useState } from "react";
import {
  ASSISTANT_ACTION_COPY,
  ASSISTANT_ACTIONS,
  ASSISTANT_LEVEL_COPY,
  ASSISTANT_LEVELS,
  ASSISTANT_VOICE_COPY,
  type AssistantAction,
  type AssistantLevel,
  DEFAULT_ASSISTANT_VOICE,
  isLockedAction,
} from "#/../shared/assistant";
import {
  ASSISTANT_VOICES,
  type AssistantVoice,
} from "#/../shared/orchestration";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  SettingsPage,
  type SettingsRowSpec,
  type SettingsSectionSpec,
} from "#/components/shared/settings/settings-page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useAssistantPolicy, useAssistantStore } from "#/stores/assistant";

const LOCKED_HINT = "Lanework always asks you first. This can't be changed.";

const isLevel = (value: unknown): value is AssistantLevel =>
  ASSISTANT_LEVELS.includes(value as AssistantLevel);

const isVoice = (value: unknown): value is AssistantVoice =>
  ASSISTANT_VOICES.includes(value as AssistantVoice);

/** How it talks: one voice, kept on the Assistant when the dialog saves. */
export function AssistantPersonality({
  voice,
  onChange,
}: {
  voice: AssistantVoice | undefined;
  onChange: (voice: AssistantVoice) => void;
}) {
  const current = voice ?? DEFAULT_ASSISTANT_VOICE;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6">
      <SettingsPage
        title="Personality"
        description="How it talks to you."
        searchable={false}
        compact
        sections={[
          {
            title: "Voice",
            hideTitle: true,
            rows: [
              {
                label: "Voice",
                description: ASSISTANT_VOICE_COPY[current].description,
                control: (
                  <Select
                    value={current}
                    onValueChange={(next) => {
                      if (isVoice(next)) onChange(next);
                    }}
                  >
                    <SelectTrigger aria-label="Voice">
                      <SelectValue>
                        {(picked: AssistantVoice) =>
                          ASSISTANT_VOICE_COPY[picked].label
                        }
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
                ),
              },
            ],
          },
        ]}
      />
    </div>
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

/**
 * What it may do on its own: one level per kind of action, saved as it is
 * picked (`policy:set`). Commit, Push, Release and Move to done always ask.
 */
export function AssistantAutonomy({ slug }: { slug: string }) {
  const policy = useAssistantPolicy(slug);
  const error = useAssistantStore((state) => state.errors[`policy:${slug}`]);
  const save = useAssistantStore((state) => state.setPolicy);
  const [busy, setBusy] = useState(false);

  const pick = async (action: AssistantAction, level: AssistantLevel) => {
    if (!policy) return;
    setBusy(true);
    await save(slug, { ...policy, [action]: level });
    setBusy(false);
  };

  const sections: SettingsSectionSpec[] = [];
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
  if (policy)
    sections.push({
      title: "What it may do",
      hideTitle: true,
      rows: ASSISTANT_ACTIONS.map(
        (action): SettingsRowSpec => ({
          label: ASSISTANT_ACTION_COPY[action].label,
          description: ASSISTANT_ACTION_COPY[action].description,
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
  else if (!error)
    sections.push({
      title: "Reading",
      hideTitle: true,
      content: (
        <ListSkeleton
          label="Reading the Assistant's policy"
          rows={ASSISTANT_ACTIONS.length}
          className="px-0"
        />
      ),
    });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6">
      <SettingsPage
        title="Autonomy"
        description="What it may do on its own. Saved as you pick."
        searchable={false}
        compact
        sections={sections}
      />
    </div>
  );
}
