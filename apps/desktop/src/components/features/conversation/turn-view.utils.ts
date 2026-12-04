import type { Turn } from "#/../shared/conversation";
import { splitHandoffText, splitSummary } from "#/../shared/conversation";
import { firstLine, textLines, turnText } from "#/lib/conversation-format";

/** A TOC entry: a prompt, its answer's first line, and the next. */
export interface PromptLine {
  id: string;
  prompt: string;
  reply: string;
  /** The answer's next line, quoted under the first in the hover card. */
  more: string;
  /** Before the latest compaction: out of the model's context. */
  compacted?: boolean;
  /** Folded away in the chat now: a jump unfolds it first. */
  folded?: boolean;
}

/** The TOC's lines, one for each prompt and its answer. */
export function promptLines(turns: Turn[]): PromptLine[] {
  const out: PromptLine[] = [];
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (turn?.role !== "user") continue;
    const said: string[] = [];
    for (let j = i + 1; j < turns.length && said.length < 2; j++) {
      const next = turns[j];
      if (!next || next.role === "user") break;
      said.push(...textLines(turnText(next), 2 - said.length));
    }
    out.push({
      id: turn.id,
      prompt: (() => {
        const text = splitHandoffText(turn.text)?.message ?? turn.text;
        // BE-06: a titled follow-up reads as its title.
        const titled = splitSummary(text);
        return firstLine(titled?.summary ?? text) || "(attachment)";
      })(),
      reply: said[0] ?? "",
      more: said[1] ?? "",
    });
  }
  return out;
}
