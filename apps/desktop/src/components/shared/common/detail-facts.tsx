// The header's second row a detail pane shows: a few facts, each by its
// icon (FE-36, FE-37). Memory, instructions and the sub-agent viewer all
// read the same way, so they share this.
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { cn } from "#/lib/utils";

/** One fact: its label for the reader, its words and how they are drawn. */
export interface DetailFact {
  key: string;
  label: string;
  icon: IconSvgElement;
  text: string;
  /** The hover line, when the label alone does not say it. */
  title?: string;
  /** For paths and ids: drawn as code. */
  mono?: boolean;
}

/**
 * The row itself. `testId` stays the pane's own, so its specs still find it.
 */
export function DetailFacts({
  testId,
  facts,
}: {
  testId: string;
  facts: DetailFact[];
}) {
  return (
    <dl
      data-testid={testId}
      className="border-sidebar-border text-muted-foreground flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b px-6 py-2 text-xs"
    >
      {facts.map((fact) => (
        <div
          key={fact.key}
          title={fact.title ?? fact.label}
          className="flex min-w-0 items-center gap-1.5"
        >
          <dt className="sr-only">{fact.label}</dt>
          <HugeiconsIcon
            icon={fact.icon}
            className="size-3.5 shrink-0"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <dd className={cn("truncate", fact.mono && "font-mono")}>
            {fact.text}
          </dd>
        </div>
      ))}
    </dl>
  );
}
