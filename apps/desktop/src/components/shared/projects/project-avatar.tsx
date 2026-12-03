import { HugeiconsIcon } from "@hugeicons/react";
import type {
  ConductorAvatar,
  PixelMascot,
} from "#/../shared/conductor-avatar";
import {
  AVATAR_COLORS,
  AVATAR_ICONS,
} from "#/components/shared/projects/project-avatar.constants";
import { cn } from "#/lib/utils";
import assistant from "./pixels/assistant.svg?url";
import engineer from "./pixels/engineer.svg?url";
import qa from "./pixels/qa.svg?url";
import qc from "./pixels/qc.svg?url";

const MASCOT_IMAGES: Record<PixelMascot, string> = {
  engineer,
  assistant,
  qa,
  qc,
};

/**
 * A chosen avatar, drawn at whatever size `className` gives the tile (FE-162):
 * its letter, emoji or icon centred on its colour. The mark scales with the
 * tile: an icon takes 60% of it, an emoji a little over the font size.
 */
export function AvatarFace({
  avatar,
  className,
}: {
  avatar: ConductorAvatar;
  className?: string;
}) {
  if (avatar.kind === "pixels") {
    return (
      <img
        alt=""
        src={MASCOT_IMAGES[avatar.mascot]}
        className={cn(
          "shrink-0 object-contain [image-rendering:pixelated]",
          className,
        )}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center overflow-hidden rounded-md font-semibold text-white select-none",
        AVATAR_COLORS[avatar.color],
        className,
      )}
    >
      {avatar.kind === "letter" ? (
        <span className="leading-none">{avatar.text}</span>
      ) : avatar.kind === "emoji" ? (
        <span className="text-[1.15em] leading-none">{avatar.emoji}</span>
      ) : (
        <HugeiconsIcon
          icon={AVATAR_ICONS[avatar.icon]}
          className="size-[60%]"
          strokeWidth={2}
        />
      )}
    </span>
  );
}
