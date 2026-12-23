import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { Button } from "#/components/ui/button";
import { DialogDescription, DialogTitle } from "#/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
} from "#/components/ui/empty";
import { useCopy } from "#/hooks/use-copy";

/**
 * The file dialog's body for a path no folder of the project holds: the path
 * as the chat wrote it, why it may be missing, and a way to take it along.
 */
export function MissingFile({ path, image }: { path: string; image: boolean }) {
  const [copied, copy] = useCopy();
  return (
    <Empty
      data-testid="file-missing"
      className="w-[min(92vw,16rem)] gap-3 px-1 pt-3 pb-1"
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileTypeIcon path={path} className="size-4" />
        </EmptyMedia>
        <DialogTitle className="tracking-tight">
          {image ? "Image not found" : "File not found"}
        </DialogTitle>
        <p className="font-mono text-xs [overflow-wrap:anywhere]">{path}</p>
        <DialogDescription className="mt-1">
          It may have been moved, renamed or deleted, or it is outside this
          project.
        </DialogDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={() => copy("path", path)}>
          <HugeiconsIcon
            icon={copied ? Tick02Icon : Copy01Icon}
            strokeWidth={1.8}
          />
          {copied ? "Copied" : "Copy path"}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
