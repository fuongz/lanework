// The project Assistant's feed in main (FE-206): its attention list, its
// activity log, its daily rhythm, and the notes that wake it.
//
// - `attention:list`, `attention:resolve` and `activity:list` take the
//   project's key (its id, else its slug), the key the leads and the
//   conversations use; so do the rows here and every `assistant:changed`
//   this sends. The rhythm and the day markers take either name.
// - Registered after `registerAutonomy`, whose stubs for the three channels
//   above it replaces (see the NOTE in `registerAssistantFeed`).
// - Registering reads nothing: a project's routines are provisioned on its
//   first ask here, or when its conductors (and so its Assistant) change.
import {
  ACTIVITY_LIST_DEFAULT,
  ACTIVITY_LIST_MAX,
  type ActivityEntry,
  type ActivitySince,
  type AssistantDayMarker,
  type AssistantEvent,
  type AssistantRhythm,
  type AttentionItem,
  type AttentionResolution,
  assistantChannels,
} from "../../../shared/assistant";
import { chainChannels } from "../../../shared/conductor-chains";
import { notificationHistoryChannels } from "../../../shared/notification-history";
import { notificationChannels } from "../../../shared/notifications";
import { onConversationEvent } from "../conversation";
import { broadcast, handle, onBroadcast } from "../ipc";
import { arity, id, slug } from "../ipc-args";
import { onProposalsChanged } from "../notifications/attention";
import { onTeamLeadsChanged } from "../orchestration/leads";
import { startActivity } from "./activity";
import { attentionOf, resolveAttention } from "./attention";
import { forgetLeads, namesOf, type ProjectNames } from "./project";
import { ensureRhythm, getRhythm, setRhythm } from "./rhythm";

export { conductorRoutines } from "./conductor-routines";
export { rhythmRoutines } from "./rhythm";

import {
  activitySince,
  listActivity,
  listDays,
  markSeen,
  recordActivity,
} from "./store";
import { startWaking } from "./wake";

/** How long the feed waits after a change before it is read again. */
const SETTLE_MS = 400;

/** Projects a page asked the attention list of, by key: what is watched. */
const watched = new Map<string, { names: ProjectNames; signature: string }>();
let settleTimer: ReturnType<typeof setTimeout> | null = null;

function changed(project: string, what: AssistantEvent["what"]): void {
  broadcast(assistantChannels.changed, {
    project,
    what,
  } satisfies AssistantEvent);
}

const signatureOf = (items: readonly AttentionItem[]) =>
  items.map((item) => `${item.id}\0${item.group}\0${item.title}`).join("\n");

/** Read every watched project's list again, and tell of those that moved. */
function feedMoved(): void {
  if (settleTimer || !watched.size) return;
  settleTimer = setTimeout(() => {
    settleTimer = null;
    void (async () => {
      for (const [key, entry] of watched) {
        const items = await attentionOf(entry.names).catch(() => null);
        if (!items) continue;
        const signature = signatureOf(items);
        if (signature === entry.signature) continue;
        entry.signature = signature;
        changed(key, "attention");
      }
    })();
  }, SETTLE_MS);
  settleTimer.unref?.();
}

/** A project named by the page: checked, resolved, its routines provided. */
async function projectOf(value: unknown): Promise<ProjectNames> {
  const names = await namesOf(slug(value));
  ensureRhythm(names);
  return names;
}

function resolutionOf(value: unknown): AttentionResolution {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("A resolution is required");
  const raw = value as Record<string, unknown>;
  if (raw.decision !== "approve" && raw.decision !== "deny")
    throw new Error('decision must be "approve" or "deny"');
  if (
    raw.note !== undefined &&
    (typeof raw.note !== "string" || raw.note.length > 4000)
  )
    throw new Error("note must be text of at most 4000 characters");
  return {
    id: id(raw.id, "An item is required"),
    decision: raw.decision,
    ...(typeof raw.note === "string" ? { note: raw.note } : {}),
  };
}

/** One page of the log's arguments: `[project, limit?, before?]`. */
function pageOf(args: unknown[]): { limit: number; before?: number } {
  if (args.length < 1 || args.length > 3)
    throw new Error("A project is required");
  const [, limit, before] = args;
  const out: { limit: number; before?: number } = {
    limit: ACTIVITY_LIST_DEFAULT,
  };
  if (limit !== undefined && limit !== null) {
    if (
      !Number.isInteger(limit) ||
      (limit as number) < 1 ||
      (limit as number) > ACTIVITY_LIST_MAX
    )
      throw new Error(`limit must be 1-${ACTIVITY_LIST_MAX}`);
    out.limit = limit as number;
  }
  if (before !== undefined) {
    if (typeof before !== "number" || !Number.isFinite(before) || before <= 0)
      throw new Error("before must be a time in epoch ms");
    out.before = before;
  }
  return out;
}

export function registerAssistantFeed(devUrl: string | undefined): void {
  handle(
    assistantChannels.attentionList,
    devUrl,
    async (args): Promise<AttentionItem[]> => {
      const [project] = arity(args, 1, "A project is required");
      const names = await projectOf(project);
      const items = await attentionOf(names);
      watched.set(names.key, { names, signature: signatureOf(items) });
      return items;
    },
  );
  handle(
    assistantChannels.attentionResolve,
    devUrl,
    async (args): Promise<void> => {
      const [project, raw] = arity(
        args,
        2,
        "A project and a resolution are required",
      );
      const names = await projectOf(project);
      const resolution = resolutionOf(raw);
      const item = await resolveAttention(names, resolution);
      const approved = resolution.decision === "approve";
      // Reading an Inbox entry or dismissing it is not work done: only the
      // answers that let something go on are logged. The page shows the
      // verb from the kind, so the summary is the item alone.
      if (item.kind === "notification") {
        feedMoved();
        return;
      }
      recordActivity(names.key, approved ? "approved" : "denied", item.title, {
        ...(item.source.conversation
          ? { conversation: item.source.conversation }
          : {}),
        ...(item.source.session ? { session: item.source.session } : {}),
        ...(item.payload.kind === "chain_wait"
          ? { chainId: item.payload.chainId }
          : {}),
        ...(item.payload.kind === "pull_request"
          ? { url: item.payload.url }
          : {}),
      });
      feedMoved();
    },
  );
  handle(
    assistantChannels.activityList,
    devUrl,
    async (args): Promise<ActivityEntry[]> => {
      const page = pageOf(args);
      const names = await projectOf(args[0]);
      return listActivity(names.key, page.limit, page.before);
    },
  );
  handle(
    assistantChannels.activitySince,
    devUrl,
    async (args): Promise<ActivitySince> => {
      const [project] = arity(args, 1, "A project is required");
      return activitySince((await projectOf(project)).key);
    },
  );
  handle(
    assistantChannels.activitySeen,
    devUrl,
    async (args): Promise<void> => {
      const [project] = arity(args, 1, "A project is required");
      markSeen((await projectOf(project)).key);
    },
  );
  handle(
    assistantChannels.rhythmGet,
    devUrl,
    async (args): Promise<AssistantRhythm> => {
      const [project] = arity(args, 1, "A project is required");
      return getRhythm(await projectOf(project));
    },
  );
  handle(
    assistantChannels.rhythmSet,
    devUrl,
    async (args): Promise<AssistantRhythm> => {
      const [project, value] = arity(
        args,
        2,
        "A project and a rhythm are required",
      );
      const names = await projectOf(project);
      const rhythm = setRhythm(names, value);
      changed(names.key, "rhythm");
      return rhythm;
    },
  );
  handle(
    assistantChannels.days,
    devUrl,
    async (args): Promise<AssistantDayMarker[]> => {
      const [project] = arity(args, 1, "A project is required");
      return listDays((await projectOf(project)).key);
    },
  );

  startWaking();
  startActivity();

  // The feed moves with what it is read from.
  onConversationEvent((event) => {
    if (
      event.type === "permission" ||
      event.type === "permission-done" ||
      event.type === "state"
    )
      feedMoved();
  });
  onProposalsChanged(feedMoved);
  onBroadcast((channel) => {
    if (
      channel === chainChannels.event ||
      channel === notificationChannels.unseenPullsChanged ||
      channel === notificationHistoryChannels.changed
    )
      feedMoved();
  });
  // A project's Assistant is provisioned with its conductors: its routines
  // come with it.
  onTeamLeadsChanged((project) => {
    forgetLeads(project);
    if (project === null) return;
    void namesOf(project)
      .then(ensureRhythm)
      .catch(() => undefined);
  });
}
