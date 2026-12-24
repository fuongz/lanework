import {
  Alert02Icon,
  AlertCircleIcon,
  InformationCircleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import type {
  ReadinessCheck,
  ReadinessFix,
  ReadinessReport,
} from "#/../shared/readiness";
import { SETTINGS_BUTTON } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/utils";

function StatusIcon({ check }: { check: ReadinessCheck }) {
  const [icon, tone, label] =
    check.level === "blocker"
      ? [AlertCircleIcon, "text-destructive", "Blocker"]
      : check.level === "warning"
        ? [Alert02Icon, "text-tone-amber", "Warning"]
        : [InformationCircleIcon, "text-muted-foreground", "Note"];
  return (
    <HugeiconsIcon
      icon={icon}
      className={cn("mt-px size-4 shrink-0", tone)}
      strokeWidth={1.8}
      aria-label={label}
    />
  );
}

/** The file each fix writes, so the button says which, not just "Fix…". */
const FIX_FILE: Record<ReadinessFix, string> = {
  "agents-md": "AGENTS.md",
  "claude-md": "CLAUDE.md",
  "mcp-json": ".mcp.json",
};

/** Blockers first, then warnings, then notes. */
const ORDER = { blocker: 0, warning: 1, info: 2 } as const;

/**
 * A project's readiness checks still to do, each with the one thing to do
 * about it.
 *
 * That is a Fix that previews its change, or the settings page that fixes it.
 * Passed checks are left out.
 *
 * NOTE: The Fix dialog belongs to the caller, through `onFix`, so it outlives
 * a fix that changes this list.
 */
export function ReadinessList({
  report,
  onFix,
  onLink,
  className,
}: {
  report: ReadinessReport;
  onFix: (fix: ReadinessFix) => void;
  onLink: (check: ReadinessCheck) => void;
  className?: string;
}) {
  const navigate = useNavigate();
  const checks = report.checks
    .filter((check) => !check.ok)
    .sort((a, b) => ORDER[a.level] - ORDER[b.level]);

  function go(action: "project-settings" | "agent-settings") {
    // The project's own page, not the list: the check is about this one.
    if (action === "agent-settings") void navigate({ to: "/settings/harness" });
    else
      void navigate({
        to: "/settings/projects/$slug",
        params: { slug: report.slug },
      });
  }

  return (
    <ul className={cn("flex flex-col", className)}>
      {checks.map((check) => (
        <li key={check.id} className="flex items-start gap-2.5 py-2">
          <StatusIcon check={check} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
              {check.title}
            </span>
            <span className="text-muted-foreground text-xs leading-relaxed break-words">
              {check.detail}
            </span>
          </div>
          {check.fix && (
            <Button
              size="lg"
              className={SETTINGS_BUTTON}
              variant="outline"
              aria-label={`Fix ${check.title}`}
              onClick={() => check.fix && onFix(check.fix)}
            >
              Fix {FIX_FILE[check.fix]}
            </Button>
          )}
          {!check.fix && check.action && (
            <Button
              size="lg"
              className={SETTINGS_BUTTON}
              variant="outline"
              onClick={() =>
                check.action === "link-board"
                  ? onLink(check)
                  : check.action && go(check.action)
              }
            >
              {check.action === "link-board" ? "Link here" : "Open settings"}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
