/** Tab-list operations: ids, closing with the right neighbour, reordering. Pure functions. */

import { labelForUrl } from "./url";

export interface TabLike {
  id: string;
}

export function createTabId(taken: Iterable<string>, prefix = "tab"): string {
  const used = new Set(taken);
  for (let index = 1; index < 10000; index++) {
    const candidate = `${prefix}-${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${prefix}-${Date.now()}`;
}

export interface CloseResult<T> {
  tabs: T[];
  activeId: string | null;
  closedIndex: number;
  wasActive: boolean;
}

/**
 * Close one tab. If it was active, the tab that slid into its place becomes
 * active, otherwise the one to its left, otherwise no tab at all.
 */
export function closeTab<T extends TabLike>(
  tabs: T[],
  id: string,
  activeId: string | null,
): CloseResult<T> {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return { tabs, activeId, closedIndex: -1, wasActive: false };
  const wasActive = tabs[index].id === activeId;
  const remaining = tabs.slice(0, index).concat(tabs.slice(index + 1));
  let nextActive = activeId;
  if (wasActive) {
    const neighbour = remaining[index] ?? remaining[index - 1] ?? null;
    nextActive = neighbour ? neighbour.id : null;
  } else if (activeId && !remaining.some((tab) => tab.id === activeId)) {
    nextActive = remaining.length > 0 ? remaining[0].id : null;
  }
  return { tabs: remaining, activeId: nextActive, closedIndex: index, wasActive };
}

/** Move a tab from one index to another, returning a new array. Out-of-range moves are no-ops. */
export function moveTab<T>(tabs: T[], from: number, to: number): T[] {
  if (from === to) return tabs.slice();
  if (from < 0 || from >= tabs.length) return tabs.slice();
  const target = Math.max(0, Math.min(tabs.length - 1, to));
  const next = tabs.slice();
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}

/** Index the drop landed on, given the dragged index and the drop slot index. */
export function dropIndex(from: number, slot: number): number {
  return slot > from ? slot - 1 : slot;
}

export function tabLabel(title: string, url: string): string {
  const trimmed = (title ?? "").trim();
  if (trimmed) return trimmed;
  return labelForUrl(url);
}
