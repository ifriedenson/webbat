/**
 * Bookmarks with folders. Pure functions: the plugin keeps the array in its
 * data file and the pane renders it, so all the rules are testable in Node.
 */

import type { BookmarkEntry } from "../types";

/** The folder a bookmark gets when the user does not name one. */
export const ROOT_FOLDER = "Bookmarks";

export const MAX_FOLDER_LENGTH = 60;

export function normalizeFolder(name: string): string {
  const cleaned = (name ?? "")
    .replace(/[\\/]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .trim();
  if (!cleaned) return ROOT_FOLDER;
  return cleaned.slice(0, MAX_FOLDER_LENGTH);
}

export function isBookmarkUrl(url: string): boolean {
  return /^https?:\/\//i.test(url ?? "");
}

/** Add a bookmark, or move an existing one to the requested folder. */
export function addBookmark(
  list: BookmarkEntry[],
  input: { url: string; title: string; folder?: string },
  now: number = Date.now(),
): { list: BookmarkEntry[]; added: boolean } {
  if (!isBookmarkUrl(input.url)) return { list: list.slice(), added: false };
  const folder = normalizeFolder(input.folder ?? ROOT_FOLDER);
  const title = (input.title ?? "").trim() || input.url;
  const index = list.findIndex((entry) => entry.url === input.url);
  if (index >= 0) {
    const next = list.slice();
    next[index] = { ...next[index], title, folder, addedAt: now };
    return { list: next, added: false };
  }
  return {
    list: [{ url: input.url, title, addedAt: now, folder }, ...list],
    added: true,
  };
}

export function removeBookmark(list: BookmarkEntry[], url: string): BookmarkEntry[] {
  return list.filter((entry) => entry.url !== url);
}

export function hasBookmark(list: BookmarkEntry[], url: string): boolean {
  return list.some((entry) => entry.url === url);
}

/** Case-insensitive match on the title, the URL and the folder name. */
export function filterBookmarks(list: BookmarkEntry[], query: string): BookmarkEntry[] {
  const needle = (query ?? "").trim().toLowerCase();
  if (!needle) return list.slice();
  return list.filter(
    (entry) =>
      entry.url.toLowerCase().includes(needle) ||
      (entry.title ?? "").toLowerCase().includes(needle) ||
      (entry.folder ?? "").toLowerCase().includes(needle),
  );
}

export interface BookmarkFolder {
  name: string;
  items: BookmarkEntry[];
}

/**
 * Group bookmarks by folder for the bookmarks bar.
 * Folders keep the order they first appear in, and every folder is listed even
 * when the filter hid all of its entries, so the bar does not jump around.
 */
export function groupByFolder(list: BookmarkEntry[], query = ""): BookmarkFolder[] {
  const groups = new Map<string, BookmarkEntry[]>();
  for (const entry of list) {
    const name = normalizeFolder(entry.folder ?? ROOT_FOLDER);
    const bucket = groups.get(name);
    if (bucket) bucket.push(entry);
    else groups.set(name, [entry]);
  }
  const visible = new Set(filterBookmarks(list, query).map((entry) => entry.url));
  const out: BookmarkFolder[] = [];
  for (const [name, items] of groups) {
    out.push({ name, items: items.filter((entry) => visible.has(entry.url)) });
  }
  return out;
}

export function foldersOf(list: BookmarkEntry[]): string[] {
  const seen = new Set<string>();
  for (const entry of list) seen.add(normalizeFolder(entry.folder ?? ROOT_FOLDER));
  return [...seen];
}

/** Drop malformed rows from persisted data. */
export function sanitizeBookmarks(raw: unknown): BookmarkEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: BookmarkEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<BookmarkEntry>;
    if (typeof candidate.url !== "string" || !isBookmarkUrl(candidate.url)) continue;
    if (seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    out.push({
      url: candidate.url,
      title: typeof candidate.title === "string" ? candidate.title.slice(0, 300) : "",
      addedAt: Number.isFinite(candidate.addedAt) ? (candidate.addedAt as number) : Date.now(),
      folder: normalizeFolder(typeof candidate.folder === "string" ? candidate.folder : ROOT_FOLDER),
    });
  }
  return out;
}
