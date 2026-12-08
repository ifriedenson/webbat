/** Shared types for WebBat. Kept free of runtime imports so tests can use them directly. */

export type EngineKind = "chromium" | "iframe";

export type ClipKind = "selection" | "page" | "link";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageSnapshot {
  url: string;
  title: string;
  /** Serialised HTML of the main content region, already stripped of chrome by the engine. */
  html: string;
  /** Plain text of the current selection, if any. */
  selection: string;
}

export interface DownloadRecord {
  id: number;
  filename: string;
  savePath: string;
  url: string;
  mimeType: string;
  totalBytes: number;
  receivedBytes: number;
  /** progressing | completed | cancelled | interrupted */
  state: string;
  startedAt: number;
}

export type DownloadPhase = "started" | "progressing" | "completed" | "cancelled" | "interrupted";

export interface HistoryEntry {
  url: string;
  title: string;
  visits: number;
  firstVisit: number;
  lastVisit: number;
}

export interface BookmarkEntry {
  url: string;
  title: string;
  addedAt: number;
}

export interface TabInfo {
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  error: string | null;
}

export type EngineEvent =
  | { type: "loading-start"; hostId: string }
  | { type: "loading-stop"; hostId: string }
  | {
      type: "navigated";
      hostId: string;
      url: string;
      canGoBack: boolean;
      canGoForward: boolean;
    }
  | { type: "title"; hostId: string; title: string }
  | { type: "favicon"; hostId: string; dataUrl: string | null }
  | { type: "find"; hostId: string; matches: number; active: number; final: boolean }
  | { type: "failed"; hostId: string; url: string; code: number; description: string }
  | { type: "blocked"; hostId: string; url: string; reason: string }
  | { type: "popup-blocked"; hostId: string; url: string | null }
  | { type: "crashed"; hostId: string; reason: string }
  | { type: "zoom"; hostId: string; zoom: number }
  | {
      type: "snapshot";
      hostId: string;
      token: number;
      snapshot: PageSnapshot | null;
      error: string | null;
    }
  | { type: "download"; phase: DownloadPhase; download: DownloadRecord }
  | { type: "download-dir"; path: string }
  | { type: "permission"; permission: string; origin: string; granted: boolean };

export interface EngineCapabilities {
  /** Real back/forward over a shared session history. */
  historyNavigation: boolean;
  find: boolean;
  /** Whether page DOM can be read (needed for full-page and selection clips). */
  snapshot: boolean;
  favicon: boolean;
  downloads: boolean;
  /** Whether pages that refuse framing still load. Only true for the Chromium engine. */
  unframeableSites: boolean;
}
