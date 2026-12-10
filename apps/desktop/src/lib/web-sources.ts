// The web pages a conversation found, for the renderer's panels. The rules
// themselves — which tools are searches and fetches, how a `Links:` result
// is read, how turns fold into searches — are `shared/conversation.ts`'s
// `webSourcesOf`, the one main answers a summary with; this file only adds
// what the page does on top: several conversations as one list, and the
// links an answer's own text carries.

import {
  type Turn,
  WEB_SOURCES_MAX,
  type WebSearch,
  type WebSource,
  webSourcesOf,
  webUrlOf,
} from "#/../shared/conversation";

export type { WebSearch, WebSource } from "#/../shared/conversation";
export {
  webSourcesOf as webSources,
  webUrlOf as webUrl,
} from "#/../shared/conversation";

/**
 * Searches from several conversations as one list, newest first: the same
 * query run twice stays two searches, a page listed twice in one stays one.
 */
export function mergeWebSearches(lists: WebSearch[][]): WebSearch[] {
  return lists.flat().sort((a, b) => (b.at || "").localeCompare(a.at || ""));
}

/** A markdown link `[text](url)` or a bare URL, in an answer's text. */
const LINK_IN_TEXT =
  /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s"'<>()[\]{}`]+/g;

/**
 * Every web page one answer stands on: what its own searches found and its
 * fetches read, then the links its text gives, each page once. A title
 * comes from the search result, else from the link's own words.
 */
export function answerSources(turn: Turn, text: string): WebSource[] {
  const byUrl = new Map<string, WebSource>();
  for (const search of webSourcesOf([turn]).searches)
    for (const source of search.sources) {
      const known = byUrl.get(source.url);
      if (!known) byUrl.set(source.url, { ...source });
      else {
        known.fetched ||= source.fetched;
        known.title ??= source.title;
      }
    }
  for (const match of text.matchAll(LINK_IN_TEXT)) {
    const raw = (match[2] ?? match[0]).replace(/[.,;:!?]+$/, "");
    const web = webUrlOf(raw);
    if (!web) continue;
    const named = match[1]?.trim() || null;
    const known = byUrl.get(web.url);
    if (known) known.title ??= named;
    else byUrl.set(web.url, { ...web, title: named, fetched: false });
  }
  return [...byUrl.values()].slice(0, WEB_SOURCES_MAX);
}
