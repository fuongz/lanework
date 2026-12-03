import { createFileRoute } from "@tanstack/react-router";
import { GitHubIssuesLayout } from "#/components/features/github-issues/github-issues-layout";
export const Route = createFileRoute("/_app/w/$slug/inbox/issues")({
  component: GitHubIssuesLayout,
});
