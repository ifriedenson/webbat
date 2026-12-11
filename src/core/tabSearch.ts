/**
 * Chrome's tab search: one query over the open tabs.
 *
 * The pane's strip is a single row, so a search over titles and addresses is
 * the only way to reach a tab that has scrolled out of sight. Pure functions:
 * the modal renders whatever this returns.
 */

export interface SearchableTab {
  id: string;
  title: string;
  url: string;
}

/** Where the query was found, so the list can say why a tab matched. */
export function matchReason(tab: SearchableTab, query: string): "title" | "url" | "none" {
  const needle = (query ?? "").trim().toLowerCase();
  if (!needle) return "none";
  if ((tab.title ?? "").toLowerCase().includes(needle)) return "title";
  if ((tab.url ?? "").toLowerCase().includes(needle)) return "url";
  return "none";
}

/**
 * Tabs that match the query, in the order they were given.
 *
 * An empty query returns every tab: the caller shows the whole strip rather
 * than an empty list, which is what Chrome's tab search does too.
 */
export function filterTabs<T extends SearchableTab>(tabs: T[], query: string): T[] {
  const needle = (query ?? "").trim().toLowerCase();
  if (!needle) return tabs.slice();
  return tabs.filter((tab) => matchReason(tab, needle) !== "none");
}
