import { createFileRoute, redirect } from "@tanstack/react-router";
export const Route = createFileRoute("/_app/w/$slug/issues/gh/$number")({
  // Kept as a redirect, not deleted (FE-203): a GitHub issue's old address
  // lands on the same issue under Inbox. The list's filters are the board's,
  // so none are carried.
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/w/$slug/inbox/issues/$number",
      params,
      replace: true,
    });
  },
});
