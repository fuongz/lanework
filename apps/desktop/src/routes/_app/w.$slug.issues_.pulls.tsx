import { createFileRoute, redirect } from "@tanstack/react-router";
import { parsePullSearch } from "#/lib/pull-search";
export const Route = createFileRoute("/_app/w/$slug/issues_/pulls")({
  // Kept as a redirect, not deleted (FE-203). Pull requests moved from a tab
  // of Issues to Inbox, but a notification, a link or saved state from an
  // older build can still name this path. Without it, `pulls` would open as a
  // card's task id.
  validateSearch: parsePullSearch,
  beforeLoad: ({ params, search, location }) => {
    // One pull request's old address is the child route's to move, so it
    // lands on that pull request rather than on the list.
    if (!/\/pulls\/?$/.test(location.pathname)) return;
    throw redirect({
      to: "/w/$slug/inbox/pulls",
      params,
      search,
      replace: true,
    });
  },
});
