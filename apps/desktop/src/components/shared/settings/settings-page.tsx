import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { matches } from "#/lib/settings-catalog";
import { cn } from "#/lib/utils";
import { useSettingsSearch } from "#/stores/settings-search";

/**
 * Every text button on a settings row, one size: Danger zone's.
 *
 * Pass it with `size="lg"`. A destructive one adds `border-0`, as in
 * `account-section.tsx`.
 */
export const SETTINGS_BUTTON =
  "h-8 gap-1.5 rounded-lg px-3 text-sm has-[>svg:first-child]:pl-2.5";

export interface SettingsRowSpec {
  label: string;
  description?: string;
  /** Quieter words beside the label: whose engine it is, with its mark. */
  byline?: ReactNode;
  /** The control on the right: a switch, a button, or plain text. */
  control?: ReactNode;
  /** Drawn under the row, full width: what the control changes (a font). */
  preview?: ReactNode;
  /** Extra words the search box matches, beyond label and description. */
  keywords?: string;
}

export interface SettingsSectionSpec {
  title: string;
  /** A mark before the heading: whose settings these are (Lanework's). */
  icon?: ReactNode;
  rows?: SettingsRowSpec[];
  /**
   * A section that is not a list of rows, rendered in place of the row card.
   *
   * Theme previews are the reason this exists: they are three pictures to pick
   * between, not a labelled control on the right of a line.
   */
  content?: ReactNode;
  /** Searchable words for a `content` section, which has no rows to match. */
  keywords?: string;
  /**
   * Draws no heading, but keeps `title` for search and screen readers.
   *
   * For a section whose first row already says what it is (Projects → the
   * selected project's own name and avatar).
   */
  hideTitle?: boolean;
  /** A heading in the destructive tone: Danger zone. */
  destructive?: boolean;
  /** Beside the heading, on its right: the section's own buttons (Devices). */
  actions?: ReactNode;
}

/**
 * A settings section page: title, a line of prose, and grouped rows.
 *
 * Sections and rows are data rather than children, and that is what makes
 * search work. Filtering `children` would leave a section heading above an
 * empty card, and nothing could tell that the whole page matched nothing,
 * which is the state that needs its own message.
 */
export function SettingsPage({
  title,
  description,
  sections,
  searchable = true,
  compact = false,
  scope,
  actions,
  notice,
  header,
}: {
  title: string;
  description: string;
  /**
   * Replaces the title row, the description and the notice with a page's own
   * head (a harness's logo, name and switch). `title` stays for the document
   * and search; pass the same words the head shows.
   */
  header?: ReactNode;
  /**
   * A line under the description about the whole page, not one of its
   * settings (Harness's last checkpoint). Never hidden by a search.
   */
  notice?: ReactNode;
  sections: SettingsSectionSpec[];
  /**
   * What the page applies to (`SettingsScope`, FE-145), above everything
   * else on it. Not a section: a search must never hide it.
   */
  scope?: ReactNode;
  /** Beside the title, on its right: a page's one action (Check for updates). */
  actions?: ReactNode;
  /** False outside Settings (a dialog): the search box does not narrow it. */
  searchable?: boolean;
  /** A dialog's density (FE-95): smaller type, tighter rows and gaps. */
  compact?: boolean;
}) {
  const stored = useSettingsSearch((state) => state.query);
  const query = searchable ? stored : "";

  const visible = sections
    .map((section) => ({
      ...section,
      rows: (section.rows ?? []).filter((row) =>
        matches(query, row.label, row.description, row.keywords, section.title),
      ),
    }))
    // A `content` section has no rows to narrow, so it matches on its own words
    // or not at all.
    .filter((section) =>
      section.content
        ? matches(query, section.title, section.keywords)
        : section.rows.length > 0,
    );

  return (
    <div className={cn("flex flex-col", compact ? "gap-1" : "gap-2.5")}>
      {scope && <div className="mb-5">{scope}</div>}
      {header ?? (
        <SettingsHeading
          title={title}
          description={description}
          notice={notice}
          actions={actions}
          compact={compact}
        />
      )}

      {visible.length === 0 ? (
        // A page with its own head and nothing under it (a harness turned off)
        // is not a failed search.
        header && !query.trim() ? null : (
          <Empty className="mt-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={Search01Icon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>No matches</EmptyTitle>
              <EmptyDescription>
                Nothing on this page matches “{query.trim()}”.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      ) : (
        visible.map((section) => (
          <section
            key={section.title}
            className={cn(
              "flex flex-col",
              compact ? "mt-5 gap-2" : "mt-9 gap-3",
            )}
          >
            <div className="flex items-center justify-between gap-4">
              <h2
                className={cn(
                  compact
                    ? "text-muted-foreground text-xs font-medium"
                    : "text-[length:calc(15px*var(--lw-font-scale,1))] font-medium",
                  section.icon && "flex items-center gap-2",
                  section.hideTitle && "sr-only",
                  section.destructive && "text-destructive",
                )}
              >
                {section.icon}
                {section.title}
              </h2>
              {section.actions && (
                <div className="flex shrink-0 items-center gap-2">
                  {section.actions}
                </div>
              )}
            </div>
            {section.content ?? (
              <SettingsCard>
                {section.rows.map((row) => (
                  <div
                    key={row.label}
                    className={cn(
                      "flex flex-col gap-3",
                      compact ? "px-3.5 py-2.5" : "px-4 py-3.5",
                    )}
                  >
                    <div className="flex items-center justify-between gap-8">
                      <div
                        className={cn(
                          "flex min-w-0 flex-col",
                          compact ? "gap-0.5" : "gap-1",
                        )}
                      >
                        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
                          <span
                            className={cn(
                              "font-medium",
                              compact
                                ? "text-[length:calc(13px*var(--lw-font-scale,1))]"
                                : "text-sm",
                            )}
                          >
                            {row.label}
                          </span>
                          {row.byline ? (
                            <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
                              {row.byline}
                            </span>
                          ) : null}
                        </span>
                        {row.description ? (
                          <span
                            className={cn(
                              "text-muted-foreground leading-relaxed",
                              compact
                                ? "text-xs"
                                : "text-[length:calc(13px*var(--lw-font-scale,1))]",
                            )}
                          >
                            {row.description}
                          </span>
                        ) : null}
                      </div>
                      {row.control ? (
                        <div className="flex shrink-0 items-center">
                          {row.control}
                        </div>
                      ) : null}
                    </div>
                    {row.preview}
                  </div>
                ))}
              </SettingsCard>
            )}
          </section>
        ))
      )}
    </div>
  );
}

/**
 * A settings page's title, its line of prose, and an optional notice and
 * actions: {@link SettingsPage}'s head, for a page that is not rows (a
 * dialog's full-pane editor) to wear the same one.
 */
export function SettingsHeading({
  title,
  description,
  notice,
  actions,
  compact = false,
}: {
  title: string;
  description: string;
  notice?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
}) {
  return (
    <>
      <div className="flex min-w-0 items-center gap-3">
        <h1
          className={cn(
            "min-w-0 flex-1 font-medium tracking-tight",
            compact ? "text-base" : "text-2xl",
          )}
        >
          {title}
        </h1>
        {actions}
      </div>
      <p
        className={cn(
          "text-muted-foreground leading-relaxed",
          compact ? "text-xs" : "text-sm",
        )}
      >
        {description}
      </p>
      {notice ? (
        <div
          className={cn(
            "text-muted-foreground leading-relaxed",
            compact
              ? "text-xs"
              : "text-[length:calc(13px*var(--lw-font-scale,1))]",
          )}
        >
          {notice}
        </div>
      ) : null}
    </>
  );
}

/**
 * The card a settings section's rows sit in.
 *
 * Exported so a `content` section (a list this component cannot describe as
 * rows) draws the same container instead of restating the classes. Two
 * hand-written copies is how one settings page ends up with a card and the
 * next with a bare list, which this app has already shipped once.
 */
export function SettingsCard({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "divide-border bg-card shadow-card divide-y rounded-xl",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A read-only value on the right of a row. */
export function SettingsValue({ children }: { children: ReactNode }) {
  return (
    <code className="text-muted-foreground max-w-[22rem] truncate text-[length:calc(13px*var(--lw-font-scale,1))] select-all">
      {children}
    </code>
  );
}
