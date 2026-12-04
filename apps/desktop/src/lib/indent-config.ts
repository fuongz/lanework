/**
 * One indent step, in columns, as the repository's formatter writes it:
 * `.editorconfig` first (its last section matching the file wins), then
 * Biome (the file's language `formatter.indentWidth`, else the top-level
 * one, 2 when unset), then Prettier (`tabWidth`, 2 when unset). Biome and
 * Prettier count only for the languages they format: a Python file in a
 * Biome repository keeps its own 4. `null` when the repository names none.
 *
 * Only the root's files are read, and Biome's `overrides` are not: a nested
 * or per-folder config is rare enough that the guess from the text covers it.
 */
export function configuredIndent(
  configs: IndentConfigs,
  path: string,
): number | null {
  return (
    (configs.editorconfig
      ? fromEditorconfig(configs.editorconfig, path)
      : null) ??
    (configs.biome !== null ? fromBiome(configs.biome, path) : null) ??
    (configs.prettier !== null && PRETTIER.test(path)
      ? fromPrettier(configs.prettier)
      : null)
  );
}

/** The root config files' text, `null` for each one the repository lacks. */
export type IndentConfigs = {
  editorconfig: string | null;
  biome: string | null;
  prettier: string | null;
};

/** Where each config is read from: the first name present wins. */
export const INDENT_CONFIG_FILES: Record<keyof IndentConfigs, string[]> = {
  editorconfig: [".editorconfig"],
  biome: ["biome.json", "biome.jsonc"],
  prettier: [".prettierrc", ".prettierrc.json"],
};

/** The extensions each formatter formats, by its own docs. */
const BIOME: Record<string, RegExp> = {
  javascript: /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i,
  json: /\.jsonc?$/i,
  css: /\.css$/i,
  graphql: /\.(?:graphql|gql)$/i,
  html: /\.html?$/i,
};
const PRETTIER =
  /\.(?:[cm]?[jt]sx?|jsonc?|json5|css|scss|less|graphql|gql|html?|vue|svelte|astro|mdx?|ya?ml|hbs|handlebars)$/i;

function fromEditorconfig(text: string, path: string): number | null {
  const name = path.split("/").pop() ?? path;
  let applies = false;
  let size: number | null = null;
  let tab: number | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[(.*)\]$/.exec(line);
    if (section) {
      applies = globMatches(section[1] ?? "", name, path);
      continue;
    }
    if (!applies) continue;
    const pair = /^([\w-]+)\s*[=:]\s*(.+)$/.exec(line);
    if (!pair) continue;
    const field = (pair[1] ?? "").toLowerCase();
    const value = (pair[2] ?? "").trim().toLowerCase();
    const number = Number.parseInt(value, 10);
    if (field === "indent_size") {
      // `tab` defers to `tab_width`; `unset` drops an earlier section's.
      if (value === "tab" || value === "unset") size = null;
      else if (Number.isFinite(number)) size = number;
    } else if (field === "tab_width") {
      if (value === "unset") tab = null;
      else if (Number.isFinite(number)) tab = number;
    }
  }
  return valid(size ?? tab);
}

/** An editorconfig section's glob: `*`, `**`, `{a,b}`, and plain names. */
function globMatches(glob: string, name: string, path: string): boolean {
  const alternatives = (pattern: string): string[] => {
    const brace = /\{([^{}]*)\}/.exec(pattern);
    if (!brace) return [pattern];
    return (brace[1] ?? "")
      .split(",")
      .flatMap((choice) => alternatives(pattern.replace(brace[0], choice)));
  };
  return alternatives(glob).some((pattern) => {
    const source = pattern
      .replace(/[.+^$()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "§§")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")
      .replace(/§§/g, ".*");
    // A glob with a `/` is anchored at the `.editorconfig`'s folder (a
    // leading `/` only says so); one without matches the name anywhere.
    return pattern.includes("/")
      ? new RegExp(`^${source.replace(/^\//, "")}$`).test(
          path.replace(/^\//, ""),
        )
      : new RegExp(`^${source}$`).test(name);
  });
}

function fromBiome(text: string, path: string): number | null {
  const language = Object.keys(BIOME).find((key) => BIOME[key]?.test(path));
  if (!language) return null;
  const config = parseJsonc(text);
  if (!config) return null;
  const width = (section: unknown): unknown =>
    isRecord(section) && isRecord(section.formatter)
      ? section.formatter.indentWidth
      : undefined;
  const found = width(config[language]) ?? width(config);
  // 2 is Biome's default (1.x and 2.x).
  return valid(typeof found === "number" ? found : 2);
}

/** `biome.jsonc` (and a `biome.json` with comments): comments and trailing
 * commas dropped, strings kept as they are. `null` when it does not parse. */
function parseJsonc(text: string): Record<string, unknown> | null {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
      }
      out += text.slice(start, i + 1);
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
    } else {
      out += char;
    }
  }
  try {
    const parsed: unknown = JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fromPrettier(text: string): number | null {
  const match = /"?tabWidth"?\s*:\s*(\d+)/.exec(text);
  return valid(match ? Number(match[1]) : 2);
}

function valid(width: number | null): number | null {
  return width !== null && width >= 1 && width <= 8 ? width : null;
}
