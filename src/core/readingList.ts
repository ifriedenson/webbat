/**
 * The reading list: pages saved to read later, the way Safari's reading list
 * works. Pure functions over an array, so the rules are testable in Node.
 *
 * A reading list entry is not a copy of the page: WebBat keeps the address and
 * the title, and opening the entry loads the page again. That is honest for a
 * pane that has no offline cache of its own.
 */

export interface ReadingListEntry {
  url: string;
  title: string;
  addedAt: number;
  /** True once the page was opened from the reading list. */
  read: boolean;
}

export const MAX_READING_LIST = 500;

function isReadingUrl(url: string): boolean {
  return /^https?:\/\//i.test(url ?? "");
}

/** Drop malformed rows from persisted data. */
export function sanitizeReadingList(raw: unknown): ReadingListEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ReadingListEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<ReadingListEntry>;
    if (typeof candidate.url !== "string" || !isReadingUrl(candidate.url)) continue;
    if (seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    out.push({
      url: candidate.url,
      title: typeof candidate.title === "string" ? candidate.title.slice(0, 300) : "",
      addedAt: Number.isFinite(candidate.addedAt) ? (candidate.addedAt as number) : Date.now(),
      read: candidate.read === true,
    });
    if (out.length >= MAX_READING_LIST) break;
  }
  return out;
}

/**
 * Save a page for later. Saving the same page again moves it to the front and
 * marks it unread, which is what a person means by "save it again".
 */
export function addToReadingList(
  list: ReadingListEntry[],
  entry: { url: string; title: string },
  now: number = Date.now(),
): ReadingListEntry[] {
  if (!isReadingUrl(entry.url)) return list.slice();
  const title = (entry.title ?? "").trim().slice(0, 300) || entry.url;
  const rest = list.filter((item) => item.url !== entry.url);
  return [{ url: entry.url, title, addedAt: now, read: false }, ...rest].slice(0, MAX_READING_LIST);
}

export function removeFromReadingList(list: ReadingListEntry[], url: string): ReadingListEntry[] {
  return list.filter((entry) => entry.url !== url);
}

export function markRead(list: ReadingListEntry[], url: string, read: boolean): ReadingListEntry[] {
  return list.map((entry) => (entry.url === url ? { ...entry, read } : entry));
}

export function inReadingList(list: ReadingListEntry[], url: string): boolean {
  return list.some((entry) => entry.url === url);
}

export function unreadCount(list: ReadingListEntry[]): number {
  return list.filter((entry) => !entry.read).length;
}
