import { Loading03Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { HarnessAccountRow } from "#/components/shared/agents/harness-account";
import { HARNESS_NAMES } from "#/components/shared/agents/harness-island.constants";
import { TextSkeleton } from "#/components/shared/loading/skeletons";
import { SettingsCard } from "#/components/shared/settings/settings-page";
import { UsageBar } from "#/components/shared/terminal/usage-bar";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { type UsageView, updatedText } from "#/lib/agent-usage";
import { cn } from "#/lib/utils";
import {
  CLI_MINIMUMS,
  compareVersions,
  type HarnessAccount,
  type HarnessAgent,
  type HarnessInfo,
  type InstallMethod,
} from "../../../../shared/harness";
import type { HarnessInstancesCard } from "./harness-section.accounts";

/** How the CLI was installed, shown after the version: "via Homebrew". */
const INSTALLED_WITH: Record<InstallMethod, string> = {
  native: "via the native installer",
  "brew-cask": "via a Homebrew cask",
  "brew-formula": "via Homebrew",
  npm: "via npm",
  unknown: "Install method unknown",
};

/**
 * One CLI's page head (FE-146): its mark, its name, how many accounts it has
 * and the Enabled switch, with its version and update state under the name.
 * Every harness page wears the same one; its accounts are the page's
 * "Accounts" section ({@link HarnessAccountsBody}).
 *
 * Off, the head keeps its name, its install state and the switch: no update,
 * account or usage.
 */
export function HarnessHeader({
  kind,
  info,
  account,
  accountCount,
  description,
  enabledSwitch,
  enabledAlert,
  enabled = true,
  onUpdate,
}: {
  kind: HarnessAgent;
  /** `undefined` while the first check runs; null when it said nothing. */
  info: HarnessInfo | null | undefined;
  /** `undefined` until read. */
  account: HarnessAccount | undefined;
  /** How many accounts the CLI lists, for one with instances. */
  accountCount?: number;
  description: string;
  /** The Enabled switch (FE-202), at the head's end. */
  enabledSwitch?: ReactNode;
  /** Why the switch did not save, under the head. */
  enabledAlert?: ReactNode;
  enabled?: boolean;
  onUpdate: () => void;
}) {
  const name = HARNESS_NAMES[kind];
  const installed = !!info && (info.version !== null || info.path !== null);
  const newer =
    enabled &&
    !!info?.version &&
    info.latest !== null &&
    compareVersions(info.latest, info.version) > 0;
  const signedIn = !!account?.signedIn;
  // FE-168: older than Lanework's floor.
  const outdated = enabled && !!info?.belowMinimum;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-4">
        <span className="bg-muted grid size-12 shrink-0 place-items-center rounded-xl">
          <AgentMark kind={kind} muted={!enabled} className="size-6" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="text-2xl font-medium tracking-tight">{name}</h1>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
            <span>
              {info === undefined ? (
                <TextSkeleton label="Checking" />
              ) : !installed ? (
                "Not installed"
              ) : !enabled ? (
                "Installed, turned off"
              ) : accountCount !== undefined ? (
                `${accountCount} ${accountCount === 1 ? "account" : "accounts"}`
              ) : account === undefined ? (
                <TextSkeleton label="Reading the account" />
              ) : signedIn ? (
                "1 account"
              ) : (
                "Not signed in"
              )}
            </span>
            {info && installed && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="flex items-center gap-2">
                      {enabled &&
                        info.version &&
                        info.latest &&
                        !newer &&
                        !outdated && (
                          <span className="flex items-center gap-1">
                            <HugeiconsIcon
                              icon={Tick02Icon}
                              className="text-tone-emerald size-3.5"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            Up to date
                          </span>
                        )}
                      <span
                        data-testid={`harness-version-${kind}`}
                        className={cn(
                          "rounded-md px-1.5 font-mono text-[length:calc(12px*var(--lw-font-scale,1))] tabular-nums",
                          outdated
                            ? "bg-tone-amber/10 text-tone-amber"
                            : "bg-foreground/[0.05] text-foreground/80",
                        )}
                      >
                        {!info.version ? (
                          "Version unknown"
                        ) : newer ? (
                          <>
                            {info.version} →{" "}
                            <span className="text-foreground">
                              {info.latest}
                            </span>
                          </>
                        ) : (
                          info.version
                        )}
                      </span>
                    </span>
                  }
                />
                <TooltipContent>
                  {INSTALLED_WITH[info.installMethod]}
                </TooltipContent>
              </Tooltip>
            )}
            {info && installed && (newer || outdated) && info.updateCommand && (
              <Button
                size="sm"
                variant="outline"
                disabled={info.update.state === "updating"}
                aria-busy={info.update.state === "updating"}
                onClick={onUpdate}
              >
                {info.update.state === "updating" && (
                  <HugeiconsIcon
                    icon={Loading03Icon}
                    className="size-3.5 animate-spin motion-reduce:animate-none"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                )}
                {info.update.state === "updating" ? "Updating…" : "Update"}
              </Button>
            )}
          </div>
        </div>
        {enabledSwitch && (
          <span className="flex shrink-0 items-center self-center">
            {enabledSwitch}
          </span>
        )}
      </div>
      <p className="text-muted-foreground text-sm leading-relaxed">
        {description}
      </p>
      {enabledAlert}
      {enabled && info?.update.state === "done" && (
        <p
          role="status"
          data-testid={`harness-update-done-${kind}`}
          className="text-muted-foreground flex items-center gap-1.5 text-[length:calc(13px*var(--lw-font-scale,1))]"
        >
          <HugeiconsIcon
            icon={Tick02Icon}
            className="text-tone-emerald size-3.5"
            strokeWidth={2}
            aria-hidden="true"
          />
          {info.update.previous === info.update.version
            ? `${name} is already on the latest version, ${info.update.version}.`
            : `${name} updated to ${info.update.version}.`}
        </p>
      )}
      {enabled && info?.update.state === "failed" && (
        <p
          role="alert"
          className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))]"
        >
          Update failed: {info.update.message}
        </p>
      )}
      {info && !installed && (
        <p className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed">
          {name} is not installed, or its version could not be read.
        </p>
      )}
      {outdated && info && (
        <div
          role="status"
          data-testid={`harness-outdated-${kind}`}
          className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed"
        >
          <p>
            <span className="text-tone-amber font-medium">
              Older than Lanework needs ({info.minimum} or newer).
            </span>{" "}
            It still runs; until it is updated, Lanework goes without:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {CLI_MINIMUMS[kind].needs.map((need) => (
              <li key={need}>{need}</li>
            ))}
          </ul>
        </div>
      )}
      {(newer || outdated) && !info?.updateCommand && (
        <p className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed">
          Update it the way you installed it.
        </p>
      )}
    </div>
  );
}

/**
 * The page's "Accounts" group: a card of rows. When the CLI has accounts to
 * add, the card sits inset in a muted tray whose footer reads the account
 * count on the left and the "Add account" button (`profiles.action`) on the
 * right.
 *
 * A CLI without instances (OpenCode) lists its one account and its usage in
 * the plain card, with no tray: it has nothing to add, and a footer holding
 * only a count would say nothing the page head does not.
 */
export function HarnessAccountsBody({
  kind,
  account,
  usage,
  now,
  profiles,
}: {
  kind: HarnessAgent;
  account: HarnessAccount | undefined;
  usage: UsageView | null;
  now: number;
  profiles?: HarnessInstancesCard | null;
}) {
  const tray = !!profiles?.action;
  // In the tray the card gives up its own edge: the tray's one hairline is
  // the outer border, and a divider alone sits between card and footer.
  const card = (
    <SettingsCard
      className={tray ? "rounded-none border-b shadow-none" : undefined}
    >
      {profiles ? (
        profiles.body
      ) : (
        <>
          {account?.signedIn && (
            <HarnessAccountRow
              kind={kind}
              account={account}
              className="px-4 py-3.5"
            />
          )}
          {usage && <UsageRow view={usage} now={now} />}
        </>
      )}
    </SettingsCard>
  );
  if (!profiles?.action) return card;
  return (
    <div
      data-testid={`harness-accounts-tray-${kind}`}
      className="bg-muted/60 shadow-card overflow-hidden rounded-xl"
    >
      {card}
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))] tabular-nums">
          {profiles.count} {profiles.count === 1 ? "account" : "accounts"}
        </span>
        {profiles.action}
      </div>
    </div>
  );
}

/** What each limit's bar is called to a screen reader. */
const REGION = {
  "5h": "5-hour limit",
  Weekly: "Weekly limit",
  Monthly: "Monthly limit",
} as const;

/**
 * The 5-hour and weekly limits side by side, as the terminal bar's popover
 * has them; OpenCode Go's monthly one too (FE-104/D10).
 *
 * Draws nothing when there are no numbers and no error: a row of dashes would
 * read as "0% used" to anyone skimming.
 */
function UsageRow({ view, now }: { view: UsageView; now: number }) {
  const windows = (
    [
      ["5h", view.fiveHour],
      ["Weekly", view.weekly],
      ["Monthly", view.monthly],
    ] as const
  ).flatMap(([label, window]) => (window ? [{ label, window }] : []));
  if (windows.length === 0 && !view.error) return null;
  return (
    <div
      className="flex flex-col gap-2.5 px-4 py-3.5"
      data-testid={`harness-usage-${view.agent}`}
    >
      {windows.length > 0 && (
        <div
          className={cn(
            "grid gap-6",
            windows.length > 2 ? "grid-cols-3" : "grid-cols-2",
          )}
        >
          {windows.map(({ label, window }) => (
            <UsageBar
              key={label}
              name={view.name}
              label={label}
              region={REGION[label]}
              window={window}
              now={now}
            />
          ))}
        </div>
      )}
      <p className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] leading-4">
        {view.error ? (
          <span role="alert" className="text-tone-amber">
            {view.error}
            {windows.length ? " Showing the last known usage." : ""}
          </span>
        ) : (
          `${updatedText(view.at, now)}${view.stale ? " (last known)" : ""}`
        )}
      </p>
    </div>
  );
}
