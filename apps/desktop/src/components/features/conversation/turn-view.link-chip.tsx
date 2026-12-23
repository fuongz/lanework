import { Globe02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useParams } from "@tanstack/react-router";
import { memo } from "react";
import {
  isOpenableUrl,
  isPreviewUrl,
  type LinkPreview,
} from "#/../shared/conversation";
import { parsePullUrl } from "#/../shared/git";
import type { LinkRenderer } from "#/components/shared/common/markdown-body";
import {
  LinkIcon,
  usePreview,
} from "#/components/shared/conversation/link-icon";
import { PullChip } from "#/components/shared/pulls/pull-card";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "#/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import { notify } from "#/stores/notify";
import { useIsProjectRepo } from "#/stores/project-pulls";

/** A link's host, for a link written as its own URL that main won't preview. */
function hostOf(href: string): string {
  try {
    return new URL(href).hostname;
  } catch {
    return href;
  }
}

/** Put `text` on the clipboard, and say so on the island. */
function copyLink(text: string) {
  void navigator.clipboard
    .writeText(text)
    .then(() => notify("success", "Link copied", { inbox: false }))
    .catch(() => notify("error", "Could not copy the link", { inbox: false }));
}

/**
 * A link in the chat: the site's favicon and page title, the URL in a tooltip.
 * Right-click offers Open in Browser and Copy Link.
 *
 * Without a favicon and title from main, it shows the link's own text; a
 * link written as its own URL to a host main won't preview shows its host.
 *
 * NOTE: Only http(s) is ever opened, and only a link to one of
 * PREVIEW_HOSTS is ever fetched (FE-79/D4): any other link makes no DNS
 * lookup or request, so an agent's reply cannot reach a host it chose. While
 * the turn is still streaming (`live`), nothing is fetched at all (FE-79/D3).
 * Anything else, such as a relative path the agent wrote, stays text with
 * its target in the tooltip.
 */
export const LinkChip = memo(function LinkChip({
  href,
  text,
  live,
  sample,
}: {
  href: string;
  text: string;
  live: boolean;
  /**
   * Its favicon and title given outright (the Appearance preview): main is
   * never asked, as while `live`.
   */
  sample?: LinkPreview;
}) {
  const web = isOpenableUrl(href);
  const previewed = isPreviewUrl(href);
  const fetched = usePreview(previewed && !live && !sample ? href : null);
  const found = sample ?? fetched;
  // A link written as its own URL reads better as the page's title (or its
  // host, when main won't fetch it); one the author named keeps their words.
  const label =
    text !== href
      ? text
      : found?.title
        ? found.title
        : web && !previewed
          ? hostOf(href)
          : text;
  const open = () => void window.desktop?.conversation.openLink(href);
  return (
    <ContextMenu>
      {/* NOTE: `contents`: the menu's trigger adds no box, so the link
          still wraps inline with the sentence it is in. */}
      <ContextMenuTrigger render={<span className="contents" />}>
        <Tooltip>
          <TooltipTrigger
            render={
              web ? (
                // biome-ignore lint/a11y/useAnchorContent: the trigger's children — the icon and the label — are drawn inside this anchor.
                <a
                  href={href}
                  data-bubble-ink="chip"
                  rel="noreferrer noopener"
                  onClick={(event) => {
                    event.preventDefault();
                    open();
                  }}
                  // A badge: the page's mark and its host (or the link's
                  // words), on one line within the sentence. No border: a
                  // fill of the text colour reads on every ground it sits on
                  // (the page, the grey and tinted bubbles, the user's),
                  // where the old `bg-muted` fill matched the grey bubble
                  // and only its border showed it.
                  className="bg-foreground/[0.07] hover:bg-foreground/[0.12] text-foreground focus-visible:ring-ring mx-px inline-flex max-w-full translate-y-[-1px] items-center gap-1 rounded-md px-1.5 align-middle text-[0.86em] leading-[1.6] font-medium no-underline transition-colors outline-none focus-visible:ring-2"
                />
              ) : (
                <span
                  data-bubble-ink=""
                  className="decoration-foreground/30 underline decoration-dotted underline-offset-[3px] [overflow-wrap:anywhere]"
                />
              )
            }
          >
            {found?.icon ? (
              <img
                src={found.icon}
                alt=""
                aria-hidden="true"
                data-favicon=""
                className="size-3.5 shrink-0 rounded-[4px]"
              />
            ) : (
              // NOTE: A well-known site's favicon, else the globe: any other
              // host is never reached (FE-79/D4). Nothing while it streams.
              web &&
              (live ? (
                <HugeiconsIcon
                  icon={Globe02Icon}
                  className="text-muted-foreground size-3.5 shrink-0"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              ) : (
                <LinkIcon
                  host={hostOf(href)}
                  className="text-muted-foreground"
                />
              ))
            )}
            {web ? (
              <span
                className={cn(
                  "min-w-0 truncate",
                  // The host of a bare URL reads as an address.
                  text === href && !found?.title && "font-mono",
                )}
              >
                {label}
              </span>
            ) : (
              label
            )}
          </TooltipTrigger>
          <TooltipContent className="max-w-md break-all">{href}</TooltipContent>
        </Tooltip>
      </ContextMenuTrigger>
      <ContextMenuContent finalFocus={false}>
        {web && (
          <ContextMenuItem onClick={open}>Open in Browser</ContextMenuItem>
        )}
        <ContextMenuItem onClick={() => copyLink(href)}>
          {web ? "Copy Link" : "Copy"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});

/**
 * A link in the chat, or one of the project's pull requests (FE-174).
 *
 * NOTE: A pull request link becomes a chip only once the project's own
 * repository is known to be the one it names; until then, and for any other
 * repository, it stays the plain link it always was.
 */
const ChatLink = memo(function ChatLink({
  href,
  text,
  live,
}: {
  href: string;
  text: string;
  live: boolean;
}) {
  const { slug } = useParams({ strict: false }) as { slug?: string };
  const ref = parsePullUrl(href);
  const ours = useIsProjectRepo(ref ? (slug ?? null) : null, ref);
  if (ref && slug && ours) return <PullChip slug={slug} number={ref.number} />;
  return <LinkChip href={href} text={text} live={live} />;
});

/** The chat's link renderer for {@link MarkdownBody} and {@link LinkedText}. */
export const chatLink: LinkRenderer = (span) =>
  span.wiki ? (
    span.raw
  ) : (
    <ChatLink href={span.href} text={span.text} live={false} />
  );

/**
 * {@link chatLink} for a turn still streaming: its links ask main for no
 * preview until the turn closes (FE-79/D3).
 */
export const liveChatLink: LinkRenderer = (span) =>
  span.wiki ? span.raw : <ChatLink href={span.href} text={span.text} live />;
