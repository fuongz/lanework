import { createFileRoute } from "@tanstack/react-router";
import { MobileSection } from "#/components/features/settings/mobile-section";
export const Route = createFileRoute("/settings/mobile")({
  component: MobileSection,
});
