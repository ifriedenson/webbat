/** Engine contracts shared by the real Chromium engine and the frame fallback. */

import type {
  AppMetric,
  EngineCapabilities,
  EngineEvent,
  EngineKind,
  PageSize,
  PageSnapshot,
  PrintToPdfOptions,
  Rect,
  SiteRules,
} from "../types";

export interface HostOptions {
  partition: string;
  permissions: string[];
  zoom: number;
  devTools: boolean;
  /** A private tab uses a partition that keeps nothing on disk. */
  private: boolean;
  /** Forced dark styling for this page. */
  dark: boolean;
  /** Per-site rules for the page's host, already resolved by the plugin. */
  rules: SiteRules;
}

export interface ReaderOptions {
  /** Body text size in pixels. */
  fontSize?: number;
  /** Column width in pixels. */
  width?: number;
  /** Page background of the reader column. */
  background?: string;
  /** Text colour of the reader column. */
  color?: string;
  /** Link colour inside the reader column. */
  link?: string;
  /** A CSS font-family for the reader column. */
  fontFamily?: string;
  /** Line height of the reader column, 1.2 to 2.2. */
  lineHeight?: number;
}

export interface PageHost {
  readonly id: string;
  load(url: string): void;
  back(): void;
  forward(): void;
  reload(ignoreCache?: boolean): void;
  /** Reload without the cache, as if the page had never been seen. */
  hardReload(): void;
  stop(): void;
  setZoom(zoom: number): number;
  getZoom(): number;
  /**
   * Text-only zoom: every element keeps its own box and multiplies its font
   * size, so the words grow and the column width stays. 100 is off.
   */
  setTextZoom(percent: number): number;
  /**
   * Pinch zoom: the visual viewport is scaled, the page is laid out once and
   * keeps its width. 1 is off.
   */
  setPinch(scale: number): number;
  find(text: string, forward: boolean, findNext: boolean): void;
  stopFind(): void;
  /** Read the page for clipping. Resolves null when the engine cannot read it. */
  snapshot(): Promise<PageSnapshot | null>;
  /** The page's HTML source, for the "view source" action. */
  source(): Promise<string | null>;
  /** A PNG of the visible page, base64 encoded, or null. */
  capture(): Promise<string | null>;
  /**
   * Chromium's print-to-PDF, base64 encoded, or null. Options follow the print
   * preview: page range, paper size, orientation, margins and scale.
   */
  printToPDF(options?: PrintToPdfOptions): Promise<string | null>;
  /**
   * Ask Chromium to freeze the page with its lifecycle API. Resolves true when
   * the page was frozen, false when the engine cannot (the caller then unloads
   * the tab instead, which costs the page its state).
   */
  freeze(): Promise<boolean>;
  /** Wake a frozen page again. */
  thaw(): Promise<boolean>;
  /** Open the system print dialog for this page. */
  print(): boolean;
  /** Save the page as one HTML file. Resolves true when the file was written. */
  savePage(path: string): Promise<boolean>;
  /** Replace this page's injected style sheet. An empty string removes it. */
  setStyle(css: string): void;
  /** Play, pause or report the page's own media elements. */
  media(action: "play" | "pause" | "state"): void;
  /** Read the page's text aloud with the page's own speech synthesis. */
  speak(text: string): void;
  stopSpeak(): void;
  /** Full document size and viewport height, for a full-page capture. */
  pageSize(): Promise<PageSize | null>;
  /** Whether the page looks like an article, for the automatic reader mode. */
  article(): Promise<{ article: boolean; length: number } | null>;
  scrollTo(y: number): void;
  /** End this page's renderer, the way a task manager's End process does. */
  crash(): void;
  /** Mute or unmute this page's audio. Returns the state the engine applied. */
  setMuted(on: boolean): boolean;
  isMuted(): boolean;
  /** Turn reader mode on or off. The engine reports the result with a "reader" event. */
  reader(options?: ReaderOptions): void;
  setDark(on: boolean): void;
  /** Put a remembered login into the page's form, if it has one. */
  fillLogin(username: string, password: string): void;
  /** Ask the browser to download a URL (a link or an image). */
  downloadUrl(url: string): void;
  setRules(rules: SiteRules): void;
  setFullscreenHint?(on: boolean): void;
  faviconDataUrl(): string | null;
  setBounds(rect: Rect | null): void;
  /** Only the frame engine needs a DOM container; the Chromium engine ignores this. */
  attach(container: HTMLElement): void;
  focus(): void;
  destroy(): void;
}

export interface BrowserEngine {
  readonly kind: EngineKind;
  readonly label: string;
  readonly capabilities: EngineCapabilities;
  readonly downloadDirectory: string;
  versions(): { electron: string; chromium: string };
  createHost(id: string, options: HostOptions): PageHost | null;
  on(listener: (event: EngineEvent) => void): () => void;
  showItemInFolder(path: string): void;
  /** Open a finished download with the system's default application. */
  openPath(path: string): void;
  openExternal(url: string): void;
  pauseDownload(id: number): boolean;
  resumeDownload(id: number): boolean;
  cancelDownload(id: number): boolean;
  /** Answer a permission question the engine asked. */
  answerPermission(requestId: number, granted: boolean): void;
  /** Push the per-host rules to the shared session. */
  setSiteRules(rules: Record<string, SiteRules>): void;
  /** One row per live page: process id, memory in MB and CPU percent. */
  metrics(): Array<{ hostId: string; pid: number; memory: number; cpu: number }>;
  /** Every process the app runs, for the task manager's full list. */
  appMetrics(): Promise<AppMetric[]>;
  /**
   * Encrypt a secret with the operating system's keychain, through Electron's
   * safeStorage. Resolves null when no keychain is available: the caller must
   * then keep the secret out of the data file rather than write it plainly.
   */
  safeEncrypt(text: string): Promise<string | null>;
  /** Decrypt a value made by safeEncrypt, or null when it cannot be read. */
  safeDecrypt(data: string): Promise<string | null>;
  /** Turn remembered logins on or off for new page loads. */
  setRememberLogins(on: boolean): void;
  /** Where downloads go when the user does not pick a folder for each one. */
  setDownloadDir(dir: string): void;
  /** Ask the plugin where each download goes before it starts. */
  setAskDownloads(on: boolean): void;
  /** Answer a download question: write the paused item at this path. */
  answerDownload(id: number, path: string): boolean;
  dispose(): void;
}

export type EngineListener = (event: EngineEvent) => void;
