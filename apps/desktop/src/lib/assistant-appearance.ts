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
 *
 * The bubble's inline tokens (chips, mentions, links) are drawn in its own
 * text colour (`.lw-own-bubble` in app.css), and two alphas of that
 * colour are per bubble, from WCAG contrast over the whole fill (a
 * gradient's every stop):
 *
 * - `dim`: a token's secondary part (a size, a slash), the lowest alpha, in
 *   steps of 5 from 75, that keeps 4.5:1. White on these fills is only
 *   about 5:1, so most need 85 to 100; a gradient whose light end is under
 *   4.5:1 even at full white stays at 100.
 * - `edge`: a chip's border, the lowest that keeps 3:1 (100 where none does).
 *
 * Auto's change with the theme, so they are tokens (`--accent-brand-dim`).
 */
export const BUBBLE_COLOURS: Record<
  AssistantBubble,
  { label: string; background: string; dim: string; edge: string }
> = {
  auto: {
    label: "Auto",
    background: "var(--accent-brand)",
    dim: "var(--accent-brand-dim)",
    edge: "var(--accent-brand-edge)",
  },
  // Lifted a step in the dark theme (`--bubble-black`), to read as a bubble.
  black: {
    label: "Black",
    background: "var(--bubble-black)",
    dim: "75%",
    edge: "50%",
  },
  ultramarine: {
    label: "Ultramarine",
    background: "#315FF4",
    dim: "95%",
    edge: "65%",
  },
  crimson: { label: "Crimson", background: "#CF163E", dim: "90%", edge: "70%" },
  vermilion: {
    label: "Vermilion",
    background: "#C73F0A",
    dim: "95%",
    edge: "70%",
  },
  burlap: { label: "Burlap", background: "#6F6A58", dim: "90%", edge: "60%" },
  forest: { label: "Forest", background: "#3B7845", dim: "90%", edge: "60%" },
  wintergreen: {
    label: "Wintergreen",
    background: "#1D8663",
    dim: "100%",
    edge: "70%",
  },
  teal: { label: "Teal", background: "#077D92", dim: "95%", edge: "70%" },
  blue: { label: "Blue", background: "#336BA3", dim: "85%", edge: "60%" },
  indigo: { label: "Indigo", background: "#6058CA", dim: "85%", edge: "60%" },
  violet: { label: "Violet", background: "#9932C8", dim: "85%", edge: "60%" },
  plum: { label: "Plum", background: "#AA377A", dim: "85%", edge: "60%" },
  taupe: { label: "Taupe", background: "#8F616A", dim: "90%", edge: "65%" },
  steel: { label: "Steel", background: "#71717F", dim: "95%", edge: "65%" },
  ember: {
    label: "Ember",
    background: "linear-gradient(168deg, #E57C00, #5E0000)",
    dim: "100%",
    edge: "100%",
  },
  midnight: {
    label: "Midnight",
    background: "linear-gradient(180deg, #2C2C3A, #787891)",
    dim: "100%",
    edge: "75%",
  },
  infrared: {
    label: "Infrared",
    background: "linear-gradient(192deg, #F65560, #442CED)",
    dim: "100%",
    edge: "95%",
  },
  lagoon: {
    label: "Lagoon",
    background: "linear-gradient(180deg, #004066, #32867D)",
    dim: "100%",
    edge: "75%",
  },
  fluorescent: {
    label: "Fluorescent",
    background: "linear-gradient(192deg, #EC13DD, #1B36C6)",
    dim: "100%",
    edge: "90%",
  },
  basil: {
    label: "Basil",
    background: "linear-gradient(180deg, #2F9373, #077343)",
    dim: "100%",
    edge: "80%",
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
    // A chip's fill darkens a white-text bubble (lightens Auto's dark-text
    // one), so its text gains contrast; Black's lightens, or it would vanish.
    "--lw-bubble-shade":
      appearance.bubble === "auto"
        ? "var(--accent-brand-shade)"
        : appearance.bubble === "black"
          ? "#fff"
          : "#000",
    "--lw-bubble-dim": BUBBLE_COLOURS[appearance.bubble].dim,
    "--lw-bubble-edge": BUBBLE_COLOURS[appearance.bubble].edge,
  } as CSSProperties;
}

/**
 * The user's bubble, painted from {@link bubbleStyle}'s properties.
 * `lw-own-bubble` is what its inline tokens read their colours from
 * (app.css): the `data-bubble-ink` ones take the bubble's text colour here,
 * and keep their own everywhere else.
 */
export const OWN_BUBBLE =
  "lw-own-bubble [background:var(--lw-bubble,var(--accent-brand))_fixed] text-[color:var(--lw-bubble-fg,var(--accent-brand-foreground))]";
