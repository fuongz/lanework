import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  CommandLineIcon,
  FileDiffIcon,
  FolderGitTwoIcon,
  GitBranchIcon,
  GitCommitIcon,
  GitForkIcon,
  GitPullRequestIcon,
  Globe02Icon,
  MessageMultiple01Icon,
  Robot02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ConversationAgent,
  ConversationContacts,
  ConversationPeer,
  ConversationSubagent,
  SessionTokens,
  ThreadPart,
} from "#/../shared/conversation";
import type { PullRef } from "#/../shared/git";
import {
  type AgentCommit,
  type AgentFiles,
  type AgentFileTouch,
  type AgentSession,
  type AgentWorkspace,
  isTerminalAgent,
  userMayActOn,
} from "#/../shared/terminal";
import type { WorktreeFile } from "#/../shared/worktree";
import {
  PeerAvatar,
  useConductorOf,
  useSessionTitle,
} from "#/components/features/conversation/turn-view.peer";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import {
  BackgroundTaskRow,
  useOpenBackgroundTask,
  useStopBackgroundTask,
} from "#/components/shared/agents/background-tasks";
import { backgroundCue } from "#/components/shared/agents/background-tasks.utils";
import { contextFigure } from "#/components/shared/agents/conversation-facts.utils";
import { ContextRing } from "#/components/shared/agents/facts";
import { useBackgroundTasks } from "#/components/shared/agents/use-background-tasks";
import { FileOpenerContext } from "#/components/shared/common/markdown-body.context";
import {
  PanelPages,
  usePanelPage,
} from "#/components/shared/common/panel-pages";
import { SubagentStatusIcon } from "#/components/shared/conversation/subagent-row";
import {
  TOKENS_ICON,
  TokenTooltip,
  tokenTotalText,
} from "#/components/shared/conversation/token-total";
import { toneOf } from "#/components/shared/conversation/turn-view.peer.utils";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { splitPath } from "#/components/shared/diff/patch-view-file-header.utils";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { stateIcon, stateLabel } from "#/components/shared/pulls/pull-state";
import { MARK } from "#/components/shared/repo/file-tree";
import { Badge } from "#/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useContextUsage } from "#/hooks/use-context-usage";
import { compact } from "#/lib/conversation-format";
import { ipcMessage } from "#/lib/ipc-error";
import { relativeTime } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { mergeWebSearches, type WebSearch } from "#/lib/web-sources";
import { useAgentFacts } from "#/stores/agent-facts";
import { agentKey } from "#/stores/agent-sessions";
import { useProjectPull, useSessionPulls } from "#/stores/project-pulls";
import { useSidePane } from "#/stores/side-pane";
import { useWorktree } from "#/stores/worktree";
import { SourceRows } from "./conductor-sessions.sources";
import { PanelTabsContext } from "./conductor-sessions.tabs";
import { ThreadRow } from "./conductor-sessions.thread";

/**
 * Each set of conversations' last read, by project and conversations, for
 * the app's session: the panel shows it at once on coming back.
 */
const lastReads = new Map<string, Reads[]>();

/** Files listed before "Show all": a long session would bury its commits. */
const FILES_SHOWN = 12;

/** What one conversation's details were read as; each half degrades alone. */
interface Reads {
  workspace: AgentWorkspace | null;
  files: AgentFiles | null;
  /** The web searches it ran and pages it read; null when unread. */
  web: { searches: WebSearch[]; partial: boolean } | null;
  /** Who it talked with, and the conversation it is (for its sub-agents). */
  contacts:
    | (ConversationContacts & {
        conversation: string;
        agent: ConversationAgent;
      })
    | null;
  /** Its thread's sessions, when it switched agents (FE-170). */
  thread: ThreadPart[] | null;
  /** The pull requests it printed or wrote about, newest first (FE-174). */
  pulls: PullRef[] | null;
  /** Both reads failed: why. */
  error: string | null;
}

/** A conversation whose details are read: the conductor's own, or a session. */
export interface ReadSource {
  agent: ConversationAgent;
  id: string;
  /** A turn of it runs now: its details are read again once it ends. */
  working: boolean;
}

/**
 * Where each of `sources` works, what it edited and committed: read on
 * mount, when the list changes, and again whenever a turn of one ends.
 *
 * @returns One read per source, in order, or null until the first lands.
 */
function useReads(project: string, slug: string, sources: ReadSource[]) {
  const peek = useWorktree((state) => state.peek);
  const key = sources.map((source) => `${source.agent}:${source.id}`).join(",");
  const cacheKey = `${project}|${key}`;
  // The last read of the same conversations, drawn at once while they are
  // read again: coming back to a chat shows its panel as it was, not a
  // skeleton that then pushes the groups down.
  const [read, setRead] = useState<{ key: string; reads: Reads[] } | null>(
    () => {
      const known = lastReads.get(cacheKey);
      return known ? { key: cacheKey, reads: known } : null;
    },
  );
  const asked = useRef(0);
  const latest = useRef(sources);
  // NOTE: Kept current after each commit, for `load`, which runs from effects.
  useLayoutEffect(() => {
    latest.current = sources;
  });

  const load = useCallback(async () => {
    const surface = window.desktop?.terminal;
    if (!surface) return;
    const mine = ++asked.current;
    // The +/− beside the files are git's, from this project's status.
    void peek(slug);
    const out = await Promise.all(
      latest.current.map(async ({ agent, id }): Promise<Reads> => {
        const [workspace, files, chat] = await Promise.allSettled([
          // Antigravity has no terminal record to read (BE-25).
          agent === "antigravity"
            ? Promise.reject(new Error("No terminal record"))
            : surface.agentWorkspace(project, agent, id),
          agent === "antigravity"
            ? Promise.reject(new Error("No terminal record"))
            : surface.agentFiles(project, agent, id),
          // The pages it searched and read: nothing is fetched, the
          // transcript already holds them. NOTE: Main answers only these
          // (`summary`), from the fold it keeps: `read` sends the newest
          // turns alone, and neither the whole conversation nor even its
          // tool calls are worth sending for a list of pages.
          window.desktop?.conversation.summary(project, id) ??
            Promise.reject(new Error("No conversation surface")),
        ]);
        return {
          workspace: workspace.status === "fulfilled" ? workspace.value : null,
          files: files.status === "fulfilled" ? files.value : null,
          web: chat.status === "fulfilled" ? chat.value.web : null,
          contacts:
            chat.status === "fulfilled" && chat.value.contacts
              ? { ...chat.value.contacts, conversation: id, agent }
              : null,
          thread:
            chat.status === "fulfilled" ? (chat.value.thread ?? null) : null,
          pulls:
            chat.status === "fulfilled" ? (chat.value.pulls ?? null) : null,
          error:
            agent !== "antigravity" &&
            workspace.status === "rejected" &&
            files.status === "rejected"
              ? ipcMessage(workspace.reason, "This session could not be read.")
              : null,
        };
      }),
    );
    if (mine !== asked.current) return;
    const readKey = `${project}|${latest.current.map((source) => `${source.agent}:${source.id}`).join(",")}`;
    lastReads.set(readKey, out);
    setRead({ key: readKey, reads: out });
  }, [project, slug, peek]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the list.
  useEffect(() => {
    void load();
  }, [load, key]);

  // A turn that ended may have edited, committed or switched branch.
  const busy = sources.filter((source) => source.working).map((s) => s.id);
  const was = useRef<string[]>(busy);
  const busyKey = busy.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `busyKey` stands for the list.
  useEffect(() => {
    if (was.current.some((id) => !busy.includes(id))) void load();
    was.current = busy;
  }, [busyKey, load]);

  return read?.key === cacheKey
    ? read.reads
    : (lastReads.get(cacheKey) ?? null);
}

/** A worktree some of the conversations work in, and on which branch. */
interface Workspace {
  path: string;
  linked: boolean;
  branch: string | null;
  /** How many of the conversations work there. */
  count: number;
}

/** The reads folded into one: workspaces, files and commits, deduplicated. */
function merge(reads: Reads[]) {
  const places = new Map<string, Workspace>();
  const byPath = new Map<string, AgentFileTouch>();
  const commits = new Map<string, AgentCommit>();
  let partial = false;
  let webPartial = false;
  const peers = new Map<string, ConversationPeer>();
  const subagents: (ConversationSubagent & {
    conversation: string;
    agent?: ConversationAgent;
  })[] = [];
  const pulls = new Map<string, PullRef>();
  for (const read of reads) {
    for (const pull of read.pulls ?? []) {
      const key = `${pull.owner}/${pull.repo}#${pull.number}`.toLowerCase();
      if (!pulls.has(key)) pulls.set(key, pull);
    }
    for (const peer of read.contacts?.peers ?? []) {
      const known = peers.get(peer.key);
      peers.set(
        peer.key,
        known
          ? {
              ...known,
              name: known.name ?? peer.name,
              sender: known.sender ?? peer.sender,
              received: known.received + peer.received,
              sent: known.sent + peer.sent,
              lastAt: peer.lastAt > known.lastAt ? peer.lastAt : known.lastAt,
            }
          : peer,
      );
    }
    for (const agent of read.contacts?.subagents ?? [])
      subagents.push({
        ...agent,
        conversation: read.contacts?.conversation ?? "",
        agent: read.contacts?.agent,
      });
    webPartial ||= read.web?.partial ?? false;
    const where = read.workspace?.worktree;
    if (where) {
      const key = `${where.path}\n${read.workspace?.branch ?? ""}`;
      const known = places.get(key);
      if (known) known.count++;
      else
        places.set(key, {
          path: where.path,
          linked: where.linked,
          branch: read.workspace?.branch ?? null,
          count: 1,
        });
    }
    for (const touch of read.files?.files ?? []) {
      const known = byPath.get(touch.path);
      if (!known) byPath.set(touch.path, touch);
      else
        byPath.set(touch.path, {
          ...(touch.lastAt > known.lastAt ? touch : known),
          edits: known.edits + touch.edits,
        });
    }
    partial ||= read.files?.partial ?? false;
    for (const commit of read.workspace?.commits ?? [])
      if (!commits.has(commit.sha)) commits.set(commit.sha, commit);
  }
  return {
    pulls: [...pulls.values()],
    workspaces: [...places.values()].sort((a, b) => b.count - a.count),
    files: {
      files: [...byPath.values()].sort((a, b) =>
        b.lastAt.localeCompare(a.lastAt),
      ),
      partial,
    } satisfies AgentFiles,
    commits: [...commits.values()].sort((a, b) =>
      (b.at ?? "").localeCompare(a.at ?? ""),
    ),
    web: {
      searches: mergeWebSearches(reads.map((read) => read.web?.searches ?? [])),
      partial: webPartial,
    },
    peers: [...peers.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
    subagents,
    // FE-170/D1: one conversation's own thread, two sessions or more; an
    // overview of several conversations has none.
    thread:
      reads.length === 1 && (reads[0]?.thread?.length ?? 0) > 1
        ? (reads[0]?.thread ?? [])
        : [],
  };
}

/**
 * One session in the Sessions panel, opened: its branch, its worktree, the
 * files it changed, its commits and its running background tasks, each
 * group left out when it has nothing.
 */
export function SessionDetails({
  session,
  working,
  project,
  slug,
  now,
}: {
  session: AgentSession;
  working: boolean;
  project: string;
  slug: string;
  now: number;
}) {
  const sources = useMemo(
    () => [{ agent: session.agent, id: session.id, working }],
    [session.agent, session.id, working],
  );
  const reads = useReads(project, slug, sources);
  const tasks = session.agent === "claude" && session.background.running > 0;
  const read = reads?.[0];
  const usage = (
    <UsageFacts project={project} session={session} working={working} />
  );

  if (!read)
    return (
      <Section>
        <ListSkeleton label="Reading this session" rows={4} />
      </Section>
    );
  if (read.error && !tasks)
    return (
      <>
        <Section>
          <p role="alert" className="text-destructive px-3 py-1 text-xs">
            {read.error}
          </p>
        </Section>
        {usage}
      </>
    );
  const merged = merge([read]);
  const withSession = mergeSessionSubagents(merged.subagents, [
    { id: session.id, subagents: session.subagents },
  ]);
  return (
    <Facts
      slug={slug}
      now={now}
      merged={{ ...merged, subagents: withSession }}
      usage={usage}
      tasks={
        tasks ? (
          <TasksGroup slug={slug} project={project} session={session} />
        ) : null
      }
    />
  );
}

/**
 * A session's whole token total and the context its newest turn filled, as
 * Worktree and Branch are drawn: read as the details open, and again when a
 * turn of it ends. A row it cannot tell is left out, never a 0; the Context
 * row only from the count main kept (FE-224), never a guessed window.
 */
function UsageFacts({
  project,
  session,
  working,
}: {
  project: string;
  session: AgentSession;
  working: boolean;
}) {
  const [tokens, setTokens] = useState<SessionTokens | null>(null);
  const readFacts = useAgentFacts((state) => state.read);
  const facts = useAgentFacts(
    (state) => state.byKey[agentKey(session)]?.facts ?? null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `working` is the cue: a turn that ended added tokens.
  useEffect(() => {
    let live = true;
    void window.desktop?.conversation
      .tokens(project, session.id)
      .catch(() => null)
      .then((value) => {
        if (live) setTokens(value ?? null);
      });
    // Antigravity has no terminal record to read (BE-25): its tokens above
    // are the chat's own.
    const agent = session.agent;
    if (isTerminalAgent(agent)) readFacts(project, { agent, id: session.id });
    return () => {
      live = false;
    };
  }, [project, session.agent, session.id, working, readFacts]);
  const { snapshot } = useContextUsage(project, session.id, facts);
  const figure = facts && snapshot ? contextFigure(facts, snapshot) : null;
  if (!tokens && !figure) return null;
  return (
    <Section label="Usage">
      {tokens && (
        <Fact icon={TOKENS_ICON} label="Tokens">
          <TokenTooltip tokens={tokens}>
            <span className="tabular-nums">
              {tokenTotalText(tokens)}
              <span className="sr-only"> in total</span>
            </span>
          </TokenTooltip>
        </Fact>
      )}
      {figure && (
        <Fact
          mark={<ContextRing share={figure.share} className="size-4" />}
          label="Context"
        >
          <Tooltip>
            <TooltipTrigger render={<span className="tabular-nums" />}>
              {compact(figure.used)}
              {figure.window !== null && ` / ${compact(figure.window)}`}
            </TooltipTrigger>
            <TooltipContent>
              {figure.window !== null
                ? `${figure.used.toLocaleString()} of ${figure.window.toLocaleString()} tokens${figure.share !== null ? ` (${Math.round(figure.share * 100)}%)` : ""}`
                : `${figure.used.toLocaleString()} tokens`}
            </TooltipContent>
          </Tooltip>
        </Fact>
      )}
    </Section>
  );
}

/** A session the overview counts, with what it needs to be drawn and opened. */
export interface OverviewSession {
  session: AgentSession;
  working: boolean;
}

/**
 * The conductor at a glance: where it and its sessions work, every file
 * they changed, every commit they made, and the background tasks still
 * running, all folded together. A session's own are one click away.
 */
export function ConductorOverview({
  project,
  slug,
  self,
  sessions,
  now,
  onOpenSession,
  team,
}: {
  project: string;
  slug: string;
  /** The conductor's own conversation, once it has one. */
  self: (ReadSource & { session: AgentSession | null }) | null;
  sessions: OverviewSession[];
  now: number;
  onOpenSession: (id: string) => void;
  /** The conductor's Chats, Runs and Sessions, shown in Team with Sub-agents. */
  team?: ReactNode;
}) {
  const sources = useMemo(
    () => [
      ...(self
        ? [{ agent: self.agent, id: self.id, working: self.working }]
        : []),
      ...sessions.map(({ session, working }) => ({
        agent: session.agent,
        id: session.id,
        working,
      })),
    ],
    [self, sessions],
  );
  const reads = useReads(project, slug, sources);
  const ownTasks =
    self?.session?.agent === "claude" && self.session.background.running > 0
      ? self.session
      : null;
  const busy = sessions.filter(
    ({ session }) =>
      session.agent === "claude" && session.background.running > 0,
  );

  if (!reads)
    return (
      <Section>
        <ListSkeleton label="Reading the conductor's work" rows={4} />
      </Section>
    );
  const tasks =
    ownTasks || busy.length > 0 ? (
      <Group
        icon={CommandLineIcon}
        label="Background tasks"
        count={
          (ownTasks?.background.running ?? 0) +
          busy.reduce((sum, { session }) => sum + session.background.running, 0)
        }
      >
        {ownTasks && (
          <TaskRows slug={slug} project={project} session={ownTasks} />
        )}
        {busy.map(({ session }) => (
          <li key={session.id}>
            <button
              type="button"
              onClick={() => onOpenSession(session.id)}
              className={cn(SUB_ROW, "hover:bg-foreground/[0.04] text-left")}
            >
              <AgentMark kind={session.agent} className="size-3.5" />
              <span className="min-w-0 flex-1 truncate">
                {session.title || "Session"}
              </span>
              <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
                {session.background.running} running
              </span>
            </button>
          </li>
        ))}
      </Group>
    ) : null;
  const merged = merge(reads);
  const subagents = mergeSessionSubagents(merged.subagents, [
    ...(self?.session
      ? [{ id: self.id, subagents: self.session.subagents }]
      : []),
    ...sessions.map(({ session }) => ({
      id: session.id,
      subagents: session.subagents,
    })),
  ]);
  const showTeam = Boolean(team) || subagents.length > 0;
  return (
    <>
      <Facts
        slug={slug}
        now={now}
        merged={{ ...merged, subagents }}
        tasks={tasks}
        hideSubagents={showTeam}
      />
      {showTeam && (
        <Section label="Team">
          {team}
          {subagents.length > 0 && (
            <SubagentsGroup slug={slug} subagents={subagents} />
          )}
        </Section>
      )}
    </>
  );
}

/**
 * Append any sub-agent listed on `AgentSession.subagents` that `contactsOf`
 * did not already return (matched by `id`).
 */
function mergeSessionSubagents(
  fromReads: (ConversationSubagent & { conversation: string })[],
  sources: { id: string; subagents: AgentSession["subagents"] }[],
): (ConversationSubagent & { conversation: string })[] {
  const result = fromReads.map((agent) => ({ ...agent }));
  const seen = new Set(
    result.map((agent) => agent.id).filter((id): id is string => Boolean(id)),
  );
  for (const source of sources) {
    for (const sub of source.subagents) {
      if (seen.has(sub.id)) continue;
      seen.add(sub.id);
      const label = sub.title || sub.type || "Sub-agent";
      // A still-running Agent tool call in `contactsOf` has `id: null` until
      // its tool_result lands; match it by conversation + description so we
      // enrich it with `sub.id` instead of adding a duplicate row.
      const pending = result.find(
        (agent) =>
          agent.id === null &&
          agent.conversation === source.id &&
          agent.description === label,
      );
      if (pending) {
        pending.id = sub.id;
        continue;
      }
      result.push({
        id: sub.id,
        description: label,
        at: sub.updatedAt,
        running: sub.working,
        messages: 0,
        conversation: source.id,
      });
    }
  }
  return result;
}

/**
 * The groups of one or more reads, folded, as two blocks of the panel's
 * card: where they work, then what they did. Nothing to show, nothing drawn:
 * the panel has no empty states.
 */
function Facts({
  slug,
  now,
  merged,
  tasks,
  usage = null,
  hideSubagents = false,
}: {
  slug: string;
  now: number;
  merged: ReturnType<typeof merge>;
  tasks: ReactNode;
  /**
   * A session's tokens and context, last: its numbers land after the rest,
   * and nothing below them moves when they do.
   */
  usage?: ReactNode;
  /** Sub-agents are shown in Team instead of Activity. */
  hideSubagents?: boolean;
}) {
  const { workspaces, files, commits, web, peers, subagents, thread, pulls } =
    merged;
  const pages = new Set(
    web.searches.flatMap((search) => search.sources.map((s) => s.url)),
  ).size;
  const single = workspaces.length === 1 ? workspaces[0] : null;
  const where =
    workspaces.length === 0 ? null : (
      <Section label="Repository">
        {single ? (
          <>
            <Fact icon={FolderGitTwoIcon} label="Worktree">
              <span className="truncate" title={single.path}>
                {placeName(single)}
              </span>
            </Fact>
            <Fact icon={GitBranchIcon} label="Branch">
              <BranchName branch={single.branch} />
            </Fact>
          </>
        ) : (
          <Group
            icon={FolderGitTwoIcon}
            label="Worktrees"
            count={workspaces.length}
          >
            {workspaces.map((workspace) => (
              <li
                key={`${workspace.path}:${workspace.branch}`}
                className={SUB_ROW}
              >
                <BranchName branch={workspace.branch} />
                <span
                  className="text-muted-foreground min-w-0 flex-1 truncate text-right text-xs"
                  title={workspace.path}
                >
                  {placeName(workspace)}
                </span>
                <span
                  className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums"
                  title={`${workspace.count} ${workspace.count === 1 ? "conversation works" : "conversations work"} here`}
                >
                  {workspace.count}
                </span>
              </li>
            ))}
          </Group>
        )}
        <PullRequestsFacts
          slug={slug}
          branches={workspaces.map((workspace) => workspace.branch)}
          links={pulls}
        />
      </Section>
    );
  const work =
    commits.length > 0 ||
    files.files.length > 0 ||
    web.searches.length > 0 ||
    peers.length > 0 ||
    (!hideSubagents && subagents.length > 0) ||
    thread.length > 0 ||
    tasks ? (
      <Section label="Activity">
        {commits.length > 0 && <CommitsGroup commits={commits} now={now} />}
        {files.files.length > 0 && (
          <ChangesGroup
            slug={slug}
            files={files}
            // A linked worktree has its own working tree: the project's
            // status says nothing about its files.
            mainCheckout={workspaces.every((workspace) => !workspace.linked)}
          />
        )}
        {web.searches.length > 0 && (
          <Group icon={Globe02Icon} label="Sources" count={pages}>
            <SourceRows searches={web.searches} partial={web.partial} />
          </Group>
        )}
        {thread.length > 0 && <ThreadGroup slug={slug} thread={thread} />}
        {peers.length > 0 && <PeersGroup slug={slug} peers={peers} />}
        {!hideSubagents && subagents.length > 0 && (
          <SubagentsGroup slug={slug} subagents={subagents} />
        )}
        {tasks}
      </Section>
    ) : null;
  return (
    <>
      {where}
      {work}
      {usage}
    </>
  );
}

/**
 * What a worktree row calls the place: "main" for the project's main
 * checkout (its folder name says nothing the project name does not), the
 * folder's name for a linked worktree. The full path stays on hover.
 */
function placeName(workspace: { path: string; linked: boolean }): string {
  return workspace.linked ? folderName(workspace.path) : "main";
}

/**
 * The session's pull requests (FE-174/D1a): its branches' and the ones it
 * printed or wrote about. One shows as a row of its own; more fold into a
 * Pull requests group, as Changes does. Nothing when it has none.
 */
function PullRequestsFacts({
  slug,
  branches,
  links,
}: {
  slug: string;
  branches: (string | null)[];
  links: PullRef[];
}) {
  const numbers = useSessionPulls(slug, branches, links);
  if (numbers.length === 0) return null;
  const [only] = numbers;
  if (numbers.length === 1 && only !== undefined)
    return <PullRequestRow slug={slug} number={only} />;
  return (
    <Group
      icon={GitPullRequestIcon}
      label="Pull requests"
      count={numbers.length}
    >
      {numbers.map((number) => (
        <li key={number}>
          <PullRequestRow slug={slug} number={number} nested />
        </li>
      ))}
    </Group>
  );
}

/**
 * One of the session's pull requests, a click away from the Pull requests
 * view: `Pull request ··· #N State` on its own, `#N title State` in the
 * group.
 */
function PullRequestRow({
  slug,
  number,
  nested = false,
}: {
  slug: string;
  number: number;
  nested?: boolean;
}) {
  const navigate = useNavigate();
  const pull = useProjectPull(slug, number);
  const mark = pull ? stateIcon(pull) : null;
  const status = pull ? stateLabel(pull) : null;
  const title = pull?.title ?? `Pull request #${number}`;
  return (
    <button
      type="button"
      onClick={() =>
        void navigate({
          to: "/w/$slug/inbox/pulls/$number",
          params: { slug, number: String(number) },
          search: { tab: "all", status: "all" },
        })
      }
      title={`Open #${number} ${title}`}
      aria-label={`Open pull request #${number}, ${title}${status ? `, ${status}` : ""}`}
      className={cn(
        nested ? SUB_ROW : ROW,
        "hover:bg-foreground/[0.04] text-left",
      )}
    >
      <HugeiconsIcon
        icon={mark?.icon ?? GitPullRequestIcon}
        className={cn(mark?.tone ?? QUIET, "size-4 shrink-0")}
        strokeWidth={1.6}
        aria-hidden="true"
      />
      {nested ? (
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className={cn(QUIET, "shrink-0 tabular-nums")}>#{number}</span>
          <span className="min-w-0 truncate">{title}</span>
        </span>
      ) : (
        <span className="shrink-0 font-medium">Pull request</span>
      )}
      <span
        className={cn(
          QUIET,
          "flex min-w-0 shrink-0 items-center justify-end gap-1.5 text-right",
          !nested && "ml-auto",
        )}
      >
        {!nested && <span className="tabular-nums">#{number}</span>}
        {status && <span className={mark?.tone}>{status}</span>}
      </span>
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        className={cn(QUIET, "size-3.5 shrink-0")}
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </button>
  );
}

function BranchName({ branch }: { branch: string | null }) {
  return branch ? (
    <span className="min-w-0 truncate" title={branch}>
      {branch}
    </span>
  ) : (
    <span className="text-muted-foreground">Detached HEAD</span>
  );
}

/**
 * The other Claude sessions it talked with (FE-169), as the chat draws
 * them: avatar and name in the sender's colour, how many each way, and
 * Open when it is one of the app's conversations.
 */
function PeersGroup({
  slug,
  peers,
}: {
  slug: string;
  peers: ConversationPeer[];
}) {
  return (
    <Group
      icon={MessageMultiple01Icon}
      label="Talking with"
      count={peers.length}
    >
      {peers.map((peer) => (
        <PeerRow key={peer.key} slug={slug} peer={peer} />
      ))}
    </Group>
  );
}

/**
 * The agents a conversation switched through (FE-170), oldest first: each
 * session's CLI, model and own turns, and whether it was a fork of an
 * earlier one (BE-05).
 */
function ThreadGroup({ slug, thread }: { slug: string; thread: ThreadPart[] }) {
  const position = new Map(
    thread.map((part, index) => [part.conversation, index + 1]),
  );
  return (
    <Group icon={GitForkIcon} label="Thread" count={thread.length}>
      {thread.map((part, index) => (
        <ThreadRow
          key={part.conversation}
          slug={slug}
          part={part}
          index={index + 1}
          forkOf={part.forkOf ? (position.get(part.forkOf) ?? null) : null}
          rowClass={SUB_ROW}
        />
      ))}
    </Group>
  );
}

/** One other session in Talking with: its conductor's mark and name if any. */
function PeerRow({ slug, peer }: { slug: string; peer: ConversationPeer }) {
  const lead = useConductorOf(slug, peer.sender?.conversation ?? null);
  const title = useSessionTitle(slug, peer.sender?.conversation ?? null);
  const name =
    lead?.name ??
    title ??
    peer.name ??
    (peer.pid ? `process ${peer.pid}` : "Claude session");
  const tone = toneOf(lead?.id ?? peer.name ?? peer.key);
  const counts = [
    peer.received ? `${peer.received} in` : null,
    peer.sent ? `${peer.sent} out` : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <li className={SUB_ROW} title={peer.key}>
      <PeerAvatar
        lead={lead}
        name={name}
        toneKey={peer.name ?? peer.key}
        size="sm"
      />
      <span className={cn("min-w-0 flex-1 truncate font-medium", tone.name)}>
        {name}
      </span>
      <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
        {counts}
      </span>
      {peer.sender && (
        <button
          type="button"
          onClick={() =>
            useSidePane.getState().openConversation({
              slug,
              id: peer.sender?.conversation ?? "",
              title: name,
            })
          }
          className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] shrink-0 rounded-md px-1.5 py-0.5 text-xs transition-colors"
        >
          Open
        </button>
      )}
    </li>
  );
}

/** The sub-agents it started, newest first, each opening its transcript. */
function SubagentsGroup({
  slug,
  subagents,
}: {
  slug: string;
  subagents: (ConversationSubagent & {
    conversation: string;
    agent?: ConversationAgent;
  })[];
}) {
  const running = subagents.filter((agent) => agent.running).length;
  const openSubagent = useSidePane((state) => state.openSubagent);
  const openConversation = useSidePane((state) => state.openConversation);
  return (
    <Group
      icon={Robot02Icon}
      label="Sub-agents"
      count={running ? `${running} running` : subagents.length}
      live={running > 0}
    >
      {subagents.map((agent, index) => {
        const canOpen = Boolean(agent.id && agent.conversation);
        const open = () => {
          if (!agent.id || !agent.conversation) return;
          if (agent.agent === "antigravity") {
            openConversation({
              slug,
              id: agent.id,
              title: agent.description,
            });
          } else {
            openSubagent({
              slug,
              conversation: agent.conversation,
              sub: agent.id,
              agent: agent.agent,
              title: agent.description,
            });
          }
        };
        const rowContent = (
          <>
            <SubagentStatusIcon running={agent.running} />
            <Tooltip>
              <TooltipTrigger
                render={<span className="min-w-0 flex-1 truncate" />}
              >
                {agent.description}
              </TooltipTrigger>
              <TooltipContent className="max-w-md break-words">
                {agent.description}
              </TooltipContent>
            </Tooltip>
            {agent.messages > 0 && (
              <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
                {agent.messages}{" "}
                {agent.messages === 1 ? "follow-up" : "follow-ups"}
              </span>
            )}
            {canOpen && (
              <HugeiconsIcon
                icon={ArrowRight01Icon}
                className="text-muted-foreground size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            )}
          </>
        );
        return (
          <li key={agent.id ?? `pending-${index}`}>
            {canOpen ? (
              <button
                type="button"
                onClick={open}
                className={cn(
                  SUB_ROW,
                  "hover:bg-foreground/[0.03] focus-visible:ring-accent-brand text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset",
                )}
              >
                {rowContent}
              </button>
            ) : (
              <div className={SUB_ROW}>{rowContent}</div>
            )}
          </li>
        );
      })}
    </Group>
  );
}

/** Commits, newest first: a struck-through one was reset or rebased away. */
function CommitsGroup({
  commits,
  now,
}: {
  commits: AgentCommit[];
  now: number;
}) {
  return (
    <Group icon={GitCommitIcon} label="Commits" count={commits.length}>
      {commits.map((commit) => (
        <li
          key={commit.sha}
          title={`${commit.sha}${commit.at ? `\n${relativeTime(commit.at, now)}` : ""}${commit.onBranch ? "" : "\nNo longer on this branch: reset or rebased away"}`}
          className={SUB_ROW}
        >
          <span
            className={cn(
              "text-muted-foreground shrink-0 font-mono text-[length:calc(11px*var(--lw-font-scale,1))]",
              !commit.onBranch && "line-through",
            )}
          >
            {commit.shortSha}
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              !commit.onBranch && "text-muted-foreground",
            )}
          >
            {commit.subject}
          </span>
          {!commit.onBranch && (
            <span className="text-muted-foreground shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))]">
              Not on branch
            </span>
          )}
        </li>
      ))}
    </Group>
  );
}

/**
 * The dropdown's content: its blocks one under another, no rule between.
 */
export function PanelCard({ children }: { children: ReactNode }) {
  return (
    <div
      // No frame of its own: the dropdown round it is the card.
      className="flex flex-col"
    >
      {/* A group opens as a page of the card, with Back at its top. */}
      <PanelPages>
        <div className="flex flex-col">{children}</div>
      </PanelPages>
    </div>
  );
}

/**
 * One block of the card: rows grouped together. A labeled one is a tab of
 * the panel's header (FE-210), shown while its tab is; outside the tabs (a
 * session's details) it draws under its label, as the sidebar's sections.
 */
export function Section({
  label,
  children,
}: {
  label?: string;
  children: ReactNode;
}) {
  const tabs = useContext(PanelTabsContext);
  const register = tabs?.register;
  useEffect(
    () => (label && register ? register(label) : undefined),
    [label, register],
  );
  if (!label) return <div className="flex flex-col">{children}</div>;
  if (tabs)
    return (
      <section
        aria-label={label}
        hidden={tabs.active !== label}
        // Its first group's title sits close under the tabs.
        className="flex flex-col [&>section:first-child>h4]:h-5 [&>section:first-child>h4]:pt-0"
      >
        {children}
      </section>
    );
  // Outside the tabs (a session's details) the label is not drawn: its
  // groups carry their own titles, and a label over them says nothing.
  return (
    <section aria-label={label} className="flex flex-col">
      {children}
    </section>
  );
}

/** A row of the card: its icon, what it says, anything at its end. */
const ROW =
  "flex h-8 w-full min-w-0 items-center gap-2.5 px-3 text-[length:calc(13px*var(--lw-font-scale,1))]";
/** A row inside an unfolded group: flush with the card's edge, as Runs. */
const SUB_ROW =
  "flex h-8 w-full min-w-0 items-center gap-2.5 px-3 text-[length:calc(13px*var(--lw-font-scale,1))]";

/** The row's icon and its value: a step lighter than the label. */
const QUIET = "text-muted-foreground/80";

/**
 * One fact on one line: `[icon] [label] ··· [value]`, the icon and the
 * value a step lighter than the label.
 */
function Fact({
  icon,
  mark,
  label,
  aside,
  children,
}: {
  label: string;
  aside?: ReactNode;
  children: ReactNode;
} & (
  | { icon: IconSvgElement; mark?: undefined }
  | {
      icon?: undefined;
      /** In place of the icon: a drawn mark, such as the context's ring. */
      mark: ReactNode;
    }
)) {
  return (
    <div className={ROW}>
      {icon ? (
        <HugeiconsIcon
          icon={icon}
          className={cn(QUIET, "size-4 shrink-0")}
          strokeWidth={1.6}
          aria-hidden="true"
        />
      ) : (
        <span className={cn(QUIET, "flex shrink-0")}>{mark}</span>
      )}
      <span className="shrink-0 font-medium">{label}</span>
      <span
        className={cn(
          QUIET,
          "ml-auto flex min-w-0 items-center justify-end text-right",
        )}
      >
        {children}
      </span>
      {aside}
    </div>
  );
}

/**
 * A group that unfolds: its row says what and how much, its rows show
 * under it on a click. Folded to start with, so the card stays short.
 */
export function Group({
  icon,
  label,
  count,
  aside,
  defaultOpen = false,
  live = false,
  children,
}: {
  icon: IconSvgElement;
  label: string;
  /** How many, or how many are busy ("2 running"). */
  count: ReactNode;
  aside?: ReactNode;
  /** Unfolded to start with. Every group of the panel starts folded. */
  defaultOpen?: boolean;
  /** Something in it works now: the count turns blue, with a ping. */
  live?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [inlineOpen, setInlineOpen] = useState(true);
  const id = useId();
  // In the panel's card (FE-210) a group shows its rows at once, under its
  // row: the 5 newest first, five more on each Show more.
  const inline = usePanelPage(label, count).paged;
  const badge = (
    <Badge
      variant="secondary"
      className={cn(
        "rounded-[5px] px-1.5 leading-none tabular-nums",
        live
          ? "bg-tone-blue/10 text-tone-blue gap-1.5"
          : // The same size as a fact's value ("main").
            cn(
              QUIET,
              "bg-transparent px-0 text-[length:calc(13px*var(--lw-font-scale,1))]",
            ),
      )}
    >
      {live && (
        // The rail's working dot (StatusPing): blue, pinging.
        <span aria-hidden="true" className="relative grid size-1.5">
          <span className="bg-tone-blue absolute size-full animate-ping rounded-full opacity-75 motion-reduce:hidden" />
          <span className="bg-tone-blue relative size-full rounded-full" />
        </span>
      )}
      {count}
    </Badge>
  );
  const head = (
    <>
      <HugeiconsIcon
        icon={icon}
        className={cn(QUIET, "size-4 shrink-0")}
        strokeWidth={1.6}
        aria-hidden="true"
      />
      <span className="shrink-0 font-medium">{label}</span>
      {/* `[icon] [label] ··· [value]`, as a fact row. */}
      <span className="ml-auto flex items-center">{aside}</span>
      {badge}
    </>
  );
  // Its title as the sidebar's section labels are: no icon, small caps
  // muted, its count and aside at the end. Clickable to fold/unfold.
  if (inline)
    return (
      // A gap under each group, so the next one's title stands apart.
      <section aria-label={label} className="flex flex-col pb-3">
        <div className="text-muted-foreground flex h-7 min-w-0 items-center gap-1 px-3 pt-2 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tracking-wide uppercase">
          <button
            type="button"
            onClick={() => setInlineOpen((value) => !value)}
            aria-expanded={inlineOpen}
            aria-controls={id}
            className="hover:text-foreground focus-visible:ring-accent-brand flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left transition-colors outline-none focus-visible:ring-2"
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                !inlineOpen && "-rotate-90",
              )}
              strokeWidth={2}
              aria-hidden="true"
            />
            <span className="min-w-0 truncate">{label}</span>
          </button>
          <span className="flex items-center normal-case tracking-normal">
            {aside}
          </span>
          {live ? (
            badge
          ) : (
            <span className="tabular-nums normal-case tracking-normal">
              {count}
            </span>
          )}
        </div>
        <div id={id} hidden={!inlineOpen}>
          <ShownRows>{children}</ShownRows>
        </div>
      </section>
    );
  return (
    <section aria-label={label} className="flex flex-col">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={id}
        className={cn(
          ROW,
          "hover:bg-foreground/[0.03] focus-visible:ring-accent-brand text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
        )}
      >
        {head}
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          className={cn(
            "text-muted-foreground size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-180",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
      </button>
      <ul id={id} hidden={!open} className="flex flex-col">
        {children}
      </ul>
    </section>
  );
}

/** How many rows a group shows at first, and more on each Show more. */
const ROWS_STEP = 5;

/**
 * A group's rows, the first {@link ROWS_STEP} shown and Show more for the
 * rest. The rows are counted as drawn (a row may be a component of its own,
 * as Sources' are), so the ones past the limit are hidden in place.
 */
function ShownRows({ children }: { children: ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  const [limit, setLimit] = useState(ROWS_STEP);
  const [total, setTotal] = useState(0);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const apply = () => {
      const rows = Array.from(node.children) as HTMLElement[];
      rows.forEach((row, index) => {
        row.hidden = index >= limit;
      });
      setTotal(rows.length);
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(node, { childList: true });
    return () => observer.disconnect();
  }, [limit]);
  const more = total - limit;
  return (
    <>
      <ul ref={list} className="flex flex-col">
        {children}
      </ul>
      {more > 0 && (
        <button
          type="button"
          onClick={() => setLimit(limit + ROWS_STEP)}
          className={cn(
            SUB_ROW,
            "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.03] focus-visible:ring-accent-brand text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset",
          )}
        >
          Show {Math.min(more, ROWS_STEP)} more
        </button>
      )}
    </>
  );
}

/** The last part of a folder's path. */
function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Line counts as `+81 −20`, coloured as the rail's Changes is. */
function LineCounts({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-[length:calc(11px*var(--lw-font-scale,1))] tabular-nums">
      {added > 0 && (
        <span className="text-emerald-600 dark:text-emerald-400">+{added}</span>
      )}
      {removed > 0 && (
        <span className="text-rose-600 dark:text-rose-400">−{removed}</span>
      )}
    </span>
  );
}

/**
 * The files the session edited with its file tools. One still changed in
 * the working tree shows git's +/− and opens its diff in Changes; any other
 * opens in Files.
 */
function ChangesGroup({
  slug,
  files,
  mainCheckout,
}: {
  slug: string;
  files: AgentFiles;
  mainCheckout: boolean;
}) {
  const navigate = useNavigate();
  const focusFile = useWorktree((state) => state.focusFile);
  const openInFiles = useContext(FileOpenerContext);
  const changes = useWorktree((state) =>
    mainCheckout && state.slug === slug && state.state?.kind === "ready"
      ? state.state.files
      : null,
  );
  const [all, setAll] = useState(false);
  const byPath = useMemo(() => {
    const map = new Map<string, WorktreeFile>();
    for (const file of changes ?? []) {
      map.set(file.path, file);
      // A file the agent edited, then renamed, is the rename's.
      if (file.previousPath) map.set(file.previousPath, file);
    }
    return map;
  }, [changes]);
  let added = 0;
  let removed = 0;
  const counted = new Set<WorktreeFile>();
  for (const touch of files.files) {
    const file = byPath.get(touch.path);
    if (!file || counted.has(file)) continue;
    counted.add(file);
    added += file.additions;
    removed += file.deletions;
  }
  const shown = all ? files.files : files.files.slice(0, FILES_SHOWN);
  const hidden = files.files.length - shown.length;

  // A file the transcript says was written may be gone since (written, then
  // deleted or moved): asked once per row git does not list, so a click
  // never lands on "Not found".
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const unchecked = mainCheckout
    ? shown
        .filter((touch) => !byPath.has(touch.path) && touch.op !== "deleted")
        .map((touch) => touch.path)
    : [];
  const uncheckedKey = unchecked.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `uncheckedKey` stands for the list.
  useEffect(() => {
    const surface = window.desktop?.worktree;
    if (!surface || unchecked.length === 0) return;
    let live = true;
    void Promise.all(
      unchecked.map((path) =>
        surface
          .locate(slug, path)
          .then((found) => (found ? null : path))
          .catch(() => null),
      ),
    ).then((missing) => {
      if (live)
        setGone(
          new Set(missing.filter((path): path is string => path !== null)),
        );
    });
    return () => {
      live = false;
    };
  }, [uncheckedKey, slug]);

  const open = (touch: AgentFileTouch, changed: WorktreeFile | undefined) => {
    if (changed) {
      focusFile(changed.path);
      void navigate({ to: "/w/$slug/changes", params: { slug } });
    } else openInFiles?.(touch.path);
  };

  return (
    <Group
      icon={FileDiffIcon}
      label="Changes"
      count={files.files.length}
      aside={<LineCounts added={added} removed={removed} />}
    >
      {shown.map((touch) => (
        <li key={touch.path}>
          <FileRow
            touch={touch}
            changed={byPath.get(touch.path)}
            gone={gone.has(touch.path)}
            onOpen={
              // Outside the main checkout, Files would open another copy;
              // a deleted or vanished file has nothing left to open.
              byPath.has(touch.path) ||
              (mainCheckout &&
                openInFiles &&
                touch.op !== "deleted" &&
                !gone.has(touch.path))
                ? (changed) => open(touch, changed)
                : null
            }
          />
        </li>
      ))}
      {hidden > 0 && (
        <li>
          <button
            type="button"
            onClick={() => setAll(true)}
            className="text-muted-foreground hover:text-foreground h-6 px-3 text-left text-[length:calc(11px*var(--lw-font-scale,1))] transition-colors"
          >
            Show all {files.files.length}
          </button>
        </li>
      )}
      {files.partial && (
        <li className="text-muted-foreground px-3 pt-1 text-[length:calc(11px*var(--lw-font-scale,1))]">
          A long transcript: older edits may be missing.
        </li>
      )}
    </Group>
  );
}

/** One edited file: its name, folder, what was done, and git's +/−. */
function FileRow({
  touch,
  changed,
  gone,
  onOpen,
}: {
  touch: AgentFileTouch;
  changed: WorktreeFile | undefined;
  /** No longer in the project: written, then deleted or moved. */
  gone: boolean;
  onOpen: ((changed: WorktreeFile | undefined) => void) | null;
}) {
  const { name } = splitPath(touch.path);
  const mark = MARK[touch.op];
  const body = (
    <>
      <FileTypeIcon path={touch.path} className="size-4 shrink-0" />
      <span
        className={cn(
          "min-w-0 shrink truncate",
          (touch.op === "deleted" || gone) && "line-through",
          gone && "text-muted-foreground",
        )}
      >
        {name}
      </span>
      {/* The name alone: its folder is in the row's tooltip. */}
      <span className="min-w-0 flex-1" />
      {changed ? (
        <LineCounts added={changed.additions} removed={changed.deletions} />
      ) : null}
      <span
        className={cn(
          "w-2.5 shrink-0 font-mono text-[length:calc(10px*var(--lw-font-scale,1))] font-semibold",
          mark.tone,
        )}
        title={touch.op}
      >
        {mark.letter}
      </span>
    </>
  );
  const row = SUB_ROW;
  if (!onOpen)
    return (
      <div
        title={gone ? `${touch.path}\nNo longer in the project` : touch.path}
        className={row}
      >
        {body}
      </div>
    );
  return (
    <button
      type="button"
      title={touch.path}
      aria-label={
        changed ? `Open the diff of ${touch.path}` : `Open ${touch.path}`
      }
      onClick={() => onOpen(changed)}
      className={cn(
        row,
        "hover:bg-foreground/[0.04] focus-visible:ring-accent-brand text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
      )}
    >
      {body}
    </button>
  );
}

/** Its running background tasks under their heading. */
function TasksGroup({
  slug,
  project,
  session,
}: {
  slug: string;
  project: string;
  session: AgentSession;
}) {
  return (
    <Group
      icon={CommandLineIcon}
      label="Background tasks"
      count={session.background.running}
    >
      <TaskRows slug={slug} project={project} session={session} />
    </Group>
  );
}

/** One conversation's running background tasks, each opening as the agent view's do. */
function TaskRows({
  slug,
  project,
  session,
}: {
  slug: string;
  project: string;
  session: AgentSession;
}) {
  const stopping = useStopBackgroundTask(project, session.id);
  const opener = useOpenBackgroundTask(slug, session.id);
  const { tasks, error } = useBackgroundTasks(
    project,
    session.id,
    `${backgroundCue(session)}:${stopping.revision}`,
  );
  const running = (tasks ?? []).filter((task) => task.status === "running");
  const now = Date.now();
  return (
    <>
      {/* Its Stop's confirm, and what a stop said: inside a list, so a row. */}
      <li className="contents">{stopping.feedback}</li>
      {error && !tasks ? (
        <li role="alert" className="text-destructive px-3 text-xs">
          {error}
        </li>
      ) : !tasks ? (
        <li>
          <ListSkeleton
            label="Reading its background tasks"
            rows={Math.min(session.background.running, 3)}
          />
        </li>
      ) : (
        running.map((task) => (
          <li key={task.id} className="px-1">
            <BackgroundTaskRow
              task={task}
              now={now}
              onOpen={opener.openTask}
              onOpenAgent={opener.openAgent}
              // A task of a session its conductor manages is the
              // conductor's to stop, as the session is.
              onStop={userMayActOn(session) ? stopping.requestStop : undefined}
            />
          </li>
        ))
      )}
    </>
  );
}
