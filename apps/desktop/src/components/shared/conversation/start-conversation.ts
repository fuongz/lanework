import {
  agentOfModel,
  type ComposerSettings,
  type OutgoingAttachment,
} from "#/../shared/conversation";
import type { TeamLead } from "#/../shared/orchestration";
import { readProjectRoots } from "#/hooks/use-project-folders";
import {
  conductorTurn,
  visibleText as orchestrationText,
} from "#/lib/orchestration-prompt";
import {
  assistantProfile,
  conductorConnectors,
  conductorMemory,
  withLiveContext,
} from "#/stores/conductor-context";
import { handSentMessage } from "#/stores/conversation-sends";
import { useNewChats } from "#/stores/new-chats";
import { useSessionTabs } from "#/stores/session-tabs";

/**
 * The first message of a conductor's conversation: `request` wrapped as a
 * conductor turn, with its rules, its memory of the project (FE-128), the
 * checkout as it is now (FE-132), its connectors (FE-166) and, after a
 * wrap-up, the handoff it left (FE-178).
 */
export async function conductorFirstTurn(
  project: string,
  conductor: TeamLead,
  request: string,
  settings: ComposerSettings,
  handoff: string | null = null,
): Promise<string> {
  const agent = agentOfModel(settings.model);
  const [live, memory, roots, connectors, profile] = await Promise.all([
    withLiveContext(project, conductor),
    conductorMemory(project, conductor),
    readProjectRoots(project),
    conductorConnectors(project, conductor, agent),
    assistantProfile(conductor),
  ]);
  return conductorTurn(
    request,
    live,
    agent,
    roots.primary,
    null,
    memory,
    roots.others,
    connectors,
    handoff,
    null,
    null,
    profile,
  );
}

/**
 * Starts a new conversation whose first message is `text`, as sent: the
 * rail's row for it from the start on, its tab kept, and the message shown
 * as sending until the transcript has it.
 *
 * `conductor` makes it that conductor's own conversation (FE-95).
 *
 * @returns The new conversation's id. Throws when it could not start.
 */
export async function startConversation({
  slug,
  project,
  text,
  attachments = [],
  names = [],
  settings,
  conductor = null,
  instance,
}: {
  slug: string;
  project: string;
  text: string;
  attachments?: OutgoingAttachment[];
  names?: { name: string; image: boolean }[];
  settings: ComposerSettings;
  conductor?: TeamLead | null;
  /** The account it starts on (FE-197); absent: main picks. */
  instance?: string | null;
}): Promise<string> {
  const surface = window.desktop?.conversation;
  if (!surface) throw new Error("Conversations are not available here.");
  const { begin, end } = useNewChats.getState();
  // The rail's row for it, from Enter on: the CLI takes a while to answer
  // with an id, and longer to write a transcript the rail can list.
  begin({
    project,
    agent: agentOfModel(settings.model),
    text: orchestrationText(text),
    ...(conductor ? { conductor: conductor.id } : {}),
  });
  try {
    const { conversation } = await surface.start({
      project,
      text,
      attachments,
      settings,
      ...(conductor ? { conductor: conductor.id } : {}),
      ...(instance !== undefined ? { instance } : {}),
    });
    end(project, conversation);
    // Started working: its tab is kept, not a preview.
    useSessionTabs.getState().open(slug, conversation);
    handSentMessage(JSON.stringify([slug, conversation]), {
      key: "first",
      since: null,
      expect: 1,
      text,
      attachments: names.map((entry) => ({
        name: entry.name,
        mediaType: entry.image ? "image/*" : "text/plain",
        path: null,
      })),
    });
    return conversation;
  } catch (caught) {
    end(project, null);
    throw caught;
  }
}
