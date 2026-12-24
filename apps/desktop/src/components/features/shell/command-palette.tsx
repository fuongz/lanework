import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  BubbleChatIcon,
  Grid2X2Icon,
  InboxIcon,
  ListViewIcon,
  Menu01Icon,
  Settings01Icon,
  Sun01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { type BoardCard, matchesSearch } from "#/../shared/projects";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import {
  currentViewedSession,
  cycleProjectSession,
  jumpToNextUnreadSession,
  openProjectSession,
  orderedProjectSessions,
} from "#/components/shared/agents/session-nav";
import { listedProjects } from "#/components/shared/auth/local-mode.utils";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import { Dialog, DialogContent, DialogTitle } from "#/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import { Kbd, KbdGroup } from "#/components/ui/kbd";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useOrchestrationRuns } from "#/hooks/use-orchestration-runs";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { awaitingKey, useAwaiting } from "#/stores/awaiting";
import { useBoard } from "#/stores/board";
import { useCommandPalette } from "#/stores/command-palette";
import { useOpenProject } from "#/stores/last-route";
import { usePreferences } from "#/stores/preferences";
import { type ActionsLevel, CardActionsView } from "./command-palette.actions";
import {
  BAR_SURFACE,
  type Command,
  EnterPill,
  PaletteBar,
  PaletteInput,
  PaletteList,
} from "./command-palette.parts";

/** The palette's sections, in the order they are drawn. */
const GROUPS = ["Chats", "Issues", "This project", "Projects", "App"] as const;

/** How long typing has to pause before the service is asked (FE-18/D4). */
const SEARCH_DEBOUNCE_MS = 250;

/**
 * The ⌘K palette: commands, and cards by title or task id.
 *
 * Cards are searched on the service once two characters are typed. The board
 * is read one page per group, so the cards in memory are a fraction of it,
 * and a search over them alone would miss the old ones: the ones you open a
 * palette to find. The loaded matches still show at once, so the palette
 * never waits on the network for something it already knows, and they are
 * what is left when the service cannot be asked.
 */
export function CommandPalette() {
  const isOpen = useCommandPalette((state) => state.isOpen);
  const close = useCommandPalette((state) => state.close);
  const toggle = useCommandPalette((state) => state.toggle);
  const view = useBoard((state) => state.view);
  const projects = useBoard((state) => state.projects);
  const setTheme = usePreferences((state) => state.setTheme);
  const theme = usePreferences((state) => state.theme);
  const { enabled: broadcastEnabled, toggle: toggleBroadcast } = useBroadcast();
  const params = useParams({ strict: false }) as {
    slug?: string;
    terminalId?: string;
    conversation?: string;
    sub?: string;
    task?: string;
  };
  const slug = params.slug;
  const navigate = useNavigate();
  const openProject = useOpenProject();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const projectId = useBoard((state) => state.active?.id ?? null);
  const unread = useAgentSessions((state) => state.unread);
  const setUnread = useAgentSessions((state) => state.setUnread);
  const ensureSessions = useAgentSessions((state) => state.ensure);
  const sessionsByProject = useAgentSessions((state) =>
    projectId ? state.byProject[projectId] : undefined,
  );
  const awaitingByKey = useAwaiting((state) => state.byKey);
  const leads = useTeamLeads(projectId, isOpen);
  const runs = useOrchestrationRuns(isOpen ? projectId : null);
  /** The service's answer, for the query it answered; never a stale one. */
  const [remote, setRemote] = useState<{
    query: string;
    cards: BoardCard[] | null;
  } | null>(null);
  const trimmed = query.trim();
  const searching = Boolean(slug && projectId) && trimmed.length >= 2;

  // One request per pause, not per keystroke, and an answer counts only for
  // the query it was asked for: typing on drops whatever was in flight.
  useEffect(() => {
    if (!isOpen || !searching || !projectId) return;
    let live = true;
    const timer = setTimeout(() => {
      const surface = window.desktop?.projects;
      if (!surface) return;
      surface.board
        .search(projectId, trimmed)
        .then((cards) => live && setRemote({ query: trimmed, cards }))
        .catch(() => live && setRemote({ query: trimmed, cards: null }));
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [isOpen, searching, trimmed, projectId]);
  const inputRef = useRef<HTMLInputElement>(null);
  /**
   * A card's actions pushed over the results (→, or a right click): its card
   * and the levels on top of each other. The root's query and highlight stay
   * in `query` and `at` meanwhile, so going back restores them.
   */
  const [sub, setSub] = useState<{
    card: BoardCard;
    /**
     * Where the row's card came from: the board's loaded cards, or only a
     * search the service answered. Only the first can be judged by the board.
     */
    origin: "loaded" | "remote";
    levels: ActionsLevel[];
  } | null>(null);
  /** Cards that were deleted while the palette was open: no longer listed. */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  // A route change is the palette's job done (an agent was handed a card, a
  // card was opened): it closes itself, so a dialog it raised can finish first.
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new path closes it
  useEffect(() => {
    if (useCommandPalette.getState().isOpen) close();
  }, [pathname]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  // A palette that reopened on yesterday's query would be a palette nobody
  // trusts to be showing them everything.
  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setAt(0);
      if (projectId) ensureSessions(projectId);
    } else setSub(null);
    setGone(new Set());
  }, [isOpen, projectId, ensureSessions]);

  const commands = useMemo<Command[]>(() => {
    const out: Command[] = [];
    if (slug) {
      out.push(
        {
          id: "nav:issues",
          label: "Go to issues",
          group: "This project",
          detail: "This project's board",
          icon: ListViewIcon,
          run: () =>
            void navigate({
              to: "/w/$slug/issues",
              params: { slug },
              search: {},
            }),
        },
        {
          id: "nav:inbox",
          label: "Go to inbox",
          group: "This project",
          detail: "The repo's pull requests and GitHub issues",
          icon: InboxIcon,
          run: () => void navigate({ to: "/w/$slug/inbox", params: { slug } }),
        },
        {
          id: "card:new",
          label: "New issue",
          group: "This project",
          detail: "Write a new card",
          keys: ["⌘", "N"],
          verb: "Run",
          icon: Add01Icon,
          // The composer, not the issues list: a one-line add field is not a
          // place to write an issue.
          run: () =>
            void navigate({ to: "/w/$slug/issues/new", params: { slug } }),
        },
      );
      if (projectId) {
        const navOptions = { leads, runs };
        const currentSession = currentViewedSession(
          projectId,
          params,
          navOptions,
        );
        if (currentSession) {
          const isUnread = Boolean(unread[agentKey(currentSession)]);
          out.push({
            id: "session:toggle-unread",
            label: isUnread ? "Mark session as read" : "Mark session as unread",
            group: "This project",
            detail: currentSession.title,
            verb: "Run",
            icon: BubbleChatIcon,
            run: () => setUnread(currentSession, !isUnread, projectId),
          });
        }
        out.push(
          {
            id: "session:next",
            label: "Next session",
            group: "This project",
            detail: "Switch to the next session in the rail",
            keys: ["⇧", "⌘", "]"],
            verb: "Run",
            icon: ArrowDown01Icon,
            run: () =>
              cycleProjectSession(
                projectId,
                slug,
                1,
                params,
                navigate,
                navOptions,
              ),
          },
          {
            id: "session:prev",
            label: "Previous session",
            group: "This project",
            detail: "Switch to the previous session in the rail",
            keys: ["⇧", "⌘", "["],
            verb: "Run",
            icon: ArrowUp01Icon,
            run: () =>
              cycleProjectSession(
                projectId,
                slug,
                -1,
                params,
                navigate,
                navOptions,
              ),
          },
          {
            id: "session:next-unread",
            label: "Jump to next unread session",
            group: "This project",
            detail: "Open the next unread or awaiting session",
            keys: ["⇧", "⌘", "J"],
            verb: "Run",
            icon: BubbleChatIcon,
            run: () =>
              jumpToNextUnreadSession(
                projectId,
                slug,
                params,
                navigate,
                navOptions,
              ),
          },
        );
      }
    }
    for (const project of listedProjects(projects, projectId))
      out.push({
        id: `project:${project.slug}`,
        label: project.name,
        group: "Projects",
        detail: "Switch to this project",
        icon: Grid2X2Icon,
        run: () => openProject(project.slug),
      });
    out.push(
      {
        id: "theme",
        label: theme === "dark" ? "Switch to light" : "Switch to dark",
        group: "App",
        detail: "Change the theme of the app",
        verb: "Run",
        icon: Sun01Icon,
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
      {
        id: "broadcast",
        label: broadcastEnabled
          ? "Turn off Broadcast mode"
          : "Turn on Broadcast mode",
        group: "App",
        detail: "Mask sensitive paths, emails, secrets, and terminals (⇧⌘B)",
        verb: "Run",
        icon: Sun01Icon,
        run: () => toggleBroadcast(),
      },
      {
        id: "settings",
        label: "Open settings",
        group: "App",
        detail: "Accounts, agents, appearance and more",
        icon: Settings01Icon,
        run: () => void navigate({ to: "/settings" }),
      },
    );
    return out;
  }, [
    navigate,
    openProject,
    setTheme,
    slug,
    theme,
    projects,
    projectId,
    broadcastEnabled,
    toggleBroadcast,
    params,
    unread,
    setUnread,
    leads,
    runs,
  ]);

  const chatCommands = useMemo<Command[]>(() => {
    if (!slug || !projectId || !sessionsByProject) return [];
    const navOptions = { leads, runs };
    const sessions = orderedProjectSessions(projectId, navOptions);
    const current = currentViewedSession(projectId, params, navOptions);
    const currentKey = current ? agentKey(current) : null;
    return sessions.map((session) => {
      const key = agentKey(session);
      const isCurrent = key === currentKey;
      const isAwaiting = awaitingKey(projectId, session.id) in awaitingByKey;
      const isUnread = Boolean(unread[key]);
      return {
        id: `chat:${key}`,
        label: session.title || "Untitled chat",
        group: "Chats",
        detail: isCurrent ? "Current chat" : undefined,
        hint: isAwaiting ? "Waiting" : isUnread ? "Unread" : undefined,
        mark: <AgentMark kind={session.agent} className="size-3.5" />,
        verb: "Open",
        run: () => openProjectSession(projectId, slug, session, navigate),
      };
    });
  }, [
    slug,
    projectId,
    sessionsByProject,
    leads,
    runs,
    params,
    awaitingByKey,
    unread,
    navigate,
  ]);

  const answered = remote?.query === trimmed ? remote : null;
  const cardCommands = useMemo<Command[]>(() => {
    if (!slug) return [];
    const loaded = view?.cards ?? [];
    const hits = searching
      ? [
          ...(answered?.cards ?? []),
          ...loaded.filter((card) => matchesSearch(card, trimmed)),
        ]
      : loaded;
    const seen = new Set<string>(gone);
    return hits
      .filter((card) => !seen.has(card.id) && seen.add(card.id))
      .slice(0, searching ? 20 : undefined)
      .map((card) => ({
        id: `card:${card.id}`,
        label: card.title,
        group: "Issues" as const,
        hint: card.taskId ?? undefined,
        lane: card.columnKey,
        card,
        run: () => {
          void navigate({
            to: "/w/$slug/issues/$taskId",
            params: { slug, taskId: card.taskId ?? card.id },
          });
        },
      }));
  }, [answered, gone, navigate, searching, slug, trimmed, view]);
  // Loaded cards only: the service was asked for this query and could not say.
  const offline = searching && answered !== null && answered.cards === null;

  const needle = trimmed.toLowerCase();
  const byText = (command: Command) =>
    `${command.hint ?? ""} ${command.label} ${command.detail ?? ""}`
      .toLowerCase()
      .includes(needle);
  const found = !needle
    ? [...cardCommands, ...chatCommands.slice(0, 5), ...commands].slice(0, 12)
    : searching
      ? [
          ...cardCommands,
          ...chatCommands.filter(byText),
          ...commands.filter(byText),
        ]
      : [...chatCommands, ...commands].filter(byText);
  // A task id that is not among the loaded cards still opens (FE-17/D4). A
  // board is read one page per group, so "not loaded" is not "not there": the
  // card page asks the service for it by that id, and says so if it is not a
  // card.
  const taskId = /^[a-z][a-z0-9]*-\d+$/i.test(needle)
    ? query.trim().toUpperCase()
    : null;
  const matches =
    slug &&
    taskId &&
    !cardCommands.some((command) => command.hint?.toUpperCase() === taskId)
      ? [
          {
            id: `jump:${taskId}`,
            label: `Open ${taskId}`,
            group: "Issues",
            hint: taskId,
            run: () =>
              void navigate({
                to: "/w/$slug/issues/$taskId",
                params: { slug, taskId },
              }),
          } satisfies Command,
          ...found,
        ]
      : found;
  // Drawn section by section, so ↑ ↓ walk them in the order they show.
  const ordered = GROUPS.flatMap((group) =>
    matches.filter((command) => command.group === group),
  );
  const cursor = Math.min(at, Math.max(0, ordered.length - 1));
  const active = ordered[cursor];
  const pick = (command: Command | undefined) => {
    if (!command) return;
    close();
    command.run();
  };
  const openActions = (card: BoardCard) => {
    // The row the actions are of is the highlighted one, so that going back
    // (or the card going away) leaves the highlight at its place.
    const row = ordered.findIndex((command) => command.card?.id === card.id);
    if (row >= 0) setAt(row);
    setSub({
      card,
      origin: view?.cards.some((entry) => entry.id === card.id)
        ? "loaded"
        : "remote",
      levels: [{ kind: "actions", query: "", at: 0 }],
    });
  };
  /**
   * The card is gone: back to the results, which no longer list it, so the
   * row that took its place (the one before it, if it was last) is the
   * highlight and the root query is as it was left.
   */
  const vanish = (cardId: string) => {
    setGone((current) => new Set(current).add(cardId));
    setSub(null);
    inputRef.current?.focus();
  };
  // The board's word, for a card the board loaded: the feed's tombstone takes
  // it off `view.cards`, whoever deleted it. A saved copy (stale) is not the
  // board's word, and a card found only through search was never in there to
  // be missed, so neither counts.
  const absent =
    sub?.origin === "loaded" &&
    view !== null &&
    !view.stale &&
    !view.cards.some((card) => card.id === sub.card.id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the card going away pops
  useEffect(() => {
    if (absent && sub) vanish(sub.card.id);
  }, [absent]);
  const top = sub?.levels.at(-1);
  /** The card as the board has it now, so a status move shows at once. */
  const subCard = sub
    ? (view?.cards.find((card) => card.id === sub.card.id) ?? sub.card)
    : null;
  const patchTop = (patch: Partial<Pick<ActionsLevel, "query" | "at">>) =>
    setSub(
      (current) =>
        current && {
          ...current,
          levels: current.levels.map((level, index, all) =>
            index === all.length - 1 ? { ...level, ...patch } : level,
          ),
        },
    );
  /** Back one level; from the card's actions, back to the results. */
  const back = () => {
    setSub((current) =>
      current && current.levels.length > 1
        ? { ...current, levels: current.levels.slice(0, -1) }
        : null,
    );
    inputRef.current?.focus();
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next, details) => {
        if (next) return;
        // Esc goes up a level first; the palette closes from the results.
        if (sub && details.reason === "escape-key") {
          details.cancel();
          back();
          return;
        }
        close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        // A frosted page behind it rather than a dark one: the palette is a
        // quick look, not a modal task.
        overlayClassName="bg-background/45 supports-backdrop-filter:backdrop-blur-[3px]"
        // The popup is a grid: its one column must be `minmax(0, 1fr)`, or a
        // title that cannot wrap widens the track past the popup and the
        // clipped surface scrolls sideways to the highlighted row.
        className="top-[14%] max-w-xl translate-y-0 grid-cols-[minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl p-0 shadow-[0_24px_60px_-16px_rgb(0_0_0/0.22)] sm:max-w-xl"
      >
        <DialogTitle className="sr-only">Search and commands</DialogTitle>
        {sub && subCard && top ? (
          <CardActionsView
            key={sub.card.id}
            card={subCard}
            top={top}
            depth={sub.levels.length}
            onLevel={patchTop}
            onPush={(kind) =>
              setSub(
                (current) =>
                  current && {
                    ...current,
                    levels: [...current.levels, { kind, query: "", at: 0 }],
                  },
              )
            }
            onBack={back}
            onClose={close}
            onGone={() => vanish(sub.card.id)}
            onOpen={() => {
              close();
              void navigate({
                to: "/w/$slug/issues/$taskId",
                params: {
                  slug: slug ?? "",
                  taskId: subCard.taskId ?? subCard.id,
                },
              });
            }}
            inputRef={inputRef}
          />
        ) : (
          <>
            <PaletteInput
              inputRef={inputRef}
              aria-label="Search and commands"
              aria-controls="command-palette-list"
              aria-activedescendant={ordered[cursor]?.id}
              placeholder="Search cards, projects and commands…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setAt(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setAt((value) => Math.min(value + 1, ordered.length - 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setAt((value) => Math.max(value - 1, 0));
                } else if (
                  event.key === "ArrowRight" &&
                  active?.card &&
                  !event.shiftKey &&
                  !event.altKey &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.nativeEvent.isComposing &&
                  // Only at the end of the query with nothing selected:
                  // anywhere else → is the caret's.
                  event.currentTarget.selectionStart ===
                    event.currentTarget.value.length &&
                  event.currentTarget.selectionEnd ===
                    event.currentTarget.value.length
                ) {
                  event.preventDefault();
                  openActions(active.card);
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  pick(ordered[cursor]);
                }
              }}
              // The key that opens it, and closes it again.
              trailing={
                <KbdGroup aria-label="Command K" className="shrink-0">
                  <Kbd>⌘</Kbd>
                  <Kbd>K</Kbd>
                </KbdGroup>
              }
            />
            <div className="relative min-w-0">
              <PaletteList
                rows={ordered}
                groups={GROUPS}
                cursor={cursor}
                label="Results"
                onHover={setAt}
                onPick={pick}
                onContext={(row) => {
                  if (row.card) openActions(row.card);
                }}
                notice={
                  offline && (
                    <p className="text-muted-foreground px-2.5 pt-1 pb-1.5 text-[length:calc(11px*var(--lw-font-scale,1))]">
                      Showing loaded cards only
                    </p>
                  )
                }
                empty={
                  <Empty className="py-6">
                    <EmptyHeader>
                      <EmptyTitle>No matches</EmptyTitle>
                      <EmptyDescription>
                        Nothing matches “{query.trim()}”.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                }
              />
              <PaletteBar
                left={<ShortcutsButton inputRef={inputRef} />}
                right={
                  active && (
                    <EnterPill
                      label={active.verb ?? "Open"}
                      onClick={() => pick(active)}
                    >
                      {active.card && (
                        <>
                          <span
                            aria-hidden="true"
                            className="bg-border h-4 w-px"
                          />
                          <button
                            type="button"
                            tabIndex={-1}
                            onClick={() =>
                              active.card && openActions(active.card)
                            }
                            className="hover:bg-foreground/5 flex h-7 cursor-default items-center gap-2 rounded-full px-2.5 text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
                          >
                            Actions
                            <Kbd className="h-5 rounded-md">→</Kbd>
                          </button>
                        </>
                      )}
                    </EnterPill>
                  )
                }
              />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The round button on the left of the results: the keys, in a popover. */
function ShortcutsButton({
  inputRef,
}: {
  /** Where focus goes back to when the popover closes. */
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              aria-label="Shortcuts"
              className={`${BAR_SURFACE} text-muted-foreground hover:text-foreground pointer-events-auto flex size-9 shrink-0 cursor-default items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}
            />
          }
        >
          <HugeiconsIcon
            icon={Menu01Icon}
            className="size-4"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent side="top">Shortcuts</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={10}
        finalFocus={inputRef}
        className="w-56 gap-2 p-3"
      >
        <div className="text-muted-foreground text-[length:calc(12px*var(--lw-font-scale,1))] font-medium">
          Shortcuts
        </div>
        <ul className="flex flex-col gap-1.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
          {SHORTCUTS.map(({ keys, label }) => (
            <li key={label} className="flex items-center justify-between">
              {label}
              <KbdGroup>
                {keys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}
              </KbdGroup>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** What the Shortcuts popover lists. */
const SHORTCUTS = [
  { keys: ["↑", "↓"], label: "Navigate" },
  { keys: ["↵"], label: "Open" },
  { keys: ["→"], label: "Actions" },
  { keys: ["Esc"], label: "Close" },
];
