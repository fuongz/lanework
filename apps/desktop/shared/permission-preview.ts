// FE-235: what a Bash permission card's `git add` would stage, for display.
//
// A read-only preview, never a decision: nothing here changes what the
// permission gate allows (`shared/permissions.ts` is untouched). The channel
// takes the same three ids as `permissions.allowCard`: main finds the card
// itself, so the page cannot name a folder, a path or a command.

export const permissionPreviewChannels = {
  adds: "permission-preview:adds",
} as const;

/** One file a `git add` would stage. */
export interface PreviewFile {
  /** Relative to the session's folder, with `/` separators. */
  path: string;
  /** `new`: untracked; `none`: a named path with no change to stage. */
  state: "modified" | "new" | "binary" | "none";
  /** Lines added and removed against HEAD; 0 for new, binary and none. */
  additions: number;
  deletions: number;
}

/** What one `git add` step stages. */
export interface AddPreview {
  /** True for `.`, `-A` and the like: every change, not named files. */
  all: boolean;
  files: PreviewFile[];
  /** More files than are listed. */
  more: number;
}

/**
 * Previews by the offset of the `git add` step in the command, as
 * `displayCommand` reports it. A step with no entry has no preview: the
 * card shows its plain path list.
 */
export type PermissionPreview = Record<number, AddPreview>;

export interface DesktopPermissionPreviewApi {
  /** Null when the card is gone, or not a Claude Bash card. Never throws for a git failure. */
  adds: (
    project: string,
    conversation: string,
    requestId: string,
  ) => Promise<PermissionPreview | null>;
}
