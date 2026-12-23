import {
  Add01Icon,
  ArrowDown01Icon,
  Attachment01Icon,
  PencilEdit02Icon,
  SecurityCheckIcon,
  SecurityWarningIcon,
  SquareLock02Icon,
  SquareSlashIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  type AgentModel,
  type ConversationAgent,
  type Effort,
  PERMISSION_COPY,
  PERMISSIONS,
  type Permission,
} from "#/../shared/conversation";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { cn } from "#/lib/utils";
import { CatalogModelPicker } from "./composer.model-selector";

export { CatalogModelPicker, ModelMenu } from "./composer.model-selector";

/** A pill in the composer's bottom row. */
export const PILL =
  "text-foreground hover:bg-foreground/[0.08] aria-expanded:bg-foreground/[0.08] flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50";

/**
 * Settings default-model picker: reuses {@link CatalogModelPicker} (3-column
 * layout with harness rail, search, favorites, offered models, and effort
 * column, without gear or footer).
 */
export function DefaultModelPicker({
  model,
  effort,
  clearLabel,
  ariaLabel,
  disabled,
  className,
  onPick,
  onPickEffort,
}: {
  /** Current default model id, or null when using the fallback default. */
  model: string | null;
  /** Current default effort, when a model is selected. */
  effort?: Effort | null;
  /** Label for the option that clears the default (e.g. "Use the harness default"). */
  clearLabel: string;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
  onPick: (entry: AgentModel | null) => void;
  onPickEffort?: (next: Effort) => void;
}) {
  return (
    <CatalogModelPicker
      model={model}
      effort={effort}
      clearLabel={clearLabel}
      ariaLabel={ariaLabel}
      disabled={disabled}
      className={className}
      onPick={onPick}
      onPickEffort={(next) => {
        if (next) onPickEffort?.(next);
      }}
    />
  );
}

/**
 * The model pill's face: its CLI's mark, the model's name, its effort muted.
 *
 * Shared with the rail's hover card, so a model reads the same in both.
 */
export function ModelFace({
  kind,
  name,
  effort,
  iconClassName = "size-3.5",
  effortClassName = "text-muted-foreground",
}: {
  /** The mark's CLI; null draws none (Auto). */
  kind: ConversationAgent | null;
  name: string;
  /** The effort's label; null when not known. */
  effort: string | null;
  iconClassName?: string;
  effortClassName?: string;
}) {
  return (
    <>
      {kind && <AgentMark kind={kind} className={iconClassName} />}
      <span className="min-w-0 truncate">{name}</span>
      {effort && (
        <span className={cn("shrink-0", effortClassName)}>{effort}</span>
      )}
    </>
  );
}

const PERMISSION_ICONS: Record<Permission, IconSvgElement> = {
  manual: SquareLock02Icon,
  acceptEdits: PencilEdit02Icon,
  // A shield with a check: safe actions go through on their own, the
  // shield of Full access's warning without its alarm.
  auto: SecurityCheckIcon,
  bypassPermissions: SecurityWarningIcon,
};

/** A permission mode's mark, as its pill and menu draw it. */
export function PermissionIcon({
  permission,
  className,
}: {
  permission: Permission;
  className?: string;
}) {
  return (
    <HugeiconsIcon
      icon={PERMISSION_ICONS[permission]}
      className={cn(
        "size-4 shrink-0",
        permission === "bypassPermissions" && "text-tone-amber",
        className,
      )}
      strokeWidth={1.8}
      aria-hidden="true"
    />
  );
}

/** The permission pill and its menu: the same four modes for both CLIs. */
export function PermissionMenu({
  permission,
  onChange,
  disabled,
  side = "top",
}: {
  permission: Permission;
  onChange: (permission: Permission) => void;
  disabled?: boolean;
  /** Where the menu opens: above the composer, below a settings row. */
  side?: "top" | "bottom";
}) {
  const copy = PERMISSION_COPY;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={`Permissions: ${copy[permission].label}`}
        className={PILL}
      >
        <PermissionIcon permission={permission} className="size-3.5" />
        <span>{copy[permission].label}</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          className="text-muted-foreground size-3.5"
          strokeWidth={2}
          aria-hidden="true"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={side}
        align={side === "top" ? "start" : "end"}
        sideOffset={6}
        // A gap between the rows: the picked one is tinted, and so is the one
        // under the pointer. Touching, the two would read as one block.
        className="flex w-[22rem] flex-col gap-1 p-1.5"
      >
        {PERMISSIONS.map((entry) => (
          <DropdownMenuItem
            key={entry}
            onClick={() => onChange(entry)}
            className={cn(
              "items-start gap-3 rounded-lg px-3 py-2.5",
              entry === permission && "bg-foreground/[0.08]",
            )}
          >
            <PermissionIcon permission={entry} className="mt-0.5" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                {copy[entry].label}
              </span>
              <span className="text-muted-foreground text-xs leading-snug">
                {copy[entry].description}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The composer's +: one plain line per thing to add, icon and label, as a
 * short list rather than a described menu.
 */
export function AttachMenu({
  onUpload,
  onSlash,
  disabled,
}: {
  onUpload: () => void;
  /** Starts a `/` command at the caret, which opens the command list. */
  onSlash?: () => void;
  disabled?: boolean;
}) {
  // One line each: the icon, what it adds, and a muted word on how.
  const item =
    "gap-3 rounded-lg px-2.5 py-2 text-[length:calc(13px*var(--lw-font-scale,1))]";
  const icon = "text-muted-foreground size-4 shrink-0";
  const how = "text-muted-foreground ms-1 truncate";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label="Add to message"
        className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] aria-expanded:bg-foreground/[0.08] aria-expanded:text-foreground focus-visible:ring-ring/30 flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2"
      >
        <HugeiconsIcon icon={Add01Icon} className="size-4" strokeWidth={1.8} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-max max-w-[min(26rem,calc(100vw-2rem))] min-w-56 p-1"
      >
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={onUpload} className={item}>
            <HugeiconsIcon
              icon={Attachment01Icon}
              className={icon}
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span className="shrink-0">Add photos & files</span>
            <span className={how}>Upload from your computer</span>
          </DropdownMenuItem>
          {onSlash && (
            <DropdownMenuItem onClick={onSlash} className={item}>
              <HugeiconsIcon
                icon={SquareSlashIcon}
                className={icon}
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <span className="shrink-0">Slash commands</span>
              <span className={how}>Run a command or a skill</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
