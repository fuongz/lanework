/** A path for the tree from one shown with `~`: `~/.claude/x` → `.claude/x`. */
export function treePath(path: string): string {
  return path.replace(/^~\//, "").replace(/^\/+/, "");
}
