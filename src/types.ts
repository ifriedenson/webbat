/** Shared types for WebBat. Kept free of runtime imports so tests can use them directly. */

export type EngineKind = "chromium" | "iframe";

export type ClipKind = "selection" | "page" | "link";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageSize {
  /** Full document width in CSS pixels. */
  width: number;
  /** Full document height in CSS pixels. */
  height: number;
  /** Height of the visible viewport, so a full-page capture can be stitched. */
  viewport: number;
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
  /** True when Chromium will accept a resume for this download. */
  canResume: boolean;
  /** True while the user has paused it. */
  paused: boolean;
}

export type DownloadPhase = "started" | "progressing" | "completed" | "cancelled" | "interrupted";

export interface HistoryEntry {
  url: string;
  title: string;
  visits: number;
  firstVisit: number;
  lastVisit: number;
  /** The profile it was visited in. Rows from 0.5.0 have none: they are default. */
  profile?: string;
}

export interface BookmarkEntry {
  url: string;
  title: string;
  addedAt: number;
  /** Folder name. An empty string means the bookmarks bar root. */
  folder: string;
}

/** Per-site overrides, keyed by host name. All flags default to false. */
export interface SiteRules {
  blockImages: boolean;
  blockScripts: boolean;
  blockCookies: boolean;
  blockAutoplay: boolean;
  dark: boolean;
  /** Zoom saved for this host, or 0 when the site has none. */
  zoom: number;
}

/**
 * A login the user asked WebBat to remember for one origin.
 *
 * The password is stored as plain text in the plugin's data file: there is no
 * OS keychain reachable from a plugin renderer. The setting is off by default
 * and every entry can be deleted from settings.
 */
export interface StoredLogin {
  origin: string;
  username: string;
  /** Plain text, only for rows written by 0.6.0 before they are migrated. */
  password: string;
  /** The password encrypted with the OS keychain, base64. Preferred. */
  secret?: string;
  savedAt: number;
}

/**
 * What a print preview asks Chromium to do. Paper is a name so the caller does
 * not have to know micron sizes, and a page range is the same string a person
 * types in Chrome: "1-3,5".
 */
export interface PrintToPdfOptions {
  pageRanges?: string;
  /** A4, Letter, Legal, A5 or A3. Empty keeps the page's own CSS page size. */
  pageSize?: string;
  landscape?: boolean;
  /** Inches. */
  margins?: { top: number; right: number; bottom: number; left: number };
  /** 0.1 to 2, where 1 is 100 %. */
  scale?: number;
  printBackground?: boolean;
}

/** One Electron process, for the task manager's full list. */
export interface AppMetric {
  pid: number;
  /** Browser, GPU, Utility, Tab, and so on. */
  type: string;
  /** Percent of one core. */
  cpu: number;
  /** Working set in megabytes. */
  memory: number;
  title: string;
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
  pinned: boolean;
  private: boolean;
  dark: boolean;
  reader: boolean;
  /** The page is playing audio right now. */
  audible: boolean;
  /** The user muted this tab. */
  muted: boolean;
  /** The page was unloaded to save memory; it reloads when the tab is picked. */
  sleeping: boolean;
}

/** What the page said under the pointer when it was right-clicked. */
export interface ContextTarget {
  linkUrl: string;
  mediaUrl: string;
  selectionText: string;
  pageUrl: string;
  isEditable: boolean;
  x: number;
  y: number;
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
  | { type: "popup"; hostId: string; url: string }
  | { type: "crashed"; hostId: string; reason: string }
  | { type: "zoom"; hostId: string; zoom: number }
  | { type: "audible"; hostId: string; audible: boolean }
  | { type: "fullscreen"; hostId: string; on: boolean }
  | { type: "dark"; hostId: string; on: boolean }
  | { type: "reader"; hostId: string; on: boolean }
  | { type: "context-menu"; hostId: string; target: ContextTarget }
  | { type: "login-captured"; hostId: string; origin: string; username: string; password: string }
  | { type: "permission-ask"; requestId: number; permission: string; origin: string }
  | {
      type: "snapshot";
      hostId: string;
      token: number;
      snapshot: PageSnapshot | null;
      error: string | null;
    }
  | { type: "media"; hostId: string; playing: boolean; title: string; count: number }
  | { type: "download"; phase: DownloadPhase; download: DownloadRecord }
  | { type: "download-ask"; id: number; filename: string }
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
  /** Whether a download can be paused and resumed. */
  pauseDownloads: boolean;
  /** Whether per-site rules (images, scripts, cookies, autoplay, dark) apply. */
  siteRules: boolean;
  /** Whether the page can be captured as a PNG. */
  capture: boolean;
  /** Whether pages that refuse framing still load. Only true for the Chromium engine. */
  unframeableSites: boolean;
}
