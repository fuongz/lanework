import { createFileRoute } from "@tanstack/react-router";
import { ReportsPage } from "#/components/shared/reports/reports-view";
import { reportsSearch } from "#/lib/reports-search";

/**
 * The project's Reports (PD-13): its cost, tokens, quota and lines of code
 * per day, one section at a time (`?section=`). Every project at once is
 * Settings → Reports.
 */
export const Route = createFileRoute("/_app/w/$slug/reports")({
  validateSearch: reportsSearch,
  component: ReportsPage,
});
