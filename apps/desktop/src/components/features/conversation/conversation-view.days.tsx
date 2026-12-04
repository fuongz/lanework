import { useEffect, useMemo, useState } from "react";
import type { AssistantDayMarker } from "#/../shared/assistant";
import type { Turn } from "#/../shared/conversation";

/**
 * Where the Assistant's evening wrap closed a day (FE-206), in this
 * conversation: the turn ids a divider goes before, each with the day it
 * opens. Empty for any conversation the wrap never ran in, so every other
 * chat reads nothing more than one short list per open.
 */
export function useDayBreaks(
  project: string | null,
  id: string,
  turns: readonly Turn[],
): Map<string, number> {
  const [marks, setMarks] = useState<AssistantDayMarker[]>([]);
  useEffect(() => {
    const surface = window.desktop?.assistant;
    if (!project || !surface) return;
    let gone = false;
    const read = () =>
      void surface
        .days(project)
        .then((next) => {
          if (!gone) setMarks(next.filter((mark) => mark.conversation === id));
        })
        .catch(() => {});
    read();
    const off = surface.onChanged((event) => {
      if (event.what === "activity") read();
    });
    return () => {
      gone = true;
      off();
    };
  }, [project, id]);
  return useMemo(() => {
    const breaks = new Map<string, number>();
    for (const mark of marks) {
      // The first turn of the user's after the wrap opens the next day.
      const next = turns.find(
        (turn) => turn.role === "user" && Date.parse(turn.at) > mark.at,
      );
      if (next && !breaks.has(next.id)) breaks.set(next.id, mark.at);
    }
    return breaks;
  }, [marks, turns]);
}

/** "Thursday, Dec 4": the day the turn below the line was sent on. */
function dayLabel(at: number): string {
  return new Date(at).toLocaleDateString([], {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
}

/** A hairline with the day it opens, between two of the Assistant's days. */
export function DayDivider({ at }: { at: string }) {
  const parsed = Date.parse(at);
  if (Number.isNaN(parsed)) return null;
  return (
    <div className="text-muted-foreground flex items-center gap-3 py-2 text-xs font-medium">
      <span aria-hidden="true" className="bg-border h-px flex-1" />
      {dayLabel(parsed)}
      <span aria-hidden="true" className="bg-border h-px flex-1" />
    </div>
  );
}
