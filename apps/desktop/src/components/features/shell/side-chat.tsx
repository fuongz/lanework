import { useHarnessAccounts } from "#/components/shared/agents/harness-account";
import { NewConversationPage } from "#/components/shared/conversation/new-conversation-view";
import { useHarness, useHarnessWatch } from "#/stores/harness";
import { useSidePane } from "#/stores/side-pane";

const SIDE_CHAT_MODEL = "agy:gemini-helium";

/**
 * Side chat tab: reuses the shared `NewConversationPage` flow inside the
 * right pane, defaulting to `agy:gemini-helium` when Antigravity is installed
 * and signed in (otherwise falling back to the New chat default with a one-line
 * reason). On start, promotes the tab into a normal conversation tab.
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

  useHarnessWatch();
  const harness = useHarness((state) => state.list);
  const harnessLoaded = useHarness((state) => state.loaded);
  const accounts = useHarnessAccounts();

  const antigravityInfo = harness.find(
    (entry) => entry.agent === "antigravity",
  );
  const antigravityInstalled = harnessLoaded
    ? Boolean(antigravityInfo?.path || antigravityInfo?.version)
    : null;
  const antigravitySignedIn = accounts.antigravity
    ? accounts.antigravity.signedIn
    : null;

  const preferredModel =
    antigravityInstalled && antigravitySignedIn ? SIDE_CHAT_MODEL : undefined;

  const fallbackReason =
    antigravityInstalled === false
      ? "Using default model because Antigravity is not installed."
      : antigravitySignedIn === false
        ? "Using default model because Antigravity is not signed in."
        : null;

  return (
    <NewConversationPage
      slug={slug}
      embedded
      draftKey={`side-chat:${slug}:${tabId}`}
      preferredModel={preferredModel}
      notice={fallbackReason}
      onStarted={(conversationId, title) =>
        promoteSideChat(tabKey, conversationId, title)
      }
    />
  );
}
