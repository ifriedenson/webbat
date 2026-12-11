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

export interface PinnableTab extends TabLike {
  pinned?: boolean;
}

/**
 * Pinned tabs sit at the front of the strip in the order they were pinned.
 * This is a stable sort, so unpinned tabs keep their relative order.
 */
export function orderTabs<T extends PinnableTab>(tabs: T[]): T[] {
  const pinned = tabs.filter((tab) => tab.pinned === true);
  const rest = tabs.filter((tab) => tab.pinned !== true);
  return pinned.concat(rest);
}

export function pinTab<T extends PinnableTab>(tabs: T[], id: string, pinned: boolean): T[] {
  const next = tabs.map((tab) => (tab.id === id ? { ...tab, pinned } : tab));
  return orderTabs(next);
}

/** How many closed tabs are remembered for "restore closed tab". */
export const MAX_CLOSED_TABS = 10;

export interface ClosedTab {
  url: string;
  title: string;
  pinned: boolean;
}

/** Push a closed tab onto the stack, keeping the most recent ones. */
export function rememberClosed(
  stack: ClosedTab[],
  entry: ClosedTab,
  max = MAX_CLOSED_TABS,
): ClosedTab[] {
  if (!entry.url) return stack.slice();
  return [entry, ...stack].slice(0, max);
}

/** Take the most recently closed tab off the stack. */
export function popClosed(stack: ClosedTab[]): { tab: ClosedTab | null; stack: ClosedTab[] } {
  if (stack.length === 0) return { tab: null, stack: [] };
  return { tab: stack[0], stack: stack.slice(1) };
}

/** URLs worth restoring: real pages only, in the order they were open. */
export function sessionUrls(urls: unknown, isNavigable: (url: string) => boolean): string[] {
  if (!Array.isArray(urls)) return [];
  const out: string[] = [];
  for (const url of urls) {
    if (typeof url !== "string" || !url) continue;
    if (!isNavigable(url)) continue;
    if (out.includes(url)) continue;
    out.push(url);
    if (out.length >= 40) break;
  }
  return out;
}
