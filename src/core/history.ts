/**
 * Visit history plus the ranking used for address-bar autocomplete.
 * Pure functions over an array so the behaviour is testable without Obsidian.
 */

import type { HistoryEntry } from "../types";

export const MAX_HISTORY_ENTRIES = 5000;

const HOUR = 3_600_000;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function isRecordable(url: string): boolean {
  return /^https?:\/\//i.test(url) || /^file:\/\//i.test(url);
}

/** Record a visit: one row per URL, counts and timestamps folded in. */
export function recordVisit(
  entries: HistoryEntry[],
  url: string,
  title: string,
  now: number = Date.now(),
  profile?: string,
): HistoryEntry[] {
  if (!url || !isRecordable(url)) return entries.slice();
  const next = entries.slice();
  const index = next.findIndex((entry) => entry.url === url);
  if (index >= 0) {
    const previous = next[index];
    next[index] = {
      ...previous,
      title: title.trim() || previous.title,
      visits: previous.visits + 1,
      lastVisit: now,
      // A row visited in two profiles belongs to the newer one; the profile
      // makes the history list honest rather than mixing two people's pages.
      profile: profile ?? previous.profile,
    };
  } else {
    next.push({ url, title: title.trim(), visits: 1, firstVisit: now, lastVisit: now, profile });
  }
  next.sort((a, b) => b.lastVisit - a.lastVisit);
  return next.length > MAX_HISTORY_ENTRIES ? next.slice(0, MAX_HISTORY_ENTRIES) : next;
}

function recencyBonus(lastVisit: number, now: number): number {
  const age = Math.max(0, now - lastVisit);
  if (age <= HOUR) return 30;
  if (age <= 24 * HOUR) return 20;
  if (age <= 7 * 24 * HOUR) return 10;
  if (age <= 30 * 24 * HOUR) return 4;
  return 0;
}

interface Scored {
  entry: HistoryEntry;
  score: number;
}

/**
 * Score one entry against one query token.
 * Prefix matches on the host beat generic substring matches in the URL,
 * and both beat a match that only exists in the title.
 */
function tokenScore(token: string, entry: HistoryEntry): number {
  const host = hostOf(entry.url);
  const url = entry.url.toLowerCase();
  const title = (entry.title ?? "").toLowerCase();
  if (!token) return 0;

  if (host.startsWith(token)) return 120;
  if (host.includes(token)) return 90;
  if (url.startsWith(token)) return 70;
  if (url.includes(token)) return 50;

  const wordStart = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(token)}`, "u");
  if (wordStart.test(title)) return 40;
  if (title.includes(token)) return 25;
  return 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Rank history for autocomplete. All tokens must match; score decides the order. */
export function searchHistory(
  entries: HistoryEntry[],
  query: string,
  limit = 8,
  now: number = Date.now(),
): HistoryEntry[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  if (tokens.length === 0) {
    return entries
      .slice()
      .sort((a, b) => b.lastVisit - a.lastVisit || a.url.localeCompare(b.url))
      .slice(0, limit);
  }

  const scored: Scored[] = [];
  for (const entry of entries) {
    let total = 0;
    let matchedAll = true;
    for (const token of tokens) {
      const score = tokenScore(token, entry);
      if (score === 0) {
        matchedAll = false;
        break;
      }
      total += score;
    }
    if (!matchedAll) continue;
    total += Math.min(entry.visits, 20) * 3;
    total += recencyBonus(entry.lastVisit, now);
    scored.push({ entry, score: total });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.entry.lastVisit - a.entry.lastVisit ||
      a.entry.url.localeCompare(b.entry.url),
  );
  return scored.slice(0, limit).map((item) => item.entry);
}

export function removeHistoryEntry(entries: HistoryEntry[], url: string): HistoryEntry[] {
  return entries.filter((entry) => entry.url !== url);
}

export function clearHistory(): HistoryEntry[] {
  return [];
}

/** A filter over the history list: words, and a day range, both optional. */
export interface HistoryFilter {
  /** Words to find in the title or the address, case-insensitive. */
  text: string;
  /** First day to keep, `YYYY-MM-DD` in local time. Empty means no start. */
  from: string;
  /** Last day to keep, `YYYY-MM-DD` in local time, inclusive. Empty means no end. */
  to: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The local calendar day of a timestamp, as `YYYY-MM-DD`. */
export function dayKey(ms: number): string {
  const date = new Date(ms);
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function inDayRange(ms: number, from: string, to: string): boolean {
  const key = dayKey(ms);
  if (DAY.test(from) && key < from) return false;
  if (DAY.test(to) && key > to) return false;
  return true;
}

function matchesText(entry: HistoryEntry, text: string): boolean {
  if (!text) return true;
  return (entry.title ?? "").toLowerCase().includes(text) || entry.url.toLowerCase().includes(text);
}

/**
 * The rows a search box and a date range keep.
 * A day range is inclusive at both ends and compares calendar days, so a visit
 * at 23:00 on the "to" day is kept.
 */
export function filterHistory(entries: HistoryEntry[], filter: HistoryFilter): HistoryEntry[] {
  const text = (filter.text ?? "").trim().toLowerCase();
  const from = (filter.from ?? "").trim();
  const to = (filter.to ?? "").trim();
  return entries.filter(
    (entry) => matchesText(entry, text) && inDayRange(entry.lastVisit, from, to),
  );
}

/** The rows a "clear this range" keeps: everything outside it. */
export function removeRange(entries: HistoryEntry[], filter: HistoryFilter): HistoryEntry[] {
  const from = (filter.from ?? "").trim();
  const to = (filter.to ?? "").trim();
  // No days means no range: clearing must not wipe the list by accident. That
  // is what "Clear all history" is for.
  if (!DAY.test(from) && !DAY.test(to)) return entries.slice();
  return entries.filter((entry) => !inDayRange(entry.lastVisit, from, to));
}

/** Visits per calendar day, keyed `YYYY-MM-DD`. */
export function countByDay(entries: HistoryEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of entries) {
    const key = dayKey(entry.lastVisit);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** Drop malformed or hostile rows from persisted data. */
export function sanitizeHistory(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: HistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<HistoryEntry>;
    if (typeof candidate.url !== "string" || !isRecordable(candidate.url)) continue;
    if (seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    const visits = Number.isFinite(candidate.visits) ? Math.max(1, Math.floor(candidate.visits as number)) : 1;
    const lastVisit = Number.isFinite(candidate.lastVisit) ? (candidate.lastVisit as number) : Date.now();
    out.push({
      url: candidate.url,
      title: typeof candidate.title === "string" ? candidate.title.slice(0, 500) : "",
      visits,
      firstVisit: Number.isFinite(candidate.firstVisit) ? (candidate.firstVisit as number) : lastVisit,
      lastVisit,
    });
  }
  return out.slice(0, MAX_HISTORY_ENTRIES);
}
