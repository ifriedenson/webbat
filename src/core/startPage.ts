/**
 * What the start page shows, the way Safari's start page shows favourites and
 * frequently visited sites. Pure functions: the pane renders the result.
 */

import type { BookmarkEntry, HistoryEntry } from "../types";
import { ROOT_FOLDER } from "./bookmarks";
import type { ReadingListEntry } from "./readingList";

export interface StartLink {
  url: string;
  title: string;
}

export interface StartPageData {
  favourites: StartLink[];
  frequent: Array<StartLink & { visits: number }>;
  reading: StartLink[];
}

export const MAX_FAVOURITES = 12;
export const MAX_FREQUENT = 8;
export const MAX_READING = 6;

/**
 * The bookmarks bar root. Bookmarks are normalised to `ROOT_FOLDER` when they
 * are saved, so an empty folder name is treated as the root as well: older data
 * and hand-written data can carry either.
 */
function isRootFolder(folder: string | undefined): boolean {
  const name = (folder ?? "").trim();
  return name === "" || name === ROOT_FOLDER;
}

function titleOf(entry: { title?: string; url: string }): string {
  const title = (entry.title ?? "").trim();
  return title || entry.url;
}

export function buildStartPage(
  input: {
    bookmarks: BookmarkEntry[];
    history: HistoryEntry[];
    readingList: ReadingListEntry[];
  },
  limit: number = MAX_FAVOURITES,
): StartPageData {
  const favourites = (input.bookmarks ?? [])
    .filter((entry) => entry && isRootFolder(entry.folder))
    .slice()
    .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))
    .slice(0, Math.max(0, limit))
    .map((entry) => ({ url: entry.url, title: titleOf(entry) }));

  const favouriteUrls = new Set(favourites.map((entry) => entry.url));
  const frequent = (input.history ?? [])
    .filter((entry) => entry && !favouriteUrls.has(entry.url))
    .slice()
    .sort((a, b) => (b.visits ?? 0) - (a.visits ?? 0) || (b.lastVisit ?? 0) - (a.lastVisit ?? 0))
    .slice(0, MAX_FREQUENT)
    .map((entry) => ({ url: entry.url, title: titleOf(entry), visits: entry.visits ?? 0 }));

  const reading = (input.readingList ?? [])
    .filter((entry) => entry && !entry.read)
    .slice(0, MAX_READING)
    .map((entry) => ({ url: entry.url, title: titleOf(entry) }));

  return { favourites, frequent, reading };
}
