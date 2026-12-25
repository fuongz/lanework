import { AiChat02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type NavigateOptions,
  useMatch,
  useNavigate,
  useParams,
  useRouter,
} from "@tanstack/react-router";
import { useLayoutEffect, useState } from "react";
import { isAssistantLead } from "#/../shared/assistant";
import { useTeamLeads } from "#/components/shared/conversation/composer";
import { ConversationPageSkeleton } from "#/components/shared/loading/skeletons";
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
 * `<Navigate>`, unless the user has already gone somewhere else.
 *
 * NOTE: The redirect waits on the project's folders and leads. A link
 * clicked meanwhile starts its own navigation while this page is still
 * mounted, and a plain `<Navigate>` would then pull the user back to the
 * Assistant, losing the click.
 */
function MoveOn(props: NavigateOptions) {
  const router = useRouter();
  const navigate = useNavigate();
  const here = useMatch({ from: ROUTE, select: (match) => match.pathname });
  // The first target is the one: each target mounts its own (`key`).
  const [options] = useState(props);
  useLayoutEffect(() => {
    if (router.latestLocation.pathname !== here) return;
    void navigate(options);
  }, [router, navigate, here, options]);
  return null;
}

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
    return (
      <MoveOn key="issues" to="/w/$slug/issues" params={{ slug }} replace />
    );
  if (!project || !roots || !list)
    return <ConversationPageSkeleton label="Opening the Assistant" />;
  const assistant = list.leads.find(isAssistantLead);
  if (assistant)
    return (
      <MoveOn
        key={assistant.id}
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
        <EmptyMedia variant="icon">
          <HugeiconsIcon icon={AiChat02Icon} strokeWidth={1.8} />
        </EmptyMedia>
        <EmptyTitle>No Assistant yet</EmptyTitle>
        <EmptyDescription>
          {error ??
            "This project's Assistant is not set up. Set it up to talk to it."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" disabled={busy} onClick={() => void retry()}>
          <HugeiconsIcon
            icon={AiChat02Icon}
            strokeWidth={1.8}
            data-icon="inline-start"
            aria-hidden="true"
          />
          {busy ? "Setting up…" : "Set up Assistant"}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
