import {
  Copy01Icon,
  Tick02Icon,
  UnfoldLessIcon,
  UnfoldMoreIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type DiffsThemeNames,
  getHighlighterIfLoaded,
  getSharedHighlighter,
  type SupportedLanguages,
  type ThemedToken,
} from "@pierre/diffs";
import { Fragment, useEffect, useMemo, useState } from "react";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useDark } from "#/hooks/use-dark";
import { cn } from "#/lib/utils";

const THEMES: DiffsThemeNames[] = ["pierre-dark", "pierre-light"];

const LANG_META: Record<
  string,
  { display: string; iconPath: string; shiki: string | null }
> = {
  "": { display: "text", iconPath: "code.txt", shiki: null },
  text: { display: "text", iconPath: "code.txt", shiki: null },
  plaintext: { display: "text", iconPath: "code.txt", shiki: null },
  txt: { display: "text", iconPath: "code.txt", shiki: null },
  js: { display: "javascript", iconPath: "code.js", shiki: "javascript" },
  javascript: {
    display: "javascript",
    iconPath: "code.js",
    shiki: "javascript",
  },
  ts: { display: "typescript", iconPath: "code.ts", shiki: "typescript" },
  typescript: {
    display: "typescript",
    iconPath: "code.ts",
    shiki: "typescript",
  },
  jsx: { display: "jsx", iconPath: "code.jsx", shiki: "jsx" },
  tsx: { display: "tsx", iconPath: "code.tsx", shiki: "tsx" },
  py: { display: "python", iconPath: "code.py", shiki: "python" },
  python: { display: "python", iconPath: "code.py", shiki: "python" },
  sh: { display: "bash", iconPath: "code.sh", shiki: "bash" },
  shell: { display: "bash", iconPath: "code.sh", shiki: "bash" },
  bash: { display: "bash", iconPath: "code.sh", shiki: "bash" },
  zsh: { display: "zsh", iconPath: "code.sh", shiki: "zsh" },
  rb: { display: "ruby", iconPath: "code.rb", shiki: "ruby" },
  ruby: { display: "ruby", iconPath: "code.rb", shiki: "ruby" },
  rs: { display: "rust", iconPath: "code.rs", shiki: "rust" },
  rust: { display: "rust", iconPath: "code.rs", shiki: "rust" },
  yml: { display: "yaml", iconPath: "code.yml", shiki: "yaml" },
  yaml: { display: "yaml", iconPath: "code.yml", shiki: "yaml" },
  md: { display: "markdown", iconPath: "code.md", shiki: "markdown" },
  markdown: { display: "markdown", iconPath: "code.md", shiki: "markdown" },
  dockerfile: {
    display: "dockerfile",
    iconPath: "Dockerfile",
    shiki: "dockerfile",
  },
  docker: {
    display: "docker",
    iconPath: "Dockerfile",
    shiki: "dockerfile",
  },
  "c++": { display: "cpp", iconPath: "code.cpp", shiki: "cpp" },
  cpp: { display: "cpp", iconPath: "code.cpp", shiki: "cpp" },
  cs: { display: "csharp", iconPath: "code.cs", shiki: "csharp" },
  csharp: { display: "csharp", iconPath: "code.cs", shiki: "csharp" },
  tf: { display: "terraform", iconPath: "code.tf", shiki: "terraform" },
  terraform: { display: "terraform", iconPath: "code.tf", shiki: "terraform" },
  hcl: { display: "hcl", iconPath: "code.tf", shiki: "hcl" },
  gql: { display: "graphql", iconPath: "code.graphql", shiki: "graphql" },
  graphql: { display: "graphql", iconPath: "code.graphql", shiki: "graphql" },
};

function resolveLanguageMeta(lang: string | null | undefined) {
  const raw = lang?.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return (
    LANG_META[raw] ?? {
      display: raw || "text",
      iconPath: `code.${raw || "txt"}`,
      shiki: raw || null,
    }
  );
}

function highlightSync(
  text: string,
  shikiLang: string | null,
  theme: DiffsThemeNames,
): ThemedToken[][] | null {
  if (!shikiLang) return null;
  const loaded = getHighlighterIfLoaded({
    theme,
    lang: shikiLang as SupportedLanguages,
  });
  if (!loaded) return null;
  try {
    return loaded.codeToTokens(text, {
      lang: shikiLang,
      theme,
      tokenizeMaxLineLength: 2_000,
    }).tokens;
  } catch {
    return null;
  }
}

/**
 * A fenced code block card with language icon, syntax highlighting (`shiki-js`),
 * copy action, and expand/collapse toggle.
 */
export function CodeBlock({
  text,
  lang,
}: {
  text: string;
  lang?: string | null;
}) {
  const dark = useDark();
  const { maskText } = useBroadcast();
  const displayText = useMemo(() => maskText(text), [maskText, text]);
  const theme: DiffsThemeNames = dark ? "pierre-dark" : "pierre-light";
  const meta = useMemo(() => resolveLanguageMeta(lang), [lang]);
  const [expanded, setExpanded] = useState(true);
  const [copied, setCopied] = useState(false);
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(() =>
    highlightSync(displayText, meta.shiki, theme),
  );

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    const sync = highlightSync(displayText, meta.shiki, theme);
    if (sync) {
      setTokens(sync);
      return;
    }
    if (!meta.shiki) {
      setTokens(null);
      return;
    }
    let live = true;
    const shikiLang = meta.shiki;
    void getSharedHighlighter({
      themes: THEMES,
      langs: [shikiLang as SupportedLanguages],
      // NOTE: The JS highlighter, not wasm — the window's CSP blocks wasm.
      preferredHighlighter: "shiki-js",
    })
      .then((highlighter) => {
        if (!live) return;
        const result = highlighter.codeToTokens(displayText, {
          lang: shikiLang,
          theme,
          tokenizeMaxLineLength: 2_000,
        });
        setTokens(result.tokens);
      })
      .catch(() => {
        if (live) setTokens(null);
      });
    return () => {
      live = false;
    };
  }, [displayText, meta.shiki, theme]);

  return (
    <div
      className={cn(
        "border-border bg-card text-card-foreground min-w-0 overflow-hidden rounded-xl border shadow-xs",
        !expanded && "w-fit max-w-full",
      )}
    >
      <div
        className={cn(
          "bg-foreground/[0.03] flex items-center justify-between gap-4 px-3 py-1.5",
          expanded && "border-border border-b",
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <FileTypeIcon path={meta.iconPath} className="size-3.5 shrink-0" />
          <span className="text-muted-foreground truncate font-mono text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
            {meta.display}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={expanded ? "Collapse code" : "Expand code"}
                  aria-expanded={expanded}
                  onClick={() => setExpanded((prev) => !prev)}
                  className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-ring/40 flex size-6 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2"
                />
              }
            >
              <HugeiconsIcon
                icon={expanded ? UnfoldLessIcon : UnfoldMoreIcon}
                className="size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent>{expanded ? "Collapse" : "Expand"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={copied ? "Copied code" : "Copy code"}
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(displayText)
                      .then(() => setCopied(true))
                      .catch(() => {
                        // A refused clipboard write should not claim the code was copied.
                      });
                  }}
                  className="text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-ring/40 flex size-6 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2"
                />
              }
            >
              <HugeiconsIcon
                icon={copied ? Tick02Icon : Copy01Icon}
                className="size-3.5"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent>{copied ? "Copied" : "Copy code"}</TooltipContent>
          </Tooltip>
        </div>
      </div>
      {/* Wide code scrolls inside its own box; the page never scrolls sideways. */}
      {expanded && (
        <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[length:calc(12px*var(--lw-font-scale,1))] leading-[1.6]">
          <code>
            {tokens
              ? tokens.map((line, lineIndex) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: tokenized lines are positional.
                  <Fragment key={lineIndex}>
                    {lineIndex > 0 && "\n"}
                    {line.map((token, tokenIndex) => (
                      <span
                        // biome-ignore lint/suspicious/noArrayIndexKey: tokens within a line are positional.
                        key={tokenIndex}
                        style={{
                          color: token.color,
                          fontStyle:
                            token.fontStyle && token.fontStyle & 1
                              ? "italic"
                              : undefined,
                          fontWeight:
                            token.fontStyle && token.fontStyle & 2
                              ? 600
                              : undefined,
                        }}
                      >
                        {token.content}
                      </span>
                    ))}
                  </Fragment>
                ))
              : displayText}
          </code>
        </pre>
      )}
    </div>
  );
}
