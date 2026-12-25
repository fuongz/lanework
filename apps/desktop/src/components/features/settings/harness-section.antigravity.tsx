import { Loading03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  SETTINGS_BUTTON,
  type SettingsRowSpec,
  type SettingsSectionSpec,
} from "#/components/shared/settings/settings-page";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { useAntigravity } from "#/stores/antigravity";
import { useHarnessInstances } from "#/stores/instances";
import type { HarnessInstance } from "../../../../shared/accounts";
import type { AgyState, AgyTier } from "../../../../shared/antigravity-setup";

/** Where the binary in use came from, as one phrase. */
const TIER_TEXT: Record<AgyTier, string> = {
  path: "Using the agy on your PATH.",
  "install-script":
    "Using the agy Google's install script put in ~/.local/bin.",
};

function Spinner() {
  return (
    <HugeiconsIcon
      icon={Loading03Icon}
      className="text-muted-foreground size-3.5 animate-spin motion-reduce:animate-none"
      strokeWidth={1.5}
      aria-hidden="true"
    />
  );
}

/** The install row, with the floor and ceiling notice. */
function installRows(
  state: AgyState | null,
  actions: {
    installScript: () => void;
    cancelInstall: () => void;
  },
): SettingsRowSpec[] {
  const install = state?.install ?? { state: "idle" as const };
  const working = install.state === "script-running";
  const serving = !!state?.path;
  return [
    {
      label: serving ? "Antigravity is installed" : "Install Antigravity",
      keywords: "agy install script curl google antigravity.google",
      description:
        install.state === "failed"
          ? install.message
          : install.state === "script-running"
            ? "Running Google's install script."
            : serving && state?.tier
              ? `${TIER_TEXT[state.tier] ?? "Using the agy Lanework found."} ${state.path}${state.version ? `, version ${state.version}` : ""}.`
              : "Runs Google's install script, curl -fsSL https://antigravity.google/cli/install.sh | bash. Nothing runs until you press Install.",
      control: (
        <div className="flex items-center gap-3">
          {install.state === "script-running" && <Spinner />}
          {install.state === "script-running" ? (
            <Button
              size="lg"
              className={SETTINGS_BUTTON}
              variant="outline"
              onClick={actions.cancelInstall}
            >
              Cancel
            </Button>
          ) : serving ? null : (
            <Button
              size="lg"
              className={SETTINGS_BUTTON}
              variant="outline"
              disabled={working}
              onClick={actions.installScript}
            >
              Install
            </Button>
          )}
        </div>
      ),
    },
  ];
}

/**
 * The Antigravity page's own sections (BE-25): install (PATH first, then
 * Google's installer script).
 *
 * Accounts, their sign-in and their sign-out live in the page's Accounts
 * group, as for the other CLIs.
 */
export function useAntigravitySections(): SettingsSectionSpec[] {
  const state = useAntigravity((s) => s.state);
  const installScript = useAntigravity((s) => s.installScript);
  const cancelInstall = useAntigravity((s) => s.cancelInstall);

  const notice =
    state?.message && state.serve !== "not-installed" ? (
      <Alert variant="info">
        <AlertDescription>{state.message}</AlertDescription>
      </Alert>
    ) : null;

  const install: SettingsSectionSpec = {
    title: "Install",
    keywords:
      "antigravity agy install script floor ceiling version quota 1.5.1 1.5.22 2.0",
    rows: installRows(state, { installScript, cancelInstall }),
  };

  return [
    ...(notice
      ? [
          {
            title: "Version",
            hideTitle: true,
            content: notice,
          } as SettingsSectionSpec,
        ]
      : []),
    install,
  ];
}

/**
 * The Antigravity instances Settings signs in: the registry's, else (when
 * main lists none yet) the default one alone.
 */
export function useAntigravityInstances(): HarnessInstance[] {
  const listed = useHarnessInstances("antigravity");
  if (listed.length > 0) return listed;
  return [
    {
      id: "antigravity",
      harness: "antigravity",
      label: "Default",
      displayName: "Antigravity",
      isDefault: true,
      dir: "",
    },
  ];
}
