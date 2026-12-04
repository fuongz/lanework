// The Assistant's chat look (FE-216), as Signal's chat colour: a colour for
// the user's own bubbles; the Assistant's stay neutral.
import type { CSSProperties } from "react";
import {
  type AssistantAppearance,
  type AssistantBubble,
  DEFAULT_ASSISTANT_APPEARANCE,
} from "#/../shared/orchestration";

/**
 * Each bubble colour: Signal's names and near its hues. Every one is dark
 * enough for white text; Auto is the app's brand colour, as before.
 */
export const BUBBLE_COLOURS: Record<
  AssistantBubble,
  { label: string; background: string }
> = {
  auto: { label: "Auto", background: "var(--accent-brand)" },
  // Lifted a step in the dark theme (`--bubble-black`), to read as a bubble.
  black: { label: "Black", background: "var(--bubble-black)" },
  ultramarine: { label: "Ultramarine", background: "#315FF4" },
  crimson: { label: "Crimson", background: "#CF163E" },
  vermilion: { label: "Vermilion", background: "#C73F0A" },
  burlap: { label: "Burlap", background: "#6F6A58" },
  forest: { label: "Forest", background: "#3B7845" },
  wintergreen: { label: "Wintergreen", background: "#1D8663" },
  teal: { label: "Teal", background: "#077D92" },
  blue: { label: "Blue", background: "#336BA3" },
  indigo: { label: "Indigo", background: "#6058CA" },
  violet: { label: "Violet", background: "#9932C8" },
  plum: { label: "Plum", background: "#AA377A" },
  taupe: { label: "Taupe", background: "#8F616A" },
  steel: { label: "Steel", background: "#71717F" },
  ember: {
    label: "Ember",
    background: "linear-gradient(168deg, #E57C00, #5E0000)",
  },
  midnight: {
    label: "Midnight",
    background: "linear-gradient(180deg, #2C2C3A, #787891)",
  },
  infrared: {
    label: "Infrared",
    background: "linear-gradient(192deg, #F65560, #442CED)",
  },
  lagoon: {
    label: "Lagoon",
    background: "linear-gradient(180deg, #004066, #32867D)",
  },
  fluorescent: {
    label: "Fluorescent",
    background: "linear-gradient(192deg, #EC13DD, #1B36C6)",
  },
  basil: {
    label: "Basil",
    background: "linear-gradient(180deg, #2F9373, #077343)",
  },
};

/** The Assistant's look, the default for what it has not picked. */
export function appearanceOf(
  appearance: AssistantAppearance | undefined,
): AssistantAppearance {
  return appearance ?? DEFAULT_ASSISTANT_APPEARANCE;
}

/**
 * The custom properties a messenger reads: the user's bubble colour. A
 * gradient is fixed to the view, as Signal's, so a cluster shares one sweep.
 */
export function bubbleStyle(appearance: AssistantAppearance): CSSProperties {
  return {
    "--lw-bubble": BUBBLE_COLOURS[appearance.bubble].background,
    "--lw-bubble-fg":
      appearance.bubble === "auto" ? "var(--accent-brand-foreground)" : "#fff",
  } as CSSProperties;
}

/** The user's bubble, painted from {@link bubbleStyle}'s properties. */
export const OWN_BUBBLE =
  "[background:var(--lw-bubble,var(--accent-brand))_fixed] text-[color:var(--lw-bubble-fg,var(--accent-brand-foreground))]";
