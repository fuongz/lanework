import { type ProjectAvatar, parseProjectAvatar } from "./project-avatar";

export const PIXEL_MASCOTS = ["engineer", "assistant", "qa", "qc"] as const;
export type PixelMascot = (typeof PIXEL_MASCOTS)[number];
export type ConductorAvatar =
  | ProjectAvatar
  | { kind: "pixels"; mascot: PixelMascot };

export function parseConductorAvatar(value: unknown): ConductorAvatar | null {
  if (
    value &&
    typeof value === "object" &&
    "kind" in value &&
    value.kind === "pixels" &&
    "mascot" in value
  ) {
    const mascot = PIXEL_MASCOTS.find((id) => id === value.mascot);
    return mascot ? { kind: "pixels", mascot } : null;
  }
  return parseProjectAvatar(value);
}
