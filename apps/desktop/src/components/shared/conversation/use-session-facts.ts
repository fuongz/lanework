import { useEffect, useState } from "react";
import type { ComposerSettings, SessionTokens } from "#/../shared/conversation";
import type { AgentSession } from "#/../shared/terminal";

/** What one session ran with, and what it has used. */
export interface SessionFacts {
  settings: ComposerSettings | null;
  tokens: SessionTokens | null;
}

/**
 * The settings each of `sessions` last ran with, and its tokens, by id: read
 * again whenever one starts or ends a turn, since a follow-up may run on
 * another model and each turn adds tokens. Never on a timer (FE-226).
 */
export function useSessionFacts(
  project: string,
  sessions: { session: AgentSession; activity: string }[],
): Record<string, SessionFacts> {
  const key = sessions
    .map((entry) => `${entry.session.id}:${entry.activity}`)
    .join("|");
  const [byId, setById] = useState<Record<string, SessionFacts>>({});
  useEffect(() => {
    const api = window.desktop?.conversation;
    if (!api || !key) return;
    let live = true;
    const ids = key.split("|").map((part) => part.split(":")[0] ?? "");
    void Promise.all(
      ids.map(async (id) => {
        const [settings, tokens] = await Promise.all([
          api.settings(project, id).catch(() => null),
          api.tokens(project, id).catch(() => null),
        ]);
        return [id, { settings, tokens }] as const;
      }),
    ).then((entries) => {
      if (live) setById(Object.fromEntries(entries));
    });
    return () => {
      live = false;
    };
  }, [project, key]);
  return byId;
}
