import { AiChat02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Navigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { isAssistantLead } from "#/../shared/assistant";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import { ConversationSkeleton } from "#/components/shared/loading/skeletons";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { useProjectRoots } from "#/hooks/use-project-folders";
import { useProjectKey } from "#/hooks/use-project-key";
import { ipcMessage } from "#/lib/ipc-error";

const ROUTE = "/_app/w/$slug/assistant" as const;

/**
 * The project's Assistant (FE-206), at a URL that never changes: it finds
 * the project's Assistant and opens it as any conductor opens
 * (`/w/$slug/conductors/$lead`): its conversation, or the composer that
 * starts it. The attention cards and "While you were away" sit above it
 * (`assistant-panels.tsx`).
 *
 * A project with no folder here has no Assistant to run: it opens on its
 * issues, as it did before the Assistant was its landing page.
 */
export function AssistantView() {
  const { slug } = useParams({ from: ROUTE });
  const project = useProjectKey(slug);
  const roots = useProjectRoots(project);
  const hasFolder = roots?.primary != null;
  const list = useTeamLeads(project, hasFolder);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (roots && !hasFolder)
    return <Navigate to="/w/$slug/issues" params={{ slug }} replace />;
  if (!project || !roots || !list)
    return <ConversationSkeleton label="Opening the Assistant" />;
  const assistant = list.leads.find(isAssistantLead);
  if (assistant)
    return (
      <Navigate
        to="/w/$slug/conductors/$lead"
        params={{ slug, lead: assistant.id }}
        replace
      />
    );

  // The listing makes it; asking for it directly makes it too, and the
  // listing hears of it.
  const retry = async () => {
    const surface = window.desktop?.assistant;
    if (!surface) return;
    setBusy(true);
    try {
      await surface.get(project);
      setError(null);
    } catch (failure) {
      setError(ipcMessage(failure, "Could not set up the Assistant."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Empty className="py-16">
      <EmptyHeader>
        <EmptyMedia
          variant="icon"
          className="bg-foreground/[0.06] size-10 rounded-full"
        >
          <HugeiconsIcon
            icon={AiChat02Icon}
            className="size-5"
            strokeWidth={1.8}
          />
        </EmptyMedia>
        <EmptyTitle>No Assistant yet</EmptyTitle>
        <EmptyDescription>
          {error ??
            "This project's Assistant is not set up. Set it up to talk to it."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="lg" disabled={busy} onClick={() => void retry()}>
          {busy ? "Setting up…" : "Set up Assistant"}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
