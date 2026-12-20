import { SettingsPage } from "#/components/shared/settings/settings-page";
import { Switch } from "#/components/ui/switch";
import { useBroadcast } from "#/hooks/use-broadcast";
import { usePreferences } from "#/stores/preferences";
import { AccentPicker } from "./accent-picker";
import { CodePreview } from "./code-preview";
import { ContentFontSizeSelect } from "./content-font-size-select";
import { FontPicker } from "./font-picker";
import {
  ContentFontPreview,
  TerminalPreview,
  UiFontPreview,
} from "./font-previews";
import { InterfaceScaleToggle } from "./interface-scale-toggle";
import { ThemeToggle } from "./theme-toggle";

export function AppearanceSection() {
  const groupProjects = usePreferences((state) => state.groupProjects);
  const setGroupProjects = usePreferences((state) => state.setGroupProjects);
  const { enabled: broadcastEnabled, setEnabled: setBroadcastEnabled } =
    useBroadcast();
  return (
    <SettingsPage
      title="Appearance"
      description="Theme, accent colour, fonts and the project list."
      sections={[
        {
          // One row each, as the accent's (FE-145): onboarding keeps the
          // large previews; the code preview sits under the fonts it shows.
          title: "Theme",
          rows: [
            {
              label: "Theme",
              description: "Light, dark, or as macOS is set.",
              keywords: "theme dark light system mode appearance",
              control: <ThemeToggle />,
            },
            {
              label: "Accent colour",
              description:
                "Buttons, switches, focus rings, links and selected text.",
              keywords:
                "accent colour color brand primary highlight tint grey gray",
              control: <AccentPicker />,
            },
            {
              label: "Interface scale",
              description:
                "Scale the entire interface. Changes here replace the View menu zoom shortcuts.",
              keywords: "scale zoom size interface 90 100 110 125",
              control: <InterfaceScaleToggle />,
            },
          ],
        },
        {
          title: "Fonts",
          rows: [
            {
              label: "Font size",
              description:
                "Scales text across the app (12px, 14px default, 16px).",
              keywords:
                "font size text scale app ui chat editor diff terminal 12px 14px 16px small default large",
              control: <ContentFontSizeSelect />,
            },
            {
              label: "UI font",
              keywords: "font typeface family weight interface",
              control: <FontPicker font="ui" label="UI font" />,
              preview: <UiFontPreview />,
            },
            {
              label: "Content font",
              description: "Issues, comments and pull request summaries.",
              keywords: "font typeface family weight markdown body",
              control: <FontPicker font="content" label="Content font" />,
              preview: <ContentFontPreview />,
            },
            {
              label: "Code font",
              description: "Terminal, diffs and code blocks.",
              keywords: "font typeface family weight monospace terminal",
              control: <FontPicker font="code" label="Code font" />,
              // Each font's sample under its own row (FE-145).
              preview: (
                <div className="flex flex-col gap-2">
                  <CodePreview />
                  <TerminalPreview />
                </div>
              ),
            },
          ],
        },
        {
          title: "Privacy",
          rows: [
            {
              label: "Broadcast mode",
              description:
                "Mask paths, usernames, emails, hostnames, secrets, private repo names, and terminals when screen-sharing (⇧⌘B).",
              keywords:
                "broadcast privacy screen share record mask hide redact secret",
              control: (
                <Switch
                  aria-label="Broadcast mode"
                  checked={broadcastEnabled}
                  onCheckedChange={setBroadcastEnabled}
                />
              ),
            },
          ],
        },
        {
          title: "Projects",
          rows: [
            {
              label: "Group by namespace",
              description:
                "In the project switcher, projects that share the part of their name before “/” fold under one header.",
              keywords:
                "project switcher group namespace owner organization folder collapse fold",
              control: (
                <Switch
                  aria-label="Group by namespace"
                  checked={groupProjects}
                  onCheckedChange={setGroupProjects}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
