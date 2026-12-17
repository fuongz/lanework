import {
  BubbleChatIcon,
  CheckListIcon,
  GitPullRequestIcon,
  Notification03Icon,
  PauseIcon,
  Shield01Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import type {
  AttentionItem,
  AttentionKind,
  AttentionPayload,
} from "#/../shared/assistant";
import { parsePullSearch } from "#/lib/pull-search";

const CHAT = "/w/$slug/agents/chat/$conversation" as const;
/** A card's task id, e.g. `FE-206`; a local card without one has a UUID. */
const TASK_ID = /^[A-Z][A-Z0-9]*-\d+$/i;

export const KIND_ICON: Record<AttentionKind, IconSvgElement> = {
  permission: Shield01Icon,
  proposal: UserGroupIcon,
  chain_wait: PauseIcon,
  card_review: CheckListIcon,
  pull_request: GitPullRequestIcon,
  session_waiting: BubbleChatIcon,
  notification: Notification03Icon,
};

const CHAIN_REASON: Record<
  Extract<AttentionPayload, { kind: "chain_wait" }>["reason"],
  string
> = {
  paid_step: "The next step spends credits.",
  check: "A check needs your call.",
  rounds: "It used all its rounds.",
  repeated: "Its check fails as often as the round before.",
};

/** An attention item that asks for a call above the prompt (FE-232/D1). */
export type PromptAsk = AttentionItem & {
  payload: Exclude<AttentionPayload, { kind: "notification" }>;
};

/** The line under an item's title: what it is about. */
export function detailOf(payload: PromptAsk["payload"]): string {
  switch (payload.kind) {
    case "permission":
      return payload.summary;
    case "proposal":
      return payload.summary;
    case "chain_wait":
      return payload.step
        ? `${CHAIN_REASON[payload.reason]} Step: ${payload.step}.`
        : CHAIN_REASON[payload.reason];
    case "card_review":
      // A card with no task id has only its UUID: the title above says
      // which card it is (FE-246).
      return TASK_ID.test(payload.card)
        ? `${payload.card} is in ${payload.lane}.`
        : `In ${payload.lane}.`;
    case "pull_request":
      return `${payload.repo} #${payload.number}`;
    case "session_waiting":
      return payload.question ?? "A session waits for your reply.";
  }
}

/**
 * Where each kind of item is answered: the function that goes there. The
 * Needs you page and the "Waiting on you" strip follow the same targets.
 */
export function useOpenAttention(slug: string): (item: AttentionItem) => void {
  const navigate = useNavigate();
  return (item) => {
    const { payload } = item;
    switch (payload.kind) {
      case "permission":
      case "session_waiting":
      case "proposal":
        void navigate({
          to: CHAT,
          params: { slug, conversation: payload.conversation },
        });
        return;
      case "chain_wait":
        void navigate({
          to: CHAT,
          params: { slug, conversation: payload.conductorConversation },
        });
        return;
      case "card_review":
        void navigate({
          to: "/w/$slug/issues/$taskId",
          params: { slug, taskId: payload.card },
        });
        return;
      case "pull_request":
        void navigate({
          to: "/w/$slug/inbox/pulls/$number",
          params: { slug, number: String(payload.number) },
          search: parsePullSearch({}),
        });
        return;
      case "notification":
        if (payload.route) void navigate({ to: payload.route });
        return;
    }
  };
}
