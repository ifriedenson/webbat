/**
 * Download list rules: which buttons make sense for a record, and what a
 * persisted list may contain. Pure, so the pause/resume rules are testable
 * without Electron's session.
 */

import type { DownloadRecord } from "../types";

export const MAX_DOWNLOADS = 100;

export function isActiveState(state: string): boolean {
  return state === "progressing" || state === "interrupted";
}

/** Chromium can pause a running download, but not one that already stopped. */
export function canPause(download: DownloadRecord): boolean {
  return download.state === "progressing" && download.paused !== true;
}

/** A paused download and an interrupted one Chromium can continue are both resumable. */
export function canResume(download: DownloadRecord): boolean {
  if (download.paused === true) return true;
  return download.state === "interrupted" && download.canResume === true;
}

export function canCancel(download: DownloadRecord): boolean {
  return download.state === "progressing" || download.state === "interrupted";
}

/** A finished file can be opened or shown; an unfinished one cannot. */
export function canOpen(download: DownloadRecord): boolean {
  return download.state === "completed" && download.savePath.length > 0;
}

/**
 * Insert or replace one record, newest first, and cap the list.
 * Chromium reports the same download many times, so identity is the id.
 */
export function upsertDownload(
  list: DownloadRecord[],
  record: DownloadRecord,
  max = MAX_DOWNLOADS,
): DownloadRecord[] {
  const index = list.findIndex((item) => item.id === record.id);
  const next = list.slice();
  if (index >= 0) next[index] = { ...record };
  else next.unshift({ ...record });
  next.sort((a, b) => b.startedAt - a.startedAt || b.id - a.id);
  return next.slice(0, max);
}

/** Drop malformed rows from persisted data. */
export function sanitizeDownloads(raw: unknown): DownloadRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: DownloadRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<DownloadRecord>;
    if (!Number.isFinite(candidate.id)) continue;
    out.push({
      id: Number(candidate.id),
      filename: typeof candidate.filename === "string" ? candidate.filename.slice(0, 300) : "",
      savePath: typeof candidate.savePath === "string" ? candidate.savePath : "",
      url: typeof candidate.url === "string" ? candidate.url.slice(0, 4000) : "",
      mimeType: typeof candidate.mimeType === "string" ? candidate.mimeType : "",
      totalBytes: Number.isFinite(candidate.totalBytes) ? Number(candidate.totalBytes) : 0,
      receivedBytes: Number.isFinite(candidate.receivedBytes) ? Number(candidate.receivedBytes) : 0,
      state: typeof candidate.state === "string" ? candidate.state : "interrupted",
      startedAt: Number.isFinite(candidate.startedAt) ? Number(candidate.startedAt) : 0,
      canResume: candidate.canResume === true,
      paused: candidate.paused === true,
    });
  }
  return out.slice(0, MAX_DOWNLOADS);
}

/** Totals for the footer of the downloads panel. */
export function downloadTotals(list: DownloadRecord[]): {
  count: number;
  received: number;
  active: number;
} {
  let received = 0;
  let active = 0;
  for (const item of list) {
    received += Number.isFinite(item.receivedBytes) ? item.receivedBytes : 0;
    if (isActiveState(item.state)) active += 1;
  }
  return { count: list.length, received, active };
}
