import {
  keptInInbox,
  NOTIFICATION_KINDS,
  type NotificationKind,
  type NotificationSettings,
} from "#/../shared/notifications";
import type { Project } from "#/../shared/projects";
import {
  MutedMark,
  ProjectMuteMenu,
  useMutedLabel,
} from "#/components/shared/notifications/project-mute";
import { kindMutedLabel } from "#/components/shared/notifications/project-mute.utils";
import {
  SETTINGS_BUTTON,
  type SettingsSectionSpec,
} from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import { ipcMessage } from "#/lib/ipc-error";
import {
  resumeNotificationProject,
  setNotificationProjectDisabled,
  unmuteNotificationKind,
  useNotificationProjects,
  useNotificationProjectsWatch,
  useProjectNotificationPrefs,
} from "#/stores/notification-projects";
import { notify } from "#/stores/notify";

/** Each kind's short name, as its row reads. */
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  sessions: "Agent sessions",
  input: "Needs your input",
  pulls: "Pull requests",
  runs: "Orchestration runs",
  routines: "Routines",
};

/** What each kind's banner is for, under its switch. */
const KIND_DESCRIPTIONS: Record<NotificationKind, string> = {
  sessions: "When a Claude, Codex or OpenCode run in this project finishes.",
  input: "When an agent in this project asks a question or needs permission.",
  pulls: "When a new pull request is opened on this project's repository.",
  runs: "When a run in this project finishes or stops.",
  routines: "When a scheduled run in this project has something to report.",
};

const failed = (title: string) => (error: unknown) =>
  notify("error", title, {
    description: ipcMessage(error, "Main did not save it."),
  });

/** The project's mute in words, with Resume while muted and the bell menu. */
function MuteControl({ project }: { project: Project }) {
  const label = useMutedLabel(project.slug);
  return (
    <span className="flex shrink-0 items-center gap-1">
      {label && (
        <Button
          size="lg"
          variant="outline"
          className={SETTINGS_BUTTON}
          onClick={() =>
            void resumeNotificationProject(project.slug).catch(
              failed("Could not resume notifications"),
            )
          }
        >
          Resume
        </Button>
      )}
      <ProjectMuteMenu slug={project.slug} className="size-8" />
    </span>
  );
}

/**
 * Settings → Notifications for one project (FE-201), picked in "Applying
 * settings for": its mute, then a banner switch per kind.
 *
 * A kind that is not Push for all projects has no banner to switch, so its
 * switch is off and disabled, and says what it is set to instead.
 */
export function useProjectNotificationSections(
  project: Project,
  settings: NotificationSettings | null,
): SettingsSectionSpec[] {
  useNotificationProjectsWatch();
  const slug = project.slug;
  const prefs = useProjectNotificationPrefs(slug);
  const loaded = useNotificationProjects((state) => state.prefs !== null);
  const now = useNotificationProjects((state) => state.now);
  const muted = useMutedLabel(slug);
  const disabled = prefs?.disabled ?? [];

  const toggle = (kind: NotificationKind, on: boolean) => {
    const next = on
      ? disabled.filter((item) => item !== kind)
      : [...disabled, kind];
    void setNotificationProjectDisabled(slug, next).catch(
      failed(`Could not change ${project.name}'s notifications`),
    );
  };

  return [
    {
      title: "Mute",
      keywords: "mute muted unmute resume snooze quiet silence hour hours",
      rows: [
        {
          label: "Mute this project",
          byline: <MutedMark slug={slug} />,
          description:
            muted ??
            "Silence this project's banners for a while. The Inbox still keeps pull requests, runs and routines.",
          keywords: "mute muted unmute resume snooze quiet silence hour hours",
          control: <MuteControl project={project} />,
        },
      ],
    },
    {
      title: "Banners",
      rows: NOTIFICATION_KINDS.map((kind) => {
        const global = settings?.[kind] ?? null;
        const push = global === "push";
        // A banner's Mute 1 hour (BE-50) silences one kind for a while.
        const kindMuted = push ? kindMutedLabel(prefs, kind, now) : null;
        const description = kindMuted
          ? keptInInbox(kind)
            ? `${kindMuted}. The Inbox still keeps them.`
            : `${kindMuted}.`
          : push
            ? KIND_DESCRIPTIONS[kind]
            : global === "inbox"
              ? "Inbox only for all projects: no banner to switch here."
              : "Off for all projects.";
        return {
          label: NOTIFICATION_KIND_LABELS[kind],
          description,
          keywords: `${kind} banner push project mute muted`,
          control: (
            <span className="flex shrink-0 items-center gap-3">
              {kindMuted && (
                <Button
                  size="lg"
                  variant="outline"
                  className={SETTINGS_BUTTON}
                  onClick={() =>
                    void unmuteNotificationKind(slug, kind).catch(
                      failed("Could not unmute"),
                    )
                  }
                >
                  Unmute
                </Button>
              )}
              <Switch
                aria-label={`${NOTIFICATION_KIND_LABELS[kind]} banners for ${project.name}`}
                checked={push && !disabled.includes(kind)}
                disabled={!push || !loaded}
                onCheckedChange={(on) => toggle(kind, on)}
              />
            </span>
          ),
        };
      }),
    },
  ];
}
