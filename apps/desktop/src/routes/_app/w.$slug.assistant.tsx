import { createFileRoute } from "@tanstack/react-router";
import { AssistantView } from "#/components/features/assistant/assistant-view";

/** The project's Assistant (FE-206): its landing page. */
export const Route = createFileRoute("/_app/w/$slug/assistant")({
  component: AssistantView,
});
