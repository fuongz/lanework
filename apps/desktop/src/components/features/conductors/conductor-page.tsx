// A page of the conductor dialog, as Settings draws its own (FE-221): the
// one `SettingsPage`, at a dialog's density, never narrowed by a search.
// `ConductorPageHead` is its head alone, for a page that is one full-pane
// editor (Instructions, About you while editing).
import type { ComponentProps, ReactNode } from "react";
import {
  SettingsHeading,
  SettingsPage,
} from "#/components/shared/settings/settings-page";

/** Actions beside the title, clear of the dialog's close button. */
function clear(actions: ReactNode): ReactNode {
  return actions ? <div className="mr-8 flex shrink-0">{actions}</div> : null;
}

export function ConductorPage({
  actions,
  ...props
}: Omit<ComponentProps<typeof SettingsPage>, "compact" | "searchable">) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6">
      <SettingsPage
        {...props}
        actions={clear(actions)}
        searchable={false}
        compact
      />
    </div>
  );
}

export function ConductorPageHead({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-col gap-1 border-b px-6 pt-5 pb-4">
      <SettingsHeading
        title={title}
        description={description}
        actions={clear(actions)}
        compact
      />
    </div>
  );
}
