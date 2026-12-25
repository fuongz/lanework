import {
  Alert02Icon,
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  InformationCircleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { cn } from "cn";
import type * as React from "react";

export type AlertLevel = "danger" | "warning" | "info" | "success";

/** Each level's own icon, so one meaning never wears two different glyphs. */
export const ALERT_ICONS: Record<AlertLevel, IconSvgElement> = {
  danger: AlertCircleIcon,
  warning: Alert02Icon,
  info: InformationCircleIcon,
  success: CheckmarkCircle02Icon,
};

// The ground, edge and text come from `[data-alert]` in app.css (the
// `--alert-*` tokens, light and dark). The grid keeps the icon centred on the
// text block and lets an action sit at the right, or under the text when the
// alert is narrow.
const ALERT =
  "@container/alert grid w-full grid-cols-[auto_minmax(0,1fr)_auto] rounded-xl border px-3 py-2.5 text-left text-xs/relaxed";

/**
 * The one alert template of the app: danger, warning, info, success.
 *
 * `icon` replaces the level's icon; `null` draws none. Put an `AlertTitle`
 * and/or an `AlertDescription` inside (a title alone is fine), and an
 * `AlertAction` for a button at the right.
 */
function Alert({
  className,
  variant = "info",
  icon,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  variant?: AlertLevel;
  icon?: React.ReactNode;
}) {
  const glyph =
    icon === undefined ? (
      <HugeiconsIcon
        icon={ALERT_ICONS[variant]}
        strokeWidth={1.8}
        aria-hidden="true"
        className="size-5"
      />
    ) : (
      icon
    );
  return (
    <div
      data-slot="alert"
      data-alert={variant}
      role="alert"
      className={cn(ALERT, className)}
      {...props}
    >
      {glyph !== null && glyph !== false && (
        <span
          data-slot="alert-icon"
          className="col-start-1 row-span-4 row-start-1 mr-2.5 flex shrink-0 items-center self-center text-(--alert-icon)"
        >
          {glyph}
        </span>
      )}
      {children}
    </div>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "col-start-2 font-semibold text-(--alert-title) [overflow-wrap:anywhere] [&_a]:underline [&_a]:underline-offset-3",
        className,
      )}
      {...props}
    />
  );
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "col-start-2 text-pretty [overflow-wrap:anywhere] [&_a]:underline [&_a]:underline-offset-3 [&_p:not(:last-child)]:mb-4",
        className,
      )}
      {...props}
    />
  );
}

/** A button at the right of the alert; under the text when it is narrow. */
function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-action"
      className={cn(
        "col-start-3 row-span-4 row-start-1 ml-3 flex shrink-0 items-center gap-1.5 self-center @max-[22rem]/alert:col-start-2 @max-[22rem]/alert:row-span-1 @max-[22rem]/alert:row-start-auto @max-[22rem]/alert:mt-2 @max-[22rem]/alert:ml-0 @max-[22rem]/alert:justify-self-start",
        className,
      )}
      {...props}
    />
  );
}

export { Alert, AlertAction, AlertDescription, AlertTitle };
