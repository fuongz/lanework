import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { createLink } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { buttonVariants } from "#/components/ui/button";
import { cn } from "#/lib/utils";

/**
 * Outline `size="sm"` link button with a leading icon, matching the Routines
 * empty-state action button. Wraps `buttonVariants` in `cn()` so `border-border`
 * overrides the base `border-transparent`.
 */
export const EmptyActionLink = createLink(function EmptyActionLinkBase({
  icon,
  children,
  className,
  ...props
}: ComponentProps<"a"> & {
  icon: IconSvgElement;
}) {
  return (
    <a
      {...props}
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        className,
      )}
    >
      <HugeiconsIcon
        icon={icon}
        strokeWidth={1.8}
        data-icon="inline-start"
        aria-hidden="true"
      />
      {children}
    </a>
  );
});
