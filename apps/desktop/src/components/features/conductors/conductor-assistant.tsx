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
import {
  AttachmentChip,
  PlacedChip,
  PromptToken,
} from "#/components/features/conversation/turn-view.chips";
import {
  ConductorNames,
  MessengerContext,
} from "#/components/features/conversation/turn-view.context";
import { LinkChip } from "#/components/features/conversation/turn-view.link-chip";
import {
  Bubble,
  MessengerDay,
} from "#/components/features/conversation/turn-view.messenger";
import { InlineCode } from "#/components/shared/common/markdown-body";
import { ConductorPage } from "#/components/shared/conductors/conductor-page";
import { IssuePill } from "#/components/shared/conversation/composer.issues";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import type {
  SettingsRowSpec,
  SettingsSectionSpec,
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

/**
 * How it talks to you (FE-212), as a section of its General page: the voice
 * it is told to use.
 */
export function personalitySections(
  voice: AssistantVoice | undefined,
  onChange: (voice: AssistantVoice) => void,
): SettingsSectionSpec[] {
  const current = voice ?? DEFAULT_ASSISTANT_VOICE;
  return [
    {
      title: "Personality",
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
  ];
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
        <p
          role="alert"
          className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))]"
        >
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
    <ConductorPage
      title="Autonomy"
      description="What it may do on its own. Saved as you pick."
      sections={sections}
    />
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
 * The preview's favicon, as main hands one over (a `data:` URL): a dark
 * page mark on a transparent ground, the hardest kind for a dark bubble.
 */
const SAMPLE_FAVICON = `data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='#24292f' d='M3 1.5h6.5L13 5v9.5H3z'/><path fill='#fff' d='M5 7h6v1H5zm0 2h6v1H5zm0 2h4v1H5z'/></svg>",
)}`;

/** The preview's one conductor, for its `@` mention. */
const SAMPLE_CONDUCTORS = new Map([
  ["ops", { name: "Ops", icon: "Robot02Icon" as const }],
]);

/**
 * A reply with every kind of inline token a sent prompt draws, from the
 * chat's own components and static data, so a colour shows how its chips
 * read: a skill, a folder and a file placed in the text, a task, a
 * conductor, inline code, a link with its favicon and one with the globe,
 * and an attachment. Nothing in it reads the disk or asks main: no path to
 * open, live links (no preview asked for; the favicon is a static `data:`
 * URL, as main's are), a task with its title given.
 */
function SampleChips() {
  return (
    <ConductorNames.Provider value={SAMPLE_CONDUCTORS}>
      <p className="font-content text-[length:calc(14px*var(--lw-font-scale,1))] leading-[1.6] [overflow-wrap:anywhere]">
        On it:{" "}
        <PromptToken
          token="/humanize"
          known={{
            value: "/humanize",
            detail: null,
            label: "Humanize",
            kind: "skill",
          }}
        />{" "}
        <PlacedChip
          file={{ name: "chatgpt", path: null, image: false, folder: true }}
        />{" "}
        and{" "}
        <PlacedChip
          file={{
            name: "button.tsx",
            path: null,
            image: false,
            folder: false,
            size: 2150,
          }}
        />{" "}
        for{" "}
        <IssuePill
          slug="preview"
          card={{ taskId: "FE-210", title: "Review the onboarding copy" }}
        />
        , <PromptToken token="@ops" /> <InlineCode text="bun dev" chat />{" "}
        <LinkChip
          href="https://docs.example.com/guide"
          text="Docs"
          live
          sample={{
            url: "https://docs.example.com/guide",
            title: null,
            icon: SAMPLE_FAVICON,
          }}
        />{" "}
        <LinkChip href="https://example.com" text="example.com" live />{" "}
        <AttachmentChip
          attachment={{ name: "shot.png", mediaType: "image/png", path: null }}
        />
      </p>
    </ConductorNames.Provider>
  );
}

/**
 * The chat as it will look (FE-216): a few messages either way, the
 * user's in the picked colour, one with every kind of chip.
 *
 * NOTE: `inert`, not only hidden from assistive tech: its chips are the
 * real, clickable ones, and here a click, a hover tooltip or a focus stop
 * would only mislead.
 */
function AppearancePreview({ look }: { look: AssistantAppearanceValue }) {
  return (
    <MessengerContext.Provider value={{ mark: null }}>
      <div
        aria-hidden="true"
        inert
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
            <SampleChips />
          </Bubble>
        </div>
      </div>
    </MessengerContext.Provider>
  );
}

/**
 * How its chat looks (FE-216), as a section of its General page: a preview
 * and the colour of the user's bubbles, as Signal's chat colour.
 */
export function appearanceSections(
  appearance: AssistantAppearanceValue | undefined,
  onChange: (appearance: AssistantAppearanceValue) => void,
): SettingsSectionSpec[] {
  const look = appearanceOf(appearance);
  return [
    {
      title: "Appearance",
      rows: [
        {
          label: "Preview",
          preview: <AppearancePreview look={look} />,
        },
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
                  onPick={() => onChange({ ...look, bubble })}
                />
              ))}
            </fieldset>
          ),
        },
      ],
    },
  ];
}
