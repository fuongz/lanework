import { createFileRoute, redirect } from "@tanstack/react-router";
export const Route = createFileRoute("/_app/w/$slug/inbox/")({
  // Inbox opens on its first tab, Pull requests (FE-203).
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/w/$slug/inbox/pulls",
      params,
      search: { tab: "all", status: "open" },
      replace: true,
    });
  },
});
