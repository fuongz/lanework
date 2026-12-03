import { createFileRoute } from "@tanstack/react-router";
import { GitHubIssuesEmpty } from "#/components/features/github-issues/github-issues-empty";
export const Route = createFileRoute("/_app/w/$slug/inbox/issues/")({
  component: GitHubIssuesEmpty,
});
