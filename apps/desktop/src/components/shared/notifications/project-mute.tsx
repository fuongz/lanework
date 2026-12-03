import {
  NotificationOff02Icon,
  NotificationSnooze01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { Fragment } from "react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "#/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import {
  muteNotificationProject,
  resumeNotificationProject,
  useNotificationProjects,
  useProjectMuted,
  useProjectNotificationPrefs,
} from "#/stores/notification-projects";
import { notify } from "#/stores/notify";
import { useSettingsProjectPick } from "#/stores/settings-project";
import {
  isProjectMuted,
  NOTIFICATION_MUTE_HOURS,
  type NotificationMuteHours,
  type ProjectNotificationPrefs,
} from "../../../../shared/notifications";

// Quick Mute (FE-201/D6): mute a project's banners for a while, or until
// resumed, from the rail and the Inbox. A muted project still fills its
// Inbox; only the OS banner is silenced.

/**
 * How long a project stays muted, in words: "Muted until you resume" or
 * "Muted until 3:45 PM" (with the day when it is not today). Null when it is
 * not muted.
 */
export function mutedLabel(
  prefs: ProjectNotificationPrefs | undefined,
  now: number,
): string | null {
  if (!isProjectMuted(prefs, now)) return null;
  const until = prefs?.mutedUntil;
  if (typeof until !== "number") return "Muted until you resume";
  const end = new Date(until);
  const time = end.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  if (end.toDateString() === new Date(now).toDateString())
    return `Muted until ${time}`;
  const day = end.toLocaleDateString(undefined, { weekday: "long" });
  return `Muted until ${day} ${time}`;
}

/** A project's muted state in words, read live. */
export function useMutedLabel(slug: string | null | undefined): string | null {
  const prefs = useProjectNotificationPrefs(slug);
  const now = useNotificationProjects((state) => state.now);
  return mutedLabel(prefs, now);
}

/** The bell with a slash, beside a project that is muted; nothing if not. */
export function MutedMark({
  slug,
  className,
}: {
  slug: string | null | undefined;
  className?: string;
}) {
  const label = useMutedLabel(slug);
  if (!label) return null;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn("text-muted-foreground inline-flex shrink-0", className)}
    >
      <HugeiconsIcon
        icon={NotificationOff02Icon}
        className="size-3.5"
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </span>
  );
}

const MUTE_LABELS: Record<NotificationMuteHours, string> = {
  1: "Mute for 1 hour",
  4: "Mute for 4 hours",
  8: "Mute for 8 hours",
};

interface MuteAction {
  key: string;
  label: string;
  run: () => void;
}

/** The menu's entries, in order, each group a list; separators go between. */
function useMuteActions(slug: string): MuteAction[][] {
  const navigate = useNavigate();
  const muted = useProjectMuted(slug);
  const failed = (title: string) => (error: unknown) =>
    notify("error", title, {
      description: ipcMessage(error, "Main did not save it."),
    });
  const mute = (hours: NotificationMuteHours | null) => () =>
    void muteNotificationProject(slug, hours).catch(
      failed("Could not mute the project"),
    );
  const mutes: MuteAction[] = [
    ...NOTIFICATION_MUTE_HOURS.map((hours) => ({
      key: `mute-${hours}`,
      label: MUTE_LABELS[hours],
      run: mute(hours),
    })),
    { key: "mute-forever", label: "Until I resume", run: mute(null) },
  ];
  const resume: MuteAction = {
    key: "resume",
    label: "Resume",
    run: () =>
      void resumeNotificationProject(slug).catch(
        failed("Could not resume notifications"),
      ),
  };
  const settings: MuteAction = {
    key: "settings",
    label: "Notification settings…",
    // Settings opens on this project in "Applying settings for".
    run: () => {
      useSettingsProjectPick.getState().pick(slug);
      void navigate({ to: "/settings/notifications" });
    },
  };
  return muted ? [[resume], mutes, [settings]] : [mutes, [settings]];
}

/**
 * Quick Mute as context-menu entries, for a menu that already has its own
 * (the rail's Inbox row).
 */
export function ProjectMuteContextItems({ slug }: { slug: string }) {
  const groups = useMuteActions(slug);
  return groups.map((group, index) => (
    <Fragment key={group[0]?.key ?? index}>
      {index > 0 && <ContextMenuSeparator />}
      {group.map((action) => (
        <ContextMenuItem key={action.key} onClick={action.run}>
          {action.label}
        </ContextMenuItem>
      ))}
    </Fragment>
  ));
}

/**
 * Quick Mute as a bell button and its menu. The bell wears a slash while the
 * project is muted, which is the muted state wherever the button is shown.
 */
export function ProjectMuteMenu({
  slug,
  className,
}: {
  slug: string;
  /** The button's look; the rail and a title bar size it differently. */
  className?: string;
}) {
  const groups = useMuteActions(slug);
  const label = useMutedLabel(slug);
  const title = label ?? "Mute notifications";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={label ? `${label}. Notification options` : title}
            title={title}
            className={cn(
              "text-muted-foreground hover:text-foreground grid size-6 shrink-0 place-items-center rounded-md transition-colors duration-150",
              className,
            )}
          >
            <HugeiconsIcon
              icon={label ? NotificationOff02Icon : NotificationSnooze01Icon}
              className="size-3.5"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </button>
        }
      />
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {groups.map((group, index) => (
          <Fragment key={group[0]?.key ?? index}>
            {index > 0 && <DropdownMenuSeparator />}
            {group.map((action) => (
              <DropdownMenuItem key={action.key} onClick={action.run}>
                {action.label}
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
