import { createFileRoute, redirect } from "@tanstack/react-router";
import { parsePullDetailSearch } from "#/lib/pull-search";
export const Route = createFileRoute("/_app/w/$slug/issues_/pulls/$number")({
  // Kept as a redirect, not deleted (FE-203): a pull request's old address
  // lands on the same pull request under Inbox.
  validateSearch: parsePullDetailSearch,
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to: "/w/$slug/inbox/pulls/$number",
      params,
      // The list's tab and state, from the parent's search, and the tab of
      // the pull request itself.
      search,
      replace: true,
    });
  },
});
