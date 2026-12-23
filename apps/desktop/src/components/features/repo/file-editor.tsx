// The open text file of Repository › Files, editable through Pierre's edit
// mode. Loaded on demand (`file-view.tsx` imports it lazily), so the editor
// code (`@pierre/diffs/edit`) is fetched the first time a text file opens.
//
// `CodeView` with one `file` item rather than `File`: it virtualizes, so a
// two-megabyte file draws the lines on screen, not forty thousand of them,
// and it is the same renderer (theme, highlighter, font) the diffs use.
import {
  HelpCircleIcon,
  QuoteDownIcon,
  SentIcon,
} from "@hugeicons/core-free-icons";
import type { CodeViewItem } from "@pierre/diffs";
import {
  Editor,
  type EditorFactory,
  type EditorOptions,
  type EditorType,
  EditStateManager,
} from "@pierre/diffs/edit";
import {
  CodeView,
  type CodeViewHandle,
  EditProvider,
} from "@pierre/diffs/react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { cn } from "cn";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDark } from "#/hooks/use-dark";
import {
  configuredIndent,
  INDENT_CONFIG_FILES,
  type IndentConfigs,
} from "#/lib/indent-config";
import { desktopSurface } from "#/server/desktop";
import {
  ASSISTANT_HANDOFF,
  useComposerHandoff,
} from "#/stores/composer-handoff";
import { findInFiles, useFiles } from "#/stores/files";

/** Every editor of this screen is a plain Pierre editor, keyed by the caller. */
const createEditor: EditorFactory<undefined, undefined> = (
  type,
  options,
  editStateKey,
) => new Editor(type, options, editStateKey);

type FileEditorOptions = Omit<
  EditorOptions<EditorType, undefined, undefined>,
  "onChange"
>;

/**
 * The editor's options: the defaults are what is wanted (find/replace,
 * multi-cursor, bracket matching, auto-surround, move line, comments), and
 * a popover over a selection (FE-215).
 *
 * NOTE: No `clipboard` provider. Pierre's own needs `readText`, and this
 * window refuses `clipboard-read` (`electron/main/index.ts`) and has no
 * preload clipboard, so `navigator.clipboard.readText()` would reject and
 * break ⌘V. Without the option ⌘V goes through the native `paste` event,
 * which Electron's Edit menu fires and which carries Pierre's
 * multi-selection data too.
 */
function editorOptions(
  path: string,
  actions: { current: SelectionActions },
): FileEditorOptions {
  return {
    matchBrackets: true,
    autoSurround: "default",
    enabledSelectionAction: true,
    renderSelectionAction: selectionPopover(path, actions),
  };
}

/** What the selection's popover does (FE-215). */
interface SelectionActions {
  /**
   * Hands the selection, with its place, to the project's Assistant; the
   * question goes under it when there is one.
   */
  ask: (reference: string, code: string, question?: string) => void;
}

/** The fence's language for a path: its extension, which Markdown reads. */
function fenceLanguage(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") ? path.slice(dot + 1) : "";
}

/** `path:12` or `path:12-20`, one-based, as an agent reads a place. */
function lineReference(path: string, start: number, end: number): string {
  return start === end ? `${path}:${start}` : `${path}:${start}-${end}`;
}

/**
 * The popover over a selection (FE-215): Ask Assistant and Copy reference.
 * It is drawn in CodeView's shadow root, so it is plain DOM styled by the
 * `.lw-selection` rules in `unsafeCSS`, not by the app's classes.
 */
type Icon = typeof HelpCircleIcon;

/** A Hugeicons icon as plain SVG, for DOM drawn outside React. */
function iconElement(icon: Icon): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attributes] of icon) {
    const part = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (name === "key") continue;
      // `strokeWidth` → `stroke-width`: the icons are written for JSX.
      const attribute = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      part.setAttribute(
        attribute,
        attribute === "stroke-width" ? "1.8" : String(value),
      );
    }
    svg.append(part);
  }
  return svg;
}

function selectionPopover(
  path: string,
  actions: { current: SelectionActions },
): NonNullable<FileEditorOptions["renderSelectionAction"]> {
  return (context) => {
    const root = document.createElement("div");
    root.className = "lw-selection";
    /** The selected lines, whole: their place and their text. */
    const lines = () => {
      const { start, end } = context.selection;
      // A selection ending at a line's very start does not take that line.
      const last =
        end.character === 0 && end.line > start.line ? end.line - 1 : end.line;
      const text: string[] = [];
      for (let line = start.line; line <= last; line++)
        text.push(context.textDocument.getLineText(line));
      return {
        reference: lineReference(path, start.line + 1, last + 1),
        code: text.join("\n"),
      };
    };
    const ask = (question?: string) => {
      const { reference, code } = lines();
      actions.current.ask(reference, code, question);
      context.close();
    };
    const button = (label: string, icon: Icon | null, run: () => void) => {
      const element = document.createElement("button");
      element.type = "button";
      if (icon) element.append(iconElement(icon));
      element.append(label);
      // Keep the selection: a press would otherwise move the caret first.
      element.addEventListener("mousedown", (event) => event.preventDefault());
      element.addEventListener("click", run);
      return element;
    };

    // As the chat's selection bar (`selection-actions.tsx`): a question,
    // then Explain and Mention. Each opens the Assistant with the lines in
    // its composer, the question under them, to be sent from there.
    const field = document.createElement("input");
    field.placeholder = "Ask about this…";
    field.setAttribute("aria-label", "Ask about this");
    const send = button("", SentIcon, () => {
      if (field.value.trim()) ask(field.value.trim());
    });
    send.setAttribute("aria-label", "Ask");
    send.hidden = true;
    // The editor's keys stay out of the field: Enter asks, Esc closes.
    for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input"])
      field.addEventListener(type, (event) => event.stopPropagation());
    field.addEventListener("input", () => {
      send.hidden = !field.value.trim();
    });
    field.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter" && field.value.trim()) {
        event.preventDefault();
        ask(field.value.trim());
      } else if (event.key === "Escape") context.close();
    });
    const rule = document.createElement("span");
    rule.className = "lw-rule";
    rule.setAttribute("aria-hidden", "true");
    root.setAttribute("role", "toolbar");
    root.setAttribute("aria-label", "Selection actions");
    root.append(
      field,
      send,
      rule,
      button("Explain", HelpCircleIcon, () => ask("Explain this.")),
      button("Mention", QuoteDownIcon, () => ask()),
    );
    return root;
  };
}

/**
 * One indent step, in characters, for the indent guides when the repository
 * names none: the smallest leading run of spaces among the first lines (2 or
 * 4 in practice), and the tab width (`--diffs-tab-size`, 2) for a file
 * indented with tabs. A block comment's ` * ` lines are aligned, not
 * indented, so they never count.
 */
function indentStep(text: string): { step: number; tabs: boolean } {
  let step = 0;
  let tabs = 0;
  let spaces = 0;
  const lines = text.split("\n", 2_000);
  for (const line of lines) {
    if (line.startsWith("\t")) {
      tabs++;
      continue;
    }
    const run = line.length - line.trimStart().length;
    if (run === 0 || run === line.length) continue;
    if (line.trimStart().startsWith("*")) continue;
    spaces++;
    if (step === 0 || run < step) step = run;
  }
  if (tabs > spaces) return { step: 2, tabs: true };
  return { step: step === 0 ? 2 : Math.min(step, 8), tabs: false };
}

const indentCache = new Map<string, Promise<IndentConfigs>>();

/**
 * The repository root's formatter configs, read once per project and folder.
 * A config the person edits is read again on the next file opened after a
 * minute, not on every open.
 */
function indentConfigs(slug: string, folder: number): Promise<IndentConfigs> {
  const key = `${slug}\u0000${folder}`;
  const cached = indentCache.get(key);
  if (cached) return cached;
  const read = async (names: string[]): Promise<string | null> => {
    for (const name of names) {
      try {
        const view = await desktopSurface("worktree").view(slug, name, folder);
        if (view.kind === "text") return view.text;
      } catch {
        // Unreadable counts as absent: the guess from the text takes over.
      }
    }
    return null;
  };
  const configs = Promise.all([
    read(INDENT_CONFIG_FILES.editorconfig),
    read(INDENT_CONFIG_FILES.biome),
    read(INDENT_CONFIG_FILES.prettier),
  ]).then(([editorconfig, biome, prettier]) => ({
    editorconfig,
    biome,
    prettier,
  }));
  indentCache.set(key, configs);
  setTimeout(() => indentCache.delete(key), 60_000);
  return configs;
}

export function FileEditor({
  editKey,
  path,
  footSpace = 0,
}: {
  /** The retained draft's key: project, folder and path. */
  editKey: string;
  path: string;
  /** Px kept clear at the end, for what floats over its foot. */
  footSpace?: number;
}) {
  const dark = useDark();
  const view = useRef<CodeViewHandle<undefined, undefined>>(null);
  const revealAt = useFiles((state) => state.revealAt);
  const clearReveal = useFiles((state) => state.clearReveal);
  const edit = useFiles((state) => state.edit);
  const revision = useFiles((state) => state.buffers[path]?.revision ?? 0);
  const navigate = useNavigate();
  const { slug } = useParams({ strict: false });
  const hand = useComposerHandoff((state) => state.hand);

  // FE-215: the selection's popover asks the Assistant about it, in its own
  // chat: the place and the code go in its composer, to be asked about.
  const actions = useRef<SelectionActions>({ ask: () => undefined });
  useEffect(() => {
    actions.current = {
      ask: (reference, code, question) => {
        if (!slug) return;
        const fence = code.includes("```") ? "````" : "```";
        hand(
          ASSISTANT_HANDOFF,
          `\`${reference}\`\n\n${fence}${fenceLanguage(path)}\n${code.replace(/\n$/, "")}\n${fence}\n${question ? `\n${question}\n` : ""}`,
        );
        void navigate({ to: "/w/$slug/assistant", params: { slug } });
      },
    };
  }, [slug, path, hand, navigate]);
  const editing = useMemo(() => editorOptions(path, actions), [path]);

  // The text pushed into the editor: the buffer's at mount and whenever the
  // store replaced it (`revision`), never what was typed (that would loop).
  // NOTE: State, not a ref: it is read during render, and a new revision is
  // taken in render the way React stores info from previous renders.
  const [input, setInput] = useState(() => {
    const text = useFiles.getState().buffers[path]?.text ?? "";
    // A draft Pierre still retains for this key from before (the tab was
    // closed, or the edits dropped) would come back over the store's text:
    // drop it, so the buffer is the one truth.
    const retained = EditStateManager.get("file", editKey);
    if (retained && retained.document.getText() !== text)
      EditStateManager.clear("file", editKey);
    return { revision, text };
  });
  let pushed = input;
  if (input.revision !== revision) {
    pushed = { revision, text: useFiles.getState().buffers[path]?.text ?? "" };
    setInput(pushed);
  }
  const text = pushed.text;
  // Read once per file: a guide that moved while typing would only distract.
  // biome-ignore lint/correctness/useExhaustiveDependencies: by `path`, not `text`
  const guessed = useMemo(() => indentStep(text), [path]);
  // The repository's formatter config wins over the guess: 2 spaces in a
  // Biome repo is one guide per 2 columns, whatever the file's comments do.
  // A tab-indented file keeps the tab's drawn width: a configured 4 would
  // put a guide on every other tab.
  const folder = useFiles((state) => state.folder);
  const configKey = `${slug}\u0000${folder}\u0000${path}`;
  const [configured, setConfigured] = useState<{
    key: string;
    step: number | null;
  } | null>(null);
  useEffect(() => {
    if (!slug) return;
    let live = true;
    void indentConfigs(slug, folder).then((configs) => {
      if (live)
        setConfigured({
          key: configKey,
          step: configuredIndent(configs, path),
        });
    });
    return () => {
      live = false;
    };
  }, [slug, folder, path, configKey]);
  const step = guessed.tabs
    ? guessed.step
    : ((configured?.key === configKey ? configured.step : null) ??
      guessed.step);

  const options = useMemo(
    () => ({
      theme: { dark: "pierre-dark", light: "pierre-light" },
      themeType: dark ? ("dark" as const) : ("light" as const),
      overflow: "scroll" as const,
      // The pane's ground (`--editor` in app.css), not pierre-dark's near
      // black. The unsafe layer comes after the theme's, and the active
      // line is mixed from this, so it follows.
      //
      // `[data-code]` keeps scrolling sideways, but its own bar is hidden:
      // `SidewaysBar` below draws one at the pane's foot (see there).
      // The app's tokens cross into the shadow root as custom properties,
      // for the selection bar.
      unsafeCSS: `:host { --diffs-dark-bg: var(--editor); --diffs-light-bg: var(--editor);
          --lw-popover: var(--popover); --lw-popover-foreground: var(--popover-foreground);
          --lw-border: color-mix(in oklch, var(--border), transparent 30%); --lw-muted: var(--muted-foreground); }
        [data-code] { scrollbar-width: none; }
        [data-code]::-webkit-scrollbar { display: none; }
        /* Pierre frames its popover; the bar below is the frame. Its rules
           sit outside the layers, so only !important wins. */
        [data-selection-action-popover] {
          padding: 0 !important;
          background: none !important;
          border: 0 !important;
          box-shadow: none !important;
        }
        .lw-selection {
          display: flex;
          align-items: center;
          gap: 2px;
          height: 36px;
          box-sizing: border-box;
          padding: 0 4px 0 12px;
          border-radius: 9999px;
          background: var(--lw-popover);
          color: var(--lw-popover-foreground);
          border: 1px solid var(--lw-border);
          box-shadow: 0 1px 2px rgb(0 0 0 / 0.05), 0 10px 30px -8px rgb(0 0 0 / 0.18);
          font-family: var(--ui-font, system-ui), system-ui, sans-serif;
          font-size: calc(12px * var(--lw-font-scale, 1));
        }
        .lw-selection input {
          all: unset;
          width: 128px;
          font-size: calc(12px * var(--lw-font-scale, 1));
          line-height: 16px;
        }
        .lw-selection input::placeholder { color: var(--lw-muted); }
        .lw-selection button {
          all: unset;
          display: flex;
          align-items: center;
          gap: 4px;
          height: 28px;
          padding: 0 10px;
          border-radius: 9999px;
          font-size: calc(12px * var(--lw-font-scale, 1));
          cursor: default;
          transition: background-color 150ms;
        }
        .lw-selection button[hidden] { display: none; }
        .lw-selection button svg { width: 14px; height: 14px; }
        .lw-selection button:hover,
        .lw-selection button:focus-visible {
          background: ${dark ? "rgb(255 255 255 / 0.06)" : "rgb(0 0 0 / 0.06)"};
        }
        .lw-selection .lw-rule {
          width: 1px;
          height: 16px;
          margin: 0 4px;
          background: var(--lw-border);
        }
        [data-indent] {
          display: inline-block;
          vertical-align: top;
          background-image: repeating-linear-gradient(to right, ${dark ? "rgb(255 255 255 / 0.1)" : "rgb(0 0 0 / 0.1)"} 0 1px, transparent 1px ${step}ch);
        }`,
      // The leading whitespace as its own span (`data-char="0"`), which
      // `markIndents` tags and the rule above draws a hairline on at every
      // indent step, as an IDE's indent guides. Pierre has none (1.6.4).
      useTokenTransformer: true,
      // The header above is this screen's own; the library's would repeat it.
      disableFileHeader: true,
      // NOTE: The JS highlighter. The window's CSP blocks the wasm one (see
      // `patch-view.tsx`).
      preferredHighlighter: "shiki-js" as const,
      // A minified bundle is one enormous line; past these it is drawn plain
      // rather than tokenised for seconds.
      tokenizeMaxLineLength: 2_000,
      tokenizeMaxLength: 400_000,
      layout: { paddingTop: 4, paddingBottom: 8 + footSpace, gap: 0 },
    }),
    [dark, step, footSpace],
  );

  // NOTE: `cacheKey` moves with `revision`. Pierre compares the file it is
  // given by it, so a revert to the text it was first given still reaches
  // the editor as a new document; `version` tells CodeView the item moved.
  const items = useMemo<CodeViewItem<undefined>[]>(
    () => [
      {
        id: path,
        type: "file",
        file: {
          name: path,
          contents: text,
          cacheKey: `${editKey}@${revision}`,
        },
        version: revision,
        edit: true,
      },
    ],
    [path, text, editKey, revision],
  );

  // A ⌘⇧F result or a Markdown link asked for a line (FE-149, FE-230): scroll
  // there and put the caret on it, once. CodeView needs a few frames to lay out
  // the text it just got, so the request waits for the editor, then clears.
  useEffect(() => {
    if (!revealAt || revealAt.path !== path) return;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      const line = revealAt.line;
      const editor = view.current?.getEditor(path);
      if (!editor && tries++ < 30) {
        frame = requestAnimationFrame(attempt);
        return;
      }
      view.current?.scrollTo({
        type: "line",
        id: path,
        lineNumber: line,
        align: "center",
      });
      if (editor) editor.focus({ lineNumber: line, preventScroll: true });
      else
        view.current?.setSelectedLines({
          id: path,
          range: { start: line, end: line },
        });
      clearReveal();
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [revealAt, path, clearReveal]);

  const getEditStateKey = useCallback(() => editKey, [editKey]);
  const onItemEditChange = useCallback(
    (event: { file: { contents: string } }) => edit(path, event.file.contents),
    [edit, path],
  );
  const onItemEditComplete = useCallback(() => "accept" as const, []);

  const pane = useRef<HTMLDivElement>(null);

  // Back on a file, it opens where it was left, down and across: its
  // scroll is kept by key while the app runs. Not when a search result
  // asked for a line.
  useEffect(() => {
    const root = pane.current;
    const scroller = root?.firstElementChild;
    if (!root || !(scroller instanceof HTMLElement)) return;
    const saved = scrolls.get(editKey);
    const restoring = saved && useFiles.getState().revealAt?.path !== path;
    let code: HTMLElement | null = null;
    const keep = () =>
      scrolls.set(editKey, {
        top: scroller.scrollTop,
        left: code?.scrollLeft ?? 0,
      });
    // A few frames: CodeView lays the text out (in its shadow root), then
    // the heights and widths are there.
    let frame = 0;
    let tries = 0;
    const settle = () => {
      if (!code) {
        code = codeIn(root);
        code?.addEventListener("scroll", keep, { passive: true });
      }
      if (restoring && saved) {
        scroller.scrollTop = saved.top;
        if (code) code.scrollLeft = saved.left;
      }
      const done =
        code !== null &&
        (!restoring ||
          !saved ||
          (Math.abs(scroller.scrollTop - saved.top) <= 1 &&
            Math.abs((code?.scrollLeft ?? 0) - saved.left) <= 1));
      if (!done && ++tries < 20) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    scroller.addEventListener("scroll", keep, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", keep);
      code?.removeEventListener("scroll", keep);
    };
  }, [editKey, path]);

  // The indent guides: tag each line's leading whitespace as Pierre draws
  // (and redraws, on scroll and on edits) the lines.
  useEffect(() => {
    const root = pane.current;
    if (!root) return;
    let observer: MutationObserver | null = null;
    let frame = 0;
    let tries = 0;
    const find = () => {
      const code = codeIn(root);
      if (!code) {
        if (++tries < 60) frame = requestAnimationFrame(find);
        return;
      }
      markIndents(code);
      observer = new MutationObserver(() => markIndents(code));
      observer.observe(code, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    };
    frame = requestAnimationFrame(find);
    // Caught on the way down, before the editor's own press moves the caret.
    root.addEventListener("pointerdown", findName, true);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      root.removeEventListener("pointerdown", findName, true);
    };
  }, []);

  return (
    <EditProvider createEditor={createEditor}>
      <div ref={pane} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <CodeView
          ref={view}
          items={items}
          options={options}
          editorOptions={editing}
          getEditStateKey={getEditStateKey}
          onItemEditChange={onItemEditChange}
          // The buffer already has every change; what the editor ends with on
          // unmount is retained under `editKey`, not installed anywhere.
          onItemEditComplete={onItemEditComplete}
          // The scroller CodeView virtualizes against — see `patch-view.tsx`.
          className="min-h-0 min-w-0 flex-1 scroll-pb-[var(--chat-foot,0px)] overflow-y-auto"
        />
        <SidewaysBar pane={pane} footSpace={footSpace} />
      </div>
    </EditProvider>
  );
}

/** Each open file's scroll, by edit key, while the app runs. */
const scrolls = new Map<string, { top: number; left: number }>();

// FE-215: ⌘-click a name to find it in the project's files (⌘⇧F). Not
// Pierre's `onTokenClick`: its edit mode keeps token clicks to itself.
// The click's own token span holds the name, split from its punctuation
// by `useTokenTransformer`.
function findName(event: PointerEvent) {
  if (!(event.metaKey || event.ctrlKey)) return;
  const target = event.composedPath()[0];
  if (!(target instanceof Element)) return;
  const token = target.closest("[data-char]")?.textContent ?? "";
  const name = /[\p{L}\p{N}_$]+/u.exec(token)?.[0];
  if (!name) return;
  event.preventDefault();
  event.stopPropagation();
  findInFiles(name);
}

/**
 * Tags each line's first span when it is only whitespace (`data-indent`),
 * so the guide rule draws on the indent and not on code. Idempotent: a
 * span whose text changed is re-tagged either way.
 */
function markIndents(code: HTMLElement) {
  for (const span of code.querySelectorAll<HTMLElement>(
    '[data-line] > [data-char="0"]',
  )) {
    const indent = /^[ \t]+$/.test(span.textContent ?? "");
    if (indent !== span.hasAttribute("data-indent"))
      span.toggleAttribute("data-indent", indent);
  }
}

/** The file's `[data-code]`, inside the shadow root CodeView draws it in. */
function codeIn(pane: HTMLElement): HTMLElement | null {
  for (const element of pane.querySelectorAll("*")) {
    const code = element.shadowRoot?.querySelector<HTMLElement>("[data-code]");
    if (code) return code;
  }
  return null;
}

/**
 * The sideways scrollbar, at the pane's foot.
 *
 * Pierre scrolls each file's `[data-code]` sideways by itself, so its bar
 * sits under the file's last line: mid-pane on a short file, out of sight
 * on a long one until its end. That bar is hidden and this one, a plain
 * scroller as wide as the code, mirrors it both ways, as an editor's does.
 *
 * NOTE: Re-read on scroll, wheel, typing and resize rather than observed.
 * The code lives in a shadow root and its lines are virtualized, so the
 * element and its width change as the file scrolls or is edited.
 */
function SidewaysBar({
  pane,
  footSpace,
}: {
  pane: React.RefObject<HTMLDivElement | null>;
  /** How far above the foot it stands: over what floats there. */
  footSpace: number;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const root = pane.current;
    const track = bar.current;
    if (!root || !track) return;
    let code: HTMLElement | null = null;
    let frame = 0;
    let retry = 0;
    let tries = 0;
    // The side that moved last; the other follows without echoing back.
    let syncing = false;

    const fromCode = () => {
      if (!code || syncing) return;
      syncing = true;
      track.scrollLeft = code.scrollLeft;
      requestAnimationFrame(() => {
        syncing = false;
      });
    };
    const measure = () => {
      frame = 0;
      const next = codeIn(root);
      if (next !== code) {
        if (code) {
          code.removeEventListener("scroll", fromCode);
          resize.unobserve(code);
        }
        code = next;
        if (code) {
          code.addEventListener("scroll", fromCode, { passive: true });
          resize.observe(code);
        }
      }
      // The editor entry loads lazily and CodeView lays out a frame later:
      // nothing fires when the code first appears, so look again shortly.
      if (!code || code.scrollWidth === 0) {
        if (tries++ < 40) retry = window.setTimeout(schedule, 150);
        return setVisible(false);
      }
      tries = 0;
      // The code is narrower than this bar by the pane's vertical
      // scrollbar; widen the track by as much so both ranges are equal.
      setWidth(code.scrollWidth + track.clientWidth - code.clientWidth);
      setVisible(code.scrollWidth > code.clientWidth + 1);
      track.scrollLeft = code.scrollLeft;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // A sideways wheel outside the lines (under a short file's last line,
    // over the bar) would scroll nothing: `[data-code]` takes it only over
    // itself. Hand it the delta there; over the code the browser does it.
    const sideways = (event: WheelEvent) => {
      schedule();
      if (!code || event.composedPath().includes(code)) return;
      // Shift+wheel on a mouse: its vertical delta is the sideways one.
      const shifted = event.shiftKey && event.deltaX === 0;
      const delta = shifted ? event.deltaY : event.deltaX;
      // A mostly vertical trackpad swipe stays the pane's own scroll.
      if (delta === 0 || (!shifted && Math.abs(delta) < Math.abs(event.deltaY)))
        return;
      const step = event.deltaMode === 1 ? delta * 16 : delta;
      code.scrollLeft += step;
      event.preventDefault();
    };
    const fromBar = () => {
      if (!code || syncing) return;
      syncing = true;
      code.scrollLeft = track.scrollLeft;
      requestAnimationFrame(() => {
        syncing = false;
      });
    };

    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    schedule();
    // Capture: scroll does not bubble, and the code's events come retargeted
    // out of its shadow root.
    root.addEventListener("scroll", schedule, { capture: true, passive: true });
    // Not passive: a sideways wheel outside the code is taken over.
    root.addEventListener("wheel", sideways, { capture: true, passive: false });
    root.addEventListener("input", schedule, true);
    root.addEventListener("keyup", schedule, true);
    track.addEventListener("scroll", fromBar, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(retry);
      resize.disconnect();
      root.removeEventListener("scroll", schedule, true);
      root.removeEventListener("wheel", sideways, true);
      root.removeEventListener("input", schedule, true);
      root.removeEventListener("keyup", schedule, true);
      track.removeEventListener("scroll", fromBar);
      code?.removeEventListener("scroll", fromCode);
    };
  }, [pane]);

  return (
    <div
      ref={bar}
      aria-hidden="true"
      className={cn(
        "shrink-0 overflow-x-auto overflow-y-hidden",
        footSpace > 0 && "absolute inset-x-0 z-10",
        !visible && "hidden",
      )}
      style={footSpace > 0 ? { bottom: footSpace } : undefined}
    >
      <div className="h-px" style={{ width }} />
    </div>
  );
}
