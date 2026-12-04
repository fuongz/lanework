import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { notify } from "#/stores/notify";

/**
 * The window's half of OS notifications.
 *
 * - Tells main which path is on screen, so a focused window is not told what
 *   it already shows (FE-70/D2a).
 * - Goes where a clicked notification points (FE-70/D5).
 * - Says on the island that a conversation finished a turn, unless that
 *   conversation is on screen. Not kept in the Inbox: the chat shows it.
 *
 * NOTE: Call it at the root, not in {@link AppShell}. Settings is outside that
 * shell, and a click from there must still open the conversation or pull
 * request.
 */
export function useNotificationRouting(): void {
  const navigate = useNavigate();
  const path = useRouterState({ select: (state) => state.location.pathname });

  useEffect(() => {
    window.desktop?.notifications.reportLocation(path);
  }, [path]);

  // The path now, for the listener below; written once the render commits.
  const here = useRef(path);
  useEffect(() => {
    here.current = path;
  }, [path]);
  useEffect(
    () =>
      window.desktop?.terminal?.onAgentCompleted((done) => {
        const route = `/w/${encodeURIComponent(done.slug)}/agents/chat/${encodeURIComponent(done.id)}`;
        if (document.hasFocus() && here.current === route) return;
        notify(
          "success",
          `${done.agent === "claude" ? "Claude" : "Codex"} finished`,
          {
            id: `agent-done:${done.id}`,
            description: done.title,
            project: done.slug,
            inbox: false,
            transient: true,
            action: {
              label: "Open",
              onClick: () => {
                void navigate({
                  to: "/w/$slug/agents/chat/$conversation",
                  params: { slug: done.slug, conversation: done.id },
                });
              },
            },
          },
        );
      }),
    [navigate],
  );

  useEffect(
    () =>
      window.desktop?.notifications.onOpen((target) => {
        // FE-136: a run opens its lead's chat, where the run panel is.
        if (target.kind === "session" || target.kind === "run")
          void navigate({
            to: "/w/$slug/agents/chat/$conversation",
            params: { slug: target.slug, conversation: target.conversation },
          });
        else
          void navigate({
            to: "/w/$slug/inbox/pulls/$number",
            params: { slug: target.slug, number: String(target.number) },
            search: { tab: "all", status: "open" },
          });
      }),
    [navigate],
  );
}
