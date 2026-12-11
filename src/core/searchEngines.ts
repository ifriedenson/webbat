/**
 * The search engines the address bar can use.
 *
 * A template is a URL with `{query}` where the encoded terms go. The custom
 * entry keeps the template the user typed, so a private engine works without
 * any code change.
 */

import { DEFAULT_SEARCH_TEMPLATE } from "./url";

export interface SearchEngine {
  id: string;
  name: string;
  template: string;
}

export const SEARCH_ENGINES: SearchEngine[] = [
  { id: "google", name: "Google", template: "https://www.google.com/search?q={query}" },
  { id: "duckduckgo", name: "DuckDuckGo", template: DEFAULT_SEARCH_TEMPLATE },
  { id: "bing", name: "Bing", template: "https://www.bing.com/search?q={query}" },
  { id: "custom", name: "Custom", template: "" },
];

export function engineById(id: string): SearchEngine | null {
  const key = (id ?? "").trim().toLowerCase();
  return SEARCH_ENGINES.find((engine) => engine.id === key) ?? null;
}

/**
 * The template to use for a search.
 *
 * The custom template wins only when it is a usable one: a template without
 * `{query}` would send every search to the same page, so it is ignored and the
 * chosen engine is used instead.
 */
export function resolveSearchTemplate(settings: {
  searchEngine: string;
  searchTemplate: string;
}): string {
  const engine = engineById(settings.searchEngine);
  const custom = (settings.searchTemplate ?? "").trim();
  if (engine?.id === "custom" && custom.includes("{query}")) return custom;
  if (engine && engine.id !== "custom") return engine.template;
  return DEFAULT_SEARCH_TEMPLATE;
}
