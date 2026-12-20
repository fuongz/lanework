import { ArrowDown01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Fragment, type ReactNode, useRef, useState } from "react";
import type { HarnessAgent } from "#/../shared/harness";
import type { Project } from "#/../shared/projects";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { HARNESS_NAMES } from "#/components/shared/agents/harness-island.constants";
import { HarnessStateBadge } from "#/components/shared/agents/harness-state-badge";
import { RailHover } from "#/components/shared/navigation/rail-hover";
import { WindowTitlebar } from "#/components/shared/navigation/window-titlebar";
import {
  MENU_OPTION,
  SettingsScope,
} from "#/components/shared/settings/settings-scope";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { settingsTitle } from "#/lib/settings-catalog";
import { useBoard } from "#/stores/board";
import { useEnabledHarnesses } from "#/stores/harness-enabled";

const PROJECT_PAGE = /^\/settings\/projects\/([^/]+)\/?$/;
/** A CLI's own page under Harness (FE-146). */
const HARNESS_PAGE = /^\/settings\/harness\/([^/]+)\/?$/;

const CRUMB =
  "text-muted-foreground shrink-0 text-[length:calc(14px*var(--lw-font-scale,1))] leading-5";
const SLASH =
  "text-muted-foreground/60 shrink-0 text-[length:calc(14px*var(--lw-font-scale,1))] leading-5";
const TITLE =
  "min-w-0 truncate text-[length:calc(14px*var(--lw-font-scale,1))] leading-5 font-semibold";

/**
 * The last crumb on a CLI's page (FE-161): its mark and name, a menu that
 * goes straight to another CLI's page.
 *
 * The menu is the project switcher's: a `PopoverContent variant="menu"` of
 * option rows (`MENU_OPTION`) with the same rail hover, so both crumbs open
 * the same surface. ↑ ↓ walk the rows, Enter picks, Esc closes and returns
 * focus to the crumb.
 */
function HarnessSwitcher({
  cli,
  heading,
}: {
  cli: HarnessAgent;
  heading: boolean;
}) {
  const navigate = useNavigate();
  const enabled = useEnabledHarnesses();
  const [open, setOpen] = useState(false);
  const current = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const Title = heading ? "h1" : "span";
  const choose = (agent: HarnessAgent) => {
    setOpen(false);
    if (agent !== cli)
      void navigate({ to: "/settings/harness/$cli", params: { cli: agent } });
  };
  // The heading holds the button, never the other way round.
  return (
    <Title className="flex min-w-0">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={`${HARNESS_NAMES[cli]}, switch harness`}
              className="hover:bg-foreground/[0.06] data-popup-open:bg-foreground/[0.06] -mx-1.5 flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors"
            />
          }
        >
          <AgentMark kind={cli} className="size-4 shrink-0" />
          <span className={TITLE} aria-current="page">
            {HARNESS_NAMES[cli]}
          </span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className="text-muted-foreground size-3.5 shrink-0"
            strokeWidth={2}
            aria-hidden="true"
          />
        </PopoverTrigger>
        <PopoverContent
          variant="menu"
          align="start"
          initialFocus={current}
          className="min-w-52 p-1"
        >
          <RailHover>
            <div
              ref={list}
              role="listbox"
              aria-label="Harnesses"
              className="flex flex-col gap-0.5"
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp")
                  return;
                const rows = [
                  ...(list.current?.querySelectorAll<HTMLButtonElement>(
                    "[role=option]",
                  ) ?? []),
                ];
                const at = rows.indexOf(
                  document.activeElement as HTMLButtonElement,
                );
                if (at < 0) return;
                event.preventDefault();
                const next = at + (event.key === "ArrowDown" ? 1 : -1);
                rows[(next + rows.length) % rows.length]?.focus();
              }}
            >
              {(Object.keys(HARNESS_NAMES) as HarnessAgent[]).map((agent) => (
                <button
                  key={agent}
                  ref={agent === cli ? current : undefined}
                  type="button"
                  role="option"
                  aria-selected={agent === cli}
                  onClick={() => choose(agent)}
                  className={MENU_OPTION}
                >
                  <AgentMark
                    kind={agent}
                    muted={!enabled[agent]}
                    className="size-4 shrink-0"
                  />
                  <span className="truncate">{HARNESS_NAMES[agent]}</span>
                  <HarnessStateBadge on={enabled[agent]} />
                  {agent === cli && (
                    <HugeiconsIcon
                      icon={Tick02Icon}
                      className="ml-auto size-3.5 shrink-0"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  )}
                </button>
              ))}
            </div>
          </RailHover>
        </PopoverContent>
      </Popover>
    </Title>
  );
}

/**
 * Where a settings page sits, as the chat header has it: "Settings / Skills",
 * or "Settings / Projects / Acme" on a project's page, where Projects leads
 * back to the list (FE-145).
 *
 * The trail is read from the address and the nav (`settingsTitle`), so no
 * page names itself twice and every page, the hidden ones too, gets one.
 */
function SettingsBreadcrumb({ heading }: { heading: boolean }) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const projects = useBoard((state) => state.projects);
  const slug = PROJECT_PAGE.exec(pathname)?.[1];
  const section = settingsTitle(pathname);

  const cli = HARNESS_PAGE.exec(pathname)?.[1] as HarnessAgent | undefined;
  const navigate = useNavigate();

  const trail: {
    label: string;
    to?: "/settings/projects" | "/settings/harness";
    /** The crumb is this CLI's switcher. */
    cli?: HarnessAgent;
    /** The crumb is this project's switcher. */
    project?: Project | null;
  }[] = [{ label: "Settings" }];
  if (slug) {
    const decoded = decodeURIComponent(slug);
    const found = projects.find((project) => project.slug === decoded) ?? null;
    trail.push(
      { label: "Projects", to: "/settings/projects" },
      { label: found?.name ?? decoded, project: found },
    );
  } else if (cli && cli in HARNESS_NAMES) {
    trail.push(
      { label: "Harness", to: "/settings/harness" },
      { label: HARNESS_NAMES[cli], cli },
    );
  } else if (section) trail.push({ label: section });

  const last = trail.length - 1;
  // A page without its own `<h1>` (the file pages) gets it here; one that
  // has one (`SettingsPage`'s) must not get a second.
  const Title = heading ? "h1" : "span";
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2">
      {trail.map((crumb, index) => (
        <Fragment key={crumb.label}>
          {index > 0 && (
            <span aria-hidden="true" className={SLASH}>
              /
            </span>
          )}
          {index === last && crumb.cli ? (
            <HarnessSwitcher cli={crumb.cli} heading={heading} />
          ) : index === last && crumb.project ? (
            // FE-161: the page's project, and a menu to go to another's.
            <Title className="flex min-w-0">
              <SettingsScope
                crumb
                current={crumb.project}
                onChoose={(next) =>
                  void navigate({
                    to: "/settings/projects/$slug",
                    params: { slug: next },
                  })
                }
              />
            </Title>
          ) : index === last ? (
            <Title className={TITLE} aria-current="page">
              {crumb.label}
            </Title>
          ) : crumb.to ? (
            <Link
              to={crumb.to}
              className={`${CRUMB} hover:text-foreground transition-colors duration-150`}
            >
              {crumb.label}
            </Link>
          ) : (
            <span className={CRUMB}>{crumb.label}</span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

/**
 * A settings page's 48px header row: its breadcrumb on the left and
 * `children` (a search, actions) on the right.
 *
 * The shell draws it above every page made of rows; the file pages (Skills,
 * Config files), which lay out their own card, draw it themselves.
 */
export function SettingsHeader({
  heading = false,
  children,
}: {
  /** The page has no `<h1>` of its own: the page's name is it. */
  heading?: boolean;
  children?: ReactNode;
}) {
  return (
    <WindowTitlebar>
      <SettingsBreadcrumb heading={heading} />
      {children && (
        <>
          <span className="ml-auto" />
          {children}
        </>
      )}
    </WindowTitlebar>
  );
}
