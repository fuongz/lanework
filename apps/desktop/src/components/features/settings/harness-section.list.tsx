import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import {
  type HarnessAgent,
  type HarnessInfo,
  isNewerVersion,
} from "#/../shared/harness";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { HARNESS_NAMES } from "#/components/shared/agents/harness-island.constants";
import { HarnessStateBadge } from "#/components/shared/agents/harness-state-badge";
import { SettingsCard } from "#/components/shared/settings/settings-page";
import { Skeleton } from "#/components/ui/skeleton";
import { cn } from "#/lib/utils";

/**
 * Settings → Harness: a row per harness (FE-146), each opening its CLI's own
 * page (card, accounts, handoff, models): its version and whether an update
 * waits. A harness's accounts live on its page, not here.
 */
export function HarnessList({
  rows,
}: {
  /** `info` undefined while the CLIs are read; null when one is missing. */
  rows: {
    kind: HarnessAgent;
    info: HarnessInfo | null | undefined;
    /** Its Enabled switch (FE-202); its On or Off badge sits by the chevron. */
    enabled: boolean;
  }[];
}) {
  return (
    <SettingsCard className="divide-border divide-y overflow-hidden">
      {rows.map(({ kind, info, enabled }) => (
        <Link
          key={kind}
          to="/settings/harness/$cli"
          params={{ cli: kind }}
          className={cn(
            "flex items-center gap-3 px-4 py-3 transition-colors",
            enabled
              ? "hover:bg-foreground/[0.03]"
              : "bg-muted/50 hover:bg-muted/70",
          )}
        >
          <AgentMark kind={kind} muted={!enabled} className="size-5 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium">
                {HARNESS_NAMES[kind]}
              </span>
            </span>
            {info === undefined ? (
              <Skeleton className="h-3 w-24" />
            ) : (
              <span className="text-muted-foreground truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
                {info?.version
                  ? enabled && isNewerVersion(info.latest, info.version)
                    ? `${info.version}, ${info.latest} available`
                    : info.version
                  : "Not installed"}
              </span>
            )}
          </span>
          <HarnessStateBadge
            on={enabled}
            data-testid={`harness-state-${kind}`}
          />
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className="text-muted-foreground size-4 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </Link>
      ))}
    </SettingsCard>
  );
}
