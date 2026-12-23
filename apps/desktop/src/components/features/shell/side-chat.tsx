import { NewConversationPage } from "#/components/shared/conversation/new-conversation-view";
import { useSidePane } from "#/stores/side-pane";

/**
 * Side chat tab: reuses the shared `NewConversationPage` flow inside the
 * right pane, resolving its starting model via `newChatSettings(project)`
 * (FE-256). On start, promotes the tab into a normal conversation tab.
 */
export function SideChatView({
  slug,
  tabKey,
  tabId,
}: {
  slug: string;
  tabKey: string;
  tabId: string;
}) {
  const promoteSideChat = useSidePane((state) => state.promoteSideChat);

  return (
    <NewConversationPage
      slug={slug}
      embedded
      draftKey={`side-chat:${slug}:${tabId}`}
      onStarted={(conversationId, title) =>
        promoteSideChat(tabKey, conversationId, title)
      }
    />
  );
}
