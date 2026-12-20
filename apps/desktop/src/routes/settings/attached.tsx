import { createFileRoute } from "@tanstack/react-router";
import { ProjectAttachedPage } from "#/components/features/settings/project-attached-page";

export const Route = createFileRoute("/settings/attached")({
  component: ProjectAttachedPage,
});
