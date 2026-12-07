import { createFileRoute } from "@tanstack/react-router";
import { ReportsSettingsPage } from "#/components/shared/reports/reports-view";
import { reportsSearch } from "#/lib/reports-search";
export const Route = createFileRoute("/settings/reports")({
  validateSearch: reportsSearch,
  component: ReportsSettingsPage,
});
