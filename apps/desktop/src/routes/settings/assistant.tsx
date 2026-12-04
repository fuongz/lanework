import { createFileRoute } from "@tanstack/react-router";
import { AssistantSection } from "#/components/features/settings/assistant-section";
export const Route = createFileRoute("/settings/assistant")({
  component: AssistantSection,
});
