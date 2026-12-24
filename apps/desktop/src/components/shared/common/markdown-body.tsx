import {
  ArrowDown02Icon,
  ArrowUp02Icon,
  Copy01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { ImagePreview } from "#/../shared/conversation";
import { opensByDefault } from "#/../shared/worktree";
import { CodeBlock } from "#/components/shared/common/markdown-body.code-block";
import {
  FileActionsContext,
  FileOpenerContext,
  ImageSourceContext,
  ImageViewerContext,
} from "#/components/shared/common/markdown-body.context";
import {
  MermaidDialog,
  MermaidView,
} from "#/components/shared/common/markdown-body.mermaid";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { fileIconToken } from "#/components/shared/diff/diff-icons.constants";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import { Empty, EmptyDescription, EmptyHeader } from "#/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useCopy } from "#/hooks/use-copy";
import {
  type Block,
  type ImageSpan,
  type Inline,
  inlines,
  type LinkSpan,
  type ListBlock,
  parseMarkdown,
} from "#/lib/markdown";
import {
  cellText,
  nextSort,
  sortRows,
  type TableSort,
  tableMarkdown,
} from "#/lib/markdown-table";
import { cn } from "#/lib/utils";

/** Draws a link, for the readers that follow links. */
export type LinkRenderer = (span: LinkSpan) => ReactNode;

/**
 * The body's link renderer.
 *
 * With none (every card body), links are not even parsed: they stay the text
 * they were written as.
 */
const LinkContext = createContext<LinkRenderer | null>(null);

/** A path the lightbox can show, by its extension. */
const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/**
 * An image drawn in place: a skeleton while main reads it, then the image,
 * which opens the lightbox on click.
 *
 * `fallback` is drawn where there is no reader (outside the chat) or the
 * image cannot be read: gone, out of scope, too big.
 */
export function ImageThumb({
  path,
  alt,
  fallback,
  className,
}: {
  path: string;
  alt: string;
  fallback: ReactNode;
  /** The image's size limits, e.g. `max-h-80`. */
  className?: string;
}) {
  const source = useContext(ImageSourceContext);
  const view = useContext(ImageViewerContext);
  const [preview, setPreview] = useState<ImagePreview | undefined>(() =>
    source?.cached(path),
  );
  useEffect(() => {
    if (!source) return;
    const known = source.cached(path);
    setPreview(known);
    if (known) return;
    let live = true;
    void source.read(path).then((found) => {
      if (live) setPreview(found);
    });
    return () => {
      live = false;
    };
  }, [source, path]);
  if (!source || preview?.found === false) return <>{fallback}</>;
  // Spans, not divs: an image in a reply sits inside a `<p>`.
  if (!preview)
    return (
      <span
        role="status"
        aria-label={`Image ${alt || path}`}
        className="bg-muted block aspect-square w-48 max-w-full animate-pulse rounded-lg"
      />
    );
  const image = (
    <img
      src={preview.url}
      alt={alt}
      title={path}
      className={`bg-foreground/[0.03] block max-w-full rounded-lg object-contain ${className ?? "max-h-80"}`}
    />
  );
  if (!view) return image;
  return (
    <button
      type="button"
      onClick={() => view(path)}
      title={`Open ${path}`}
      className="focus-visible:ring-ring/40 block max-w-full cursor-zoom-in rounded-lg outline-none focus-visible:ring-2"
    >
      {image}
    </button>
  );
}

/** A local path from an image's `src`, or null for a remote one. */
function imagePath(src: string): string | null {
  if (src.startsWith("file://"))
    try {
      return decodeURIComponent(new URL(src).pathname);
    } catch {
      return null;
    }
  return /^[a-z][a-z0-9+.-]*:/i.test(src) ? null : src;
}

/**
 * `![alt](src)` in the chat: the image itself, when it is a local image the
 * conversation may read. Otherwise its file badge, or a link to a remote one.
 */
function InlineImage({ span, chat }: { span: ImageSpan; chat: boolean }) {
  const link = useContext(LinkContext);
  const path = imagePath(span.src);
  const asLink = link
    ? link({
        kind: "link",
        text: span.alt || span.src,
        href: span.src,
        wiki: false,
        raw: span.raw,
      })
    : span.raw;
  if (!path || !IMAGE_PATH.test(path)) return <>{asLink}</>;
  return (
    <ImageThumb
      path={path}
      alt={span.alt}
      fallback={<FileBadge value={path} path={path} chat={chat} />}
    />
  );
}

/**
 * How the body is drawn.
 *
 * `default` is every card body's. `chat` is the conversation view's: bigger
 * type, bordered tables with rounded corners, inline code as pills, and bare
 * `https://…` read as links.
 */
type MarkdownVariant = "default" | "chat";
const VariantContext = createContext<MarkdownVariant>("default");

/**
 * A bare URL in running text. It stops before trailing punctuation, so
 * `see https://x.dev.` links `https://x.dev`.
 */
const BARE_URL = /https?:\/\/[^\s<>()[\]`]*[^\s<>()[\]`.,;:!?'"]/g;

/** A CSS colour as it is written in prose: hex, or a colour function. */
const COLOR_SHAPE =
  /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\))$/i;

/**
 * A bare hex colour in running text: six or eight digits, standing alone.
 *
 * Not three or four, and not all digits: `#123` and `#204812` are an issue or
 * a pull request far more often than a colour.
 */
const BARE_HEX = /(?<![\w&#/])#(?:[0-9a-f]{8}|[0-9a-f]{6})(?![\w-])/gi;

/**
 * `text` when it is exactly one CSS colour, else null.
 *
 * The browser has the last word (`CSS.supports`), so `rgb(nope)` stays plain
 * code. Where there is no `CSS` (the prerender), the shape alone decides.
 */
function cssColor(text: string): string | null {
  const value = text.trim();
  if (!COLOR_SHAPE.test(value)) return null;
  if (typeof CSS === "undefined" || !CSS.supports) return value;
  return CSS.supports("color", value) ? value : null;
}

/** A path as code is written: no spaces, no parentheses, no scheme. */
const PATH_SHAPE = /^[\w@~.+\-/[\]$]+$/;
/** A place in a file: `file.ts:42`, `file.ts:42-50`, `file.ts:42:7`. */
const LINE_SUFFIX = /:\d+(?:[-:]\d+)*$/;

/** The line `text` points at (`file.ts:42`, `file.ts:42-50`), if any. */
function lineOf(text: string): number | undefined {
  const suffix = LINE_SUFFIX.exec(text.trim())?.[0];
  const line = suffix ? Number(suffix.slice(1).split(/[-:]/)[0]) : 0;
  return line > 0 ? line : undefined;
}

/**
 * The file `text` names when the inline code is one, else null.
 *
 * Matches `permission-card.tsx` or `apps/desktop/src/styles/app.css:152`. The
 * icon set decides, not a dot: it knows `.tsx` is React and `Dockerfile` is
 * Docker, and answers `default` for `window.desktop` and `useBoard.dismiss`.
 * Its `text` answer, which `console.log` and `process.env` get too, counts
 * only for `.txt`, a dotfile, or a path with a folder in it.
 */
function filePath(text: string): string | null {
  const value = text.trim();
  if (value.length === 0 || value.length > 300) return null;
  const path = value.replace(LINE_SUFFIX, "");
  if (!PATH_SHAPE.test(path) || path.endsWith("/")) return null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!name || /^\.+$/.test(name)) return null;
  const folder = path.includes("/");
  const token = fileIconToken(path);
  if (token === undefined || token === "default")
    return folder && /\.[A-Za-z0-9]{1,10}$/.test(name) ? path : null;
  if (token === "text")
    return folder || name.startsWith(".") || /\.txt$/i.test(name) ? path : null;
  return path;
}

const CODE_CHAT =
  "bg-foreground/[0.07] rounded-md px-1.5 py-0.5 font-mono text-[0.82em] [overflow-wrap:anywhere]";
const CODE_DEFAULT =
  "bg-foreground/[0.06] rounded px-1 py-0.5 font-mono text-[0.85em]";

/** Inline code: a pill, the chat's a step larger. */
export function InlineCode({ text, chat }: { text: string; chat: boolean }) {
  return (
    <code data-bubble-ink="chip" className={chat ? CODE_CHAT : CODE_DEFAULT}>
      {text}
    </code>
  );
}

/**
 * The classes of a badge: inline code with an icon before it (a colour, a
 * file).
 *
 * - `inline-flex items-center`, the icon `1em` (as tall as the text, on its
 *   middle), and the badge `align-middle` in the line. An inline icon with a
 *   `vertical-align` nudge sits below the text and never quite lines up.
 * - `leading-[1.25]` keeps the pill as tall as a plain code pill; a flex box
 *   otherwise takes the paragraph's whole line-height.
 * - A badge is one box, so a line never breaks between its icon and its name.
 *   Only a name wider than the column wraps, inside the badge, so the radius
 *   is fixed: `rounded-full` turns a two-line badge into a lozenge.
 */
const badgeClass = (chat: boolean) =>
  `${chat ? "bg-foreground/[0.07] text-[0.82em]" : "bg-foreground/[0.06] text-[0.85em]"} inline-flex max-w-full rounded-[0.85em] py-0.5 pr-1.5 pl-1 align-middle font-mono leading-[1.25]`;

/**
 * A colour value as a badge: a round swatch of the colour, then the value as
 * written, the way GitHub draws `#e87e42` in code.
 *
 * The swatch has an inset ring, so white on a white page and black on a dark
 * one still show where the colour is.
 */
function ColorBadge({
  value,
  color,
  chat,
}: {
  value: string;
  color: string;
  chat: boolean;
}) {
  // Hovered (or focused), the colour shows large in a tooltip: a swatch
  // the size of a thumbnail, with the value under it.
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <code
            data-color={color}
            data-bubble-ink="chip"
            // Focusable, so the keyboard reaches the large swatch too.
            // biome-ignore lint/a11y/noNoninteractiveTabindex: it opens a tooltip.
            tabIndex={0}
            className={`${badgeClass(chat)} focus-visible:ring-ring/40 cursor-default items-center gap-[0.4em] whitespace-nowrap outline-none focus-visible:ring-2`}
          />
        }
      >
        <span
          aria-hidden="true"
          className="ring-foreground/20 size-[0.8em] shrink-0 rounded-full ring-1 ring-inset"
          style={{ background: color }}
        />
        <span>{value}</span>
      </TooltipTrigger>
      <TooltipContent className="flex-col items-stretch gap-1.5 p-1.5">
        {/* The swatch copies too: hovered, a copy button at its centre. */}
        <span
          className="group/swatch grid h-20 w-32 place-items-center rounded-[5px] ring-1 ring-white/15 ring-inset"
          style={{ background: color }}
        >
          <ColorCopy value={value} overlay />
        </span>
        {/* The popup stays open under the pointer: the value copies. */}
        <span className="flex items-center justify-between gap-2 pl-0.5">
          <span className="font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
            {value}
          </span>
          <ColorCopy value={value} />
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * A file named in inline code as a badge: its language's icon, then the name
 * as written.
 *
 * The icon is the one the Changes list and the diff draw for the file.
 */
export function FileBadge({
  value,
  path,
  chat,
}: {
  value: string;
  path: string;
  chat: boolean;
}) {
  const opener = useContext(FileOpenerContext);
  const view = useContext(ImageViewerContext);
  const actions = useContext(FileActionsContext);
  const line = lineOf(value);
  const open = opener && ((path: string) => opener(path, line));
  const body = (
    <>
      {/* On the first line's middle, (1.25 − 1) / 2: on one line that is
          `items-center`, and on a wrapped path it keeps the icon by its
          start. */}
      <FileTypeIcon path={path} className="mt-[0.125em] size-[1em] shrink-0" />
      {/* A long path still wraps, inside the badge. */}
      <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
    </>
  );
  // In the chat, the badge opens the file in the side panel; an image's
  // opens the lightbox instead on Cmd/Ctrl-click, or from its context menu.
  // Any other file's Cmd/Ctrl-click opens it in its default app (Finder when
  // that would run it). Right-click offers the same, then Finder and its paths.
  if (open) {
    const image = view && IMAGE_PATH.test(path) ? view : null;
    const button = (
      <button
        type="button"
        data-file={path}
        data-bubble-ink="chip"
        title={`Open ${path}`}
        onClick={(event) => {
          if (!(event.metaKey || event.ctrlKey)) return open(path);
          if (image) return image(path);
          return actions ? actions.openDefault(path) : open(path);
        }}
        className={`${badgeClass(chat)} hover:bg-foreground/[0.12] focus-visible:ring-ring/40 cursor-pointer items-start gap-[0.3em] text-left transition-colors outline-none focus-visible:ring-2`}
      >
        {body}
      </button>
    );
    return (
      <ContextMenu>
        <ContextMenuTrigger render={button} />
        <ContextMenuContent>
          <ContextMenuItem onClick={() => open(path)}>
            Open in Files
          </ContextMenuItem>
          {image && (
            <ContextMenuItem onClick={() => image(path)}>
              Open image
            </ContextMenuItem>
          )}
          {actions && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => actions.reveal(path)}>
                Reveal in Finder
              </ContextMenuItem>
              <ContextMenuItem
                disabled={!opensByDefault(path)}
                onClick={() => actions.openDefault(path)}
              >
                Open in Default App
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => actions.copyPath(path)}>
                Copy Path
              </ContextMenuItem>
              <ContextMenuItem onClick={() => actions.copyRelativePath(path)}>
                Copy Relative Path
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
    );
  }
  return (
    <code
      data-file={path}
      data-bubble-ink="chip"
      className={`${badgeClass(chat)} items-start gap-[0.3em]`}
    >
      {body}
    </code>
  );
}

/** `text` with each bare hex colour in it drawn as a badge (chat only). */
function colored(text: string, at: number): ReactNode {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(BARE_HEX)) {
    const start = match.index ?? 0;
    const hex = match[0];
    // All digits is a number with a hash in front, not a colour.
    const color = /[a-f]/i.test(hex) ? cssColor(hex) : null;
    if (!color) continue;
    if (start > from) parts.push(text.slice(from, start));
    parts.push(
      <ColorBadge key={`hex-${at + start}`} value={hex} color={color} chat />,
    );
    from = start + hex.length;
  }
  if (from === 0) return text;
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/**
 * Running text in the chat: bare URLs drawn by `link`, bare hex colours as
 * badges, the rest as written.
 *
 * NOTE: URLs first, because a `#…` inside one is its fragment, not a colour.
 */
function prose(text: string, link: LinkRenderer | null): ReactNode {
  if (!link) return colored(text, 0);
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(BARE_URL)) {
    const start = match.index ?? 0;
    if (start > at) parts.push(colored(text.slice(at, start), at));
    const url = match[0];
    parts.push(
      <Fragment key={`url-${start}`}>
        {link({ kind: "link", text: url, href: url, wiki: false, raw: url })}
      </Fragment>,
    );
    at = start + url.length;
  }
  if (at === 0) return colored(text, 0);
  if (at < text.length) parts.push(colored(text.slice(at), at));
  return parts;
}

function Spans({ spans }: { spans: Inline[] }) {
  const link = useContext(LinkContext);
  const chat = useContext(VariantContext) === "chat";
  return (
    <>
      {spans.map((span, index) => {
        const key = `${span.kind}-${index}`;
        if (span.kind === "link")
          return <Fragment key={key}>{link ? link(span) : span.raw}</Fragment>;
        if (span.kind === "break") return <br key={key} />;
        if (span.kind === "image")
          return <InlineImage key={key} span={span} chat={chat} />;
        if (span.kind === "code") {
          const color = cssColor(span.text);
          if (color)
            return (
              <ColorBadge
                key={key}
                value={span.text}
                color={color}
                chat={chat}
              />
            );
          const path = filePath(span.text);
          if (path)
            return (
              <FileBadge key={key} value={span.text} path={path} chat={chat} />
            );
          return <InlineCode key={key} text={span.text} chat={chat} />;
        }
        if (span.kind === "strong")
          return (
            <strong key={key} className="font-semibold">
              {span.text}
            </strong>
          );
        if (span.kind === "em") return <em key={key}>{span.text}</em>;
        // Bare URLs and bare colours only in the chat: a card body keeps its
        // text as written.
        if (chat)
          return <Fragment key={key}>{prose(span.text, link)}</Fragment>;
        return <Fragment key={key}>{span.text}</Fragment>;
      })}
    </>
  );
}

/**
 * One line of markdown's inline marks, with no block structure.
 *
 * For short text inside something else, like a checklist item or the note
 * under it: `**bold**`, `*em*`, `` `code` ``. It uses the same parser as
 * {@link MarkdownBody}, so a decision written `**D1.** use \`foo\`` reads the
 * same in the body and in the checklist.
 */
export function InlineMarkdown({ source }: { source: string }) {
  const { maskText } = useBroadcast();
  return <Spans spans={inlines(maskText(source))} />;
}

/**
 * Plain text that keeps its line breaks, with its links drawn by `link`.
 *
 * For what a person typed into the composer, which is not a document and must
 * not be reflowed as one. Links are `[text](href)` and bare `https://…`.
 */
export function LinkedText({
  source,
  link,
}: {
  source: string;
  link: LinkRenderer;
}) {
  const { maskText } = useBroadcast();
  return (
    <LinkContext.Provider value={link}>
      <VariantContext.Provider value="chat">
        <Spans spans={inlines(maskText(source), { links: true })} />
      </VariantContext.Provider>
    </LinkContext.Provider>
  );
}

export type ChatSegment =
  | { kind: "blocks"; blocks: Block[] }
  | { kind: "card"; block: Block };

/**
 * Splits parsed markdown blocks into the runs that stay inside a chat bubble
 * and the blocks that stand on their own beside it: a table, code, and a
 * mermaid diagram.
 */
export function splitChatBlocks(blocks: Block[]): ChatSegment[] {
  const segments: ChatSegment[] = [];
  for (const block of blocks) {
    if (block.kind === "table" || block.kind === "code") {
      segments.push({ kind: "card", block });
      continue;
    }
    const last = segments[segments.length - 1];
    if (last?.kind === "blocks") last.blocks.push(block);
    else segments.push({ kind: "blocks", blocks: [block] });
  }
  return segments;
}

export function MarkdownBlocks({
  blocks,
  link,
  variant = "default",
}: {
  blocks: Block[];
  link?: LinkRenderer;
  /** `chat` for the conversation view; unset for every other reader. */
  variant?: MarkdownVariant;
}) {
  return (
    <LinkContext.Provider value={link ?? null}>
      <VariantContext.Provider value={variant}>
        <div
          className={
            variant === "chat"
              ? "font-content flex min-w-0 flex-col gap-3 text-[length:calc(14px*var(--lw-font-scale,1))] leading-[1.7] [font-weight:var(--content-font-weight)]"
              : "font-content flex flex-col gap-3 text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed [font-weight:var(--content-font-weight)]"
          }
        >
          {blocks.map((block, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a parsed document is positional and never reorders — the index is the block's identity.
            <BlockView key={`${block.kind}-${index}`} block={block} />
          ))}
        </div>
      </VariantContext.Provider>
    </LinkContext.Provider>
  );
}

/**
 * A card's body, built as elements, never as HTML. See `lib/markdown`.
 *
 * @param link reads `[text](href)` and `[[name]]` as links and draws each
 *   one; without it they are left as written.
 */
export function MarkdownBody({
  source,
  link,
  empty = "No description.",
  variant = "default",
  breaks = false,
}: {
  source: string;
  link?: LinkRenderer;
  empty?: string;
  /** Keeps single newlines in a paragraph as line breaks (agy's replies). */
  breaks?: boolean;
  /** `chat` for the conversation view; unset for every other reader. */
  variant?: MarkdownVariant;
}) {
  const { maskText } = useBroadcast();
  const masked = maskText(source);
  if (!masked.trim())
    return (
      <Empty className="items-start py-6 text-left">
        <EmptyHeader className="items-start">
          <EmptyDescription>{empty}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <MarkdownBlocks
      blocks={parseMarkdown(masked, { links: link !== undefined, breaks })}
      link={link}
      variant={variant}
    />
  );
}

/**
 * A read-only task box. A plain span rather than the ui Checkbox: it is never
 * focusable or clickable, and the mt nudges it to the first line's cap height.
 */
function TaskBox({ checked }: { checked: boolean }) {
  return (
    <span
      role="img"
      aria-label={checked ? "Done" : "Not done"}
      className={cn(
        "mt-[3px] flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border",
        checked
          ? "border-foreground bg-foreground text-background"
          : "border-border",
      )}
    >
      {checked && <HugeiconsIcon icon={Tick02Icon} size={10} strokeWidth={3} />}
    </span>
  );
}

/** A list, with the lists nested under its items drawn inside them. */
function ListView({ list, chat }: { list: ListBlock; chat: boolean }) {
  const Tag = list.ordered ? "ol" : "ul";
  // Like GitHub, a list made only of tasks drops its indent and bullets.
  const allTasks = list.items.every((item) => item.checked !== undefined);
  return (
    <Tag
      start={list.ordered && list.start !== 1 ? list.start : undefined}
      className={`flex flex-col ${chat ? "gap-1.5" : "gap-1"} ${allTasks ? "" : chat ? "pl-6" : "pl-5"} ${list.ordered ? "list-decimal" : "list-disc"}`}
    >
      {list.items.map((item, index) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: a parsed document is positional and never reorders — the index is the row's identity.
          key={index}
          className={cn(
            item.checked !== undefined && "flex list-none items-start gap-2",
          )}
        >
          {item.checked !== undefined && <TaskBox checked={item.checked} />}
          {item.checked !== undefined ? (
            // The box sits beside the text and its nested list, so wrap both.
            <div className="min-w-0 flex-1">
              <Spans spans={item.spans} />
              {item.children && (
                <div className={chat ? "mt-1.5" : "mt-1"}>
                  <ListView list={item.children} chat={chat} />
                </div>
              )}
            </div>
          ) : (
            <>
              <Spans spans={item.spans} />
              {item.children && (
                <div className={chat ? "mt-1.5" : "mt-1"}>
                  <ListView list={item.children} chat={chat} />
                </div>
              )}
            </>
          )}
        </li>
      ))}
    </Tag>
  );
}

function BlockView({ block }: { block: Block }) {
  const links = useContext(LinkContext) !== null;
  const chat = useContext(VariantContext) === "chat";
  if (block.kind === "heading") {
    const size =
      block.level <= 2
        ? "text-[length:calc(15px*var(--lw-font-scale,1))]"
        : block.level === 3
          ? "text-[length:calc(14px*var(--lw-font-scale,1))]"
          : "text-[length:calc(13px*var(--lw-font-scale,1))]";
    return (
      <p className={`${size} mt-2 font-semibold tracking-tight`}>
        <Spans spans={block.spans} />
      </p>
    );
  }
  if (block.kind === "code")
    return block.lang === "mermaid" ? (
      <MermaidBlock
        source={block.text}
        fallback={<CodeBlock text={block.text} lang={block.lang} />}
      />
    ) : (
      <CodeBlock text={block.text} lang={block.lang} />
    );
  if (block.kind === "rule")
    return <hr className="border-border my-1 border-t" />;
  if (block.kind === "list") return <ListView list={block} chat={chat} />;
  if (block.kind === "quote")
    return (
      <blockquote
        data-bubble-ink="dim"
        className="border-border text-muted-foreground border-l-2 pl-3"
      >
        <Spans spans={block.spans} />
      </blockquote>
    );
  if (block.kind === "table" && chat)
    return <ChatTable header={block.header} rows={block.rows} links={links} />;
  if (block.kind === "table") {
    const widths = columnWidths(block.header, block.rows, links);
    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[length:calc(12px*var(--lw-font-scale,1))]">
          <thead>
            <tr className="border-border border-b">
              {block.header.map((cell, index) => (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: a parsed document is positional and never reorders — the index is the row's identity.
                  key={index}
                  className="py-1.5 pr-3 font-medium"
                  style={{ minWidth: widths[index] }}
                >
                  <Spans spans={inlines(cell, { links })} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a parsed document is positional and never reorders — the index is the row's identity.
              <tr key={rowIndex} className="border-border/60 border-b">
                {row.map((cell, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a parsed document is positional and never reorders — the index is the row's identity.
                  <td key={index} className="py-1.5 pr-3 align-top">
                    {/* Cells carry inline markup too: these are the "files
                        touched" tables, and every path in them is written in
                        backticks. */}
                    <Spans spans={inlines(cell, { links })} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <p>
      <Spans spans={block.spans} />
    </p>
  );
}

/** The colour tooltip's copy button: the value as written, then a tick. */
function ColorCopy({
  value,
  overlay = false,
}: {
  value: string;
  /**
   * On the swatch: a dark disc with a white icon, readable on any colour,
   * shown while the swatch is hovered or the button focused.
   */
  overlay?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : `Copy ${value}`}
      onClick={() => {
        void navigator.clipboard
          .writeText(value)
          .then(() => setCopied(true))
          .catch(() => {
            // A refused clipboard write should not claim it was copied.
          });
      }}
      className={
        overlay
          ? cn(
              "grid size-8 place-items-center rounded-full bg-black/45 text-white opacity-0 backdrop-blur-sm transition-opacity duration-150 outline-none group-hover/swatch:opacity-100 hover:bg-black/60 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-white/60",
              copied && "opacity-100",
            )
          : "text-background/70 hover:text-background hover:bg-background/15 focus-visible:ring-background/40 grid size-6 shrink-0 place-items-center rounded-md outline-none focus-visible:ring-2"
      }
    >
      <HugeiconsIcon
        icon={copied ? Tick02Icon : Copy01Icon}
        className="size-3.5"
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </button>
  );
}

/** Whether the app is in dark mode: the `.dark` class `use-theme` toggles. */
function useDark(): boolean {
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() =>
      setDark(root.classList.contains("dark")),
    );
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

let counter = 0;
/** Mermaid keeps one global config, so a render waits for the one before it. */
let queue: Promise<unknown> = Promise.resolve();

type Drawn = { svg: SVGSVGElement } | { error: string };

/**
 * Where mermaid lays a diagram out to measure it: as wide as the window but
 * hidden and out of the page's flow. Left to itself mermaid uses the end of
 * `body`, which makes the page taller than the window for that moment, so the
 * window's scrollbar comes and goes and shifts everything once per diagram.
 */
function addScratch(): HTMLDivElement {
  const scratch = document.createElement("div");
  scratch.setAttribute("aria-hidden", "true");
  scratch.className =
    "pointer-events-none invisible fixed inset-0 -z-10 overflow-hidden";
  document.body.append(scratch);
  return scratch;
}

/**
 * Draw `source` as an SVG. The package is its own chunk, fetched here the
 * first time a diagram is on screen.
 */
function draw(source: string, dark: boolean): Promise<Drawn> {
  const run = async (): Promise<Drawn> => {
    const id = `lw-mermaid-${++counter}`;
    const scratch = addScratch();
    try {
      const { default: mermaid } = await import("mermaid");
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: dark ? "dark" : "default",
        suppressErrorRendering: true,
      });
      const { svg } = await mermaid.render(id, source, scratch);
      // Parsed, never written as markup: the output is already sanitized by
      // mermaid's strict level, and a node is adopted rather than injected.
      const parsed = new DOMParser().parseFromString(svg, "text/html");
      const node = parsed.querySelector("svg");
      if (!node) return { error: "The diagram produced no image" };
      return { svg: document.importNode(node, true) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The parser's message runs to a caret diagram; keep its first line
      // and its last (what it expected), which read as one sentence.
      const lines = message.trim().split("\n");
      const first = lines[0] ?? "";
      const last = lines.length > 1 ? (lines[lines.length - 1] ?? "") : "";
      return { error: `${first} ${last}`.trim() || "Invalid diagram" };
    } finally {
      scratch.remove();
    }
  };
  const next = queue.then(run, run);
  queue = next;
  return next;
}

/**
 * The copy button in a block's top right corner, there while the block (the
 * `group/code` around it) is hovered or holds the focus.
 */
function BlockCopy({ value, label }: { value: string; label: string }) {
  const [copied, copy] = useCopy();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={copied ? "Copied" : label}
            onClick={() => copy(label, value)}
            className="bg-background/90 hover:bg-background text-muted-foreground hover:text-foreground focus-visible:ring-accent-brand absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-md opacity-0 shadow-sm transition-opacity group-hover/code:opacity-100 group-focus-within/code:opacity-100 focus-visible:ring-2 focus-visible:outline-none"
          />
        }
      >
        <HugeiconsIcon
          icon={copied ? Tick02Icon : Copy01Icon}
          className="size-4"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copied" : label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A fenced ```mermaid block as a diagram.
 *
 * It shows `fallback` (the plain code block) while the package loads, and for
 * a diagram that does not parse, with the parser's first line under it. The
 * theme follows the app's, and a switch redraws it.
 */
export function MermaidBlock({
  source,
  fallback,
}: {
  source: string;
  fallback: ReactNode;
}) {
  const dark = useDark();
  const chat = useContext(VariantContext) === "chat";
  const [state, setState] = useState<
    "loading" | { svg: SVGSVGElement } | { error: string }
  >("loading");
  // The dialog's own copy of the diagram; the inline view keeps its node.
  const [expanded, setExpanded] = useState<SVGSVGElement | null>(null);

  useEffect(() => {
    let live = true;
    void draw(source, dark).then((drawn) => {
      if (!live) return;
      if ("error" in drawn) {
        setState({ error: drawn.error });
        return;
      }
      setState({ svg: drawn.svg });
    });
    return () => {
      live = false;
    };
  }, [source, dark]);

  if (typeof state === "object" && "error" in state)
    return (
      <div className="min-w-0 space-y-1.5">
        {fallback}
        <p className="text-muted-foreground truncate text-xs">{state.error}</p>
      </div>
    );

  return (
    <div className="group/code relative min-w-0">
      {state === "loading" && fallback}
      {typeof state === "object" && (
        <MermaidView
          svg={state.svg}
          bare={chat}
          onExpand={() =>
            setExpanded(state.svg.cloneNode(true) as SVGSVGElement)
          }
        />
      )}
      {typeof state === "object" && (
        <BlockCopy value={source} label="Copy diagram source" />
      )}
      {expanded && (
        <MermaidDialog
          svg={expanded}
          open
          onOpenChange={(open) => {
            if (!open) setExpanded(null);
          }}
        />
      )}
    </div>
  );
}

/** The most characters a table's column keeps on one line when squeezed. */
const COLUMN_CHARS = 14;

/**
 * Each column's least width: its longest cell, up to {@link COLUMN_CHARS}.
 *
 * NOTE: a bubble breaks words anywhere, which lets a table squeeze a column to
 * one letter in a narrow panel. With a floor, the table scrolls sideways in
 * its own box instead, and a long path still breaks rather than widening it.
 */
function columnWidths(
  header: string[],
  rows: string[][],
  links: boolean,
): string[] {
  const chars = (cell = "") =>
    inlines(cell, { links }).reduce(
      (sum, span) => sum + ("text" in span ? span.text.length : 0),
      0,
    );
  return header.map((title, index) => {
    const longest = Math.max(
      chars(title),
      ...rows.map((row) => chars(row[index])),
    );
    // 1.5rem: the cell's own padding.
    return `calc(${Math.min(longest, COLUMN_CHARS)}ch + 1.5rem)`;
  });
}

/**
 * A column's sort button, covering its whole header cell: the arrow shows
 * the order it is in, or faintly on hover the one a click gives.
 */
function SortButton({
  title,
  direction,
  onClick,
}: {
  title: string;
  direction: TableSort["direction"] | null;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Sort by ${title}`}
      onClick={onClick}
      className="group/sort focus-visible:ring-accent-brand inline-flex shrink-0 cursor-pointer align-middle outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-accent-brand focus-visible:after:ring-inset"
    >
      <HugeiconsIcon
        icon={direction === "descending" ? ArrowDown02Icon : ArrowUp02Icon}
        className={cn(
          "text-muted-foreground size-3.5 transition-opacity",
          !direction &&
            "opacity-0 group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60",
        )}
        strokeWidth={2}
        aria-hidden="true"
      />
    </button>
  );
}

/**
 * A table in the chat: a card on the same surface as a code block's, with a
 * tinted header row, because a reply's tables are its summaries. A header
 * sorts by its column, and hovered the table offers itself as Markdown, its
 * rows in the order shown.
 */
function ChatTable({
  header,
  rows,
  links,
}: {
  header: string[];
  rows: string[][];
  links: boolean;
}) {
  const widths = columnWidths(header, rows, links);
  const [sort, setSort] = useState<TableSort | null>(null);
  const shown = useMemo(() => sortRows(rows, sort), [rows, sort]);
  const sortable = rows.length > 1;
  return (
    <div className="group/code relative min-w-0">
      {/* Wide tables scroll inside their own box; the page never scrolls
          sideways. */}
      <div
        data-bubble=""
        className="border-border bg-card text-card-foreground overflow-x-auto rounded-xl border shadow-xs"
      >
        <table className="w-full text-left text-[length:calc(13px*var(--lw-font-scale,1))]">
          <thead className="bg-foreground/[0.03]">
            <tr className="border-border border-b">
              {header.map((cell, index) => (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: a parsed document is positional and never reorders — the index is the row's identity.
                  key={index}
                  aria-sort={
                    sort?.column === index ? sort.direction : undefined
                  }
                  // The last one clears the copy button.
                  className="relative px-3 py-2 leading-[1.7] font-semibold last:pr-11"
                  style={{ minWidth: widths[index] }}
                >
                  <span className="flex items-center gap-1">
                    {/* A link in a header stays above the sort button. */}
                    <span className="min-w-0 [&_a]:relative [&_a]:z-10 [&_button]:relative [&_button]:z-10">
                      <Spans spans={inlines(cell, { links })} />
                    </span>
                    {sortable && (
                      <SortButton
                        title={cellText(cell) || `column ${index + 1}`}
                        direction={
                          sort?.column === index ? sort.direction : null
                        }
                        onClick={() => setSort(nextSort(sort, index))}
                      />
                    )}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr
                key={row.index}
                className="border-border/70 border-b last:border-b-0"
              >
                {row.cells.map((cell, index) => (
                  // `leading-[1.7]` keeps a wrapping cell's code pills from
                  // touching line to line at the table's 13px.
                  // biome-ignore lint/suspicious/noArrayIndexKey: a parsed document is positional and never reorders — the index is the row's identity.
                  <td key={index} className="px-3 py-2 align-top leading-[1.7]">
                    <Spans spans={inlines(cell, { links })} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <BlockCopy
        value={tableMarkdown(header, shown)}
        label="Copy table as Markdown"
      />
    </div>
  );
}
