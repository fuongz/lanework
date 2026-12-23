/** The count on a title bar toggle's corner, in the accent the person picked. */
export function ToggleCount({
  count,
  testId,
}: {
  count: number;
  testId?: string;
}) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden="true"
      data-testid={testId}
      className="bg-accent-brand text-accent-brand-foreground ring-background absolute -top-0.5 -right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full px-[3px] text-[length:calc(9px*var(--lw-font-scale,1))] leading-none font-semibold tabular-nums ring-2"
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
