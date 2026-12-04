// What the Assistant remembers of the user (FE-218), as ChatGPT's memory: one
// profile of the person, shared by every project, kept on this machine only.
//
// - The Assistant adds a fact with `memory.append` and `about: "you"`, and
//   rewrites the whole profile into sections with `memory.write` and
//   `about: "you"` (at wrap-up, or when the user asks).
// - The user reads it, edits it, clears it, or turns it off from the
//   Assistant's settings (About you).
// - It goes into the Assistant's prompt with its rules, when a conversation
//   starts: never mid-conversation, so no prompt prefix changes between turns.
//   Off, it is left out and the Assistant is not told to keep it.
//
// Other conductors have none: their memory is the project's (FE-128).

/** The most the profile may hold, in characters. */
export const PROFILE_MAX = 6000;

/** The `about` a `memory.*` call names to reach the profile. */
export const PROFILE_ABOUT = "you";

export interface AssistantProfile {
  /** Markdown: `## Section` headings and short paragraphs or lines. */
  text: string;
  /** Off: kept, but not put in the prompt nor added to. */
  enabled: boolean;
  /** When it last changed, ms since the epoch; null when never written. */
  updatedAt: number | null;
}

export function emptyAssistantProfile(): AssistantProfile {
  return { text: "", enabled: true, updatedAt: null };
}

/** `raw` as a profile; anything it does not hold as one is the default. */
export function normalizeAssistantProfile(raw: unknown): AssistantProfile {
  const out = emptyAssistantProfile();
  if (!raw || typeof raw !== "object") return out;
  const value = raw as Record<string, unknown>;
  if (typeof value.text === "string")
    out.text = value.text.slice(0, PROFILE_MAX);
  if (typeof value.enabled === "boolean") out.enabled = value.enabled;
  if (typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt))
    out.updatedAt = value.updatedAt;
  return out;
}
