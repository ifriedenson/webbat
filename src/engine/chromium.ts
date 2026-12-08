/**
 * The real engine: a Chromium page in an Electron WebContentsView, positioned
 * over the Obsidian pane. Not an iframe: the page is a top-level browsing
 * context with its own session, so sites that refuse framing still load.
 */

import type {
  EngineCapabilities,
  EngineEvent,
  PageSnapshot,
  Rect,
} from "../types";
import { BRIDGE_GLOBAL, BRIDGE_SOURCE, PAGE_FIND_SCRIPT, PAGE_SNAPSHOT_SCRIPT } from "./bridge";
import { extensionOf, sanitizeDownloadFilename, uniqueDownloadName } from "../core/downloadName";
import type { BrowserEngine, EngineListener, HostOptions, PageHost } from "./engine";

/* eslint-disable @typescript-eslint/no-explicit-any */

export function loadRemoteModule(): any | null {
  try {
    const req = (typeof require === "function" ? require : (globalThis as any).require) as
      | NodeRequire
      | undefined;
    if (typeof req !== "function") return null;
    return req("@electron/remote");
  } catch {
    return null;
  }
}

interface PendingSnapshot {
  resolve: (snapshot: PageSnapshot | null) => void;
  timer: number;
}

class ChromiumHost implements PageHost {
  readonly id: string;
  private readonly hostId: number;
  private readonly engine: ChromiumEngine;
  private favicon: string | null = null;
  private zoom: number;

  constructor(engine: ChromiumEngine, id: string, hostId: number, zoom: number) {
    this.engine = engine;
    this.id = id;
    this.hostId = hostId;
    this.zoom = zoom;
  }

  get numericId(): number {
    return this.hostId;
  }

  load(url: string): void {
    this.engine.call("load", this.hostId, url);
  }
  back(): void {
    this.engine.call("back", this.hostId);
  }
  forward(): void {
    this.engine.call("forward", this.hostId);
  }
  reload(ignoreCache = false): void {
    this.engine.call("reload", this.hostId, ignoreCache);
  }
  stop(): void {
    this.engine.call("stop", this.hostId);
  }
  setZoom(zoom: number): number {
    const applied = Number(this.engine.call("setZoom", this.hostId, zoom) ?? zoom);
    this.zoom = applied;
    return applied;
  }
  getZoom(): number {
    return this.zoom;
  }
  find(text: string, forward: boolean, findNext: boolean): void {
    this.engine.call("find", this.hostId, text, forward, findNext);
  }
  stopFind(): void {
    this.engine.call("stopFind", this.hostId, "clearSelection");
  }
  snapshot(): Promise<PageSnapshot | null> {
    return this.engine.requestSnapshot(this.hostId);
  }
  faviconDataUrl(): string | null {
    return this.favicon;
  }
  setFavicon(dataUrl: string | null): void {
    this.favicon = dataUrl;
  }
  setBounds(rect: Rect | null): void {
    this.engine.call("setBounds", this.hostId, rect);
  }
  attach(): void {
    /* native view, no DOM container */
  }
  focus(): void {
    this.engine.call("focus", this.hostId);
  }
  destroy(): void {
    this.engine.call("destroy", this.hostId);
  }
}

export class ChromiumEngine implements BrowserEngine {
  readonly kind = "chromium" as const;
  readonly label = "Chromium via Electron WebContentsView";
  readonly capabilities: EngineCapabilities = {
    historyNavigation: true,
    find: true,
    snapshot: true,
    favicon: true,
    downloads: true,
    unframeableSites: true,
  };

  private readonly service: any;
  private readonly listeners = new Set<EngineListener>();
  private readonly hosts = new Map<string, ChromiumHost>();
  private readonly byNumeric = new Map<number, ChromiumHost>();
  private readonly pending = new Map<number, PendingSnapshot>();
  private timer: number | null = null;
  private token = 0;
  private disposed = false;
  private versionInfo = { electron: "unknown", chromium: "unknown" };
  readonly downloadDirectory: string;

  private constructor(service: any) {
    this.service = service;
    try {
      const caps = this.call("capabilities") as { electron?: string; chromium?: string } | null;
      this.versionInfo = {
        electron: caps?.electron || "unknown",
        chromium: caps?.chromium || "unknown",
      };
    } catch {
      /* versions are cosmetic */
    }
    this.downloadDirectory = String(this.call("downloadDir") ?? "");
    this.timer = window.setInterval(() => this.pump(), 80);
  }

  static create(options: HostOptions): ChromiumEngine | null {
    const remote = loadRemoteModule();
    if (!remote) return null;
    try {
      const electronModule = remote.require("electron");
      const vm = remote.require("vm");
      if (!electronModule || typeof vm?.runInThisContext !== "function") return null;
      const factory = vm.runInThisContext(BRIDGE_SOURCE, { filename: "webbat-bridge.js" });
      factory(
        electronModule,
        {
          partition: options.partition,
          permissions: options.permissions,
          // Chromium needs a file name before the download handler returns, so
          // the tested naming rules run inside the main process instead of
          // being reimplemented there in a form the tests never see.
          namingSource: [extensionOf, sanitizeDownloadFilename, uniqueDownloadName]
            .map((fn) => fn.toString())
            .join("\n"),
          sanitizeName: sanitizeDownloadFilename.name,
          uniqueName: uniqueDownloadName.name,
        },
        PAGE_SNAPSHOT_SCRIPT,
        PAGE_FIND_SCRIPT,
      );
      const service = remote.getGlobal(BRIDGE_GLOBAL);
      if (!service || typeof service.create !== "function") return null;
      return new ChromiumEngine(service);
    } catch (error) {
      console.warn("WebBat: the Chromium engine could not be started", error);
      return null;
    }
  }

  versions(): { electron: string; chromium: string } {
    return this.versionInfo;
  }

  call(method: string, ...args: unknown[]): any {
    try {
      const fn = this.service?.[method];
      if (typeof fn !== "function") return null;
      return fn.apply(this.service, args);
    } catch (error) {
      console.warn(`WebBat: bridge call ${method} failed`, error);
      return null;
    }
  }

  createHost(id: string, options: HostOptions): PageHost | null {
    try {
      const remote = loadRemoteModule();
      if (!remote) return null;
      const winId = remote.getCurrentWindow().id;
      const hostId = Number(
        this.call("create", winId, {
          partition: options.partition,
          permissions: options.permissions,
          zoom: options.zoom,
          devTools: options.devTools,
        }),
      );
      if (!hostId) return null;
      const host = new ChromiumHost(this, id, hostId, options.zoom);
      this.hosts.set(id, host);
      this.byNumeric.set(hostId, host);
      return host;
    } catch (error) {
      console.warn("WebBat: could not create a browser tab", error);
      return null;
    }
  }

  requestSnapshot(hostId: number): Promise<PageSnapshot | null> {
    const token = ++this.token;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(token);
        resolve(null);
      }, 15000);
      this.pending.set(token, { resolve, timer });
      this.call("snapshot", hostId, token);
    });
  }

  private pump(): void {
    if (this.disposed) return;
    const events = this.call("drain");
    if (!Array.isArray(events)) return;
    for (const event of events as EngineEvent[]) {
      this.dispatch(event);
    }
  }

  private dispatch(raw: EngineEvent): void {
    if (raw.type === "snapshot") {
      const waiting = this.pending.get(raw.token);
      if (waiting) {
        window.clearTimeout(waiting.timer);
        this.pending.delete(raw.token);
        waiting.resolve(raw.snapshot);
      }
      return;
    }
    if (raw.type === "download" || raw.type === "download-dir" || raw.type === "permission") {
      for (const listener of this.listeners) listener(raw as EngineEvent);
      return;
    }

    // The bridge speaks in numeric host ids; the UI speaks in tab ids.
    const numeric = Number((raw as { hostId?: string | number }).hostId);
    const host = this.byNumeric.get(numeric);
    if (!host) return;
    const event = { ...raw, hostId: host.id } as EngineEvent;
    if (event.type === "favicon") host.setFavicon(event.dataUrl);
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

  showItemInFolder(path: string): void {
    this.call("showItemInFolder", path);
  }

  openExternal(url: string): void {
    this.call("openExternal", url);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    for (const waiting of this.pending.values()) {
      window.clearTimeout(waiting.timer);
      waiting.resolve(null);
    }
    this.pending.clear();
    for (const host of this.hosts.values()) host.destroy();
    this.hosts.clear();
    this.byNumeric.clear();
    this.listeners.clear();
  }
}
