import { useEffect, useState } from "react";
import {
  deliveriesOf,
  type NotificationDelivery,
  type NotificationKind,
  type NotificationPermission,
  type NotificationSettings,
} from "#/../shared/notifications";
import type { Project } from "#/../shared/projects";
import type { SettingsSectionSpec } from "#/components/shared/settings/settings-page";
import {
  SETTINGS_BUTTON,
  SettingsPage,
} from "#/components/shared/settings/settings-page";
import { SettingsScope } from "#/components/shared/settings/settings-scope";
import { Button } from "#/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { Switch } from "#/components/ui/switch";
import { usePreferences } from "#/stores/preferences";
import {
  useSettingsProject,
  useSettingsProjectPick,
} from "#/stores/settings-project";
import {
  NOTIFICATION_KIND_LABELS,
  useProjectNotificationSections,
} from "./notifications-section.projects";

const DELIVERY_LABELS: Record<NotificationDelivery, string> = {
  push: "Push",
  inbox: "Inbox only",
  off: "Off",
};

/** A permission that stops a kind from switching to Push (FE-201/D5). */
function refused(permission: NotificationPermission | null): boolean {
  return permission === "denied" || permission === "unsupported";
}

/**
 * Why banners cannot show, and the way to the OS's switch for them. Drawn
 * only once the OS has refused one, or cannot show any.
 */
function PermissionNotice({
  permission,
  kind,
}: {
  permission: NotificationPermission;
  /** The kind that just failed to switch to Push, if one did. */
  kind: NotificationKind | null;
}) {
  const [failed, setFailed] = useState(false);
  const what = kind
    ? `${NOTIFICATION_KIND_LABELS[kind]} stays as it was.`
    : "Push shows nothing until they are allowed.";
  if (permission === "unsupported")
    return (
      <p className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed">
        This system cannot show notifications, so Push is not available. The
        Inbox still keeps pull requests, runs and routines.
      </p>
    );
  return (
    <div
      role="alert"
      className="bg-card shadow-card flex items-center justify-between gap-6 rounded-xl px-4 py-3.5"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-sm font-medium">
          Notifications are turned off for Lanework
        </span>
        <span className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed">
          {failed
            ? "Could not open System Settings. Open it and allow notifications for Lanework."
            : `Allow them in System Settings, then try again. ${what}`}
        </span>
      </div>
      <Button
        size="lg"
        variant="outline"
        className={`${SETTINGS_BUTTON} shrink-0`}
        onClick={() =>
          void window.desktop?.notifications
            .openSystemSettings()
            .then((opened) => setFailed(!opened))
            .catch(() => setFailed(true))
        }
      >
        Open System Settings
      </Button>
    </div>
  );
}

function DeliverySelect({
  kind,
  label,
  value,
  onChange,
}: {
  kind: NotificationKind;
  label: string;
  value: NotificationDelivery | null;
  onChange: (value: NotificationDelivery) => void;
}) {
  return (
    <Select
      value={value}
      disabled={value === null}
      onValueChange={(next) => onChange(next as NotificationDelivery)}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue>
          {(current: NotificationDelivery | null) =>
            current ? DELIVERY_LABELS[current] : ""
          }
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {deliveriesOf(kind).map((delivery) => (
          <SelectItem key={delivery} value={delivery}>
            {DELIVERY_LABELS[delivery]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Sends a test notification now, whatever the rows say.
 *
 * It answers whether this Mac lets Lanework notify at all, the usual reason
 * nothing appears.
 */
function TestButton() {
  return (
    <Button
      size="lg"
      className={`${SETTINGS_BUTTON} self-start`}
      variant="outline"
      onClick={() => void window.desktop?.notifications.test().catch(() => {})}
    >
      Send test
    </Button>
  );
}

/** One project's sections, in a component so its hooks follow the pick. */
function ProjectSections({
  project,
  children,
}: {
  project: Project;
  children: (sections: SettingsSectionSpec[]) => React.ReactNode;
}) {
  // Read on each visit: All projects may have changed a kind's delivery.
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  useEffect(() => {
    let disposed = false;
    void window.desktop?.notifications
      .get()
      .then((value) => {
        if (!disposed) setSettings(value);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  return children(useProjectNotificationSections(project, settings));
}

/**
 * Settings → Notifications.
 *
 * "Applying settings for" (FE-145's scope row) picks what the page sets:
 * All projects is how each kind is delivered everywhere; a project is its
 * mute and which kinds may show it a banner (FE-201).
 *
 * Main holds the choices, since it is what notifies, with or without a
 * window. So they are read and written there.
 */
export function NotificationsSection() {
  const all = useSettingsProjectPick((state) => state.all);
  const project = useSettingsProject();
  const scope = <SettingsScope allowAll />;
  if (!all && project)
    return (
      <ProjectSections key={project.slug} project={project}>
        {(sections) => (
          <SettingsPage
            scope={scope}
            title="Notifications"
            description={`Which banners ${project.name} may show, and when it stays quiet. Pull requests, runs and routines silenced here still reach its Inbox.`}
            sections={sections}
          />
        )}
      </ProjectSections>
    );
  return <AllProjectsNotifications scope={scope} />;
}

/** The page for All projects: each kind's delivery, sounds, the test. */
function AllProjectsNotifications({ scope }: { scope: React.ReactNode }) {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | null>(
    null,
  );
  /** The kind whose switch to Push the OS refused last (FE-201/D5). */
  const [refusedKind, setRefusedKind] = useState<NotificationKind | null>(null);
  const islandSound = usePreferences((state) => state.islandSound);
  const setIslandSound = usePreferences((state) => state.setIslandSound);

  useEffect(() => {
    let disposed = false;
    void window.desktop?.notifications
      .get()
      .then((value) => {
        if (!disposed) setSettings(value);
      })
      .catch(() => {});
    void window.desktop?.notifications
      .permission()
      .then((value) => {
        if (!disposed) setPermission(value);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);

  const save = (kind: NotificationKind, delivery: NotificationDelivery) => {
    setSettings((current) => current && { ...current, [kind]: delivery });
    void window.desktop?.notifications
      .set(kind, delivery)
      .then(setSettings)
      .catch(() => {
        // Put back what main still holds.
        void window.desktop?.notifications.get().then(setSettings);
      });
  };

  // Push asks the OS first (FE-201/D5); refused, the kind stays as it was
  // and the notice offers System Settings.
  const change = async (
    kind: NotificationKind,
    delivery: NotificationDelivery,
  ) => {
    if (delivery !== "push" || settings?.[kind] === "push") {
      save(kind, delivery);
      return;
    }
    const api = window.desktop?.notifications;
    if (!api) return;
    const answer = await api.requestPermission().catch(() => null);
    if (answer) setPermission(answer);
    if (refused(answer)) {
      setRefusedKind(kind);
      return;
    }
    setRefusedKind(null);
    save(kind, delivery);
  };

  return (
    <SettingsPage
      scope={scope}
      title="Notifications"
      description="What Lanework tells you about while you are elsewhere. Push shows a banner and keeps it in the Inbox; Inbox only keeps it without a banner. Agents finishing or waiting on you never go to the Inbox."
      sections={[
        // Only once the OS refused a banner, or shows none (FE-201/D5).
        ...(permission && refused(permission)
          ? [
              {
                title: "Permission",
                hideTitle: true,
                keywords:
                  "permission allow system settings macos denied blocked off push banner",
                content: (
                  <PermissionNotice
                    permission={permission}
                    kind={refusedKind}
                  />
                ),
              },
            ]
          : []),
        {
          title: "Lanework",
          rows: [
            {
              label: "Agent sessions",
              description:
                "Get notified when a Claude, Codex or OpenCode run finishes.",
              keywords:
                "agent agents session sessions claude codex run finished done complete",
              control: (
                <DeliverySelect
                  kind="sessions"
                  label="Agent sessions notifications"
                  value={settings?.sessions ?? null}
                  onChange={(value) => void change("sessions", value)}
                />
              ),
            },
            // An agent stopped on a question or a tool's permission (FE-97).
            {
              label: "Needs your input",
              description:
                "Get notified when Claude, Codex or OpenCode asks a question or needs permission.",
              keywords:
                "input waiting question ask permission approve allow agent claude codex blocked",
              control: (
                <DeliverySelect
                  kind="input"
                  label="Needs your input notifications"
                  value={settings?.input ?? null}
                  onChange={(value) => void change("input", value)}
                />
              ),
            },
            {
              label: "Pull requests",
              description:
                "Get notified when a new pull request is opened on a linked repository.",
              keywords: "pull request pull requests pr prs github new opened",
              control: (
                <DeliverySelect
                  kind="pulls"
                  label="Pull request notifications"
                  value={settings?.pulls ?? null}
                  onChange={(value) => void change("pulls", value)}
                />
              ),
            },
            // A run finished or stopped, with what is done and what needs you
            // (FE-136/D4).
            {
              label: "Orchestration runs",
              description:
                "Get notified when a run finishes or stops, with what is done and what needs you.",
              keywords:
                "run runs orchestration orchestrate finished stopped done failed needs you lead workers",
              control: (
                <DeliverySelect
                  kind="runs"
                  label="Orchestration run notifications"
                  value={settings?.runs ?? null}
                  onChange={(value) => void change("runs", value)}
                />
              ),
            },
            // A scheduled run finished with something to report (FE-99).
            {
              label: "Routines",
              description:
                "Get notified when a scheduled run finishes with something to report.",
              keywords:
                "routine routines automation automations schedule scheduled cron run runs loop recurring",
              control: (
                <DeliverySelect
                  kind="routines"
                  label="Routine notifications"
                  value={settings?.routines ?? null}
                  onChange={(value) => void change("routines", value)}
                />
              ),
            },
          ],
        },
        {
          title: "In the app",
          rows: [
            {
              label: "Island sounds",
              description:
                "A short tone when a notice succeeds, fails or warns. Off by default.",
              keywords:
                "island sound sounds tone chime beep audio notice toast success error warning",
              control: (
                <Switch
                  aria-label="Island sounds"
                  checked={islandSound}
                  onCheckedChange={setIslandSound}
                />
              ),
            },
          ],
        },
        {
          title: "Test",
          hideTitle: true,
          keywords: "test notification try send check permission",
          content: <TestButton />,
        },
      ]}
    />
  );
}
