import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { BoardCard } from "#/../shared/projects";
import {
  CategoryDot,
  PriorityIcon,
  StatusIcon,
} from "#/components/shared/board/glyphs";
import { LabelChip } from "#/components/shared/board/label-chip";
import { LabelPicker } from "#/components/shared/board/label-picker";
import { RAIL, RailGroup, Row } from "#/components/shared/board/properties";
import {
  NONE,
  PRIORITY_LABEL,
} from "#/components/shared/board/properties.constants";
import { MarkdownEditor } from "#/components/shared/common/markdown-editor";
import {
  SelectContent,
  SelectItem,
} from "#/components/shared/navigation/select";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import { Button } from "#/components/ui/button";
import { Select, SelectTrigger, SelectValue } from "#/components/ui/select";
import { categoryOf, columnOf } from "#/lib/board-view";
import { parseIssueSearch } from "#/lib/issue-search";
import { useBoard } from "#/stores/board";

/**
 * Compose one issue.
 *
 * - A route, not a dialog, for the same reason the detail is one (FE-08/D5).
 *   A card being written is a place you can be, so Back leaves it, ⌘K can
 *   send you to it, and a half-typed issue survives a click on something
 *   else. It is also the only surface with room for a description.
 * - Category is the field this page exists for. The board mints a card's
 *   issue key from it (`taskId` stays null without one), and an unkeyed card
 *   is addressed by its raw id and blank in the column every list reserves
 *   for `FE-06`.
 */
export function NewIssue() {
  const { slug } = useParams({ from: "/_app/w/$slug/issues/new" });
  const prefill = useSearch({ from: "/_app/w/$slug/issues/new" });
  // Only the list's own filters, so leaving keeps the list as it was and
  // drops the prefill.
  const filters = parseIssueSearch(useSearch({ from: "/_app/w/$slug/issues" }));
  const navigate = useNavigate();
  const view = useBoard((state) => state.view);
  const active = useBoard((state) => state.active);
  const busy = useBoard((state) => state.busy);
  const createCard = useBoard((state) => state.createCard);

  // Seeded once from the URL, for "Create card from issue" on a GitHub issue.
  // Later changes to the URL do not overwrite what was typed.
  const [title, setTitle] = useState(() => (prefill.title ?? "").slice(0, 200));
  const [body, setBody] = useState(prefill.body ?? "");
  // Shows the board's own first lane until one is picked, rather than nothing.
  // The service defaults to it when `columnKey` is absent, so showing anything
  // else would be this page disagreeing with what it is about to do.
  const [columnKey, setColumnKey] = useState<string | null>(null);
  const [categoryKey, setCategoryKey] = useState(NONE);
  const [priority, setPriority] = useState(NONE);
  const [tags, setTags] = useState<string[]>([]);
  const formId = useId();

  const columns = view?.columns ?? [];
  const categories = view?.categories ?? [];
  const column = columnKey ?? columns[0]?.key ?? "";
  const stale = view?.stale ?? false;
  const saving = busy === "create";
  const ready = title.trim().length > 0 && !stale && !saving;

  const leave = () =>
    void navigate({ to: "/w/$slug/issues", params: { slug }, search: filters });

  const save = async () => {
    if (!ready) return;
    const result = await createCard({
      title: title.trim(),
      ...(body.trim() ? { body: body.trim() } : {}),
      ...(categoryKey === NONE ? {} : { categoryKey }),
      ...(column ? { columnKey: column } : {}),
      ...(priority === NONE
        ? {}
        : { priority: priority as BoardCard["priority"] }),
      ...(tags.length ? { tags } : {}),
    });
    // Stays put on failure, with the draft intact. The reason is already on
    // screen (`ProjectLayout` renders the store's error across every view),
    // and navigating away would take a person's unsaved paragraph with it.
    if (result.error || !result.card) return;

    // The detail route takes a task id, or the card id when the card has no
    // category and so no minted key; `lookup` resolves either.
    void navigate({
      to: "/w/$slug/issues/$taskId",
      params: { slug, taskId: result.card.taskId ?? result.card.id },
      search: filters,
    });
  };

  return (
    <form
      id={formId}
      // Two panels, not one page with a rail floating in it. The divider runs
      // the full height and each side scrolls on its own, so "what this issue
      // says" and "what this issue is" read as two places rather than one
      // column that happens to have fields at the end of it.
      className="flex min-h-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      // On the form, not on the title field. ⌘↵ has to save from the
      // description too (that is where the hands are when an issue is
      // finished), and Escape has to leave from anywhere for the same reason.
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void save();
        }
        if (event.key === "Escape") leave();
      }}
    >
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* NOTE: In the window's title bar, the way Codex has it. The bar is
            portalled out of this form's DOM, so Save names the form with
            `form`: a bare submit button out there submits nothing. ⌘↵ and
            Escape still reach the form's handler, because React bubbles a
            portal's events through the tree it was rendered from. */}
        <WindowTitlebar>
          <span className="bg-foreground/[0.06] text-muted-foreground truncate rounded px-1.5 py-0.5 text-xs">
            {active?.name ?? "Project"}
          </span>
          <span className="text-muted-foreground text-xs">›</span>
          <h1 className={WINDOW_TITLE}>New issue</h1>

          <div className="ml-auto flex items-center gap-1.5">
            <Button type="button" variant="ghost" onClick={leave}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={!ready}
              title={
                stale
                  ? "The board is a saved copy right now, so nothing can be created."
                  : undefined
              }
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </WindowTitlebar>

        {/* The detail page's column: one reading width, the title large,
            the description in its card. What is written here is what the
            issue looks like once it is saved. */}
        <div className="@container flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-5 px-5 pt-5 pb-8 @lg:px-8">
            <textarea
              aria-label="Issue title"
              placeholder="Issue title"
              value={title}
              // The service's own `MAX_TITLE`. Anything longer only buys a
              // refusal at the far end of a round trip.
              maxLength={200}
              rows={1}
              // biome-ignore lint/a11y/noAutofocus: the page exists to write this field; arriving anywhere else is a click wasted
              autoFocus
              disabled={stale}
              // No ground on focus, unlike every other borderless field in
              // this app. Those sit in a row of controls where a field has to
              // say which one you are in; this is the page's heading, and the
              // caret carries it. A textarea so a long title wraps, as the
              // saved issue's does.
              className="placeholder:text-muted-foreground/70 field-sizing-content -mx-1.5 block w-[calc(100%+0.75rem)] resize-none rounded-md bg-transparent px-1.5 py-0.5 text-[18px] leading-snug font-semibold tracking-tight text-balance outline-none @lg:text-[22px]"
              onChange={(event) =>
                setTitle(event.target.value.replace(/\n/g, " "))
              }
              onKeyDown={(event) => {
                // Enter saves, as it did when this was a one-line field: a
                // title is one line of meaning, however many it wraps to.
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void save();
                }
              }}
            />
            {/* NOTE: `min-h-0` on a flex child that scrolls. Without it the
                editor grows with its content and pushes the panel instead of
                scrolling inside it. */}
            <div className="border-sidebar-border focus-within:border-accent-brand flex min-h-60 flex-1 flex-col rounded-xl border px-4 py-3 transition-colors">
              <MarkdownEditor
                label="Description"
                placeholder="Add description…"
                value={body}
                onChange={setBody}
                // ⌘↵ and Escape are bound inside the editor: CodeMirror's
                // default keymap claims both, so the form's own handler never
                // sees them from the field a person is most likely to be
                // typing in.
                onSubmit={() => void save()}
                onCancel={leave}
                readOnly={stale}
                className="-mx-1.5 min-h-0 flex-1 text-[13px]"
              />
            </div>
          </div>
        </div>
      </section>

      <aside
        aria-label="Card properties"
        className="border-border flex w-72 shrink-0 flex-col border-l"
      >
        {/* The rail's own header band. It is no drag region: it does not sit
            at the window's top edge. */}
        <header className="border-border flex h-11 shrink-0 items-center border-b px-4">
          <span className="text-[13px] font-medium">Details</span>
        </header>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <RailGroup title="Properties">
            <Row label="Status">
              <StatusIcon column={columnOf(columns, column)} />
              <Select value={column} onValueChange={setColumnKey}>
                <SelectTrigger
                  size="sm"
                  aria-label="Status"
                  disabled={stale || !columns.length}
                  className={RAIL}
                >
                  <SelectValue>
                    {(value: string) => columnOf(columns, value)?.name ?? value}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {columns.map((entry) => (
                    <SelectItem key={entry.key} value={entry.key}>
                      {entry.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Row>

            <Row label="Priority">
              <PriorityIcon
                priority={
                  priority === NONE ? null : (priority as BoardCard["priority"])
                }
              />
              <Select
                value={priority}
                onValueChange={(value) => setPriority(value ?? NONE)}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Priority"
                  disabled={stale}
                  className={RAIL}
                >
                  <SelectValue>
                    {(value: string) => PRIORITY_LABEL[value] ?? value}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No priority</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="low">Low</SelectItem>
                </SelectContent>
              </Select>
            </Row>

            <Row label="Category">
              <CategoryDot
                category={
                  categoryKey === NONE
                    ? undefined
                    : categoryOf(categories, categoryKey)
                }
              />
              <Select
                value={categoryKey}
                onValueChange={(value) => setCategoryKey(value ?? NONE)}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Category"
                  disabled={stale}
                  className={RAIL}
                >
                  <SelectValue>
                    {(value: string) =>
                      value === NONE
                        ? "No category"
                        : (categoryOf(categories, value)?.name ?? value)
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No category</SelectItem>
                  {categories.map((entry) => (
                    <SelectItem key={entry.key} value={entry.key}>
                      {entry.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Row>

            <Row label="Labels">
              {/* The same control and the same word the detail rail uses. The
                two rails read as one panel to anyone who creates a card and
                then opens it, and a field that changes name between them is a
                field they look for twice. */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                {tags.map((tag) => (
                  <LabelChip
                    key={tag}
                    tag={tag}
                    labels={view?.labels ?? []}
                    onRemove={
                      stale
                        ? undefined
                        : () => setTags(tags.filter((entry) => entry !== tag))
                    }
                  />
                ))}
                <LabelPicker
                  tags={tags}
                  labels={view?.labels ?? []}
                  disabled={stale}
                  onChange={setTags}
                />
              </div>
            </Row>

            {/* Said in the rail rather than discovered afterwards. Without a
              category the board mints no `FE-06`, and a key is not something a
              card can be given later without every link to it changing. */}
            {categoryKey === NONE && (
              <p className="text-muted-foreground px-2 pt-2 text-xs leading-relaxed">
                No category means no issue key, so this card cannot be opened by
                key or found in ⌘K.
              </p>
            )}
          </RailGroup>
        </div>
      </aside>
    </form>
  );
}
