import {
  ClientOnly,
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import { type ReactNode, useEffect } from "react";
import { AuthGate } from "#/components/features/auth/auth-gate";
import { UpdaterDialogs } from "#/components/features/updater/updater-dialogs";
import { StartupLoading } from "#/components/shared/loading/startup-loading";
import { useAccent } from "#/hooks/use-accent";
import { useContentFontSize } from "#/hooks/use-content-font-size";
import { useCustomModels } from "#/hooks/use-custom-models";
import { useFonts } from "#/hooks/use-fonts";
import { useNotificationRouting } from "#/hooks/use-notification-routing";
import { useTheme } from "#/hooks/use-theme";
import { useVibrancy } from "#/hooks/use-vibrancy";
import { useWindowActive } from "#/hooks/use-window-active";
import { usePreferences } from "#/stores/preferences";
import css from "#/styles/app.css?url";
export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Lanework" },
    ],
    links: [{ rel: "stylesheet", href: css }],
  }),
  shellComponent: Document,
  component: RootShell,
});
function RootShell() {
  useVibrancy();
  useWindowActive();
  useTheme();
  useFonts();
  useContentFontSize();
  useAccent();
  useCustomModels();
  useNotificationRouting();
  // Hydrated here, once for the whole app, so a route outside `AppShell` reads
  // the user's saved preference rather than the store's defaults.
  useEffect(() => {
    void usePreferences.persist.rehydrate();
  }, []);
  return (
    <ClientOnly fallback={<StartupLoading />}>
      <AuthGate>
        <Outlet />
      </AuthGate>
      <UpdaterDialogs />
    </ClientOnly>
  );
}
function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-screen text-foreground antialiased">
        <MotionConfig reducedMotion="user">{children}</MotionConfig>
        <Scripts />
      </body>
    </html>
  );
}
