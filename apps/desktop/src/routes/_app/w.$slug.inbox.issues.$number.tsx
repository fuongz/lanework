import { createFileRoute } from "@tanstack/react-router";
import { GitHubIssuePage } from "#/components/features/github-issues/github-issue-page";
export const Route = createFileRoute("/_app/w/$slug/inbox/issues/$number")({
  component: GitHubIssuePage,
});
