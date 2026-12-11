/**
 * Search suggestions for the address bar.
 *
 * Firefox asks the search engine for suggestions as you type. WebBat can do the
 * same, but that sends the half-typed query to the search provider, so it is off
 * by default and only offered for engines whose suggestion endpoint is known.
 * Matching and merging is pure, so it is testable in Node.
 */

export interface Suggestion {
  url: string;
  title: string;
  kind: "search" | "history" | "bookmark";
}

/** The suggestion endpoint for a search template, or null when there is none. */
export function suggestionEndpoint(searchTemplate: string): string | null {
  let host = "";
  try {
    host = new URL((searchTemplate ?? "").replace("{query}", "x")).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (/(^|\.)duckduckgo\.com$/.test(host)) return "https://duckduckgo.com/ac/";
  return null;
}

/** DuckDuckGo answers with [{ phrase }], and older shapes with plain strings. */
export function parseSuggestions(payload: unknown): string[] {
  if (!Array.isArray(payload)) return [];
  const out: string[] = [];
  for (const item of payload) {
    if (typeof item === "string") {
      const text = item.trim();
      if (text) out.push(text);
      continue;
    }
    if (item && typeof item === "object") {
      const candidate = item as { phrase?: unknown };
      if (typeof candidate.phrase === "string" && candidate.phrase.trim()) {
        out.push(candidate.phrase.trim());
      }
    }
  }
  const seen = new Set<string>();
  return out.filter((text) => {
    const key = text.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Merge the engine's phrases with local history and bookmarks.
 * Local rows come first because they are free and private; the engine's
 * suggestions follow, each turned into a search for its own phrase.
 */
export function mergeSuggestions(
  local: Suggestion[],
  remote: string[],
  searchUrl: (query: string) => string,
  limit = 8,
): Suggestion[] {
  const out: Suggestion[] = local.slice(0, limit);
  const seen = new Set(out.map((item) => item.title.toLowerCase()));
  for (const phrase of remote) {
    if (out.length >= limit) break;
    const key = phrase.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: searchUrl(phrase), title: phrase, kind: "search" });
  }
  return out.slice(0, limit);
}

/** Local rows for a query: bookmarks first, then history, de-duplicated by URL. */
export function localSuggestions(
  query: string,
  bookmarks: Array<{ url: string; title: string }>,
  history: Array<{ url: string; title: string }>,
  limit = 6,
): Suggestion[] {
  const needle = (query ?? "").trim().toLowerCase();
  const matches = (item: { url: string; title: string }): boolean =>
    !needle ||
    item.url.toLowerCase().includes(needle) ||
    (item.title ?? "").toLowerCase().includes(needle);
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  for (const bookmark of bookmarks.filter(matches).slice(0, 4)) {
    const key = bookmark.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: bookmark.url, title: bookmark.title || bookmark.url, kind: "bookmark" });
  }
  for (const entry of history.filter(matches).slice(0, limit)) {
    if (out.length >= limit) break;
    const key = entry.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: entry.url, title: entry.title || entry.url, kind: "history" });
  }
  return out;
}
