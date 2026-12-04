import { createFileRoute, redirect } from "@tanstack/react-router";
export const Route = createFileRoute("/_app/w/$slug/")({
  // A project has no page of its own: opening one opens its Assistant
  // (FE-206), or its issues when it has no folder here to run one.
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/w/$slug/assistant", params, replace: true });
  },
});
