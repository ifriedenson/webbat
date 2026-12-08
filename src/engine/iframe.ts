/**
 * Fallback engine for desktops where @electron/remote is unavailable.
 *
 * It renders the page in an iframe inside the pane. That is honest but weaker:
 * sites that send frame-blocking headers will not load, and the plugin cannot
 * read the page's DOM for a clip. The UI labels itself accordingly.
 */

import type {
  EngineCapabilities,
  EngineEvent,
  PageSnapshot,
  Rect,
} from "../types";
import { labelForUrl } from "../core/url";
import type { BrowserEngine, EngineListener, HostOptions, PageHost } from "./engine";

class FrameHost implements PageHost {
  readonly id: string;
  private frame: HTMLIFrameElement | null = null;
  private container: HTMLElement | null = null;
  private zoom = 1;
  private engine: FrameEngine;
  private currentUrl = "";

  constructor(engine: FrameEngine, id: string) {
    this.engine = engine;
    this.id = id;
  }

  attach(container: HTMLElement): void {
    this.container = container;
    if (!this.frame) {
      const frame = document.createElement("iframe");
      frame.className = "webbat-frame";
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads");
      frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      frame.setAttribute("allow", "clipboard-read; clipboard-write; fullscreen");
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
  stop(): void {}
  setZoom(zoom: number): number {
    this.zoom = Math.min(3, Math.max(0.4, zoom));
    if (this.frame) this.frame.style.transform = this.zoom === 1 ? "" : `scale(${this.zoom})`;
    return this.zoom;
  }
  getZoom(): number {
    return this.zoom;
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
    void this.container;
    this.container = null;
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
    unframeableSites: false,
  };
  readonly downloadDirectory = "";

  private readonly listeners = new Set<EngineListener>();

  versions(): { electron: string; chromium: string } {
    return { electron: "unavailable", chromium: "unavailable" };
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
  openExternal(url: string): void {
    window.open(url, "_blank");
  }
  dispose(): void {
    this.listeners.clear();
  }
}

export function createFrameEngine(_options: HostOptions): FrameEngine {
  return new FrameEngine();
}
