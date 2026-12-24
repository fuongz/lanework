import {
  Alert02Icon,
  Loading03Icon,
  MultiplicationSignIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useParams, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { HarnessIcon } from "#/components/shared/agents/harness-island";
import { useChatAgent } from "#/components/shared/conversation/chat-agent";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useBoard } from "#/stores/board";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { type IslandTone, useStatusIsland } from "#/stores/island";
import {
  cloudAgents,
  installStateKey,
  MCP_AGENTS,
  MCP_LOGIN_COMMAND,
  needsAttention,
  unconnectedAgents,
  useMcpAuth,
} from "#/stores/mcp-auth";
import { useNewChats } from "#/stores/new-chats";
import { isLocalProject, useSession } from "#/stores/session";
import { useTerminal } from "#/stores/terminal";
import type { LaneworkMcpAgent } from "../../../../shared/auth";
import type { HarnessAgent } from "../../../../shared/harness";
import {
  harnessOfMcpAgent,
  mcpAgentOfHarness,
} from "../../../../shared/harness-enabled";
import { isTerminalAgent } from "../../../../shared/terminal";

const NAMES: Record<LaneworkMcpAgent, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};
/** Each agent's mark, by the harness store's name for it. */
const HARNESS: Record<LaneworkMcpAgent, HarnessAgent> = {
  "claude-code": "claude",
  codex: "codex",
  opencode: "opencode",
};
/** How long "✓ Signed in" stays before the island goes. */
const DONE_MS = 2000;

type Shown =
  | "needs-install"
  | "installing"
  | "needs-login"
  | "failed"
  | "login"
  | "done";
interface Row {
  agent: LaneworkMcpAgent;
  shown: Shown;
}

/**
 * Watches triggers for prompting to connect an enabled agent to the cloud
 * board (FE-264):
 * - Right after sign-in.
 * - In a chat whose project is on the cloud and whose agent has no entry.
 * (Project moved to the cloud is triggered directly by `useSyncToCloud` and
 * `SyncBanner.move`.)
 */
function useMcpConnectWatch(): void {
  const kind = useSession((state) => state.session?.principal.kind);
  const projects = useBoard((state) => state.projects);
  const status = useMcpAuth((state) => state.status);
  const loadStatus = useMcpAuth((state) => state.loadStatus);
  const promptInstall = useMcpAuth((state) => state.promptInstall);
  const enabled = useEnabledHarnesses();
  const newChatAgent = useChatAgent();

  const { slug, conversation } = useParams({ strict: false }) as {
    slug?: string;
    conversation?: string;
  };
  const onNewChat = useRouterState({
    select: (state) =>
      Boolean(slug && state.location.pathname === `/w/${slug}/agents/chat/new`),
  });
  const activeProject = slug
    ? (projects.find((entry) => entry.slug === slug) ?? null)
    : null;
  const projectKey = activeProject
    ? (activeProject.id ?? activeProject.slug)
    : null;
  const sessions = useAgentSessions((state) =>
    projectKey ? state.byProject[projectKey] : undefined,
  );
  const started = useNewChats((state) =>
    conversation ? state.started[conversation] : undefined,
  );

  // Trigger 3: right after sign-in.
  const prevKind = useRef(kind);
  useEffect(() => {
    const was = prevKind.current;
    prevKind.current = kind;
    if (was && was !== "machine" && kind === "machine") {
      void loadStatus().then(() => promptInstall(MCP_AGENTS));
    }
  }, [kind, loadStatus, promptInstall]);

  // Trigger 2: in a chat whose project is on the cloud and whose agent has no entry.
  const chatAgent: HarnessAgent | null = conversation
    ? (sessions?.find((s) => s.id === conversation)?.agent ??
      started?.agent ??
      null)
    : onNewChat
      ? newChatAgent
      : null;

  useEffect(() => {
    if (
      kind !== "machine" ||
      !activeProject ||
      isLocalProject(activeProject) ||
      !chatAgent ||
      !enabled[chatAgent]
    ) {
      return;
    }
    const mcpAgent = mcpAgentOfHarness(chatAgent);
    if (!mcpAgent) return;
    if (unconnectedAgents(status, enabled).includes(mcpAgent)) {
      promptInstall([mcpAgent]);
    }
  }, [kind, activeProject, chatAgent, enabled, status, promptInstall]);
}

/**
 * The agents the island is about.
 *
 * Those connecting, signing in, signed out or failing (and not dismissed for
 * that same answer), or signed in from here a moment ago.
 */
export function useMcpAuthRows(): Row[] {
  const status = useMcpAuth((state) => state.status);
  // FE-202: a harness turned off asks for no sign-in.
  const enabled = useEnabledHarnesses();
  const agents = useTerminal((state) => state.agents);
  const agentsAnswered = useTerminal((state) => state.agentsAnswered);
  const view = useMcpAuth((state) => state.view);
  const settled = useMcpAuth((state) => state.settled);
  const dismissed = useMcpAuth((state) => state.dismissed);
  const installPrompted = useMcpAuth((state) => state.installPrompted);
  const dismissedInstall = useMcpAuth((state) => state.dismissedInstall);
  const signedInAt = useMcpAuth((state) => state.signedInAt);
  const [now, setNow] = useState(() => Date.now());
  const latest = Math.max(0, ...Object.values(signedInAt).map((at) => at ?? 0));
  // Tick once when a login lands, and once more as its "done" runs out.
  useEffect(() => {
    setNow(Date.now());
    if (!latest) return;
    const timer = window.setTimeout(() => setNow(Date.now()), DONE_MS + 50);
    return () => window.clearTimeout(timer);
  }, [latest]);

  const rows: Row[] = [];
  const seen = new Set<LaneworkMcpAgent>();
  for (const agent of cloudAgents(status, enabled)) {
    const answer = settled[agent];
    const at = signedInAt[agent];
    if (view[agent] === "login") {
      rows.push({ agent, shown: "login" });
      seen.add(agent);
    } else if (
      answer &&
      needsAttention(answer) &&
      dismissed[agent] !== answer
    ) {
      rows.push({ agent, shown: answer as "needs-login" | "failed" });
      seen.add(agent);
    } else if (at !== undefined && now - at < DONE_MS) {
      rows.push({ agent, shown: "done" });
      seen.add(agent);
    }
  }
  for (const agent of unconnectedAgents(status, enabled)) {
    if (seen.has(agent)) continue;
    const harness = harnessOfMcpAgent(agent);
    if (
      agentsAnswered &&
      isTerminalAgent(harness) &&
      !agents.includes(harness)
    ) {
      continue;
    }
    if (view[agent] === "installing") {
      rows.push({ agent, shown: "installing" });
      continue;
    }
    const stateKey = installStateKey(status, agent);
    if (
      installPrompted[agent] &&
      (!stateKey || dismissedInstall[agent] !== stateKey)
    ) {
      rows.push({ agent, shown: "needs-install" });
    }
  }
  return rows;
}

function lead(rows: Row[]): Row | undefined {
  for (const shown of [
    "installing",
    "login",
    "needs-login",
    "failed",
    "needs-install",
    "done",
  ] as const) {
    const row = rows.find((item) => item.shown === shown);
    if (row) return row;
  }
  return undefined;
}

function announce(row: Row | undefined): string {
  if (!row) return "";
  const name = NAMES[row.agent];
  switch (row.shown) {
    case "installing":
      return `${name} is connecting to Lanework.`;
    case "needs-install":
      return `${name} is not connected to the cloud board.`;
    case "login":
      return `${name} is signing in to Lanework.`;
    case "done":
      return `${name} signed in to Lanework.`;
    case "failed":
      return `${name} could not reach Lanework.`;
    default:
      return `${name} needs to sign in to Lanework.`;
  }
}

function Spinner({ className }: { className?: string }) {
  return (
    <HugeiconsIcon
      icon={Loading03Icon}
      className={cn("animate-spin motion-reduce:animate-none", className)}
      strokeWidth={2}
      aria-hidden="true"
    />
  );
}

const MCP_AUTH_ISLAND_ID = "mcpAuth" as const;

const TONE: Record<Shown, IslandTone> = {
  installing: "loading",
  login: "loading",
  done: "success",
  failed: "error",
  "needs-login": "warning",
  "needs-install": "info",
};

/**
 * The Lanework MCP sign-in on the island.
 *
 * It speaks when Claude Code or Codex lost, or never had, its token for the
 * cloud board, or holds one the server will not take.
 *
 * - It arrives as a pill and opens on hover or a click, like the harness
 *   offer: nothing the user just did caused it, so it does not take the top
 *   of the window by itself. The pill stays until the agent signs in, or the
 *   user dismisses that answer; a later, different answer brings it back.
 *   Escape anywhere, or a press outside, folds it.
 * - A microphone, a board notice and a waiting agent outrank it; it outranks
 *   the harness update offer ({@link ISLAND_PRIORITY}). It folds while
 *   something else has the island.
 *
 * Draws nothing itself: `<IslandHost/>` in the shell does.
 */
export function McpAuthIsland() {
  useMcpConnectWatch();
  const rows = useMcpAuthRows();
  const top = lead(rows);
  useStatusIsland({
    id: MCP_AUTH_ISLAND_ID,
    label: "Lanework MCP sign-in",
    testId: "mcp-auth-island",
    top: top ?? null,
    count: rows.length,
    tone: (shown) => TONE[shown],
    announced: (row) => announce(row),
    pill: (row, more, context) => (
      <Pill row={row} more={more} onOpen={() => context.setOpen(true, true)} />
    ),
    panel: (_row, context) => (
      <Panel rows={rows} onClose={() => context.setOpen(false)} />
    ),
  });
  return null;
}

function Glyph({ shown, className }: { shown: Shown; className?: string }) {
  if (shown === "login" || shown === "installing")
    return <Spinner className={cn("text-white/80", className)} />;
  return (
    <HugeiconsIcon
      icon={shown === "done" ? Tick02Icon : Alert02Icon}
      className={cn(
        shown === "done"
          ? "text-emerald-400"
          : shown === "needs-install"
            ? "text-sky-400"
            : "text-amber-400",
        className,
      )}
      strokeWidth={2.2}
      aria-hidden="true"
    />
  );
}

/** The folded capsule: the most urgent row, in one line. */
function Pill({
  row,
  more,
  onOpen,
}: {
  row: Row;
  more: number;
  onOpen: () => void;
}) {
  const text =
    row.shown === "done"
      ? "Signed in"
      : row.shown === "failed"
        ? "Lanework MCP failed"
        : row.shown === "installing"
          ? "Connecting"
          : row.shown === "needs-install"
            ? "Connect to Lanework"
            : row.shown === "login"
              ? "Signing in"
              : "Sign in to Lanework";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-expanded={false}
      aria-label={`${announce(row)} Show sign-in.`}
      className="flex h-7 items-center gap-1.5 rounded-[inherit] pr-2.5 pl-2 text-[length:calc(12px*var(--lw-font-scale,1))] font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-white/40"
    >
      <Glyph shown={row.shown} className="size-3.5" />
      <span>{text}</span>
      <span className="text-white/60">{NAMES[row.agent]}</span>
      {more > 0 && <span className="text-white/50">+{more}</span>}
    </button>
  );
}

const PILL_BUTTON =
  "h-7 rounded-full px-3 text-[length:calc(12px*var(--lw-font-scale,1))] focus-visible:ring-white/40 disabled:opacity-100";

/** The open island: one row per agent, and what to do about it. */
function Panel({ rows, onClose }: { rows: Row[]; onClose: () => void }) {
  const connect = useMcpAuth((state) => state.connect);
  const login = useMcpAuth((state) => state.login);
  const cancelLogin = useMcpAuth((state) => state.cancelLogin);
  const check = useMcpAuth((state) => state.check);
  const dismiss = useMcpAuth((state) => state.dismiss);
  const dismissInstall = useMcpAuth((state) => state.dismissInstall);
  const view = useMcpAuth((state) => state.view);
  const [error, setError] = useState<string | null>(null);

  async function signIn(agent: LaneworkMcpAgent) {
    setError(null);
    const auth = await login(agent);
    if (auth === "needs-login" || auth === "unknown")
      setError(
        `${NAMES[agent]} did not finish signing in. Try again, or run ${MCP_LOGIN_COMMAND[agent]} in a terminal.`,
      );
  }

  async function connectAgent(agent: LaneworkMcpAgent) {
    setError(null);
    const result = await connect(agent);
    if (result === "install-failed") {
      setError(`Could not add Lanework to ${NAMES[agent]}'s config.`);
      return;
    }
    if (result === "needs-login" || result === "unknown") {
      setError(
        `${NAMES[agent]} did not finish signing in. Try again, or run ${MCP_LOGIN_COMMAND[agent]} in a terminal.`,
      );
    }
  }

  const hasInstall = rows.some(
    (row) => row.shown === "needs-install" || row.shown === "installing",
  );

  return (
    <section
      aria-label="Lanework MCP sign-in"
      className="flex w-[min(360px,calc(100vw-32px))] flex-col gap-3 p-4 pt-3.5"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold tracking-tight">
          {rows.every((row) => row.shown === "done")
            ? "Signed in to Lanework"
            : hasInstall &&
                rows.every(
                  (row) =>
                    row.shown === "needs-install" ||
                    row.shown === "installing" ||
                    row.shown === "done",
                )
              ? "Connect to Lanework"
              : "Sign in to Lanework"}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Dismiss"
          title="Not now — ask again if this changes"
          className="-mr-1.5 rounded-full text-white/60 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
          onClick={() => {
            for (const row of rows) {
              if (row.shown === "needs-install") dismissInstall(row.agent);
              else dismiss(row.agent);
            }
            onClose();
          }}
        >
          <HugeiconsIcon
            icon={MultiplicationSignIcon}
            className="size-3.5"
            strokeWidth={2}
            aria-hidden="true"
          />
        </Button>
      </header>
      <ul className="flex flex-col gap-2.5">
        {rows.map((row) => (
          <li
            key={row.agent}
            data-testid={`mcp-auth-row-${row.agent}`}
            className="flex min-h-7 items-center gap-2.5"
          >
            <HarnessIcon
              agent={HARNESS[row.agent]}
              className="size-4 shrink-0"
            />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                {NAMES[row.agent]}
              </span>
              <span className="truncate text-[length:calc(12px*var(--lw-font-scale,1))] text-white/60">
                {row.shown === "done"
                  ? "Signed in"
                  : row.shown === "installing"
                    ? "Adding Lanework to config…"
                    : row.shown === "needs-install"
                      ? "Not connected to the cloud board"
                      : row.shown === "login"
                        ? "Finish in your browser"
                        : row.shown === "failed"
                          ? "Could not reach the server"
                          : "Signed out, or the token expired"}
              </span>
            </div>
            {row.shown === "installing" ? (
              <span
                className={cn(
                  PILL_BUTTON,
                  "flex items-center gap-1.5 bg-white/10 text-white/80",
                )}
              >
                <Spinner className="size-3.5" />
                Connecting
              </span>
            ) : row.shown === "needs-install" ? (
              <Button
                onClick={() => void connectAgent(row.agent)}
                className={cn(
                  PILL_BUTTON,
                  "bg-white text-black hover:bg-white/85",
                )}
              >
                Connect
              </Button>
            ) : row.shown === "login" ? (
              // Hovering (or tabbing to) Waiting turns it into Stop.
              <div className="group/stop grid">
                <span
                  aria-hidden="true"
                  className={cn(
                    PILL_BUTTON,
                    "flex items-center gap-1.5 bg-white/10 text-white/80 [grid-area:1/1] group-focus-within/stop:invisible group-hover/stop:invisible",
                  )}
                >
                  <Spinner className="size-3.5" />
                  Waiting
                </span>
                <Button
                  variant="destructive"
                  aria-label={`Stop signing ${NAMES[row.agent]} in`}
                  onClick={() => cancelLogin(row.agent)}
                  className={cn(
                    PILL_BUTTON,
                    "border-0 opacity-0 [grid-area:1/1] group-hover/stop:opacity-100 focus-visible:opacity-100",
                  )}
                >
                  <HugeiconsIcon
                    icon={MultiplicationSignIcon}
                    className="size-3.5"
                    strokeWidth={2.2}
                    aria-hidden="true"
                  />
                  Stop
                </Button>
              </div>
            ) : row.shown === "done" ? (
              <span className="flex h-7 items-center gap-1 px-1 text-[length:calc(12px*var(--lw-font-scale,1))] text-emerald-400">
                <HugeiconsIcon
                  icon={Tick02Icon}
                  className="size-3.5"
                  strokeWidth={2.4}
                  aria-hidden="true"
                />
                Done
              </span>
            ) : row.shown === "failed" ? (
              <Button
                disabled={view[row.agent] === "checking"}
                onClick={() => void check(row.agent)}
                className={cn(
                  PILL_BUTTON,
                  "bg-white/[0.14] text-white hover:bg-white/[0.22]",
                )}
              >
                {view[row.agent] === "checking" ? (
                  <Spinner className="size-3.5" />
                ) : null}
                Try again
              </Button>
            ) : (
              <Button
                onClick={() => void signIn(row.agent)}
                className={cn(
                  PILL_BUTTON,
                  "bg-white text-black hover:bg-white/85",
                )}
              >
                Log in
              </Button>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p className="line-clamp-3 text-[length:calc(12px*var(--lw-font-scale,1))] text-red-300">
          {error}
        </p>
      )}
      <p className="text-[length:calc(12px*var(--lw-font-scale,1))] text-white/50">
        {hasInstall
          ? "Adds Lanework to the agent's config and opens your browser to sign in."
          : "Board tools in the agent stop working until it signs in. It opens your browser and keeps its own token."}
      </p>
    </section>
  );
}
