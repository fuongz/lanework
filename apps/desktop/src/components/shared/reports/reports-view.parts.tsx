import { Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { barTone, clamp } from "#/lib/agent-usage";
import { cn } from "#/lib/utils";

// The pieces the sections share: the card, the hint label, the export
// button, the meter and the table's cell styles.

/** A header cell. Numbers are right-aligned, as in their column. */
export const TH =
  "text-muted-foreground h-8 px-3 text-left text-[11px] font-medium whitespace-nowrap first:pl-4 last:pr-4";
export const TH_NUM = `${TH} text-right`;
/** A body cell. */
export const TD = "h-9 px-3 text-[13px] first:pl-4 last:pr-4";
export const TD_NUM = `${TD} text-right tabular-nums whitespace-nowrap`;

/**
 * One section of the page: its title (with a hint on hover when it needs
 * one) and figures on the left, the view switch and Export on the right,
 * and its content in a card under it.
 */
export function ReportSection({
  id,
  title,
  hint,
  summary,
  controls,
  children,
}: {
  id: string;
  title: string;
  /** What the section counts and how, opened from the title. */
  hint?: ReactNode;
  /** A few figures beside the title. */
  summary?: ReactNode;
  controls?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-4 gap-y-2 px-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={id} className="text-[13px] font-semibold">
            {hint ? <HintLabel hint={hint}>{title}</HintLabel> : title}
          </h2>
          {summary && (
            <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums">
              {summary}
            </div>
          )}
        </div>
        {controls && (
          <div className="flex shrink-0 items-center gap-2">{controls}</div>
        )}
      </div>
      <div className="bg-card shadow-card min-w-0 overflow-x-auto rounded-xl">
        {children}
      </div>
    </section>
  );
}

/**
 * Text with a dotted underline whose explanation opens on hover and focus:
 * where the page keeps what it used to say in paragraphs.
 */
export function HintLabel({
  hint,
  children,
  className,
}: {
  hint: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span />}
        tabIndex={0}
        className={cn(
          "w-fit cursor-default underline decoration-dotted decoration-from-font underline-offset-[3px] outline-none focus-visible:underline focus-visible:decoration-solid",
          className,
        )}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{hint}</TooltipContent>
    </Tooltip>
  );
}

/** Saves `text` as a file through the browser's download, a save dialog in Electron. */
function downloadCsv(filename: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  // After the click has handed the URL to the download.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Export CSV: the table as it is on screen, built when clicked. */
export function ExportCsvButton({
  filename,
  build,
  disabled,
}: {
  filename: string;
  build: () => string;
  disabled?: boolean;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled}
      onClick={() => downloadCsv(filename, build())}
    >
      <HugeiconsIcon
        icon={Download04Icon}
        strokeWidth={2}
        data-icon="inline-start"
      />
      Export CSV
    </Button>
  );
}

/**
 * The usage strip's meter (`UsageBar`): a hairline track and its fill.
 * `tone` "quota" colours it by how full, as the strip does; "plain" draws
 * a neutral share.
 */
export function Meter({
  percent,
  tone = "plain",
  className,
}: {
  percent: number;
  tone?: "quota" | "plain";
  className?: string;
}) {
  const used = clamp(percent);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "bg-foreground/10 block h-1 overflow-hidden rounded-full",
        className,
      )}
    >
      <span
        className={cn(
          "block h-full rounded-full",
          tone === "quota" ? barTone(used) : "bg-foreground/55",
        )}
        style={{ width: `${used}%` }}
      />
    </span>
  );
}

/** A section with nothing in the window, while the others have rows. */
export function SectionEmpty({
  title,
  description,
}: {
  title: string;
  description?: ReactNode;
}) {
  return (
    <Empty className="gap-2 py-8">
      <EmptyHeader>
        <EmptyTitle className="text-[13px]">{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  );
}
