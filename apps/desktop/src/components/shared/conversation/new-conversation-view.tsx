import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { conductorSettings } from "#/../shared/conductor-prompt";
import {
  agentOfModel,
  allModels,
  type ComposerSettings,
  DEFAULT_SETTINGS,
  effortFor,
  type NewChatConfig,
  type OutgoingAttachment,
} from "#/../shared/conversation";
import { canLead, type TeamLead } from "#/../shared/orchestration";
import type { BoardCard } from "#/../shared/projects";
import { useHarnessAccounts } from "#/components/shared/agents/harness-account";
import { ConductorMark } from "#/components/shared/conductors/conductor-mark";
import { setChatAgent } from "#/components/shared/conversation/chat-agent";
import {
  Composer,
  type ComposerHandle,
  useTeamLeads,
} from "#/components/shared/conversation/composer";
import { useModels } from "#/components/shared/conversation/composer.models";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import { readProjectRoots, useProjectRoots } from "#/hooks/use-project-folders";
import { useProjectKey } from "#/hooks/use-project-key";
import { useSessionListing } from "#/hooks/use-session-listing";
import { conductorConversation, orderConductors } from "#/lib/conductors";
import {
  clearDraftSettings,
  readDraftSettings,
  writeDraftSettings,
} from "#/lib/conversation-draft";
import { ipcMessage } from "#/lib/ipc-error";
import {
  checkModelAvailability,
  newChatSettings,
} from "#/lib/new-chat-settings";
import {
  planningPrompt,
  proposalId,
  readEnvelope,
} from "#/lib/orchestration-prompt";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useBoard } from "#/stores/board";
import { ASSISTANT_HANDOFF, useHandoffInto } from "#/stores/composer-handoff";
import { withLiveContext } from "#/stores/conductor-context";
import { useHarness, useHarnessWatch } from "#/stores/harness";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { useNewChatDefaults } from "#/stores/new-chat-defaults";
import { useNewChats } from "#/stores/new-chats";
import { usePreferences } from "#/stores/preferences";
import { BoardPicks, ConductorPicks } from "./new-conversation-view.picks";
import { cardPrompt } from "./new-conversation-view-picks.utils";
import { conductorFirstTurn, startConversation } from "./start-conversation";

const ROUTE = "/_app/w/$slug/agents/chat/new" as const;

/**
 * The new-conversation page: a question over the composer, then what only
 * Lanework has to start from (FE-98): the conductors to hand it to, and the
 * board's live cards to pick up.
 *
 * The model picked picks the CLI — Claude Code, Codex or OpenCode — so the
 * page names no agent until then. Sending starts the user's own `claude`,
 * `codex` or `opencode` on a new conversation and opens it as a chat.
 */
export function NewConversationView() {
  const { slug } = useParams({ from: ROUTE });
  return <NewConversationPage key={slug} slug={slug} />;
}

/**
 * The page, for a project and, on a conductor's row (FE-95), that conductor:
 * then its title, its model, effort and permission, every message wrapped as
 * a conductor turn, and the conversation started as the conductor's own.
 */
export function NewConversationPage({
  slug,
  conductor: own = null,
  embedded = false,
  draftKey,
  notice,
  onStarted,
}: {
  slug: string;
  conductor?: TeamLead | null;
  embedded?: boolean;
  draftKey?: string;
  notice?: string | null;
  onStarted?: (conversationId: string, title?: string) => void;
}) {
  const project = useProjectKey(slug);
  const composer = useRef<ComposerHandle>(null);
  // A conductor picked under "Hand it to" (FE-98/D3a): this page becomes its
  // own, the draft kept. The settings before it, to go back to on unpick.
  const [handTo, setHandTo] = useState<TeamLead | null>(null);
  const before = useRef<ComposerSettings | null>(null);
  const conductor = own ?? handTo;
  // FE-215: what the Files editor handed this conductor ("Ask Assistant").
  useHandoffInto(own?.assistant ? ASSISTANT_HANDOFF : own?.id, composer);
  // FE-197: a conductor's conversation starts on the account it keeps,
  // unless picked otherwise here; a plain one on the last picked.
  const [account, setAccount] = useState<{
    lead: string;
    id: string | null;
  } | null>(null);
  const conductorAccount = conductor
    ? account?.lead === conductor.id
      ? account.id
      : (conductor.instance ?? null)
    : undefined;
  const offers = own === null && !embedded;
  const leads = useTeamLeads(project, offers);
  const sessions = useAgentSessions((state) =>
    project ? state.byProject[project] : undefined,
  );
  const started = useNewChats((state) => state.started);
  // A conductor's existing conversation is found in the listing, and so is
  // the start once it lands.
  useSessionListing(project, true);
  const board = useBoard((state) =>
    state.active?.slug === slug ? state.view : null,
  );
  const boardLoading = useBoard((state) => state.loading);
  const navigate = useNavigate();
  // NOTE: The composer mounts only once its settings are read. Anything the
  // person moved to since the page opened (a terminal) keeps the caret, or the
  // rest of what they are typing would land here.
  const [focusedAtOpen] = useState(() => document.activeElement);
  const mayTakeCaret = () => {
    const now = document.activeElement;
    return (
      now === focusedAtOpen ||
      !(now instanceof HTMLElement) ||
      !(now.isContentEditable || now.matches("input, textarea"))
    );
  };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The checkout's folder name, as the person knows the project on disk: the
  // primary folder on THIS machine when it has one (FE-132), else the cloud
  // path's, else the project's name.
  const primary = useProjectRoots(project)?.primary ?? null;
  const name = useBoard((state) => {
    const found = state.projects.find((entry) => entry.slug === slug);
    if (!found) return slug;
    const folder = primary ?? found.path;
    return folder?.split(/[\\/]/).filter(Boolean).at(-1) ?? found.name;
  });
  const effectiveDraftKey =
    draftKey ?? (own ? `conductor:${slug}:${own.id}` : `new:${slug}`);
  const [settings, setSettings] = useState<ComposerSettings | null>(null);
  const [userPickedSettings, setUserPickedSettings] = useState(() =>
    Boolean(readDraftSettings(effectiveDraftKey)),
  );
  const [resolvedNotice, setResolvedNotice] = useState<string | null>(null);
  const [newChatConfig, setNewChatConfig] = useState<NewChatConfig | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  // Keep harness defaults synced into shared/conversation.ts and read live
  // availability for newChatSettings (FE-256).
  useNewChatDefaults();
  useHarnessWatch();
  const harnessList = useHarness((state) => state.list);
  const harnessLoaded = useHarness((state) => state.loaded);
  const accounts = useHarnessAccounts();
  const enabledHarnesses = useEnabledHarnesses();
  const models = useModels();
  const hiddenModels = usePreferences((state) => state.hiddenModels);
  const shownModels = usePreferences((state) => state.shownModels);

  const installedHarnesses = useMemo(() => {
    if (!harnessLoaded) return undefined;
    const map: Record<string, boolean> = {};
    for (const entry of harnessList) {
      map[entry.agent] = Boolean(entry.path || entry.version);
    }
    return map;
  }, [harnessLoaded, harnessList]);

  // The usage strip follows the model picked: its CLI's quota.
  const model = settings?.model ?? null;
  useEffect(() => {
    if (embedded) return;
    setChatAgent(model ? agentOfModel(model) : null);
    return () => setChatAgent(null);
  }, [embedded, model]);

  useEffect(() => {
    let gone = false;
    const surface = window.desktop?.conversation;
    if (conductor) {
      void (
        surface ? surface.lastSettings() : Promise.resolve(DEFAULT_SETTINGS)
      )
        .catch(() => DEFAULT_SETTINGS)
        .then((last) => {
          if (gone) return;
          setSettings((current) => {
            if (current) return current;
            const initial = conductorSettings(last, conductor);
            const draftPatch = readDraftSettings(effectiveDraftKey);
            if (!draftPatch) return initial;
            const draftModelOk =
              draftPatch.model &&
              enabledHarnesses[agentOfModel(draftPatch.model)] !== false &&
              models.some((entry) => entry.id === draftPatch.model);
            const nextModel = draftModelOk
              ? (draftPatch.model ?? initial.model)
              : initial.model;
            return {
              ...initial,
              ...(draftPatch.fast !== undefined
                ? { fast: draftPatch.fast }
                : {}),
              ...(draftPatch.permission !== undefined
                ? { permission: draftPatch.permission }
                : {}),
              model: nextModel,
              effort: effortFor(nextModel, draftPatch.effort ?? initial.effort),
            };
          });
          setResolvedNotice(null);
        });
    } else if (project) {
      void (
        surface?.newChatConfig
          ? surface.newChatConfig(project)
          : Promise.resolve({
              remembered: null,
              projectDefault: null,
              harnesses: {},
              last: DEFAULT_SETTINGS,
            })
      )
        .catch(() => ({
          remembered: null,
          projectDefault: null,
          harnesses: {},
          last: DEFAULT_SETTINGS,
        }))
        .then((config) => {
          if (!gone) setNewChatConfig(config);
        });
    }
    return () => {
      gone = true;
    };
  }, [conductor, project, effectiveDraftKey, enabledHarnesses, models]);

  // NOTE: Only whether there are settings, never the object: this effect sets
  // a new one each time, and would run again for its own answer, forever.
  const hasSettings = settings !== null;
  useEffect(() => {
    if (conductor || !project || !newChatConfig) return;
    if (userPickedSettings && hasSettings) return;
    const availability = {
      models,
      hiddenModels,
      shownModels,
      enabledHarnesses,
      installedHarnesses,
      accounts,
    };
    const resolved = newChatSettings(newChatConfig, availability);
    const base = resolved.settings;
    const draftPatch = readDraftSettings(effectiveDraftKey);
    if (!draftPatch) {
      setSettings(base);
      setResolvedNotice(resolved.notice);
      return;
    }
    let nextModel = base.model;
    let draftNotice: string | null = resolved.notice;
    if (draftPatch.model) {
      const reason = checkModelAvailability(
        agentOfModel(draftPatch.model),
        draftPatch.model,
        availability,
      );
      if (reason === null) {
        nextModel = draftPatch.model;
        draftNotice = null;
      } else {
        draftNotice = `Draft pick skipped: ${reason}`;
      }
    }
    setSettings({
      ...base,
      ...(draftPatch.fast !== undefined ? { fast: draftPatch.fast } : {}),
      ...(draftPatch.permission !== undefined
        ? { permission: draftPatch.permission }
        : {}),
      model: nextModel,
      effort: effortFor(nextModel, draftPatch.effort ?? base.effort),
    });
    setResolvedNotice(draftNotice);
  }, [
    conductor,
    project,
    newChatConfig,
    userPickedSettings,
    hasSettings,
    effectiveDraftKey,
    models,
    hiddenModels,
    shownModels,
    enabledHarnesses,
    installedHarnesses,
    accounts,
  ]);

  const send = async (
    text: string,
    attachments: OutgoingAttachment[],
    names: { name: string; image: boolean }[],
    /** The settings it starts on, when not the ones picked. */
    override?: ComposerSettings,
  ): Promise<boolean> => {
    const surface = window.desktop?.conversation;
    const chosen = override ?? settings;
    if (!project || !surface || !chosen) return false;
    setError(null);
    // A conductor's message carries who it is, and what it remembers of the
    // project from its earlier conversations (FE-128); a planning prompt
    // already names it. The checkout it names is read now, so the FIRST
    // message is right (FE-132).
    const outgoing =
      conductor && !readEnvelope(text)
        ? await conductorFirstTurn(project, conductor, text, chosen)
        : text;
    try {
      const conversation = await startConversation({
        slug,
        project,
        text: outgoing,
        attachments,
        names,
        settings: chosen,
        conductor,
        instance: conductorAccount,
      });
      clearDraftSettings(effectiveDraftKey);
      if (!conductor && surface.recordNewChatStart) {
        void surface.recordNewChatStart(project, chosen);
      }
      if (onStarted) {
        const firstLine = text.trim().split(/\r?\n/)[0]?.slice(0, 60);
        onStarted(conversation, firstLine || undefined);
      } else if (mounted.current) {
        void navigate({
          to: "/w/$slug/agents/chat/$conversation",
          params: { slug, conversation },
          replace: true,
        });
      }
      return true;
    } catch (caught) {
      setError(ipcMessage(caught, "Could not start the conversation."));
      return false;
    }
  };

  // `/orchestrate` as the first message (FE-87): the new conversation is the
  // lead, and its first turn is the planning prompt. The chat it opens draws
  // the proposal card once the lead answers. Under a team lead (FE-88) the
  // conversation starts on the lead's own model and effort, when the app
  // offers that model; else on the one picked.
  const orchestrate = async (
    request: string,
    attachments: OutgoingAttachment[],
    names: { name: string; image: boolean }[],
    picked: TeamLead | null,
  ): Promise<boolean> => {
    if (!settings || !request.trim()) return false;
    // In a conductor's conversation, `/orchestrate` plans as that conductor,
    // with its context files as they stand now (FE-96).
    const chosenLead = picked ?? conductor;
    const teamLead =
      chosenLead && project
        ? await withLiveContext(project, chosenLead)
        : chosenLead;
    const own = teamLead?.lead;
    const started: ComposerSettings =
      own && allModels().some((entry) => entry.id === own.model)
        ? {
            ...settings,
            model: own.model,
            effort: own.effort ?? settings.effort,
          }
        : settings;
    // OpenCode never leads (FE-105/D5): its planning turn would draw no card.
    if (!canLead(agentOfModel(started.model))) {
      setError(
        "OpenCode runs only as a worker. Pick a Claude or Codex model to orchestrate.",
      );
      return false;
    }
    // The folders are read here, right before the prompt is built (FE-132).
    const roots = await readProjectRoots(project);
    return send(
      planningPrompt(
        proposalId(),
        request.trim(),
        agentOfModel(started.model),
        roots.primary,
        teamLead,
        roots.others,
      ),
      attachments,
      names,
      started,
    );
  };

  const conversationOf = (lead: TeamLead) =>
    project ? conductorConversation(sessions, started, project, lead.id) : null;
  const pickConductor = (lead: TeamLead | null) => {
    // One conversation per conductor: one it already has is opened, not
    // started again beside it.
    const existing = lead ? conversationOf(lead) : null;
    if (existing) {
      if (onStarted) {
        onStarted(existing, lead?.name);
      } else {
        void navigate({
          to: "/w/$slug/agents/chat/$conversation",
          params: { slug, conversation: existing },
        });
      }
      return;
    }
    if (lead) {
      before.current ??= settings;
      setSettings((current) =>
        current ? conductorSettings(before.current ?? current, lead) : current,
      );
    } else {
      const back = before.current;
      before.current = null;
      if (back) setSettings(back);
    }
    setHandTo(lead);
  };
  const pickCard = (card: BoardCard) => {
    if (board) composer.current?.insert(cardPrompt(board, card));
  };

  return (
    <section
      aria-label={conductor ? conductor.name : "New conversation"}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      {/* A plain new chat is named by its "New conversation" tab in the
          title bar (FE-144); a conductor's keeps its own name here. */}
      {!embedded && conductor && (
        <WindowTitlebar className="gap-2.5">
          <ConductorMark
            lead={conductor}
            className="text-muted-foreground size-4 shrink-0"
            strokeWidth={1.5}
          />
          <h1 className={WINDOW_TITLE}>{conductor.name}</h1>
        </WindowTitlebar>
      )}

      {/* A little under the middle, where the eye lands on an empty page. */}
      <div
        className={
          embedded
            ? "flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pt-6 pb-4"
            : "flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-8 pt-[30vh] pb-10"
        }
      >
        <div
          className={
            embedded
              ? "flex w-full max-w-[760px] min-w-0 flex-1 flex-col gap-3"
              : "flex w-full max-w-[760px] min-w-0 flex-col gap-4"
          }
        >
          <div
            className={
              embedded
                ? "flex min-h-0 flex-1 flex-col items-center justify-center px-2 text-center"
                : undefined
            }
          >
            <h2
              className={
                embedded
                  ? "text-[length:calc(18px*var(--lw-font-scale,1))] font-medium tracking-tight text-balance"
                  : "px-1 text-[length:calc(22px*var(--lw-font-scale,1))] font-medium tracking-tight text-balance"
              }
            >
              {conductor
                ? `What should ${conductor.name} take on in ${name}?`
                : `What should we work on in ${name}?`}
            </h2>
          </div>
          {(notice ?? resolvedNotice) && !conductor && (
            <p className="text-muted-foreground px-1 text-[length:calc(12px*var(--lw-font-scale,1))]">
              {notice ?? resolvedNotice}
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive px-1 text-xs">
              {error}
            </p>
          )}
          {/* The composer's tabs (limit, quotes, harness ear) are siblings of
              its field: without this box the column's gap-4 would hold them
              16px above it. */}
          {project && settings && (
            <div className="flex flex-col">
              <Composer
                ref={composer}
                slug={slug}
                draftKey={effectiveDraftKey}
                autoFocus={mayTakeCaret}
                project={project}
                settings={settings}
                onSettings={(next) => {
                  setUserPickedSettings(true);
                  writeDraftSettings(effectiveDraftKey, next);
                  setSettings((previous) =>
                    previous ? { ...previous, ...next } : previous,
                  );
                }}
                working={false}
                queued={0}
                onSend={send}
                {...(conductor
                  ? {
                      instance: conductorAccount,
                      onInstance: (id: string | null) =>
                        setAccount({ lead: conductor.id, id }),
                    }
                  : {})}
                onOrchestrate={
                  canLead(agentOfModel(settings.model))
                    ? orchestrate
                    : undefined
                }
                onStop={() => {}}
              />
            </div>
          )}
          {offers && (
            <div className="mt-6 flex flex-col gap-6">
              <ConductorPicks
                conductors={orderConductors(leads)}
                picked={handTo}
                hasConversation={(lead) => conversationOf(lead) !== null}
                onPick={pickConductor}
              />
              <BoardPicks
                slug={slug}
                view={board}
                loading={boardLoading}
                onPick={pickCard}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
