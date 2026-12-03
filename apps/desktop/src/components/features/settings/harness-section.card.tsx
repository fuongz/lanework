import { Loading03Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { HarnessAccountRow } from "#/components/shared/agents/harness-account";
import { HARNESS_NAMES } from "#/components/shared/agents/harness-island.constants";
import { TextSkeleton } from "#/components/shared/loading/skeletons";
import {
  SettingsCard,
  type SettingsRowSpec,
} from "#/components/shared/settings/settings-page";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { UsageBar } from "#/components/shared/terminal/usage-bar";
import { Button } from "#/components/ui/button";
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
 * One CLI's card, drawn as a provider list draws one.
 *
 * - Its mark, its name and how many accounts it has; its version on the
 *   right.
 * - The account: its organization, whether it is ready, the plan, and the
 *   email, blurred.
 * - Its usage limits.
 * - Its rows, drawn as {@link SettingsPage} draws a section's, under the
 *   usage: the card has the CLI's own page (FE-146), so nothing is folded.
 * - With `profiles` (a CLI with accounts, FE-195/FE-197): how many and "Add
 *   account" in the header, then one row per account ("Default",
 *   "Personal"), each with its own limits, in place of the one account and
 *   its usage.
 */
export function HarnessCard({
  kind,
  info,
  usage,
  account,
  now,
  rows,
  profiles,
  enabledSwitch,
  enabledAlert,
  enabled = true,
  onUpdate,
}: {
  kind: HarnessAgent;
  /** `undefined` while the first check runs; null when it said nothing. */
  info: HarnessInfo | null | undefined;
  usage: UsageView | null;
  /** `undefined` until read. */
  account: HarnessAccount | undefined;
  now: number;
  rows: SettingsRowSpec[];
  /** The instances, for a CLI that has them; null keeps the one account. */
  profiles?: HarnessInstancesCard | null;
  /** The Enabled switch (FE-202), at the header's end. */
  enabledSwitch?: ReactNode;
  /** Why the switch did not save, under the header. */
  enabledAlert?: ReactNode;
  /**
   * Whether the harness is on (FE-202). Off, the card keeps its name, its
   * install state and the switch: no update, account or usage.
   */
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
    <SettingsCard>
      <div
        className={cn(
          "flex gap-3 px-4 py-3.5",
          // Narrow, the version and "Add account" go under the name.
          profiles ? "flex-wrap items-start gap-y-2" : "items-center",
        )}
      >
        <span className="bg-muted grid size-9 shrink-0 place-items-center rounded-lg">
          <TerminalKindIcon kind={kind} className="size-5" />
        </span>
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-0.5",
            profiles && "basis-40",
          )}
        >
          <h3 className="text-sm font-medium">{name}</h3>
          <span className="text-muted-foreground text-[13px]">
            {info === undefined ? (
              <TextSkeleton label="Checking" />
            ) : !installed ? (
              "Not installed"
            ) : !enabled ? (
              "Installed, turned off"
            ) : profiles ? (
              `${profiles.count} ${profiles.count === 1 ? "account" : "accounts"}`
            ) : account === undefined ? (
              <TextSkeleton label="Reading the account" />
            ) : signedIn ? (
              "1 account"
            ) : (
              "Not signed in"
            )}
          </span>
        </div>
        {info && installed && (
          <div
            className={cn(
              "flex shrink-0 items-center gap-2",
              profiles && "ml-auto flex-wrap justify-end self-center",
            )}
          >
            <div
              className="text-muted-foreground flex items-center gap-2 text-[13px]"
              title={INSTALLED_WITH[info.installMethod]}
            >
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
                  "rounded-md px-1.5 font-mono text-[12px] tabular-nums",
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
                    <span className="text-foreground">{info.latest}</span>
                  </>
                ) : (
                  info.version
                )}
              </span>
            </div>
            {(newer || outdated) && info.updateCommand && (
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
            {enabled && profiles?.action}
          </div>
        )}
        {enabledSwitch && (
          <span className="ml-auto flex shrink-0 items-center self-center">
            {enabledSwitch}
          </span>
        )}
      </div>
      {enabledAlert}
      {enabled && info?.update.state === "failed" && (
        <p role="alert" className="text-destructive px-4 py-2 text-[13px]">
          Update failed: {info.update.message}
        </p>
      )}
      {info && !installed && (
        <p className="text-muted-foreground px-4 py-3 text-[13px] leading-relaxed">
          {name} is not installed, or its version could not be read.
        </p>
      )}
      {outdated && info && (
        <div
          role="status"
          data-testid={`harness-outdated-${kind}`}
          className="text-muted-foreground px-4 py-3 text-[13px] leading-relaxed"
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
        <p className="text-muted-foreground px-4 py-3 text-[13px] leading-relaxed">
          Update it the way you installed it.
        </p>
      )}
      {enabled && installed && profiles?.body}
      {enabled && !profiles && installed && signedIn && account && (
        // One row, aligned with the card's other rows: the account and its
        // organization on the left, its state on the right.
        <HarnessAccountRow
          kind={kind}
          account={account}
          className="px-4 py-3.5"
        />
      )}
      {enabled && !profiles && usage && <UsageRow view={usage} now={now} />}
      {/* Open, not folded: the card has the CLI's page to itself (FE-146). */}
      {rows.map((row) => (
        <div
          key={row.label}
          className="flex items-center justify-between gap-8 px-4 py-3.5"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium">{row.label}</span>
            {row.description ? (
              <span className="text-muted-foreground text-[13px] leading-relaxed">
                {row.description}
              </span>
            ) : null}
          </div>
          {row.control ? (
            <div className="flex shrink-0 items-center">{row.control}</div>
          ) : null}
        </div>
      ))}
    </SettingsCard>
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
      <p className="text-muted-foreground text-[11px] leading-4">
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
