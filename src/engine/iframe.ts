/**
 * Fallback engine for desktops where @electron/remote is unavailable.
 *
 * It renders the page in an iframe inside the pane. That is honest but weaker:
 * sites that send frame-blocking headers will not load, and the plugin cannot
 * read the page's DOM for a clip. The UI labels itself accordingly.
 */

import type {
  AppMetric,
  EngineCapabilities,
  EngineEvent,
  PageSize,
  PageSnapshot,
  PrintToPdfOptions,
  Rect,
  SiteRules,
} from "../types";
import { labelForUrl } from "../core/url";
import type { BrowserEngine, EngineListener, HostOptions, PageHost, ReaderOptions } from "./engine";

class FrameHost implements PageHost {
  readonly id: string;
  private frame: HTMLIFrameElement | null = null;
  private zoom = 1;
  private engine: FrameEngine;
  private currentUrl = "";
  private dark = false;

  constructor(engine: FrameEngine, id: string) {
    this.engine = engine;
    this.id = id;
  }

  attach(container: HTMLElement): void {
    if (!this.frame) {
      const frame = container.createEl("iframe", {
        cls: "webbat-frame",
        attr: {
          sandbox: "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads",
          referrerpolicy: "strict-origin-when-cross-origin",
          allow: "clipboard-read; clipboard-write; fullscreen",
        },
      });
      frame.addEventListener("load", () => {
        this.engine.emit({ type: "loading-stop", hostId: this.id });
        this.engine.emit({
          type: "navigated",
          hostId: this.id,
          url: this.currentUrl,
          canGoBack: false,
          canGoForward: false,
        });
      });
      this.frame = frame;
    }
    container.appendChild(this.frame);
  }

  load(url: string): void {
    this.currentUrl = url;
    this.engine.emit({ type: "loading-start", hostId: this.id });
    this.engine.emit({ type: "title", hostId: this.id, title: labelForUrl(url) });
    if (this.frame) this.frame.src = url;
  }
  back(): void {}
  forward(): void {}
  reload(): void {
    if (this.frame) this.frame.src = this.currentUrl;
  }
  hardReload(): void {
    // A frame has no separate cache to skip; re-assigning the source is the
    // closest thing to a reload that ignores what is already there.
    try {
      this.frame?.contentWindow?.location.reload();
    } catch {
      if (this.frame) this.frame.src = this.currentUrl;
    }
  }
  stop(): void {}
  setZoom(zoom: number): number {
    this.zoom = Math.min(3, Math.max(0.4, zoom));
    this.applyTransform();
    return this.zoom;
  }
  getZoom(): number {
    return this.zoom;
  }
  setTextZoom(): number {
    // A cross-origin frame's document belongs to the site, so its text sizes
    // are out of reach here.
    return 100;
  }
  setPinch(): number {
    return 1;
  }
  find(): void {
    /* The browser window's own find UI is not reachable from a frame. */
  }
  stopFind(): void {}
  async snapshot(): Promise<PageSnapshot | null> {
    // Same-origin frames only; anything else is unreadable by design.
    try {
      const doc = this.frame?.contentDocument;
      const body = doc?.body;
      if (!doc || !body) return null;
      return {
        url: doc.location.href,
        title: doc.title || labelForUrl(this.currentUrl),
        html: body.innerHTML,
        selection: doc.getSelection()?.toString() ?? "",
      };
    } catch {
      return null;
    }
  }
  async source(): Promise<string | null> {
    try {
      return this.frame?.contentDocument?.documentElement?.outerHTML ?? null;
    } catch {
      return null;
    }
  }
  async capture(): Promise<string | null> {
    // A frame is part of Obsidian's own surface, not a separate Electron
    // webContents, so there is nothing here that can be captured on its own.
    return null;
  }
  reader(_options?: ReaderOptions): void {
    // Reader mode rewrites the page; a cross-origin frame cannot be reached.
  }
  printToPDF(_options?: PrintToPdfOptions): Promise<string | null> {
    // A frame is part of Obsidian's own surface, so there is no page to print.
    return Promise.resolve(null);
  }
  freeze(): Promise<boolean> {
    // A frame has no Chromium lifecycle state to set.
    return Promise.resolve(false);
  }
  thaw(): Promise<boolean> {
    return Promise.resolve(false);
  }
  print(): boolean {
    // Printing would print Obsidian's window, not the page.
    return false;
  }
  savePage(): Promise<boolean> {
    return Promise.resolve(false);
  }
  setStyle(): void {
    // Injecting a stylesheet into a cross-origin frame is refused by the frame.
  }
  media(): void {}
  speak(): void {}
  stopSpeak(): void {}
  pageSize(): Promise<PageSize | null> {
    return Promise.resolve(null);
  }
  article(): Promise<{ article: boolean; length: number } | null> {
    return Promise.resolve(null);
  }
  scrollTo(): void {}
  crash(): void {}
  setMuted(_on: boolean): boolean {
    // The frame shares Obsidian's renderer; muting it would mute the app.
    return false;
  }
  isMuted(): boolean {
    return false;
  }
  setDark(on: boolean): void {
    // A CSS filter on the frame element works whatever the page allows.
    this.dark = on;
    this.applyTransform();
    this.engine.emit({ type: "dark", hostId: this.id, on });
  }
  fillLogin(): void {
    // Forms inside a cross-origin frame are not reachable from the renderer.
  }
  downloadUrl(): void {}
  setRules(): void {}
  faviconDataUrl(): string | null {
    return null;
  }
  setBounds(rect: Rect | null): void {
    if (!this.frame) return;
    this.frame.style.visibility = rect && rect.width > 1 && rect.height > 1 ? "visible" : "hidden";
  }
  focus(): void {
    this.frame?.focus();
  }
  destroy(): void {
    this.frame?.remove();
    this.frame = null;
  }

  private applyTransform(): void {
    if (!this.frame) return;
    const scale = this.zoom === 1 ? "" : `scale(${this.zoom})`;
    const invert = this.dark ? "invert(1) hue-rotate(180deg)" : "";
    this.frame.style.transform = scale;
    this.frame.style.filter = invert;
  }
}

export class FrameEngine implements BrowserEngine {
  readonly kind = "iframe" as const;
  readonly label = "Embedded frame (fallback: @electron/remote unavailable)";
  readonly capabilities: EngineCapabilities = {
    historyNavigation: false,
    find: false,
    snapshot: false,
    favicon: false,
    downloads: false,
    pauseDownloads: false,
    siteRules: false,
    capture: false,
    unframeableSites: false,
  };
  readonly downloadDirectory = "";

  private readonly listeners = new Set<EngineListener>();

  versions(): { electron: string; chromium: string } {
    return { electron: "unavailable", chromium: "unavailable" };
  }

  metrics(): Array<{ hostId: string; pid: number; memory: number; cpu: number }> {
    // A frame has no process of its own to report.
    return [];
  }

  appMetrics(): Promise<AppMetric[]> {
    // Without Electron's remote module there is no process list to read.
    return Promise.resolve([]);
  }

  safeEncrypt(): Promise<string | null> {
    // No keychain here, so the caller must not write the secret at all.
    return Promise.resolve(null);
  }

  safeDecrypt(): Promise<string | null> {
    return Promise.resolve(null);
  }

  createHost(id: string): PageHost {
    return new FrameHost(this, id);
  }

  emit(event: EngineEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.warn("WebBat: engine listener failed", error);
      }
    }
  }

  on(listener: EngineListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  showItemInFolder(): void {}
  openPath(): void {}
  openExternal(url: string): void {
    window.open(url, "_blank");
  }
  setDownloadDir(): void {}
  setAskDownloads(): void {}
  answerDownload(): boolean {
    return false;
  }
  pauseDownload(): boolean {
    return false;
  }
  resumeDownload(): boolean {
    return false;
  }
  cancelDownload(): boolean {
    return false;
  }
  answerPermission(): void {}
  setSiteRules(_rules: Record<string, SiteRules>): void {}
  setRememberLogins(_on: boolean): void {}
  dispose(): void {
    this.listeners.clear();
  }
}

export function createFrameEngine(_options: HostOptions): FrameEngine {
  return new FrameEngine();
}
