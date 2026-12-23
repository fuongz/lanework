import type { ReactNode } from "react";
import { cn } from "#/lib/utils";
import { FOOT_BAR } from "./floating-foot";

/**
 * Where the composer would be in a chat the user only reads: what it is at
 * the start, what it runs on at the end.
 */
export function ReadOnlyBar({
  end,
  children,
  "data-testid": testId,
}: {
  end?: ReactNode;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div data-testid={testId} className={cn(FOOT_BAR, "justify-between gap-4")}>
      <div className="flex min-w-0 items-center gap-1.5">{children}</div>
      {end}
    </div>
  );
}
