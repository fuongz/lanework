import { useEffect, useRef, useState } from "react";
import { ComposerCard } from "#/components/shared/common/composer-card";
import { usePulls } from "#/stores/pulls";

/**
 * An ordinary comment on a pull request.
 *
 * - Not the review footer, and placed apart from it. A review carries a
 *   verdict that can block a merge; this cannot. One control for both is how
 *   someone asking a question ends up requesting changes.
 * - NOTE: The box is cleared only after the post succeeds. A failed send that
 *   had already emptied the field loses the paragraph.
 * - The frame (outline, initial, send button) is {@link ComposerCard}, shared
 *   with an issue's Activity so both comment boxes are one shape.
 */
export function CommentBox({
  number,
  reply,
}: {
  number: number;
  /**
   * A quote to start a reply with, from a comment's Reply. `at` tells two
   * presses of the same comment apart, so the second one still lands.
   */
  reply?: { text: string; at: number } | null;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const busy = usePulls((state) => state.commentBusy);
  const postComment = usePulls((state) => state.postComment);

  // Appended, never replacing: a half-written reply survives quoting another
  // comment into it. Appended while rendering, so the quote is in the box on
  // the frame it gets focus; scrolling and focusing are the effect's part.
  // Starts empty, so a quote already there on mount is appended too.
  const [quoted, setQuoted] = useState<typeof reply>(null);
  if (reply !== quoted) {
    setQuoted(reply);
    if (reply)
      setBody((text) =>
        text.trim() ? `${text.trimEnd()}\n\n${reply.text}` : reply.text,
      );
  }
  useEffect(() => {
    if (!reply) return;
    const box = field.current;
    if (!box) return;
    box.scrollIntoView({ block: "center", behavior: "smooth" });
    box.focus();
    requestAnimationFrame(() => {
      box.selectionStart = box.selectionEnd = box.value.length;
    });
  }, [reply]);

  const ready = body.trim() !== "" && !busy;

  const send = () => {
    if (!ready) return;
    void postComment(number, body).then((result) => {
      setError(result.error ?? null);
      if (!result.error) setBody("");
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <ComposerCard ready={ready} sending={busy} onSend={send}>
        <textarea
          ref={field}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            // ⌘/Ctrl+Enter sends; Enter alone does not. A comment is prose, and
            // a lone Enter is how a paragraph gets its second line.
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              send();
            }
          }}
          placeholder="Leave a comment"
          rows={2}
          aria-label="Leave a comment"
          className="placeholder:text-muted-foreground field-sizing-content max-h-80 min-h-12 w-full resize-none bg-transparent text-sm outline-none"
        />
      </ComposerCard>
      {error && <p className="text-destructive text-xs/relaxed">{error}</p>}
    </div>
  );
}
