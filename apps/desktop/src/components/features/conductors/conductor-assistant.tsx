// The Assistant's own pages in its settings dialog (FE-206, FE-212, FE-216):
// how it talks and the colour of its chat, saved with the rest of the dialog, and what it may do on its own,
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
  ASSISTANT_BUBBLES,
  ASSISTANT_VOICES,
  type AssistantAppearance as AssistantAppearanceValue,
  type AssistantVoice,
} from "#/../shared/orchestration";
import { MessengerContext } from "#/components/shared/conversation/turn-view.context";
import {
  Bubble,
  MessengerDay,
} from "#/components/shared/conversation/turn-view.messenger";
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
import {
  appearanceOf,
  BUBBLE_COLOURS,
  bubbleStyle,
} from "#/lib/assistant-appearance";
import { cn } from "#/lib/utils";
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

/** One round swatch in a grid: the picked one ringed, as Signal's. */
function Swatch({
  label,
  background,
  picked,
  onPick,
}: {
  label: string;
  background: string;
  picked: boolean;
  onPick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-pressed={picked}
            aria-label={label}
            onClick={onPick}
            className={cn(
              "ring-offset-background grid size-9 place-items-center rounded-full border border-black/10 transition-shadow duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/10",
              picked && "ring-foreground ring-2 ring-offset-2",
            )}
            style={{ background }}
          />
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The chat as it will look (FE-216): a few messages either way, the
 * user's in the picked colour.
 */
function AppearancePreview({ look }: { look: AssistantAppearanceValue }) {
  return (
    <MessengerContext.Provider value={{ mark: null }}>
      <div
        aria-hidden="true"
        className="flex flex-col gap-1 overflow-hidden rounded-xl border px-4 py-4 text-sm"
        style={bubbleStyle(look)}
      >
        <MessengerDay at={new Date().toISOString()} />
        <div className="flex justify-end">
          <Bubble side="right" place={{ first: true, last: true }}>
            Morning! Anything on fire?
          </Bubble>
        </div>
        <Bubble side="left" place={{ first: true, last: false }}>
          Nothing burning. Two things wait on you:
        </Bubble>
        <Bubble side="left" place={{ first: false, last: true }}>
          PR #212 and FE-210 in review.
        </Bubble>
        <div className="flex justify-end">
          <Bubble side="right" place={{ first: true, last: true }}>
            On it 👍
          </Bubble>
        </div>
      </div>
    </MessengerContext.Provider>
  );
}

/**
 * How its chat looks (FE-216), as Signal's chat colour: a preview and the
 * colour of the user's bubbles. Kept on the Assistant when the dialog saves.
 */
export function AssistantAppearancePage({
  appearance,
  onChange,
}: {
  appearance: AssistantAppearanceValue | undefined;
  onChange: (appearance: AssistantAppearanceValue) => void;
}) {
  const look = appearanceOf(appearance);
  const set = (part: Partial<AssistantAppearanceValue>) =>
    onChange({ ...look, ...part });
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6">
      <SettingsPage
        title="Appearance"
        description="How its chat looks to you."
        searchable={false}
        compact
        sections={[
          {
            title: "Preview",
            hideTitle: true,
            rows: [
              {
                label: "Preview",
                preview: <AppearancePreview look={look} />,
              },
            ],
          },
          {
            title: "Chat color",
            hideTitle: true,
            rows: [
              {
                label: "Chat color",
                description: "Your messages. Its own stay neutral.",
                preview: (
                  <fieldset
                    aria-label="Chat color"
                    className="m-0 flex min-w-0 flex-wrap gap-2.5 border-0 p-0 pt-1"
                  >
                    {ASSISTANT_BUBBLES.map((bubble) => (
                      <Swatch
                        key={bubble}
                        label={BUBBLE_COLOURS[bubble].label}
                        background={BUBBLE_COLOURS[bubble].background}
                        picked={look.bubble === bubble}
                        onPick={() => set({ bubble })}
                      />
                    ))}
                  </fieldset>
                ),
              },
            ],
          },
        ]}
      />
    </div>
  );
}
