// The inline tokens of a sent prompt (FE-92, FE-93): its `/command` and
// `@mention` chips, the attachments it placed in its text and the ones it did
// not. The bubble draws them, and so does the Appearance preview (FE-216).

import {
  CommandLineIcon,
  CubeIcon,
  Folder01Icon,
  SlashIcon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useContext, useEffect, useState } from "react";
import type { Attachment, Suggestion } from "#/../shared/conversation";
import {
  ConductorNames,
  ConductorOpener,
} from "#/components/features/conversation/turn-view.context";
import {
  FileOpenerContext,
  ImageSourceContext,
  ImageViewerContext,
} from "#/components/shared/common/markdown-body.context";
import { AttachmentPreview } from "#/components/shared/conversation/composer.attachments";
import { useKnown } from "#/components/shared/conversation/composer.known";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { sentAttachment } from "#/lib/attachment-previews";
import { fileSize } from "#/lib/file-size";
import { leadIcon } from "#/lib/orchestration-prompt";
import { cn } from "#/lib/utils";

/** An attachment the prompt's text does not place, above the bubble's text. */
export function AttachmentChip({ attachment }: { attachment: Attachment }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-bubble-ink="chip"
            className="bg-foreground/[0.06] inline-flex max-w-60 items-center gap-1.5 rounded-md px-2 py-1 text-xs"
          />
        }
      >
        <FileTypeIcon
          path={attachment.path ?? attachment.name}
          className="size-3.5 shrink-0"
        />
        <span className="truncate">{attachment.name}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-md break-all">
        {attachment.path ?? attachment.name}
      </TooltipContent>
    </Tooltip>
  );
}

/** A path's last part, its file name; the full path stays in the tooltip. */
export function fileName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

/**
 * What an `@` mention names: the path as written, without the quotes main
 * puts around one with a space in it (`@"/a b/c.csv"`, as the CLI reads it).
 */
export function mentionOf(token: string): string {
  const rest = token.slice(1);
  return rest.length > 1 && rest.startsWith('"') && rest.endsWith('"')
    ? rest.slice(1, -1).replace(/\\(.)/g, "$1")
    : rest;
}

/** The commands the composer names rather than spells out. */
const COMMAND_LABELS: Record<string, string> = {
  "/orchestrate": "Orchestrate",
};

/**
 * One `/command` or `@mention` of a prompt. A command a list has named shows
 * as the composer's chip did: a skill its cube and name, in the accent.
 */
export function PromptToken({
  token,
  known,
}: {
  token: string;
  /** What a list named it, given outright (the Appearance preview). */
  known?: Suggestion;
}) {
  const conductors = useContext(ConductorNames);
  const openConductor = useContext(ConductorOpener);
  const command = token.startsWith("/");
  const looked = useKnown(command && !known ? token : "");
  const listed = command ? (known ?? looked) : undefined;
  const named = command ? "" : mentionOf(token);
  const conductor = command ? undefined : conductors.get(named);
  const path = !command && !conductor && /[./]/.test(named);
  const skill = listed?.kind === "skill";
  // A plain command's slash: on the user's bubble, its secondary part.
  const slash =
    command && token !== "/orchestrate" && !skill && listed?.kind !== "builtin";
  // FE-228/D26: a conductor that still exists opens its conversation; on
  // the user's bubble it is a chip there, in the bubble's own colours.
  const opens = conductor && openConductor ? openConductor : null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          opens ? (
            <button
              type="button"
              data-bubble-ink="chip"
              onClick={() => opens(named)}
              className="text-tone-teal hover:bg-tone-teal/10 focus-visible:ring-ring/40 mx-px inline-flex cursor-pointer items-baseline gap-1 rounded-[5px] px-1 align-baseline font-medium outline-none focus-visible:ring-2"
            />
          ) : (
            <span
              data-bubble-ink=""
              className={cn(
                "mx-px inline-flex items-baseline gap-1 align-baseline font-medium",
                token === "/orchestrate"
                  ? "text-tone-violet"
                  : conductor
                    ? "text-tone-teal"
                    : command && !skill
                      ? "text-muted-foreground"
                      : "text-primary",
              )}
            />
          )
        }
      >
        {(command || path || conductor) &&
          (path && !/\/$/.test(named) ? (
            <FileTypeIcon
              path={named}
              inherit
              // The first line's middle, not the badge's: a long name wraps.
              className="mt-[0.3em] size-3.5 shrink-0 self-start"
            />
          ) : (
            <HugeiconsIcon
              icon={
                conductor
                  ? leadIcon(conductor.icon)
                  : token === "/orchestrate"
                    ? UserGroupIcon
                    : skill
                      ? CubeIcon
                      : listed?.kind === "builtin"
                        ? CommandLineIcon
                        : command
                          ? SlashIcon
                          : Folder01Icon
              }
              // The first line's middle, not the badge's: a long name wraps.
              className="mt-[0.3em] size-3.5 shrink-0 self-start"
              strokeWidth={1.8}
              aria-hidden="true"
              data-bubble-ink={slash ? "dim" : undefined}
            />
          ))}
        {conductor
          ? conductor.name
          : command
            ? (COMMAND_LABELS[token] ?? listed?.label ?? token)
            : path
              ? fileName(named)
              : token}
      </TooltipTrigger>
      <TooltipContent className="max-w-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
        {command
          ? listed?.detail
            ? `${token}\n${listed.detail}`
            : token
          : `@${named}`}
      </TooltipContent>
    </Tooltip>
  );
}

/** An attachment drawn where the composer's chip for it was. */
export interface Placed {
  name: string;
  path: string | null;
  image: boolean;
  folder: boolean;
  size?: number;
}

/**
 * An attachment in a prompt, as the composer's chip drew it: the image's
 * thumbnail (when this app sent it) or its type's icon, its name, its size.
 *
 * A click shows an image large: the one sent from here, else the file at
 * its path. A file with a path opens in the side panel's Files.
 */
export function PlacedChip({ file }: { file: Placed }) {
  const sent = sentAttachment(file.name, file.size);
  const size = file.size ?? sent?.size;
  const openFile = useContext(FileOpenerContext);
  const viewImage = useContext(ImageViewerContext);
  const source = useContext(ImageSourceContext);
  const [showing, setShowing] = useState(false);
  const path = file.path;
  // After a reload the composer's preview is gone: an image with a path is
  // read back through main (which keeps to the conversation's own images),
  // and stays a name chip when the file is not there any more.
  const [read, setRead] = useState<string | undefined>(() => {
    const cached = path && source ? source.cached(path) : undefined;
    return cached?.found ? cached.url : undefined;
  });
  const lazy = file.image && !sent?.preview && !read && source ? path : null;
  useEffect(() => {
    if (!lazy || !source) return;
    let live = true;
    source
      .read(lazy)
      .then((found) => {
        if (live && found.found) setRead(found.url);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [lazy, source]);
  const preview = file.image ? (sent?.preview ?? read) : undefined;
  const click = preview
    ? () => setShowing(true)
    : path && file.image && viewImage
      ? () => viewImage(path)
      : path && !file.folder && openFile
        ? () => openFile(path)
        : null;
  // On the user's bubble, its text colour (`data-bubble-ink`, app.css).
  const className =
    "text-primary mx-px inline-flex items-baseline gap-1 align-baseline font-medium";
  const body = (
    <>
      {preview ? (
        <img
          src={preview}
          alt=""
          draggable={false}
          className="ring-border mt-[0.3em] size-3.5 shrink-0 self-start rounded-[3px] object-cover ring-1"
        />
      ) : file.folder ? (
        <HugeiconsIcon
          icon={Folder01Icon}
          className="mt-[0.3em] size-3.5 shrink-0 self-start"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      ) : (
        <FileTypeIcon
          path={file.name}
          inherit
          className="mt-[0.3em] size-3.5 shrink-0 self-start"
        />
      )}
      {file.name}
      {size !== undefined && (
        <span
          data-bubble-ink="dim"
          className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] font-normal tabular-nums"
        >
          {fileSize(size)}
        </span>
      )}
    </>
  );
  if (!click)
    return (
      <Tooltip>
        <TooltipTrigger
          render={<span data-bubble-ink="" className={className} />}
        >
          {body}
        </TooltipTrigger>
        <TooltipContent className="max-w-md break-all">
          {path ?? file.name}
        </TooltipContent>
      </Tooltip>
    );
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-bubble-ink=""
              onClick={click}
              className={cn(
                className,
                "focus-visible:ring-ring/40 cursor-pointer rounded-sm text-left outline-none hover:underline focus-visible:ring-2",
              )}
            />
          }
        >
          {body}
        </TooltipTrigger>
        <TooltipContent className="max-w-md break-all">
          {file.image ? `Preview ${file.name}` : `Open ${path ?? file.name}`}
        </TooltipContent>
      </Tooltip>
      {preview && (
        <AttachmentPreview
          name={file.name}
          src={preview}
          open={showing}
          onOpenChange={setShowing}
        />
      )}
    </>
  );
}
