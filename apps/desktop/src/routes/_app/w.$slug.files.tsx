import { createFileRoute } from "@tanstack/react-router";
import { FilesLayout } from "#/components/shared/repo/embedded-repo";
export const Route = createFileRoute("/_app/w/$slug/files")({
  component: FilesLayout,
});
