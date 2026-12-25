import {
  Alert02Icon,
  ArrowDown02Icon,
  ArrowLeft01Icon,
  Clock01Icon,
  Flowchart01Icon,
  InboxIcon,
  MessageMultiple01Icon,
  SecurityCheckIcon,
  SidebarRight01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isAssistantLead } from "#/../shared/assistant";
import {
  AGENT_LABELS,
  type AssistantTurn,
  agentOfModel,
  allModels,
  type CompactionTurn,
  type ComposerSettings,
  type ConversationAgent,
  DEFAULT_SETTINGS,
  effortFor,
  imageAttachmentsTitle,
  mentionsAsNames,
  type OutgoingAttachment,
  type PermissionAnswer,
  type QueuedMessage,
  settingsFor,
  type UserTurn,
  withoutAttachmentPlaceholders,
} from "#/../shared/conversation";
import { canLead, type TeamLead } from "#/../shared/orchestration";
import { PROPOSAL_TAG } from "#/../shared/orchestration-proposals";
import { type AgentSession, userMayActOn } from "#/../shared/terminal";
import { useAssistantDock } from "#/components/features/assistant/assistant-dock";
import {
  AssistantNeedsYou,
  AssistantUpdates,
} from "#/components/features/assistant/assistant-panels";
import { AssistantStrip } from "#/components/features/assistant/assistant-strip";
import {
  ConversationFind,
  type ConversationFindHandle,
} from "#/components/features/conversation/find-bar";
import { PermissionStack } from "#/components/features/conversation/permission-stack";
import {
  type TurnHandlers,
  TurnView,
  UserBubble,
} from "#/components/features/conversation/turn-view";
import {
  ConductorNames,
  ConductorOpener,
  MessengerContext,
  QuoteOpener,
} from "#/components/features/conversation/turn-view.context";
import {
  MessengerDay,
  newDay,
  TypingBubble,
} from "#/components/features/conversation/turn-view.messenger";
import {
  foldPeers,
  PeerBlock,
} from "#/components/features/conversation/turn-view.reports";
import { promptLines } from "#/components/features/conversation/turn-view.utils";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { ContextButton } from "#/components/shared/agents/conversation-facts";
import {
  antigravityFacts,
  contextCostNote,
  handoffNote,
} from "#/components/shared/agents/conversation-facts.utils";
import { useConversationFacts } from "#/components/shared/agents/use-agent-facts";
import { OrbitSpinner } from "#/components/shared/common/orbit-spinner";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import {
  mentionDot,
  useConductorStatuses,
} from "#/components/shared/conductors/conductor-status";
import { setChatAgent } from "#/components/shared/conversation/chat-agent";
import {
  Composer,
  type ComposerHandle,
  type Mentionable,
  type Unqueued,
} from "#/components/shared/conversation/composer";
import {
  MicrophoneRow,
  useMicrophoneEar,
} from "#/components/shared/conversation/composer.microphone-ear";
import { FileOpenerProvider } from "#/components/shared/conversation/file-opener";
import {
  FloatingFoot,
  FOOT_BAR_PANE,
  FOOT_SPACE,
} from "#/components/shared/conversation/floating-foot";
import { MessageQueue } from "#/components/shared/conversation/message-queue";
import { ToggleCount } from "#/components/shared/conversation/toggle-count";
import { ConversationSkeleton } from "#/components/shared/loading/skeletons";
import {
  type TrustAsk,
  TrustDialog,
} from "#/components/shared/settings/trust-dialog";
import { useProjectTrust } from "#/components/shared/settings/use-project-trust";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Skeleton } from "#/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useOrchestrationRuns } from "#/hooks/use-orchestration-runs";
import { readProjectRoots } from "#/hooks/use-project-folders";
import { useProjectKey } from "#/hooks/use-project-key";
import { useSessionListing } from "#/hooks/use-session-listing";
import { appearanceOf, bubbleStyle } from "#/lib/assistant-appearance";
import {
  clearDraftSettings,
  readDraftSettings,
  writeDraftSettings,
} from "#/lib/conversation-draft";
import { firstLine, turnText } from "#/lib/conversation-format";
import { glideTo, glideToEnd } from "#/lib/glide";
import { ipcMessage } from "#/lib/ipc-error";
import {
  compactedSinceRules,
  conductorTurn,
  lastConductorContext,
  lastContextFiles,
  visibleText as orchestrationText,
  pendingConductorContext,
  readConductorEnvelope,
  readEnvelope,
} from "#/lib/orchestration-prompt";
import { quoteBlock, quoteOf } from "#/lib/quote";
import { flash, quotedElement, quotedTurn } from "#/lib/quote-target";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import { ASSISTANT_HANDOFF, useHandoffInto } from "#/stores/composer-handoff";
import {
  assistantProfile,
  conductorConnectors,
  conductorMemory,
  withLiveContext,
} from "#/stores/conductor-context";
import {
  CONTEXT_COST_THRESHOLD,
  costNoticeDue,
  HANDOFF_NUDGE_THRESHOLD,
  MODEL_SWITCH_THRESHOLD,
  useContextCost,
} from "#/stores/context-cost";
import {
  type SentMessage,
  turnsSince,
  useConversationSends,
} from "#/stores/conversation-sends";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { islandConsumedEscape } from "#/stores/island";
import { useLastConversation } from "#/stores/last-conversation";
import { useNewChats } from "#/stores/new-chats";
import { isModelOffered, usePreferences } from "#/stores/preferences";
import { useSidePane } from "#/stores/side-pane";
import {
  AwaitingProposal,
  LeadRuns,
  OrchestrationPanel,
  RunsAfterTurn,
  useAwaitingProposal,
  useOrchestration,
  useRunsInPlace,
} from "../orchestration/orchestration-panel";
import {
  ConductorSessionsPanel,
  ConductorSessionsToggle,
  PanelGroup,
  PanelSection,
  useSessionsPanel,
} from "./conductor-sessions";
import { ConductorRoutines } from "./conductor-sessions.routines";
import { ConductorChains } from "./conversation-view.chains";
import { useClearConversation } from "./conversation-view.clear";
import { DayDivider, useDayBreaks } from "./conversation-view.days";
import {
  drawnTurns,
  useAnchoredTurns,
  useEarlierRuns,
} from "./conversation-view.earlier";
import { HandoffLine, useHandoffLinks } from "./conversation-view.handoff";
import { ManagedNotice, WorkerNotice } from "./conversation-view.managed";
import { useMcpPanel } from "./conversation-view.mcp";
import { OutdatedNotice, useOutdated } from "./conversation-view.outdated";
import { usePacedTurns } from "./conversation-view.paced";
import { WorkingLine } from "./conversation-view.working-line";
import {
  ContextCostNotice,
  ModelSwitchDialog,
  useWrapUp,
} from "./conversation-view.wrap";
import { freshContextEstimate } from "./conversation-view.wrap.utils";
import { JobCapsules } from "./job-capsules";
import { type NoticeItem, NoticeStack } from "./notice-stack";
import { SelectionActions } from "./selection-actions";
import { SessionsRollup } from "./sessions-rollup";
import { TocRail } from "./toc-rail";
import { useConversation } from "./use-conversation";

// A sub-agent's turns are drawn by the chat's own (`embedded-conversation`).
export {
  type TurnHandlers,
  TurnView,
} from "#/components/features/conversation/turn-view";

const ROUTE = "/_app/w/$slug/agents/chat/$conversation" as const;

/**
 * The mark before the chat's title: the title's line height, nudged down a
 * pixel, so it sits on the middle of the lower-case text it leads rather
 * than of the line box.
 */
/**
 * The header's and the chat's ease as the docked Sessions panel opens: the
 * side panel's own (app.css), as the two trade places.
 */
const DOCK_EASE =
  "transition-[margin] duration-[280ms] ease-[cubic-bezier(0.3,0.2,0.2,1)] motion-reduce:transition-none [[data-panel-resizing]_&]:transition-none";

const TITLE_MARK = "flex h-5 shrink-0 items-center";
/** Stable empties: a memoized turn compares these by reference. */
/** Closer than this to the end and the view sticks to it as text streams. */
const BOTTOM_SLACK = 48;

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const NOTHING: QueuedMessage[] = [];

/** A queued message's files, as the composer shows them again. */
function unqueued(taken: {
  text: string;
  attachments: OutgoingAttachment[];
}): Unqueued {
  return {
    text: taken.text,
    attachments: taken.attachments.map((out) =>
      out.kind === "path"
        ? {
            name: out.path.split("/").pop() || out.path,
            image: IMAGE.test(out.path),
            out,
          }
        : { name: out.name, image: true, out },
    ),
  };
}

/** FE-215: where each chat was read (`slug:id`), while the app runs. */
const chatPlaces = new Map<string, { turn: string; offset: number }>();

/**
 * A conversation as a chat: its turns, folded tool calls and per-turn usage,
 * and a composer that sends the next turn through the user's own CLI.
 */
/**
 * Each conductor's dot for the Assistant's `@` list (FE-228/D18), handed up
 * only when one changes. Draws nothing.
 */
function MentionDots({
  project,
  leads,
  onDots,
}: {
  project: string;
  leads: readonly TeamLead[];
  onDots: (dots: Mentionable["dots"]) => void;
}) {
  const statuses = useConductorStatuses(project, leads);
  const key = leads
    .map((lead) => `${lead.id}=${mentionDot(statuses[lead.id])}`)
    .join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: handed up only when a dot changes.
  useEffect(() => {
    onDots(
      Object.fromEntries(
        leads.map((lead) => [lead.id, mentionDot(statuses[lead.id])]),
      ),
    );
  }, [key, onDots]);
  return null;
}

export interface ConversationEmbeddedProps {
  slug: string;
  id: string;
}

export function ConversationView({
  embedded,
}: {
  embedded?: ConversationEmbeddedProps;
}) {
  if (embedded) {
    return (
      <ConversationPage
        key={`${embedded.slug}:${embedded.id}`}
        slug={embedded.slug}
        id={embedded.id}
        embedded
      />
    );
  }
  return <ConversationRouteView />;
}

function ConversationRouteView() {
  const { slug, conversation } = useParams({ from: ROUTE });
  // NOTE: Keyed by WHICH conversation: the route stays mounted from one to the
  // next, and the last one's scroll, draft and folds are not this one's.
  return (
    <ConversationPage
      key={`${slug}:${conversation}`}
      slug={slug}
      id={conversation}
    />
  );
}

function ConversationPage({
  slug,
  id,
  embedded = false,
}: {
  slug: string;
  id: string;
  embedded?: boolean;
}) {
  const project = useProjectKey(slug);
  const navigate = useNavigate();
  const {
    conversation,
    error,
    engine,
    engineLoaded,
    delta,
    permissions,
    setEngine,
    resync,
    earlier,
    loadingEarlier,
    loadEarlier: loadEarlierPage,
    loadAllEarlier,
  } = useConversation(project, id);
  // NOTE: A thread is named by its head everywhere (main names its events,
  // its rail row and its limits so); a link to a later session of it (an
  // older handoff's "Continued in", a notification of before) reads the
  // whole thread but hears none of its events. Main's read answers the
  // head's id: the page moves there, in place of this entry.
  // Only a thread's read moves it (its turns carry their session): any
  // other answers the id it was asked, however main spells it.
  const headId =
    conversation?.turns.some((turn) => turn.session) && conversation.id
      ? conversation.id
      : null;
  useEffect(() => {
    if (!embedded && headId && headId !== id)
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug, conversation: headId },
        replace: true,
      });
  }, [embedded, headId, id, navigate, slug]);
  // The CLI whose conversation it is — Claude Code or Codex — once read.
  const agent = conversation?.agent ?? null;
  // FE-168: its CLI is older than Lanework needs.
  const outdated = useOutdated(conversation?.agent ?? null);
  const microphoneDenied = useMicrophoneEar();
  useEffect(() => {
    if (!embedded && slug && id)
      useLastConversation.getState().remember(slug, id);
  }, [embedded, slug, id]);
  useEffect(() => {
    if (embedded) return;
    setChatAgent(agent);
    return () => setChatAgent(null);
  }, [agent, embedded]);
  // A worker of an orchestration run (FE-87): read-only here, its title bar
  // leads back to the lead's conversation.
  const runs = useOrchestrationRuns(project);
  const { maskText } = useBroadcast();
  const asWorker = useMemo(() => {
    for (const run of runs) {
      const task = run.tasks.find((entry) => entry.conversation === id);
      if (task) return { run, task };
    }
    return null;
  }, [runs, id]);
  const leadTitle = useAgentSessions((state) =>
    asWorker && project
      ? state.byProject[project]?.find(
          (entry) =>
            entry.agent === asWorker.run.leadAgent &&
            entry.id === asWorker.run.lead,
        )?.title
      : undefined,
  );
  const openLead = () => {
    if (asWorker)
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug, conversation: asWorker.run.lead },
      });
  };
  // NOTE: By id alone: a thread's row keeps its head's agent (main folds
  // it so), while `agent` is its newest session's. Do not gate on `agent`:
  // while `conversation` is loading on a tab switch, `listed` already holds
  // the title, conductor and agent so the header renders without flickering
  // "Claude conversation".
  const listed = useAgentSessions((state) =>
    project
      ? state.byProject[project]?.find((entry) => entry.id === id)
      : undefined,
  );
  const displayAgent = agent ?? listed?.agent ?? null;
  const label = AGENT_LABELS[displayAgent ?? "claude"];
  // Its row (title, conductor, access) and the breadcrumb need the listing,
  // which nothing reads on entering the project any more.
  useSessionListing(project, true);
  // NOTE: The agent as known, not a fabricated default: main checks the
  // conversation's id against ITS agent's shape, so a read sent before the
  // transcript lands ("claude" fused with an OpenCode `ses_…` id) is refused
  // (terminal:agent-facts "A valid conversation is required"). The hook
  // skips until the agent is known, then reads with the right pair.
  const readFacts = useConversationFacts(project, agent, id);

  const [settings, setSettings] = useState<ComposerSettings | null>(null);
  // A conversation just started from the new page: its first message,
  // until the transcript has it.
  const {
    sent,
    setSent,
    error: actionError,
    setError: setActionError,
  } = useConversationSends(JSON.stringify([slug, id]));
  const [forking, setForking] = useState(false);
  const sidePaneOpen = useSidePane((state) => state.open);
  const sidePaneTabs = useSidePane((state) => state.tabs.length);
  const toggleSidePane = useSidePane((state) => state.togglePane);
  const composer = useRef<ComposerHandle>(null);

  // Settings are the conversation's own (D9): what it last ran with here,
  // else the last used anywhere.
  const loaded = conversation !== null;
  const own = conversation?.settings ?? null;
  // NOTE: On the conversation's own CLI: the last used anywhere may be the
  // other one's model.
  // The model its last answer came from: what a conversation begun outside
  // the app (OpenCode's TUI) last ran on, when it has no settings here.
  // NOTE: Main's answer when no turn held names one: the read sends the
  // newest turns only (`Conversation.summary`).
  // NOTE: For a thread, its NEWEST session's: the search stops at the last
  // handoff marker, whose target is that session, so an older session's
  // model on another agent never reads as the last run.
  const ranOn = useMemo(() => {
    const turns = conversation?.turns ?? [];
    for (let at = turns.length - 1; at >= 0; at--) {
      const turn = turns[at];
      if (turn?.role === "assistant" && turn.model) return turn.model;
      if (turn?.role === "handoff") return turn.to.model;
    }
    return conversation?.summary?.model ?? null;
  }, [conversation?.turns, conversation?.summary]);
  const enabledHarnesses = useEnabledHarnesses();
  const hiddenModels = usePreferences((state) => state.hiddenModels);
  const shownModels = usePreferences((state) => state.shownModels);
  useEffect(() => {
    if (!loaded || settings || !agent) return;
    // NOTE: A model this CLI cannot run falls to its default, which for
    // OpenCode is none until its list is read: the model it last ran on is
    // kept instead (FE-105).
    const onAgent = (base: ComposerSettings) => {
      const next = settingsFor(agent, base);
      return next.model || !ranOn || agentOfModel(ranOn) !== agent
        ? next
        : { ...next, model: ranOn };
    };
    const withDraft = (base: ComposerSettings): ComposerSettings => {
      const draftPatch = readDraftSettings(id);
      if (!draftPatch) return base;
      let nextModel = base.model;
      if (draftPatch.model) {
        const draftAgent = agentOfModel(draftPatch.model);
        const hidden = new Set(hiddenModels);
        const optedIn = new Set(shownModels);
        const entry = allModels().find((m) => m.id === draftPatch.model);
        const offered = entry
          ? isModelOffered(entry, hidden, optedIn)
          : draftPatch.model === own?.model;
        if (enabledHarnesses[draftAgent] !== false && offered) {
          nextModel = draftPatch.model;
        }
      }
      return {
        ...base,
        ...(draftPatch.fast !== undefined ? { fast: draftPatch.fast } : {}),
        ...(draftPatch.permission !== undefined
          ? { permission: draftPatch.permission }
          : {}),
        model: nextModel,
        effort: effortFor(nextModel, draftPatch.effort ?? base.effort),
      };
    };
    if (own) {
      setSettings(withDraft(onAgent(own)));
      return;
    }
    let gone = false;
    const surface = window.desktop?.conversation;
    void (surface ? surface.lastSettings() : Promise.resolve(DEFAULT_SETTINGS))
      .catch(() => DEFAULT_SETTINGS)
      .then((last) => {
        if (!gone)
          setSettings((current) => current ?? withDraft(onAgent(last)));
      });
    return () => {
      gone = true;
    };
  }, [
    loaded,
    own,
    settings,
    agent,
    ranOn,
    id,
    enabledHarnesses,
    hiddenModels,
    shownModels,
  ]);

  const turns = conversation?.turns ?? [];
  // NOTE: Antigravity's own numbers are in its turns (BE-25): agy's
  // `usage_update` rides the turn's usage, as it has no transcript to read.
  const agyFacts = useMemo(
    () =>
      agent === "antigravity"
        ? antigravityFacts(conversation?.turns ?? [], settings?.model ?? ranOn)
        : null,
    [agent, conversation?.turns, settings?.model, ranOn],
  );
  const facts = agent === "antigravity" ? agyFacts : readFacts;
  // What a send lands as: a user turn; `/compact` as the compaction it asked
  // for (FE-120), as the CLI keeps no turn of the command itself.
  const userTurns = useMemo(
    () =>
      conversation?.turns.filter(
        (turn): turn is UserTurn | CompactionTurn =>
          turn.role === "user" ||
          (turn.role === "compaction" && turn.trigger === "manual"),
      ) ?? [],
    [conversation],
  );
  const lastUser = userTurns.at(-1)?.id ?? null;
  // What the engine holds back, drawn above the composer instead.
  const queue = (engine.state !== "terminal" && engine.queue) || NOTHING;
  const paused = engine.state !== "terminal" && engine.paused === true;
  // FE-101: read from each CLI's own record, so the banner stands before the
  // first turn too, and goes once the user trusts the folder.
  const {
    trust,
    busy: trusting,
    error: trustError,
    set: setTrust,
  } = useProjectTrust(project ?? null);
  const [trustAsk, setTrustAsk] = useState<TrustAsk | null>(null);
  // OpenCode asks no trust question for a folder (FE-104): no banner.
  // Only Claude Code and Codex ask it; Antigravity, like OpenCode, does not.
  const trustAgent = agent === "claude" || agent === "codex" ? agent : null;
  const untrusted =
    engine.state !== "terminal" &&
    trustAgent !== null &&
    trust !== null &&
    trust.folder !== null &&
    !trust[trustAgent].trusted;
  const held = useMemo(() => new Set(queue.map((entry) => entry.id)), [queue]);
  // What was sent from here and is in the transcript now drops away.
  const landed = useCallback(
    (entry: SentMessage) =>
      entry.expect !== null &&
      turnsSince(userTurns, entry.since).length >= entry.expect,
    [userTurns],
  );
  const waiting = sent.filter(
    (entry) => !held.has(entry.key) && !landed(entry),
  );
  useEffect(() => {
    setSent((previous) =>
      previous.some(landed)
        ? previous.filter((entry) => !landed(entry))
        : previous,
    );
  }, [landed, setSent]);

  const landedRef = useRef(landed);
  const lastRef = useRef(lastUser);
  const heldRef = useRef(held);
  const userTurnsRef = useRef(userTurns);
  // NOTE: Kept current after each commit, before `release` runs from its effect.
  useLayoutEffect(() => {
    landedRef.current = landed;
    lastRef.current = lastUser;
    heldRef.current = held;
    userTurnsRef.current = userTurns;
  });
  /** Queued messages being taken back out: not gone to the CLI. */
  const taking = useRef(new Set<string>());
  /** Held messages the engine let go: in flight now, landing in order. */
  const release = useCallback(() => {
    if (!engineLoaded || !loaded) return;
    setSent((previous) => {
      const since = lastRef.current;
      let flying = previous.filter(
        (entry) => entry.expect !== null && !landedRef.current(entry),
      ).length;
      let changed = false;
      const next = previous.flatMap((entry) => {
        if (
          entry.expect !== null ||
          heldRef.current.has(entry.key) ||
          taking.current.has(entry.key)
        )
          return [entry];
        changed = true;
        // A queued turn may already have landed while this page was closed.
        if (
          turnsSince(userTurnsRef.current, entry.since).some(
            (turn) =>
              turn.role === "user" &&
              turn.text === entry.text &&
              turn.attachments.length === entry.attachments.length,
          )
        )
          return [];
        flying++;
        return [{ ...entry, since, expect: flying }];
      });
      return changed ? next : previous;
    });
  }, [engineLoaded, loaded, setSent]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on a change of what is held.
  useEffect(release, [held, release]);

  const running = engine.state === "running" || engine.state === "starting";
  // NOTE: One writer per conversation (D3). A Lanework tab running it is
  // where it lives: the chat opens that tab instead of asking. A Claude in
  // another terminal app has no tab to open; a send then says so.
  const tab =
    engine.state === "terminal" && !engine.terminalId.startsWith("pid:")
      ? engine.terminalId
      : null;
  useEffect(() => {
    if (tab)
      void navigate({
        to: "/w/$slug/agents/$terminalId",
        params: { slug, terminalId: tab },
        replace: true,
      });
  }, [tab, navigate, slug]);
  const working = running || (conversation?.working ?? false);
  // The newest proposal planned before the window main sent, read from its
  // own turns, which are never drawn (`useAnchoredTurns`).
  const { planned, anchored } = useAnchoredTurns(turns, conversation?.summary);
  // `/orchestrate` (FE-87): its planning prompt and proposal JSON stay out of
  // what is drawn; `turns` itself keeps them so sends still match on landing.
  const orchestration = useOrchestration({
    project,
    lead: id,
    // OpenCode never leads (FE-105/D5): no planning turn it would be refused.
    leadAgent: canLead(agent) ? agent : null,
    turns: planned,
    working,
    send: (text, attachments, names) => send(text, attachments, names),
  });
  const shown = useMemo(
    () => drawnTurns(orchestration.turns, anchored),
    [orchestration.turns, anchored],
  );
  // Older proposals' runs: kept in their place, and titled.
  const earlierRuns = useEarlierRuns(orchestration, conversation?.summary);
  // FE-120: what came before the latest compaction is out of the model's
  // context; it stays in the chat, dimmer.
  const compactedBefore = useMemo(() => {
    for (let at = shown.length - 1; at >= 0; at--)
      if (shown[at]?.role === "compaction") return at;
    return -1;
  }, [shown]);
  // What came before it also starts folded away; "Load earlier turns" brings
  // back one compaction's worth at a time. Folded again in another chat.
  // NOTE: One control for both: it unfolds what the page holds first, and
  // once nothing held is folded, reads the page of turns before them from
  // main (the read sends only the newest). A page read is shown whole, its
  // own compactions too (`count` past every fold).
  const compactions = useMemo(
    () => shown.flatMap((turn, at) => (turn.role === "compaction" ? [at] : [])),
    [shown],
  );
  const [unfolded, setUnfolded] = useState({ id, count: 0 });
  const revealed = unfolded.id === id ? unfolded.count : 0;
  /** How far back the folds are open: a compaction's divider, or the start. */
  const firstUnfolded = compactions[compactions.length - 1 - revealed] ?? 0;
  /**
   * The distance from the scroller's end when earlier turns were asked for:
   * they go in above, and what was on screen stays where it was.
   */
  const keepFromEnd = useRef<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const keepPosition = useCallback(() => {
    const node = scroller.current;
    keepFromEnd.current = node ? node.scrollHeight - node.scrollTop : null;
  }, []);
  /** The first turn drawn: later than the folds while one is drawn back to. */
  const {
    start: firstShown,
    drawBackTo,
    release: drawWholePages,
  } = usePacedTurns({
    id,
    turns: shown,
    firstShown: firstUnfolded,
    beforeBatch: keepPosition,
  });
  const visible = useMemo(
    () => (firstShown > 0 ? shown.slice(firstShown) : shown),
    [shown, firstShown],
  );
  // FE-244/D6: messages from other conversations, back to back, one block.
  const rows = useMemo(() => foldPeers(visible), [visible]);
  const awaiting = useAwaitingProposal(orchestration);
  // A settled run, after the reply that proposed it (FE-134).
  const runsInPlace = useRunsInPlace(orchestration);
  // The conductor this conversation belongs to (FE-95), once both the
  // listing (or the start that is ahead of it) and the leads are read.
  const startedFor = useNewChats((state) => state.started[id]?.conductor);
  const conductorId = listed?.conductor ?? startedFor ?? null;
  // Whether the rail's listing of this project has been read: until then a
  // session cannot be told from one a conductor started.
  const listingRead = useAgentSessions((state) =>
    project ? state.byProject[project] !== undefined : false,
  );
  // The conductor that started this session (FE-128), when one did.
  // NOTE: By conductor alone, as its Sessions panel lists them.
  // The rail's row when listed (it follows access changes live), else what
  // main's read said: a session a conductor just started is not listed yet,
  // and its first turn showed the composer.
  const launchedBy = listed?.launchedBy ?? conversation?.launchedBy ?? null;
  const launcherId = launchedBy?.conductor ?? null;
  const launcher =
    !conductorId && launcherId
      ? (orchestration.leads?.find((entry) => entry.id === launcherId) ?? null)
      : null;
  // Read-only, as a worker is, until its conductor lets the user in
  // (`sessions.access`). Main refuses the same calls, so this only keeps
  // controls off the screen that would fail. One whose conductor is gone is
  // the user's again: main says which (`managed`), on the rail's row when
  // it carries the launch, else on its read, by the rule it gates with.
  const managed = !userMayActOn(listed?.launchedBy ? listed : conversation);
  const readOnly = Boolean(asWorker) || managed;
  /**
   * Whether the breadcrumb's place (Sessions, Conductors, which conductor)
   * is known: the conversation read, the listing read, and the team leads
   * read when a conductor is in it.
   *
   * NOTE: Drawn before that, it flashed "Sessions" and then "Conductors".
   */
  const placeKnown =
    (listed !== undefined || conversation !== null) &&
    listingRead &&
    (!(conductorId || launcherId) || orchestration.leads !== null);
  const conductor = conductorId
    ? (orchestration.leads?.find((entry) => entry.id === conductorId) ?? null)
    : null;
  // FE-228: the conductors `@` names in the Assistant's composer, each with
  // its live dot; never the Assistant itself, and none in any other chat.
  const mentionLeads = useMemo(
    () =>
      conductor?.assistant
        ? (orchestration.leads ?? []).filter((lead) => !isAssistantLead(lead))
        : [],
    [conductor?.assistant, orchestration.leads],
  );
  // NOTE: Read by <MentionDots>, not here: the statuses follow every
  // session of the project, and this view would redraw with each.
  const [mentionDots, setMentionDots] = useState<Mentionable["dots"]>({});
  const mentions = useMemo<Mentionable | null>(
    () =>
      conductor?.assistant && orchestration.leads
        ? { leads: mentionLeads, dots: mentionDots }
        : null,
    [conductor?.assistant, orchestration.leads, mentionLeads, mentionDots],
  );
  // FE-215: what the Files editor handed this conductor ("Ask Assistant").
  useHandoffInto(
    conductor?.assistant ? ASSISTANT_HANDOFF : conductorId,
    composer,
  );
  // FE-216: the colour of the user's bubbles, as picked in its settings.
  const look = conductor?.assistant ? appearanceOf(conductor.appearance) : null;
  // FE-213: the Assistant's chat reads as a messenger.
  const messenger = useMemo(
    () =>
      conductor?.assistant
        ? {
            mark: <ConductorMark lead={conductor} className="size-5" />,
          }
        : null,
    [conductor],
  );
  // Its Sessions panel (FE-128), open or not as it was left in this chat.
  // Keyed by the route's slug, which is known before the project is.
  const sessionsChat = `${slug}:${id}`;
  const sessionsPanel = useSessionsPanel(sessionsChat);
  // The conductor's own conversation, counted in the panel's overview.
  const conductorSelf = useMemo(
    () =>
      agent ? { agent, id, working: running, session: listed ?? null } : null,
    [agent, id, running, listed],
  );
  // The composer's `/clear`: asks, then resets a conductor's conversation or
  // ends a session for a new one.
  const clearing = useClearConversation({
    slug,
    project,
    id,
    conductor,
    session: listed,
    running,
  });
  // The composer's `/mcp` (FE-245): Claude only.
  const mcp = useMcpPanel({ project, agent, id });
  const [contextDialogOpen, setContextDialogOpen] = useState(false);
  // `@id` in a prompt shows the conductor's name (FE-95).
  const conductorNames = useMemo(
    () =>
      new Map(
        (orchestration.leads ?? []).map((lead) => [
          lead.id,
          { name: lead.name, icon: lead.icon },
        ]),
      ),
    [orchestration.leads],
  );
  // FE-228/D26: in the Assistant's chat, a conductor named in a sent prompt
  // opens its conversation.
  const openConductor = useMemo(
    () =>
      conductor?.assistant
        ? (lead: string) =>
            void (lead === conductor.id
              ? navigate({ to: "/w/$slug/assistant", params: { slug } })
              : navigate({
                  to: "/w/$slug/conductors/$lead",
                  params: { slug, lead },
                }))
        : null,
    [conductor, navigate, slug],
  );
  // In a conductor's conversation, `/orchestrate` plans as that conductor.
  const orchestrate: typeof orchestration.orchestrate = (
    request,
    attachments,
    names,
    teamLead,
  ) =>
    orchestration.orchestrate(
      request,
      attachments,
      names,
      teamLead ?? conductor,
    );

  // ─── Scrolling ────────────────────────────────────────────────────────────
  const content = useRef<HTMLDivElement>(null);
  /** The room the foot takes after the last turn. */
  const footSpace = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  /** FE-215: null before the kept place is looked at; true while going back to it. */
  const restoring = useRef<boolean | null>(null);
  const [showDown, setShowDown] = useState(false);
  const anchors = useRef(new Map<string, HTMLElement>());
  const [current, setCurrent] = useState<string | null>(null);
  const currentRef = useRef(current);
  useLayoutEffect(() => {
    currentRef.current = current;
  });
  // Every turn the page holds, folded ones too: a compaction folds what came
  // before it, and the TOC still lists it, marked; a jump unfolds it first.
  const entries = useMemo(() => {
    const at = new Map(shown.map((turn, index) => [turn.id, index]));
    return promptLines(shown).map((entry) => {
      const index = at.get(entry.id) ?? 0;
      return {
        ...entry,
        compacted: index < compactedBefore,
        folded: index < firstShown,
      };
    });
  }, [shown, firstShown, compactedBefore]);
  const entriesRef = useRef(entries);
  // NOTE: Kept current after each commit, for `locate` (scroll and resize).
  useLayoutEffect(() => {
    entriesRef.current = entries;
  });

  const anchor = useCallback((turnId: string, node: HTMLElement | null) => {
    if (node) anchors.current.set(turnId, node);
    else anchors.current.delete(turnId);
  }, []);

  /** The prompt the reader is in: the last one above a third of the view. */
  const locate = useCallback(() => {
    const box = scroller.current;
    if (!box) return;
    const line = box.getBoundingClientRect().top + box.clientHeight * 0.3;
    let found: string | null = null;
    for (const entry of entriesRef.current) {
      const node = anchors.current.get(entry.id);
      if (!node) continue;
      if (node.getBoundingClientRect().top <= line) found = entry.id;
      else break;
    }
    setCurrent(found ?? entriesRef.current[0]?.id ?? null);
  }, []);

  const frame = useRef(0);
  /** The scroller as the last scroll event left it. */
  const seen = useRef({ top: 0, height: 0, view: 0 });
  /** When the reader last touched the scroller: wheel, key, touch, pointer. */
  const touched = useRef(0);

  const canLoadEarlier = firstShown > 0 || earlier > 0;
  const loadEarlier = () => {
    if (loadingEarlier) return;
    // Turns a jump left undrawn: drawn in batches, each keeping the place.
    const unfoldedTurn = shown[firstUnfolded];
    const drawnTurn = shown[firstShown];
    if (firstShown > firstUnfolded && unfoldedTurn && drawnTurn) {
      drawBackTo(unfoldedTurn.id, drawnTurn.id);
      return;
    }
    keepPosition();
    if (firstShown > 0) {
      setUnfolded({ id, count: revealed + 1 });
      return;
    }
    // A page asked for is drawn whole, even one a failed read left held.
    drawWholePages();
    setUnfolded({ id, count: Number.POSITIVE_INFINITY });
    loadEarlierPage();
  };
  /** The first turn drawn: earlier turns came in when it changes. */
  const topTurn = visible[0]?.id ?? null;
  // NOTE: A page read from main lands a moment after the click: the place
  // is kept once it is in (`loadingEarlier` back to false), not before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again only when earlier turns came in.
  useLayoutEffect(() => {
    const node = scroller.current;
    if (keepFromEnd.current === null || !node || loadingEarlier) return;
    node.scrollTop = node.scrollHeight - keepFromEnd.current;
    keepFromEnd.current = null;
  }, [topTurn, loadingEarlier]);
  /** The glide under way, to the end or to a quoted message; null for none. */
  const glide = useRef<{ stop: () => void; toEnd: boolean } | null>(null);
  const stopGlide = useCallback(() => {
    glide.current?.stop();
    glide.current = null;
  }, []);
  const toBottom = useCallback(
    (smooth: boolean) => {
      const box = scroller.current;
      // A glide follows the end by itself: a jump there would cut it short.
      // One to a quoted message gives way only to a glide asked for.
      if (!box || (glide.current && (glide.current.toEnd || !smooth))) return;
      stopGlide();
      if (
        smooth &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        const stop = glideToEnd(box, () => {
          glide.current = null;
        });
        glide.current = { stop, toEnd: true };
      } else box.scrollTop = box.scrollHeight;
    },
    [stopGlide],
  );

  // NOTE: Only the READER moving up lets go of the end. The view also moves
  // under them: the composer mounting shrinks it, and turns drawn with
  // `content-visibility` settle smaller than their placeholder, which clamps
  // `scrollTop` down. Those keep it stuck. A move up counts as the reader's
  // when they just touched the scroller, or when nothing changed size.
  const onScroll = () => {
    const box = scroller.current;
    if (!box) return;
    const top = box.scrollTop;
    const height = box.scrollHeight;
    const view = box.clientHeight;
    const near = height - top - view < BOTTOM_SLACK;
    const up = top < seen.current.top;
    const reader =
      performance.now() - touched.current < 600 ||
      (height === seen.current.height && view === seen.current.view);
    if (near) atBottom.current = true;
    else if (up && reader) atBottom.current = false;
    else if (atBottom.current) toBottom(false);
    seen.current = { top, height, view };
    setShowDown(!atBottom.current);
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      locate();
      keepPlace();
    });
  };

  // ─── The place kept (FE-215) ──────────────────────────────────────────────
  // Back on a chat, it opens where it was read: the prompt at the top of the
  // view and how far past it, kept by chat while the app runs. A turn is a
  // better mark than `scrollTop`: turns drawn with `content-visibility` take
  // their height only once on screen. One left at the end opens at the end.
  const placeKey = `${slug}:${id}`;
  const keepPlace = () => {
    const box = scroller.current;
    if (!box) return;
    if (atBottom.current) {
      chatPlaces.delete(placeKey);
      return;
    }
    const top = box.getBoundingClientRect().top;
    let mark: { turn: string; offset: number } | null = null;
    for (const entry of entriesRef.current) {
      const node = anchors.current.get(entry.id);
      if (!node) continue;
      const at = node.getBoundingClientRect().top;
      if (at <= top + 1 || !mark) mark = { turn: entry.id, offset: top - at };
      if (at > top + 1) break;
    }
    if (mark) chatPlaces.set(placeKey, mark);
  };
  /** The place to go back to, read once as the chat opens. */
  const [returnTo] = useState(() => chatPlaces.get(placeKey) ?? null);
  if (returnTo && restoring.current === null) {
    restoring.current = true;
    // Not stuck to the end while the place is found, or the turns coming in
    // would pull the view down past it.
    atBottom.current = false;
  }
  const visibleCount = visible.length;
  useEffect(() => {
    // Nothing drawn yet: tried once the turns are in.
    if (!returnTo || restoring.current !== true || visibleCount === 0) return;
    let raf = 0;
    let tries = 0;
    let settled = 0;
    const place = () => {
      const box = scroller.current;
      const node = anchors.current.get(returnTo.turn);
      if (box && node) {
        const off =
          node.getBoundingClientRect().top -
          box.getBoundingClientRect().top +
          returnTo.offset;
        if (Math.abs(off) > 1) {
          box.scrollTop += off;
          settled = 0;
        } else if (++settled >= 3) {
          restoring.current = false;
          setShowDown(true);
          return;
        }
      }
      if (++tries < 60) raf = requestAnimationFrame(place);
      else if (!node) {
        // Its turn is not drawn (folded, or gone): the end, as before.
        restoring.current = false;
        atBottom.current = true;
        toBottom(false);
      } else restoring.current = false;
    };
    raf = requestAnimationFrame(place);
    return () => cancelAnimationFrame(raf);
  }, [returnTo, visibleCount, toBottom]);

  // NOTE: Stick to the end while text streams, only if the reader was there:
  // one who scrolled up to read is never pulled away.
  useLayoutEffect(() => {
    const node = content.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) toBottom(false);
      locate();
    });
    observer.observe(node);
    // The view itself, and the room for the foot: it grows as the composer
    // mounts, and with what is typed in it.
    const box = scroller.current;
    if (box) observer.observe(box);
    if (footSpace.current) observer.observe(footSpace.current);
    const touch = (event: Event) => {
      touched.current = performance.now();
      // The reader takes over from a glide, unless they scroll its way.
      if (!glide.current) return;
      if (
        glide.current.toEnd &&
        event instanceof WheelEvent &&
        event.deltaY >= 0
      )
        return;
      stopGlide();
      atBottom.current = false;
      setShowDown(true);
    };
    const inputs = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const type of inputs)
      box?.addEventListener(type, touch, { passive: true });
    return () => {
      observer.disconnect();
      for (const type of inputs) box?.removeEventListener(type, touch);
      stopGlide();
    };
  }, [toBottom, stopGlide, locate]);

  const findRef = useRef<ConversationFindHandle | null>(null);
  /** Find moves the view: the end must not pull it back. */
  const leaveEnd = useCallback(() => {
    stopGlide();
    atBottom.current = false;
  }, [stopGlide]);
  /**
   * Opens the folds back to a turn that is not drawn and draws up to it, in
   * batches. False when there is nothing to wait for.
   */
  const unfoldTo = useCallback(
    (turnId: string) => {
      const index = shown.findIndex((turn) => turn.id === turnId);
      const from = shown[firstShown]?.id;
      if (index < 0 || index >= firstShown || !from) return false;
      let count = revealed;
      while ((compactions[compactions.length - 1 - count] ?? 0) > index)
        count++;
      if (count !== revealed) setUnfolded({ id, count });
      drawBackTo(turnId, from);
      return true;
    },
    [shown, firstShown, compactions, revealed, id, drawBackTo],
  );
  const revealFindTurn = useCallback(
    (turnId: string) => {
      if (shown.some((turn) => turn.id === turnId)) {
        unfoldTo(turnId);
        return;
      }
      const from = shown[firstShown]?.id;
      if (earlier > 0 && !loadingEarlier && from) {
        // Held where it is until the turn is read, then drawn back to it.
        drawBackTo(turnId, from);
        setUnfolded({ id, count: Number.POSITIVE_INFINITY });
        void loadAllEarlier();
      }
    },
    [
      shown,
      firstShown,
      unfoldTo,
      drawBackTo,
      id,
      earlier,
      loadingEarlier,
      loadAllEarlier,
    ],
  );

  /**
   * A folded prompt the TOC jumped to: scrolled to once it is drawn.
   *
   * NOTE: A ref, not state. Only the scroll after the unfold commits reads
   * it, so holding it in state cost a render that drew nothing new.
   */
  const pendingJump = useRef<string | null>(null);
  const jump = useCallback(
    (turnId: string) => {
      stopGlide();
      const node = anchors.current.get(turnId);
      if (node) {
        node.scrollIntoView({ block: "start", behavior: "smooth" });
        return;
      }
      // Folded away, or not drawn yet: scrolled to once it is.
      if (unfoldTo(turnId)) pendingJump.current = turnId;
    },
    [unfoldTo, stopGlide],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `visible` changes as the turns are drawn, and `unfolded` on every unfold.
  useEffect(() => {
    const turnId = pendingJump.current;
    if (!turnId) return;
    const node = anchors.current.get(turnId);
    if (!node) return;
    pendingJump.current = null;
    node.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [visible, unfolded]);

  /** A quote whose message is not drawn yet: gone to once it is. */
  const pendingQuote = useRef<{
    lines: string[];
    before: string | null;
    /** Its page of earlier turns was read already: not another one. */
    read: boolean;
  } | null>(null);
  /** Brings the message a quote is from to the middle of the view. */
  const goToQuote = (
    lines: string[],
    before: string | null,
    read: boolean,
  ): void => {
    const box = scroller.current;
    if (!box) return;
    const turnId = quotedTurn(shown, before, lines);
    const root =
      turnId === null
        ? null
        : box.querySelector<HTMLElement>(`[data-turn="${CSS.escape(turnId)}"]`);
    if (root) {
      const node = quotedElement(root, lines);
      stopGlide();
      atBottom.current = false;
      // The scroll is the reader's: the end lets go of the view.
      touched.current = performance.now();
      const target = () => {
        const view = box.getBoundingClientRect();
        const place = node.getBoundingClientRect();
        const foot = Number.parseFloat(
          getComputedStyle(box).scrollPaddingBottom,
        );
        const room = view.height - (Number.isNaN(foot) ? 0 : foot);
        // One taller than the view starts at its top.
        const gap = Math.max(24, (room - place.height) / 2);
        const top = box.scrollTop + place.top - view.top - gap;
        return Math.max(0, Math.min(top, box.scrollHeight - box.clientHeight));
      };
      const done = () => {
        glide.current = null;
        flash(node);
      };
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        box.scrollTop = target();
        done();
      } else glide.current = { stop: glideTo(box, target, done), toEnd: false };
      return;
    }
    if (turnId !== null) {
      // Folded away, or not drawn yet: looked for again once it is.
      if (!unfoldTo(turnId)) return;
      keepPosition();
      pendingQuote.current = { lines, before, read };
      return;
    }
    if (earlier > 0 && !read && !loadingEarlier) {
      // Further up than what is loaded: one page more, then it is looked for
      // again.
      keepFromEnd.current = box.scrollHeight - box.scrollTop;
      pendingQuote.current = { lines, before, read: true };
      setUnfolded({ id, count: Number.POSITIVE_INFINITY });
      loadEarlierPage();
      return;
    }
    setActionError("Could not find the message this quotes.");
  };
  const goToQuoteRef = useRef(goToQuote);
  // NOTE: Kept current after each commit, so `openQuote` never changes: every
  // user bubble reads it, and would be drawn again with it.
  useLayoutEffect(() => {
    goToQuoteRef.current = goToQuote;
  });
  const openQuote = useCallback((lines: string[], from: Element) => {
    const turn = from.closest<HTMLElement>("[data-turn]");
    goToQuoteRef.current(lines, turn?.dataset.turn ?? null, false);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `visible` changes once the turns asked for are drawn.
  useEffect(() => {
    const pending = pendingQuote.current;
    if (!pending || loadingEarlier) return;
    pendingQuote.current = null;
    goToQuoteRef.current(pending.lines, pending.before, pending.read);
  }, [visible, loadingEarlier]);

  // ─── Actions ──────────────────────────────────────────────────────────────
  const answer = useCallback(
    async (request: string, value: PermissionAnswer) => {
      if (!project) return;
      try {
        await window.desktop?.conversation.answerPermission(
          project,
          id,
          request,
          value,
        );
      } catch (caught) {
        setActionError(ipcMessage(caught, "Could not answer the request."));
      }
    },
    [project, id, setActionError],
  );

  const handlers = useMemo<TurnHandlers>(
    () => ({
      // Forking copies a Claude transcript; Codex's and OpenCode's are not
      // forked here.
      onFork:
        agent === "codex" || agent === "opencode"
          ? undefined
          : () => {
              if (!project || forking) return;
              setForking(true);
              setActionError(null);
              void window.desktop?.conversation
                .fork(project, id)
                .then((next) =>
                  navigate({
                    to: "/w/$slug/agents/chat/$conversation",
                    params: { slug, conversation: next },
                  }),
                )
                .catch((caught: unknown) =>
                  setActionError(ipcMessage(caught, "Could not fork.")),
                )
                .finally(() => setForking(false));
            },
      // A worker has no composer to reply into (FE-91/U18), nor has a
      // session a conductor manages.
      onReply: readOnly
        ? undefined
        : (text) => composer.current?.quote(text, "reply"),
      onAnswer: answer,
      agent: label,
      kind: agent ?? "claude",
    }),
    [
      project,
      id,
      forking,
      navigate,
      slug,
      answer,
      agent,
      label,
      setActionError,
      readOnly,
    ],
  );

  const send = async (
    typed: string,
    attachments: OutgoingAttachment[],
    names: { name: string; image: boolean; size?: number }[],
    delivery?: "steer" | "queue",
  ): Promise<boolean> => {
    const surface = window.desktop?.conversation;
    if (!project || !surface || !settings) return false;
    setActionError(null);
    // A conductor's message carries who it is (FE-95), and with its rules
    // what it remembers of the project (FE-128); a planning or repair prompt
    // already names its lead.
    const text =
      conductor &&
      agent &&
      !readEnvelope(typed) &&
      !readConductorEnvelope(typed)
        ? await Promise.all([
            withLiveContext(project, conductor),
            conductorMemory(project, conductor),
            // NOT `conversation.cwd`: that is the agent's last shell
            // directory, which moves whenever it runs `cd` (FE-132).
            readProjectRoots(project),
            conductorConnectors(project, conductor, agent),
            assistantProfile(conductor),
          ]).then(([live, memory, roots, connectors, profile]) =>
            conductorTurn(
              typed,
              live,
              agent,
              roots.primary,
              // A message sent from here that the transcript does not hold
              // yet comes first: it carries the context the chat is on, so
              // a second one never sends the rules again (INF-07). Then
              // main's answer when the window holds no conductor turn.
              pendingConductorContext(sent) ??
                // A compaction since the rules went in may have summarised
                // them away: no context sends them again, once.
                (compactedSinceRules(
                  turns,
                  conversation?.summary?.compactedSinceRules ?? false,
                )
                  ? null
                  : lastConductorContext(
                      turns,
                      conversation?.summary?.conductorContext ?? null,
                    )),
              memory,
              roots.others,
              connectors,
              null,
              lastContextFiles(turns),
              null,
              profile,
            ),
          )
        : typed;
    const key = `s${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setSent((previous) => [
      ...previous,
      {
        key,
        text,
        since: lastUser,
        attachments: names.map((entry) => ({
          name: entry.name,
          mediaType: entry.image ? "image/*" : "text/plain",
          path: null,
          ...(entry.size === undefined ? {} : { size: entry.size }),
        })),
        expect:
          previous.filter((e) => e.expect !== null && !landed(e)).length + 1,
      },
    ]);
    atBottom.current = true;
    requestAnimationFrame(() => toBottom(true));
    try {
      const next = await surface.send({
        project,
        conversation: id,
        id: key,
        text,
        attachments,
        settings,
        ...(delivery ? { delivery } : {}),
      });
      setEngine(next);
      // Held back: counted once the engine lets it go.
      if (next.state !== "terminal" && next.queue?.some((m) => m.id === key))
        setSent((previous) =>
          previous.map((entry) =>
            entry.key === key ? { ...entry, expect: null } : entry,
          ),
        );
      if (next.state === "terminal") {
        // Nothing was sent: another process writes it (D3).
        setSent((previous) => previous.filter((entry) => entry.key !== key));
        setActionError(
          `${label} is running this conversation in another terminal. Exit it there to continue here.`,
        );
        return false;
      }
      clearDraftSettings(id);
      return true;
    } catch (caught) {
      setSent((previous) => previous.filter((entry) => entry.key !== key));
      setActionError(ipcMessage(caught, "Could not send."));
      return false;
    }
  };

  // ─── Context cost (FE-178) ────────────────────────────────────────────────
  // A conductor's long conversation: each reply re-reads its whole context.
  const wrap = useWrapUp({
    slug,
    project,
    id,
    conductor,
    session: listed,
    settings,
    turns,
    working,
    send,
    onError: setActionError,
  });
  const contextTokens = facts?.context?.tokens ?? null;
  // FE-227: a conductor's notice (the Assistant's too) from 150k, with
  // PD-12's nudge.
  const costFrom = conductor ? CONTEXT_COST_THRESHOLD : null;
  const freshTokens =
    costFrom !== null && contextTokens !== null && contextTokens >= costFrom
      ? freshContextEstimate(
          turns,
          Boolean(conversation?.truncated) || earlier > 0,
          contextTokens,
        )
      : null;
  const costNote =
    contextTokens !== null && freshTokens !== null
      ? contextCostNote(contextTokens, freshTokens)
      : null;
  // PD-12: the popover nudges a conductor to hand work off before its
  // process compacts; past FE-178's threshold the cost note follows it.
  const contextNote =
    conductor &&
    contextTokens !== null &&
    contextTokens >= HANDOFF_NUDGE_THRESHOLD
      ? [handoffNote(contextTokens), costNote].filter(Boolean).join(" ")
      : costNote;
  const dismissedAt = useContextCost((state) => state.dismissed[id]);
  const dismissCost = useContextCost((state) => state.dismiss);
  /** A model picked in a long conductor conversation, until confirmed. */
  type SwitchAsk = { next: Partial<ComposerSettings>; tokens: number };
  const [switchAsk, setSwitchAsk] = useState<SwitchAsk | null>(null);
  const applySettings = (next: Partial<ComposerSettings>) => {
    writeDraftSettings(id, next);
    setSettings((previous) => (previous ? { ...previous, ...next } : previous));
  };
  const pickSettings = (next: Partial<ComposerSettings>) => {
    if (
      conductor &&
      settings &&
      next.model !== undefined &&
      next.model !== settings.model &&
      contextTokens !== null &&
      contextTokens > MODEL_SWITCH_THRESHOLD
    ) {
      setSwitchAsk({ next, tokens: contextTokens });
      return;
    }
    applySettings(next);
  };

  /**
   * The agent a `switchAgent` just moved the thread to, until a read of the
   * thread says so: the composer counts the thread as on it meanwhile.
   *
   * NOTE: Without it, a message sent before that read would read as one more
   * handoff, as the picked model is still another agent's than the read's.
   */
  const [switchedTo, setSwitchedTo] = useState<ConversationAgent | null>(null);
  // Caught up: dropped while rendering, as the read lands.
  if (switchedTo && agent === switchedTo) setSwitchedTo(null);

  /**
   * The message continues the thread on the picked model's agent IN PLACE
   * (`switchAgent`): a new native session joins it, the chat stays on this
   * page, and a Context handoff divider marks where.
   */
  const handoff = async ({
    text,
    attachments,
    names,
  }: {
    text: string;
    attachments: OutgoingAttachment[];
    names: { name: string; image: boolean; size?: number }[];
  }): Promise<boolean> => {
    const surface = window.desktop?.conversation;
    if (!project || !surface || !settings) return false;
    setActionError(null);
    const to = agentOfModel(settings.model);
    // NOTE: Main refuses a switch while the newest session runs a turn; said
    // here before anything is sent, and the message stays in the composer.
    if (running) {
      setActionError(
        `${label} is still working. Stop it or wait for its turn to end, then send to hand off to ${AGENT_LABELS[to]}.`,
      );
      return false;
    }
    const key = `s${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setSent((previous) => [
      ...previous,
      {
        key,
        text,
        since: lastUser,
        attachments: names.map((entry) => ({
          name: entry.name,
          mediaType: entry.image ? "image/*" : "text/plain",
          path: null,
          ...(entry.size === undefined ? {} : { size: entry.size }),
        })),
        expect:
          previous.filter((e) => e.expect !== null && !landed(e)).length + 1,
      },
    ]);
    atBottom.current = true;
    requestAnimationFrame(() => toBottom(true));
    try {
      // NOTE: No auto-continue to turn off: an opt-in left on the session
      // the thread moves on from is not the thread's any more (main).
      await surface.switchAgent(project, id, {
        model: settings.model,
        effort: settings.effort,
        fast: settings.fast,
        permission: settings.permission,
        text,
        attachments,
      });
      setSwitchedTo(to);
      clearDraftSettings(id);
      // NOTE: The new session's first Codex or OpenCode events may have come
      // under its own id, before the thread knew it: read the thread and its
      // engine again rather than wait for the next event.
      resync();
      return true;
    } catch (caught) {
      setSent((previous) => previous.filter((entry) => entry.key !== key));
      setActionError(
        ipcMessage(caught, `Could not hand off to ${AGENT_LABELS[to]}.`),
      );
      return false;
    }
  };
  // Old <-> new, as the handoffs to a NEW conversation recorded them (an
  // older app's): read again as turns land.
  // NOTE: An in-place handoff (`thread`) is drawn by its marker turn among
  // the thread's turns, never as a link to a chat of its own.
  const links = useHandoffLinks(project, id, turns.length);
  const dayBreaks = useDayBreaks(project, id, turns);

  const stop = () => {
    if (!project) return;
    void window.desktop?.conversation
      .stop(project, id)
      .catch((caught: unknown) =>
        setActionError(ipcMessage(caught, "Could not stop.")),
      );
  };

  /**
   * Takes queued messages out: dropped, or back to the composer.
   *
   * NOTE: One may go to the CLI meanwhile, so only what main says it removed
   * leaves.
   */
  const unqueue = async (
    keys: string[],
    take: () => Promise<string[]>,
  ): Promise<void> => {
    for (const key of keys) taking.current.add(key);
    try {
      const gone = new Set(await take());
      setSent((previous) => previous.filter((entry) => !gone.has(entry.key)));
    } finally {
      for (const key of keys) taking.current.delete(key);
      release();
    }
  };

  const clearQueue = () => {
    const surface = window.desktop?.conversation;
    if (!project || !surface) return;
    const keys = [...held];
    void unqueue(keys, async () =>
      (await surface.clearQueue(project, id)) ? keys : [],
    ).catch((caught: unknown) =>
      setActionError(ipcMessage(caught, "Could not clear the queue.")),
    );
  };

  const removeQueued = (key: string) => {
    const surface = window.desktop?.conversation;
    if (!project || !surface) return;
    void unqueue([key], async () =>
      (await surface.removeQueued(project, id, key)) ? [key] : [],
    ).catch((caught: unknown) =>
      setActionError(ipcMessage(caught, "Could not remove it.")),
    );
  };

  /** Back to the composer to be edited; sent again, it queues again (D3). */
  const editQueued = (key: string) => {
    const surface = window.desktop?.conversation;
    if (!project || !surface) return;
    void unqueue([key], async () => {
      const taken = await surface.takeQueued(project, id, key);
      if (!taken) return [];
      composer.current?.restore(unqueued(taken));
      return [key];
    }).catch((caught: unknown) =>
      setActionError(ipcMessage(caught, "Could not edit it.")),
    );
  };

  const resumeQueue = () => {
    if (!project) return;
    void window.desktop?.conversation
      .resumeQueue(project, id)
      .catch((caught: unknown) =>
        setActionError(ipcMessage(caught, "Could not resume.")),
      );
  };

  const queueSend = (
    typed: string,
    attachments: OutgoingAttachment[],
    names: { name: string; image: boolean; size?: number }[],
  ) => send(typed, attachments, names, "queue");

  const steerQueued = (key: string) => {
    const surface = window.desktop?.conversation;
    if (!project || !surface) return;
    void surface
      .steerQueued(project, id, key)
      .catch((caught: unknown) =>
        setActionError(ipcMessage(caught, "Could not steer.")),
      );
  };
  const steerQueuedRef = useRef(steerQueued);
  const queueRef = useRef(queue);
  useLayoutEffect(() => {
    steerQueuedRef.current = steerQueued;
    queueRef.current = queue;
  });

  const _session: AgentSession = listed ?? {
    id,
    agent: agent ?? "claude",
    title: "",
    cliTitle: "",
    updatedAt: new Date().toISOString(),
    pinnedAt: null,
    conductor: null,
    working: false,
    card: null,
    subagents: [],
    background: { running: 0, total: 0 },
  };

  // ─── Drawing ──────────────────────────────────────────────────────────────
  const firstPrompt = shown.find((turn) => turn.role === "user");
  const promptTitle =
    firstPrompt?.role === "user"
      ? firstLine(
          mentionsAsNames(
            withoutAttachmentPlaceholders(
              firstPrompt.text,
              firstPrompt.attachments,
            ),
          ),
        ) || imageAttachmentsTitle(firstPrompt.attachments.length)
      : "";
  // NOTE: A conductor's chat goes by the conductor's name, not the session's:
  // drawn before the leads are read, it flashed one and then the other.
  const titleKnown = Boolean(asWorker?.task.title) || placeKnown;
  const title =
    asWorker?.task.title ||
    conductor?.name ||
    listed?.title ||
    promptTitle ||
    `${label} conversation`;

  // What the user last sent, from the turns as drawn: a note Lanework sends
  // (a conductor's `<lanework_sessions>` report) is not a prompt, and taking
  // its time would hide the session that ended just before it.
  const lastPromptAt =
    [...shown].reverse().find((turn) => turn.role === "user")?.at ?? null;
  const last = shown[shown.length - 1];
  const lastOpen = last?.role === "assistant" && last.open ? last : null;
  // What waits on the user, drawn in the composer's place, not the turn: a
  // question (AskUserQuestion) or a tool's permission, as the CLI asks both
  // at its own prompt.
  // FE-244/D11: the Assistant's own question folds into its strip when left
  // long; what is docked here is what the card stack draws.
  const dock = useAssistantDock({
    enabled: Boolean(conductor?.assistant),
    project,
    conversation: id,
    requests: permissions,
    turns,
  });
  const asking = dock.docked;
  const dockedIds = new Set(asking.map((request) => request.id));
  const dockRef = useRef<HTMLDivElement>(null);
  const flashed = dock.flash > 0;
  useEffect(() => {
    if (flashed) dockRef.current?.scrollIntoView({ block: "nearest" });
  }, [flashed]);
  // Streamed text before the turn has a line of its own.
  const stream: AssistantTurn | null =
    !lastOpen && delta
      ? {
          role: "assistant",
          id: "__stream",
          blocks: [],
          model: null,
          usage: null,
          at: new Date().toISOString(),
          endedAt: null,
          open: true,
        }
      : null;
  // At work on what is drawn: the turn says so itself, on one row that stays
  // put from call to call. Not while it waits, on the user or on a retry.
  const retrying = engine.state === "running" && Boolean(engine.retry);
  const live = working && !retrying && permissions.length === 0;
  // A turn on its way with nothing drawn for it yet: the chat says it is
  // working rather than standing blank.
  const thinking =
    working &&
    !delta &&
    (retrying || !lastOpen?.blocks.length) &&
    waiting.length === 0 &&
    permissions.length === 0;
  // Docked, the Sessions panel takes its width from the header and the chat
  // rather than covering them (FE-128). Beside an open side panel it floats
  // over the chat instead, and takes none.
  const dockedPx =
    !embedded && project && sessionsPanel.open && !sidePaneOpen
      ? sessionsPanel.width
      : 0;

  // Notices stacked in the composer's ear above any queued messages.
  const leadRows: NoticeItem[] = [];
  if (untrusted && trustAgent)
    leadRows.push({
      key: "trust",
      level: "warning",
      node: (
        <TrustNotice
          agent={trustAgent}
          trusting={trusting}
          onTrust={() => setTrustAsk({ agent: trustAgent, on: true })}
        />
      ),
    });
  // FE-276: macOS refused dictation the microphone.
  if (microphoneDenied)
    leadRows.push({
      key: "microphone",
      level: "warning",
      node: <MicrophoneRow />,
    });
  if (outdated && conversation?.agent)
    leadRows.push({
      key: "outdated",
      level: "warning",
      node: <OutdatedNotice agent={conversation.agent} />,
    });
  // BE-31: a conductor on OpenCode cannot lead a run, so a proposal it wrote
  // anyway draws no card; say so instead of letting it vanish.
  if (
    conductorId &&
    agent &&
    !canLead(agent) &&
    last?.role === "assistant" &&
    !last.open &&
    new RegExp(PROPOSAL_TAG.source).test(turnText(last))
  ) {
    const proposalNote =
      "A conductor on OpenCode can't lead a run, so this proposal has no card. Ask it to start sessions instead, or switch the conductor to Claude, Codex or Antigravity.";
    leadRows.push({
      key: "proposal",
      level: "danger",
      node: (
        <div role="status" className="flex h-6 items-center gap-2">
          <HugeiconsIcon
            icon={Alert02Icon}
            className="text-tone-rose size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <Tooltip>
            <TooltipTrigger
              render={<span className="min-w-0 flex-1 truncate" />}
            >
              {proposalNote}
            </TooltipTrigger>
            <TooltipContent side="bottom" className="text-pretty">
              {proposalNote}
            </TooltipContent>
          </Tooltip>
        </div>
      ),
    });
  }
  if (
    conversation &&
    turns.length > 0 &&
    costNote &&
    contextTokens !== null &&
    freshTokens !== null &&
    !readOnly &&
    !working &&
    !stream &&
    waiting.length === 0 &&
    costNoticeDue(contextTokens, dismissedAt, costFrom ?? undefined)
  )
    leadRows.push({
      key: "cost",
      level: "info",
      node: (
        <ContextCostNotice
          tokens={contextTokens}
          fresh={freshTokens}
          note={costNote}
          busy={wrap.busy}
          onWrap={wrap.start}
          onDismiss={() => dismissCost(id, contextTokens)}
        />
      ),
    });

  const pageRef = useRef<HTMLElement>(null);
  const stopRef = useRef(stop);
  const jumpRef = useRef(jump);
  const runningRef = useRef(running);
  useLayoutEffect(() => {
    stopRef.current = stop;
    jumpRef.current = jump;
    runningRef.current = running;
  });

  // FE-261: Esc stops a running turn when the composer is empty or focus is
  // outside an editable field; Mod+Up / Mod+Down jump between prompts.
  useEffect(() => {
    const isEditable = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    };
    const canActInField = (target: EventTarget | null): boolean => {
      if (!isEditable(target)) return true;
      if (!(target instanceof Element)) return false;
      const box = target.closest("[data-composer]");
      if (!box || !pageRef.current?.contains(box)) return false;
      return box.getAttribute("data-composer-empty") === "true";
    };
    const OPEN_POPUP_SELECTOR =
      '[data-slot="select-content"][data-open], [data-slot="popover-content"][data-open], [data-slot="dropdown-menu-content"][data-open], [role="listbox"][data-open], [role="menu"][data-open], [role="dialog"][data-open], [role="alertdialog"][data-open]';
    const inScope = (target: EventTarget | null): boolean => {
      const el = target instanceof Element ? target : null;
      if (el?.closest(".xterm")) return false;
      if (
        el?.closest(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
        )
      )
        return false;
      if (document.querySelector(OPEN_POPUP_SELECTOR)) return false;
      if (embedded) {
        return Boolean(el && pageRef.current?.contains(el));
      }
      if (el?.closest('[data-testid="side-pane"]')) return false;
      return true;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const target = event.target ?? document.activeElement;
      if (!inScope(target)) return;

      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key === "Enter" &&
        runningRef.current
      ) {
        const firstQueued = queueRef.current[0];
        if (!firstQueued) return;
        event.preventDefault();
        steerQueuedRef.current(firstQueued.id);
        return;
      }

      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        findRef.current?.open();
        return;
      }

      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "g" &&
        findRef.current?.isOpen()
      ) {
        event.preventDefault();
        findRef.current.step(event.shiftKey ? -1 : 1);
        return;
      }

      if (
        event.key === "Escape" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        if (findRef.current?.isOpen()) {
          event.preventDefault();
          findRef.current.close();
          return;
        }
        if (islandConsumedEscape.has(event)) return;
        if (!runningRef.current || !canActInField(target)) return;
        event.preventDefault();
        stopRef.current();
        return;
      }

      if (
        (event.key === "ArrowUp" || event.key === "ArrowDown") &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        if (!canActInField(target)) return;
        const list = entriesRef.current;
        if (list.length === 0) return;
        const cur = currentRef.current;
        const idx = cur ? list.findIndex((entry) => entry.id === cur) : -1;
        const nextIdx =
          event.key === "ArrowUp"
            ? idx > 0
              ? idx - 1
              : idx === 0
                ? 0
                : list.length - 1
            : idx >= 0 && idx < list.length - 1
              ? idx + 1
              : idx === list.length - 1
                ? list.length - 1
                : 0;
        const entry = list[nextIdx];
        if (!entry) return;
        event.preventDefault();
        jumpRef.current(entry.id);
        setCurrent(entry.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [embedded]);

  return (
    <TooltipProvider delay={200}>
      <section
        ref={pageRef}
        aria-label={titleKnown ? `${label} — ${title}` : label}
        // The positioning box of the Sessions panel: docked, it runs the
        // section's full height, header included (FE-128). Floating, it
        // stops above the foot.
        data-chat-foot-root=""
        className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
      >
        {!embedded && (
          <header
            data-slot="conversation-header"
            style={{ marginRight: dockedPx }}
            className={cn(
              "window-drag-region flex h-11 min-w-0 shrink-0 items-center gap-2.5 px-5",
              DOCK_EASE,
            )}
          >
            {/* A worker's way back to its lead's conversation: Back, its
              title only in the tooltip, so the worker's own name has the
              bar. */}
            {asWorker && (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={openLead}
                        aria-label={`Back to the lead: ${leadTitle ?? "its conversation"}`}
                        className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1 text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors"
                      />
                    }
                  >
                    <HugeiconsIcon
                      icon={ArrowLeft01Icon}
                      className="size-3.5 shrink-0"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    Back
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {`Back to the lead: ${leadTitle ?? "its conversation"}`}
                  </TooltipContent>
                </Tooltip>
                <span
                  aria-hidden="true"
                  className="bg-border h-3.5 w-px shrink-0"
                />
              </>
            )}
            {/* A breadcrumb (FE-144): the tabs above say which session, this
              says where it sits. A worker has Back to its lead instead. */}
            {!asWorker && placeKnown && (
              <>
                {/* Where it sits in the rail: a conductor's own chat under
                  Conductors, any other under Sessions. The Assistant is a
                  row of Project itself (FE-206): no parent to name. */}
                {!conductor?.assistant && (
                  <>
                    <span className="text-muted-foreground shrink-0 text-[length:calc(14px*var(--lw-font-scale,1))] leading-5">
                      {conductor || launcher ? "Conductors" : "Sessions"}
                    </span>
                    <span
                      aria-hidden="true"
                      className="text-muted-foreground/60 shrink-0 text-[length:calc(14px*var(--lw-font-scale,1))] leading-5"
                    >
                      /
                    </span>
                  </>
                )}
                {/* NOTE: A session a conductor started (FE-128) is hidden from
                  the rail: its conductor is the way back, so it is a step of
                  the breadcrumb, not a dead end under Sessions. */}
                {launcher && (
                  <>
                    <Link
                      to="/w/$slug/conductors/$lead"
                      params={{ slug, lead: launcher.id }}
                      className="text-muted-foreground hover:text-foreground flex min-w-0 shrink items-center gap-1.5 text-[length:calc(14px*var(--lw-font-scale,1))] leading-5 transition-colors"
                    >
                      <ConductorMark
                        lead={launcher}
                        className="size-3.5 shrink-0"
                        strokeWidth={1.5}
                      />
                      <span className="truncate">{launcher.name}</span>
                    </Link>
                    <span
                      aria-hidden="true"
                      className="text-muted-foreground/60 shrink-0 text-[length:calc(14px*var(--lw-font-scale,1))] leading-5"
                    >
                      /
                    </span>
                  </>
                )}
              </>
            )}
            {!titleKnown ? (
              <Skeleton className="size-3.5 shrink-0" />
            ) : working ? (
              <span role="img" aria-label="Working" className={TITLE_MARK}>
                <OrbitSpinner className="text-foreground size-3.5" />
              </span>
            ) : conductor ? (
              <span className={TITLE_MARK}>
                <ConductorMark
                  lead={conductor}
                  className="size-3.5"
                  strokeWidth={1.5}
                />
              </span>
            ) : (
              displayAgent && (
                <span className={TITLE_MARK}>
                  <AgentMark kind={displayAgent} className="size-3.5" />
                </span>
              )
            )}
            {titleKnown ? (
              <h1
                className={cn(
                  "min-w-0 truncate text-[length:calc(14px*var(--lw-font-scale,1))] leading-5 font-semibold",
                  working && "text-shimmer",
                )}
              >
                {maskText(title)}
              </h1>
            ) : (
              <Skeleton className="h-4 w-40 shrink-0 rounded" />
            )}
            <span className="ml-auto" />
            {/* A conductor's own sessions (FE-128): hidden from the rail, so
              its chat is where they are found, in a panel beside it. */}
            {project && (
              <ConductorSessionsToggle
                project={project}
                conductor={conductor?.id ?? null}
                chat={sessionsChat}
                open={sessionsPanel.open}
                onOpenChange={sessionsPanel.setOpen}
              />
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={
                      sidePaneTabs > 0
                        ? `Toggle side panel, ${sidePaneTabs} ${sidePaneTabs === 1 ? "tab" : "tabs"} open`
                        : "Toggle side panel"
                    }
                    aria-pressed={sidePaneOpen}
                    data-testid="conversation-side-pane-toggle"
                    onClick={toggleSidePane}
                    // The same ground as the Sessions toggle beside it.
                    className="text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground aria-pressed:bg-foreground/[0.06] aria-pressed:text-foreground relative grid size-7 shrink-0 place-items-center rounded-md transition-colors"
                  />
                }
              >
                <HugeiconsIcon
                  icon={SidebarRight01Icon}
                  className="size-4"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
                <ToggleCount count={sidePaneTabs} testId="side-pane-count" />
              </TooltipTrigger>
              <TooltipContent side="bottom">Toggle side panel</TooltipContent>
            </Tooltip>
          </header>
        )}

        <div className="relative flex min-h-0 flex-1">
          <div
            // Docked, the Sessions panel takes its width from the chat
            // rather than covering it (FE-128).
            style={{ marginRight: dockedPx }}
            className={cn(
              "relative flex min-h-0 min-w-0 flex-1 flex-col",
              DOCK_EASE,
            )}
          >
            <div
              className="relative min-h-0 flex-1"
              style={look ? bubbleStyle(look) : undefined}
            >
              <div
                ref={scroller}
                onScroll={onScroll}
                className="h-full scroll-pb-[var(--chat-foot,0px)] overflow-y-auto [overflow-anchor:none]"
              >
                <div
                  ref={content}
                  className={cn(
                    "mx-auto flex w-full max-w-[920px] min-w-0 flex-col",
                    embedded ? "px-5 pt-4 pb-8" : "px-10 pt-6 pb-10",
                    // FE-213: a messenger's turns sit closer.
                    messenger ? "gap-2" : "gap-6",
                  )}
                >
                  {/* Only once every page is in: before that, its start is
                      only further up. */}
                  {conversation?.truncated && earlier === 0 && (
                    <Alert variant="warning">
                      <AlertDescription>
                        This conversation is longer than one read takes: its
                        start is not shown.
                      </AlertDescription>
                    </Alert>
                  )}
                  {!conversation ? (
                    error ? (
                      <Empty className="py-16">
                        <EmptyHeader>
                          <EmptyMedia variant="icon">
                            <HugeiconsIcon
                              icon={Alert02Icon}
                              strokeWidth={1.8}
                            />
                          </EmptyMedia>
                          <EmptyTitle>
                            Could not open this conversation
                          </EmptyTitle>
                          <EmptyDescription>{error}</EmptyDescription>
                        </EmptyHeader>
                      </Empty>
                    ) : (
                      <ConversationSkeleton label="Reading the conversation" />
                    )
                  ) : turns.length === 0 &&
                    waiting.length === 0 &&
                    !stream &&
                    !thinking ? (
                    <Empty className="py-16">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <HugeiconsIcon
                            icon={MessageMultiple01Icon}
                            strokeWidth={1.8}
                          />
                        </EmptyMedia>
                        <EmptyTitle>Nothing said yet</EmptyTitle>
                        <EmptyDescription>
                          Write the first message below.
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <ConductorNames.Provider value={conductorNames}>
                      <ConductorOpener.Provider value={openConductor}>
                        <QuoteOpener.Provider value={openQuote}>
                          <MessengerContext.Provider value={messenger}>
                            <FileOpenerProvider
                              slug={slug}
                              project={project}
                              conversation={id}
                            >
                              {links.from && !links.from.thread && project && (
                                <HandoffLine
                                  slug={slug}
                                  project={project}
                                  handoff={links.from}
                                  side="from"
                                />
                              )}
                              {canLoadEarlier && (
                                <div className="flex w-full min-w-0 items-center gap-3">
                                  <span
                                    aria-hidden="true"
                                    className="bg-border h-px flex-1"
                                  />
                                  <button
                                    type="button"
                                    onClick={loadEarlier}
                                    disabled={loadingEarlier}
                                    aria-busy={loadingEarlier}
                                    className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 flex h-6 shrink-0 items-center rounded-md px-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-60 motion-reduce:transition-none"
                                  >
                                    {loadingEarlier
                                      ? "Loading earlier turns…"
                                      : "Load earlier turns"}
                                  </button>
                                  <span
                                    aria-hidden="true"
                                    className="bg-border h-px flex-1"
                                  />
                                </div>
                              )}
                              {rows.map((row) => {
                                const first =
                                  row.kind === "turn" ? row.turn : row.turns[0];
                                if (!first) return null;
                                const placed =
                                  row.kind === "turn" ? [row.turn] : row.turns;
                                return (
                                  <Fragment key={first.id}>
                                    {messenger
                                      ? newDay(
                                          visible[row.index - 1]?.at ?? null,
                                          first.at,
                                        ) && <MessengerDay at={first.at} />
                                      : dayBreaks.has(first.id) &&
                                        visible[row.index]?.role === "user" && (
                                          <DayDivider at={first.at} />
                                        )}
                                    {row.kind === "peers" ? (
                                      <PeerBlock
                                        turns={row.turns}
                                        slug={slug}
                                        compacted={
                                          firstShown + row.index <
                                          compactedBefore
                                        }
                                      />
                                    ) : (
                                      <TurnView
                                        turn={row.turn}
                                        delta={
                                          row.turn === lastOpen ? delta : ""
                                        }
                                        live={live && row.turn === lastOpen}
                                        since={
                                          row.turn === lastOpen
                                            ? lastPromptAt
                                            : null
                                        }
                                        slug={slug}
                                        conversation={id}
                                        handlers={handlers}
                                        forking={forking}
                                        anchor={anchor}
                                        compacted={
                                          firstShown + row.index <
                                          compactedBefore
                                        }
                                      />
                                    )}
                                    {placed.map((turn) => (
                                      <RunsAfterTurn
                                        key={turn.id}
                                        slug={slug}
                                        orchestration={orchestration}
                                        placed={runsInPlace.get(turn.id)}
                                      />
                                    ))}
                                  </Fragment>
                                );
                              })}
                              {stream && (
                                <TurnView
                                  turn={stream}
                                  delta={delta}
                                  slug={slug}
                                  conversation={id}
                                  handlers={handlers}
                                  forking={forking}
                                />
                              )}
                              {waiting.map((entry) => (
                                <UserBubble
                                  key={entry.key}
                                  text={orchestrationText(entry.text)}
                                  attachments={entry.attachments}
                                  time={null}
                                  pending="Sending…"
                                />
                              ))}
                              {project &&
                                links.to
                                  .filter((entry) => !entry.thread)
                                  .map((entry) => (
                                    <HandoffLine
                                      key={`${entry.to.conversation}:${entry.at}`}
                                      slug={slug}
                                      project={project}
                                      handoff={entry}
                                      side="to"
                                    />
                                  ))}
                              {thinking &&
                              messenger &&
                              !(engine.state === "running" && engine.retry) ? (
                                <TypingBubble
                                  mark={messenger.mark}
                                  label={`${conductor?.name ?? label} is typing`}
                                />
                              ) : (
                                thinking && (
                                  <WorkingLine
                                    label={
                                      engine.state === "starting"
                                        ? `Starting ${label}…`
                                        : "Working"
                                    }
                                    since={lastPromptAt}
                                    retry={
                                      engine.state === "running"
                                        ? engine.retry
                                        : undefined
                                    }
                                    agent={label}
                                  />
                                )
                              )}
                              <OrchestrationPanel
                                slug={slug}
                                orchestration={earlierRuns.panel}
                              />
                            </FileOpenerProvider>
                          </MessengerContext.Provider>
                        </QuoteOpener.Provider>
                      </ConductorOpener.Provider>
                    </ConductorNames.Provider>
                  )}
                </div>
                <div
                  ref={footSpace}
                  aria-hidden="true"
                  className={FOOT_SPACE}
                />
              </div>

              <TocRail entries={entries} current={current} onJump={jump} />

              <ConversationFind
                ref={findRef}
                project={project}
                conversationId={id}
                turns={shown}
                earlier={earlier}
                scrollerRef={scroller}
                contentRef={content}
                onRevealTurn={revealFindTurn}
                onScrollToMatch={leaveEnd}
              />

              {showDown && (
                <button
                  type="button"
                  aria-label="Scroll to the end"
                  onClick={() => {
                    atBottom.current = true;
                    toBottom(true);
                  }}
                  className="bg-popover text-muted-foreground hover:text-foreground ring-foreground/10 absolute bottom-[calc(var(--chat-foot,0px)+0.75rem)] left-1/2 z-10 flex size-7 -translate-x-1/2 items-center justify-center rounded-full shadow-md ring-1 transition-colors"
                >
                  <HugeiconsIcon
                    icon={ArrowDown02Icon}
                    className="size-4"
                    strokeWidth={2}
                  />
                </button>
              )}
            </div>

            <FloatingFoot
              // The composer has a row of its own under its box.
              cover={
                project && settings && !readOnly && !asking.length
                  ? "h-15"
                  : "h-6"
              }
              className={cn(
                "gap-1.5",
                embedded && readOnly ? FOOT_BAR_PANE.className : "px-8 pb-2",
              )}
            >
              {(actionError || engine.state === "error") && (
                <p
                  role="alert"
                  className="bg-background text-destructive rounded-md px-1 text-xs"
                >
                  {actionError ??
                    (engine.state === "error" ? engine.message : null)}
                </p>
              )}
              {trustError && (
                <p
                  role="alert"
                  className="bg-background text-destructive rounded-md px-1 text-xs"
                >
                  {trustError}
                </p>
              )}
              <TrustDialog
                ask={trustAsk}
                folder={trust?.folder ?? null}
                onClose={() => setTrustAsk(null)}
                onConfirm={(request) => {
                  setTrustAsk(null);
                  void setTrust(request.agent, request.on);
                }}
              />
              {project && (
                <JobCapsules
                  slug={slug}
                  project={project}
                  session={listed}
                  since={lastPromptAt}
                  conductor={conductorId}
                />
              )}
              {/* A conductor's session chains (FE-180): where each stands,
                    and the check waiting on the user's approval. */}
              {project && conductor && (
                <ConductorChains
                  slug={slug}
                  project={project}
                  conversation={id}
                  conductorName={conductor.name || "The conductor"}
                />
              )}
              {/* NOTE: Claude's question stands where the prompt is typed, the
              way the CLI asks it at its own prompt. The composer stays
              mounted under it — hidden, not unmounted — so a draft
              survives. */}
              {/* A proposal waiting for Approve stands here too, above the
              prompt, so it is never scrolled away (FE-95). */}
              {awaiting && !readOnly && (
                <div className="bg-background max-h-[50vh] overflow-y-auto rounded-2xl shadow-xs">
                  <AwaitingProposal
                    orchestration={orchestration}
                    proposal={awaiting}
                  />
                </div>
              )}
              {/* What waits on the user anywhere in the project, in the
                    Assistant's chat, where its own permission cards stand. */}
              {!readOnly && project && conductor?.assistant && (
                <AssistantStrip
                  project={project}
                  slug={slug}
                  conversation={id}
                  docked={dockedIds}
                  onReveal={dock.reveal}
                />
              )}
              {!readOnly && (
                <div
                  ref={dockRef}
                  className={cn(
                    "rounded-xl transition-shadow motion-reduce:transition-none",
                    dock.flash > 0 && "ring-accent-brand/50 ring-2",
                  )}
                >
                  <PermissionStack
                    requests={asking}
                    agent={label}
                    onAnswer={answer}
                    project={project}
                    conductor={conductorId}
                    conversation={id}
                  />
                </div>
              )}
              {asWorker && (
                <WorkerNotice
                  onOpenLead={openLead}
                  agent={agent}
                  model={facts?.model ?? null}
                />
              )}
              {!asWorker && managed && (
                <ManagedNotice
                  slug={slug}
                  conductor={launcher}
                  agent={agent}
                  model={facts?.model ?? null}
                />
              )}
              {project && settings && !readOnly && (
                <SelectionActions
                  root={content}
                  onAsk={(text, question) => {
                    const quote = quoteOf(text, "mention");
                    if (quote)
                      void send(`${quoteBlock([quote])}${question}`, [], []);
                  }}
                  onMention={(text) => composer.current?.quote(text, "mention")}
                />
              )}
              {project && settings && !readOnly && (
                <div className={asking.length ? "hidden" : "flex flex-col"}>
                  <MessageQueue
                    bareLead={leadRows.length > 1}
                    lead={
                      leadRows.length > 0 ? (
                        <NoticeStack notices={leadRows} />
                      ) : undefined
                    }
                    queue={queue}
                    paused={paused}
                    onEdit={editQueued}
                    onRemove={removeQueued}
                    onSteer={working ? steerQueued : undefined}
                    onResume={resumeQueue}
                    onClear={clearQueue}
                  />
                  {project && mentions && (
                    <MentionDots
                      project={project}
                      leads={mentionLeads}
                      onDots={setMentionDots}
                    />
                  )}
                  <Composer
                    ref={composer}
                    earAbove={leadRows.length > 0 || queue.length > 0}
                    microphoneEarAbove
                    slug={slug}
                    draftKey={id}
                    corner={
                      <ContextButton
                        facts={facts}
                        compactAt={
                          engine.state !== "terminal"
                            ? engine.compactAt
                            : undefined
                        }
                        conductor={conductorId !== null}
                        costNote={contextNote}
                        project={project}
                        conversation={id}
                        dialogOpen={contextDialogOpen}
                        onDialogOpenChange={setContextDialogOpen}
                        footer={
                          conductorId ? (
                            <SessionsRollup
                              project={project}
                              conductor={conductorId}
                            />
                          ) : null
                        }
                      />
                    }
                    project={project}
                    agent={switchedTo ?? agent}
                    conversation={id}
                    onHandoff={handoff}
                    settings={settings}
                    onSettings={pickSettings}
                    working={running}
                    suspended={asking.length > 0}
                    queued={queue.length}
                    onSend={send}
                    onQueue={queueSend}
                    // OpenCode never leads (FE-105/D5): `/orchestrate` goes as typed.
                    onOrchestrate={canLead(agent) ? orchestrate : undefined}
                    onClear={clearing.onClear}
                    onWrap={conductor ? wrap.start : undefined}
                    onMcp={mcp.onMcp}
                    onContext={
                      facts?.model
                        ? () => setContextDialogOpen(true)
                        : undefined
                    }
                    mentions={mentions}
                    onStop={stop}
                    onEditLastQueued={() => {
                      // A queued repair has nothing typed to give back (FE-91).
                      const last = [...queue]
                        .reverse()
                        .find(
                          (item) => readEnvelope(item.text)?.kind !== "repair",
                        );
                      if (last) editQueued(last.id);
                    }}
                  />
                  {clearing.dialog}
                  {mcp.dialog}
                  {wrap.dialog}
                  <ModelSwitchDialog
                    tokens={switchAsk?.tokens ?? null}
                    onCancel={() => setSwitchAsk(null)}
                    onSwitch={() => {
                      if (switchAsk) applySettings(switchAsk.next);
                      setSwitchAsk(null);
                    }}
                  />
                </div>
              )}
            </FloatingFoot>
          </div>
        </div>
        {!embedded && project && (
          // Its files open in Files, as the chat's file badges do. A chat
          // that is no conductor's gets the panel too, with its own
          // details only.
          <FileOpenerProvider slug={slug} project={project} conversation={id}>
            <ConductorSessionsPanel
              project={project}
              slug={slug}
              conductor={conductor?.id ?? null}
              chat={sessionsChat}
              sessionId={id}
              state={sessionsPanel}
              floating={sidePaneOpen}
              self={conductorSelf}
              needsYou={
                conductor?.assistant && (
                  <PanelSection label="Assistant">
                    <AssistantNeedsYou
                      project={project}
                      slug={slug}
                      frame={(count, rows) => (
                        <PanelGroup
                          icon={InboxIcon}
                          label="Needs you"
                          count={count}
                          live={count > 0}
                        >
                          {rows}
                        </PanelGroup>
                      )}
                    />
                    {/* What was done since the user last looked (FE-206),
                        its own group: not a kind of Needs you. */}
                    <AssistantUpdates
                      project={project}
                      slug={slug}
                      frame={(count, rows) => (
                        <PanelGroup
                          icon={Clock01Icon}
                          label="Updates"
                          count={count}
                        >
                          {rows}
                        </PanelGroup>
                      )}
                    />
                  </PanelSection>
                )
              }
              routines={
                conductor && (
                  <ConductorRoutines
                    slug={slug}
                    conductor={{
                      id: conductor.id,
                      name: conductor.name,
                      assistant: Boolean(conductor.assistant),
                    }}
                  />
                )
              }
              runs={
                conductor && (
                  <LeadRuns
                    slug={slug}
                    orchestration={earlierRuns.lead}
                    frame={(count, rows) => (
                      <>
                        <PanelGroup
                          icon={Flowchart01Icon}
                          label="Runs"
                          count={count}
                          // LeadRuns counts "N running" while one runs, else
                          // a number.
                          live={typeof count === "string"}
                        >
                          {rows}
                        </PanelGroup>
                      </>
                    )}
                  />
                )
              }
            />
          </FileOpenerProvider>
        )}
      </section>
    </TooltipProvider>
  );
}

/**
 * The untrusted-folder notice, the top row of the tab on the composer. The
 * whole row opens the trust dialog; its full text is in a tooltip.
 */
function TrustNotice({
  agent,
  trusting,
  onTrust,
}: {
  agent: "claude" | "codex";
  trusting: string | null;
  onTrust: () => void;
}) {
  const text =
    agent === "claude"
      ? "This chat runs without the project’s .claude settings, because Claude Code doesn’t trust this folder."
      : "This chat runs without the project’s .codex config and AGENTS.md, because Codex doesn’t trust this folder.";
  return (
    <div role="status" className="w-full">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              disabled={trusting !== null}
              onClick={onTrust}
              className="hover:text-foreground focus-visible:outline-ring flex h-6 w-full items-center gap-2 rounded-sm text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 disabled:pointer-events-none disabled:opacity-50"
            />
          }
        >
          <HugeiconsIcon
            icon={SecurityCheckIcon}
            className="text-tone-amber size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">{text}</span>
          {trusting === agent && <span className="shrink-0">Trusting…</span>}
        </TooltipTrigger>
        {/* Below: above, it covers the notices the stack spreads (FE-269). */}
        <TooltipContent side="bottom" className="text-pretty">
          {text}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
