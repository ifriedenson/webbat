/**
 * Import a browser's exported bookmarks.
 *
 * Chrome, Firefox and Safari all write the Netscape bookmark file: a nested
 * `<DL>` list of `<DT><A HREF>` entries and `<DT><H3>` folder headings. This
 * parser reads that shape only, so a malformed file yields fewer bookmarks
 * rather than an error.
 */

import { ROOT_FOLDER, isBookmarkUrl, normalizeFolder } from "./bookmarks";
import type { BookmarkEntry } from "../types";

export interface ImportedBookmark {
  url: string;
  title: string;
  folder: string;
}

/** The merged list is capped so one import cannot bloat the data file. */
export const MAX_BOOKMARKS = 5000;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  apos: "'",
  nbsp: " ",
};

/** Decode the five basic entities plus numeric ones. Unknown names stay as they are. */
export function decodeEntities(text: string): string {
  return (text ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    const key = body.toLowerCase();
    if (key.startsWith("#x")) {
      const code = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (key.startsWith("#")) {
      const code = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[key] ?? whole;
  });
}

/** The closing tag for `tag`, matched without regard to case. */
function closingTag(source: string, tag: string, from: number): { start: number; end: number } | null {
  const re = new RegExp(`</${tag}\s*>`, "gi");
  re.lastIndex = from;
  const found = re.exec(source);
  return found ? { start: found.index, end: found.index + found[0].length } : null;
}

function attribute(tag: string, name: string): string {
  const match = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  if (!match) return "";
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? "");
}

/**
 * Read every bookmark in a Netscape bookmark file.
 *
 * The folder is the nearest `<H3>` heading that encloses the entry. A heading
 * is remembered until its own `<DL>` closes, which is how the format nests.
 */
export function parseBookmarksHtml(html: string): ImportedBookmark[] {
  const source = (html ?? "").replace(/<!--[\s\S]*?-->/g, "");
  const out: ImportedBookmark[] = [];
  const seen = new Set<string>();
  // One slot per open <DL>: the folder that list's entries belong to.
  const stack: string[] = [];
  let pendingFolder: string | null = null;

  const tokens = /<(\/?)(dl|dt|h3|a)\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  let lastIndex = 0;
  while ((match = tokens.exec(source)) !== null) {
    const closing = match[1] === "/";
    const tag = match[2].toLowerCase();
    const attrs = match[3] ?? "";

    if (tag === "dl") {
      if (closing) {
        if (stack.length > 0) stack.pop();
      } else {
        // A list that follows a heading holds that heading's bookmarks.
        stack.push(pendingFolder ?? (stack.length > 0 ? stack[stack.length - 1] : ROOT_FOLDER));
        pendingFolder = null;
      }
      lastIndex = tokens.lastIndex;
      continue;
    }

    if (tag === "h3" && !closing) {
      const close = closingTag(source, "h3", tokens.lastIndex);
      const text = close ? source.slice(tokens.lastIndex, close.start) : "";
      pendingFolder = normalizeFolder(decodeEntities(text.replace(/<[^>]*>/g, "")));
      if (close) tokens.lastIndex = close.end;
      lastIndex = tokens.lastIndex;
      continue;
    }

    if (tag === "a" && !closing) {
      const close = closingTag(source, "a", tokens.lastIndex);
      const text = close ? source.slice(tokens.lastIndex, close.start) : "";
      const url = attribute(attrs, "href").trim();
      if (close) tokens.lastIndex = close.end;
      lastIndex = tokens.lastIndex;
      if (!isBookmarkUrl(url) || seen.has(url)) continue;
      seen.add(url);
      const title = decodeEntities(text.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
      const folder = stack.length > 0 ? stack[stack.length - 1] : ROOT_FOLDER;
      out.push({ url, title: title || url, folder: normalizeFolder(folder) });
      continue;
    }

    lastIndex = tokens.lastIndex;
  }
  void lastIndex;
  return out;
}

/**
 * Add imported bookmarks to the existing list.
 *
 * A page that is already bookmarked is skipped rather than moved: an import
 * must not reshuffle the folders a person set by hand. New pages go to the
 * end, so the newest hand-made bookmarks stay at the top.
 */
export function mergeBookmarks(
  existing: BookmarkEntry[],
  imported: ImportedBookmark[],
  now: number = Date.now(),
): { bookmarks: BookmarkEntry[]; added: number; skipped: number } {
  const known = new Set(existing.map((entry) => entry.url));
  const bookmarks = existing.slice();
  let added = 0;
  let skipped = 0;
  for (const item of imported) {
    if (!item || !isBookmarkUrl(item.url)) {
      skipped++;
      continue;
    }
    if (known.has(item.url)) {
      skipped++;
      continue;
    }
    if (bookmarks.length >= MAX_BOOKMARKS) {
      skipped++;
      continue;
    }
    known.add(item.url);
    bookmarks.push({
      url: item.url,
      title: (item.title ?? "").trim() || item.url,
      addedAt: now,
      folder: normalizeFolder(item.folder ?? ROOT_FOLDER),
    });
    added++;
  }
  return { bookmarks, added, skipped };
}
