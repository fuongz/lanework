// A tool's name as the chat shows it: Lanework's own with its mark and a
// short name (SessionStart), any other as it is.
import { laneworkToolName } from "#/../shared/tool-names";
import logo from "#/components/shared/common/lanework-logo.png";
import { cn } from "#/lib/utils";

export function ToolName({
  tool,
  fallback,
  className,
}: {
  tool: string;
  /** What any other tool reads as; its own name when absent. */
  fallback?: string;
  className?: string;
}) {
  const short = laneworkToolName(tool);
  if (!short) return <span className={className}>{fallback ?? tool}</span>;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 align-[-0.15em]",
        className,
      )}
    >
      <img src={logo} alt="" className="size-[1em] shrink-0 rounded-[3px]" />
      {short}
    </span>
  );
}
