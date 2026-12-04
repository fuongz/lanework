import { BubbleChatSparkIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { TeamLead } from "#/../shared/orchestration";
import { AvatarFace } from "#/components/shared/projects/project-avatar";
import { leadIcon } from "#/lib/orchestration-prompt";
import { cn } from "#/lib/utils";

/**
 * A conductor's mark wherever it is named: its avatar when one is chosen (a
 * project's kind: icon, emoji or letter on a colour), else its line icon.
 *
 * `className` sizes it as it sized the icon; a colour in it tints only the
 * line icon, never the avatar's white face. The project's Assistant
 * (FE-206) wears its own chat mark rather than one from the icon picker.
 */
export function ConductorMark({
  lead,
  className,
  strokeWidth = 1.5,
}: {
  lead: Pick<TeamLead, "icon" | "avatar" | "assistant"> | null | undefined;
  className?: string;
  strokeWidth?: number;
}) {
  if (lead?.avatar)
    return (
      <AvatarFace
        avatar={lead.avatar}
        className={cn(
          className,
          "rounded-[28%] text-[0.6em] font-semibold text-white",
          // A mascot has no tile behind it, so at an icon's size it reads
          // smaller than a line icon or a coloured tile beside it. Drawn a
          // quarter larger, past its box, so the row keeps its layout.
          lead.avatar.kind === "pixels" && "scale-125",
        )}
      />
    );
  return (
    <HugeiconsIcon
      icon={lead?.assistant ? BubbleChatSparkIcon : leadIcon(lead?.icon)}
      className={className}
      strokeWidth={strokeWidth}
      aria-hidden="true"
    />
  );
}
