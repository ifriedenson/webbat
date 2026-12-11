/**
 * Tab groups: a named set of addresses that can be opened again in one step,
 * the way Safari's tab groups keep a set of tabs together.
 *
 * A group stores addresses, not live tabs. Opening a group adds tabs; closing
 * those tabs does not change the group, so it can be opened again tomorrow.
 */

export interface TabGroup {
  name: string;
  urls: string[];
  createdAt: number;
}

export const MAX_TAB_GROUPS = 30;
export const MAX_GROUP_URLS = 50;
export const MAX_GROUP_NAME = 60;

function isGroupUrl(url: string): boolean {
  return /^https?:\/\//i.test(url ?? "");
}

function cleanName(name: string): string {
  return (name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_GROUP_NAME);
}

function cleanUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls ?? []) {
    if (typeof url !== "string" || !isGroupUrl(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= MAX_GROUP_URLS) break;
  }
  return out;
}

/** Drop malformed rows from persisted data. */
export function sanitizeTabGroups(raw: unknown): TabGroup[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TabGroup[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<TabGroup>;
    const name = cleanName(typeof candidate.name === "string" ? candidate.name : "");
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    const urls = cleanUrls(Array.isArray(candidate.urls) ? (candidate.urls as string[]) : []);
    if (urls.length === 0) continue;
    seen.add(key);
    out.push({
      name,
      urls,
      createdAt: Number.isFinite(candidate.createdAt) ? (candidate.createdAt as number) : Date.now(),
    });
    if (out.length >= MAX_TAB_GROUPS) break;
  }
  return out;
}

/**
 * Save a group. A name that already exists (in any letter case) is replaced and
 * moved to the front, so "save as Work" twice updates the group instead of
 * making a second one.
 */
export function saveTabGroup(
  groups: TabGroup[],
  name: string,
  urls: string[],
  now: number = Date.now(),
): TabGroup[] {
  const cleaned = cleanName(name);
  const kept = cleanUrls(urls);
  if (!cleaned || kept.length === 0) return groups.slice();
  const rest = groups.filter((group) => group.name.toLowerCase() !== cleaned.toLowerCase());
  return [{ name: cleaned, urls: kept, createdAt: now }, ...rest].slice(0, MAX_TAB_GROUPS);
}

export function removeTabGroup(groups: TabGroup[], name: string): TabGroup[] {
  const key = cleanName(name).toLowerCase();
  return groups.filter((group) => group.name.toLowerCase() !== key);
}

export function findTabGroup(groups: TabGroup[], name: string): TabGroup | null {
  const key = cleanName(name).toLowerCase();
  return groups.find((group) => group.name.toLowerCase() === key) ?? null;
}
