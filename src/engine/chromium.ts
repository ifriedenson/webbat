/**
 * The real engine: a Chromium page in an Electron WebContentsView, positioned
 * over the Obsidian pane. Not an iframe: the page is a top-level browsing
 * context with its own session, so sites that refuse framing still load.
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
import type { ReaderOptions } from "./engine";
import {
  BRIDGE_GLOBAL,
  BRIDGE_SOURCE,
  PAGE_AUTOFILL_SCRIPT,
  PAGE_AUTOPLAY_SCRIPT,
  PAGE_FIND_SCRIPT,
  PAGE_READER_SCRIPT,
  PAGE_SNAPSHOT_SCRIPT,
} from "./bridge";
import { extensionOf, sanitizeDownloadFilename, uniqueDownloadName } from "../core/downloadName";
import type { BrowserEngine, EngineListener, HostOptions, PageHost } from "./engine";

/** The parts of `@electron/remote` this plugin calls, and nothing more. */
interface RemoteWindowHandle {
  id: number;
}

interface ElectronRemote {
  require: (module: string) => unknown;
  getCurrentWindow: () => RemoteWindowHandle;
  getGlobal: (name: string) => unknown;
}

interface VmModule {
  runInThisContext: (code: string, options?: { filename?: string }) => unknown;
}

type BridgeMethod = (...args: unknown[]) => unknown;
/** The bridge object the main process leaves on the global scope. */
type BridgeService = Record<string, BridgeMethod | undefined>;

interface BridgeOptions {
  partition: string;
  permissions: string[];
  namingSource: string;
  sanitizeName: string;
  uniqueName: string;
  /** Logins are only read from a form when the user turned the feature on. */
  rememberLogins: boolean;
  permissionDecisions: Record<string, Record<string, boolean>>;
}

type BridgeFactory = (
  electron: unknown,
  options: BridgeOptions,
  snapshotScript: string,
  findScript: string,
  readerScript: string,
  autofillScript: string,
  autoplayScript: string,
) => void;

/**
 * Events as the bridge sends them: the same shapes the UI handles, but the host
 * is the numeric id the main process assigned instead of the tab id.
 */
type BridgeEvent = EngineEvent extends infer Event
  ? Event extends { hostId: string }
    ? Omit<Event, "hostId"> & { hostId: number }
    : Event
  : never;

/** Answers that carry a payload back to one waiting promise. */
type BridgeReply =
  | { type: "capture"; hostId: number; token: number; png: string | null }
  | { type: "source"; hostId: number; token: number; html: string | null }
  | { type: "pdf"; hostId: number; token: number; data: string | null }
  | { type: "saved"; hostId: number; token: number; ok: boolean }
  | { type: "size"; hostId: number; token: number; width: number; height: number; viewport: number }
  | { type: "article"; hostId: number; token: number; article: boolean; length: number };

type BridgeInbound = BridgeEvent | BridgeReply;

interface NodeRequire {
  (module: string): unknown;
}

/**
 * Obsidian's desktop renderer has Node available, so `@electron/remote` can be
 * required from the window. `window` is the global the sandbox exposes; using
 * `globalThis` here would only obscure that.
 */
function loadRemoteModule(): ElectronRemote | null {
  try {
    const req = (window as unknown as { require?: NodeRequire }).require;
    if (typeof req !== "function") return null;
    const remote = req("@electron/remote") as ElectronRemote | undefined;
    if (!remote || typeof remote.require !== "function") return null;
    return remote;
  } catch {
    return null;
  }
}

interface PendingSnapshot {
  resolve: (snapshot: PageSnapshot | null) => void;
  timer: number;
}

interface PendingText {
  resolve: (value: string | null) => void;
  timer: number;
}

interface PendingFlag {
  resolve: (value: boolean) => void;
  timer: number;
}

interface PendingSize {
  resolve: (value: PageSize | null) => void;
  timer: number;
}

interface PendingArticle {
  resolve: (value: { article: boolean; length: number } | null) => void;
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
  hardReload(): void {
    this.engine.call("hardReload", this.hostId);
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
  setTextZoom(percent: number): number {
    return Number(this.engine.call("setTextZoom", this.hostId, percent) ?? 100);
  }
  setPinch(scale: number): number {
    return Number(this.engine.call("setPinch", this.hostId, scale) ?? 1);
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
  source(): Promise<string | null> {
    return this.engine.requestSource(this.hostId);
  }
  capture(): Promise<string | null> {
    return this.engine.requestCapture(this.hostId);
  }
  printToPDF(options?: PrintToPdfOptions): Promise<string | null> {
    return this.engine.requestPdf(this.hostId, options);
  }
  freeze(): Promise<boolean> {
    return Promise.resolve(this.engine.call("freeze", this.hostId)).then(
      (value) => value === true,
      () => false,
    );
  }
  thaw(): Promise<boolean> {
    return Promise.resolve(this.engine.call("thaw", this.hostId)).then(
      (value) => value === true,
      () => false,
    );
  }
  print(): boolean {
    return this.engine.call("print", this.hostId) === true;
  }
  savePage(path: string): Promise<boolean> {
    return this.engine.requestSaved(this.hostId, path);
  }
  setStyle(css: string): void {
    this.engine.call("setStyle", this.hostId, css);
  }
  media(action: "play" | "pause" | "state"): void {
    this.engine.call("media", this.hostId, action);
  }
  speak(text: string): void {
    this.engine.call("speak", this.hostId, text);
  }
  stopSpeak(): void {
    this.engine.call("stopSpeak", this.hostId);
  }
  pageSize(): Promise<PageSize | null> {
    return this.engine.requestSize(this.hostId);
  }
  article(): Promise<{ article: boolean; length: number } | null> {
    return this.engine.requestArticle(this.hostId);
  }
  scrollTo(y: number): void {
    this.engine.call("scrollTo", this.hostId, y);
  }
  crash(): void {
    this.engine.call("crash", this.hostId);
  }
  setMuted(on: boolean): boolean {
    return this.engine.call("setMuted", this.hostId, on) === true;
  }
  isMuted(): boolean {
    return this.engine.call("isMuted", this.hostId) === true;
  }
  reader(options?: ReaderOptions): void {
    this.engine.call("reader", this.hostId, options ?? {});
  }
  setDark(on: boolean): void {
    this.engine.call("setDark", this.hostId, on);
  }
  fillLogin(username: string, password: string): void {
    this.engine.call("fillLogin", this.hostId, username, password);
  }
  downloadUrl(url: string): void {
    this.engine.call("downloadUrl", this.hostId, url);
  }
  setRules(rules: SiteRules): void {
    this.engine.call("setRules", this.hostId, rules);
  }
  /**
   * The page owns full-screen; when the pane is told the page is no longer
   * full screen (Escape), this asks the page to leave it as well.
   */
  setFullscreenHint(on: boolean): void {
    if (!on) this.engine.call("exitFullscreen", this.hostId);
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
    pauseDownloads: true,
    siteRules: true,
    capture: true,
    unframeableSites: true,
  };

  private readonly service: BridgeService;
  private readonly listeners = new Set<EngineListener>();
  private readonly hosts = new Map<string, ChromiumHost>();
  private readonly byNumeric = new Map<number, ChromiumHost>();
  private readonly pending = new Map<number, PendingSnapshot>();
  private readonly pendingCapture = new Map<number, PendingText>();
  private readonly pendingSource = new Map<number, PendingText>();
  private readonly pendingPdf = new Map<number, PendingText>();
  private readonly pendingSaved = new Map<number, PendingFlag>();
  private readonly pendingSize = new Map<number, PendingSize>();
  private readonly pendingArticle = new Map<number, PendingArticle>();
  private timer: number | null = null;
  private token = 0;
  private disposed = false;
  private versionInfo = { electron: "unknown", chromium: "unknown" };
  readonly downloadDirectory: string;

  private constructor(service: BridgeService) {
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
      const vm = remote.require("vm") as VmModule | undefined;
      if (!electronModule || typeof vm?.runInThisContext !== "function") return null;
      const factory = vm.runInThisContext(BRIDGE_SOURCE, {
        filename: "webbat-bridge.js",
      }) as BridgeFactory;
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
          // Off until the plugin says otherwise: remembering a login is the
          // user's choice, and the switch must not need a restart.
          rememberLogins: false,
          permissionDecisions: {},
        },
        PAGE_SNAPSHOT_SCRIPT,
        PAGE_FIND_SCRIPT,
        PAGE_READER_SCRIPT,
        PAGE_AUTOFILL_SCRIPT,
        PAGE_AUTOPLAY_SCRIPT,
      );
      const service = remote.getGlobal(BRIDGE_GLOBAL) as BridgeService | null;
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

  /**
   * Call one method on the bridge. The bridge lives in the main process and
   * crosses back as plain data, so the result is `unknown` until a caller names
   * the shape it expects.
   */
  call(method: string, ...args: unknown[]): unknown {
    try {
      const fn = this.service[method];
      if (typeof fn !== "function") return null;
      return fn.call(this.service, ...args);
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
          dark: options.dark,
          rules: options.rules,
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

  requestCapture(hostId: number): Promise<string | null> {
    return this.requestText("capture", this.pendingCapture, hostId, 20000);
  }

  requestSource(hostId: number): Promise<string | null> {
    return this.requestText("source", this.pendingSource, hostId, 15000);
  }

  requestPdf(hostId: number, options?: PrintToPdfOptions): Promise<string | null> {
    return this.requestText("pdf", this.pendingPdf, hostId, 30000, options);
  }

  requestSaved(hostId: number, path: string): Promise<boolean> {
    const token = ++this.token;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingSaved.delete(token);
        resolve(false);
      }, 20000);
      this.pendingSaved.set(token, { resolve, timer });
      this.call("savePage", hostId, token, path);
    });
  }

  requestSize(hostId: number): Promise<PageSize | null> {
    const token = ++this.token;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingSize.delete(token);
        resolve(null);
      }, 15000);
      this.pendingSize.set(token, { resolve, timer });
      this.call("pageSize", hostId, token);
    });
  }

  requestArticle(hostId: number): Promise<{ article: boolean; length: number } | null> {
    const token = ++this.token;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingArticle.delete(token);
        resolve(null);
      }, 8000);
      this.pendingArticle.set(token, { resolve, timer });
      this.call("article", hostId, token);
    });
  }

  /** Per-tab process metrics, as the bridge reads them from Electron. */
  /** Every process the app runs, from Electron's own metrics. */
  async appMetrics(): Promise<AppMetric[]> {
    const raw = this.call("appMetrics");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is AppMetric =>
        !!item && typeof item === "object" && typeof (item as AppMetric).pid === "number",
    );
  }

  /** The OS keychain, through Electron's safeStorage. Null when unavailable. */
  async safeEncrypt(text: string): Promise<string | null> {
    const value = this.call("safeEncrypt", text);
    return typeof value === "string" && value ? value : null;
  }

  async safeDecrypt(data: string): Promise<string | null> {
    const value = this.call("safeDecrypt", data);
    return typeof value === "string" ? value : null;
  }

  metrics(): Array<{ hostId: string; pid: number; memory: number; cpu: number }> {
    const rows = this.call("metrics");
    if (!Array.isArray(rows)) return [];
    const out: Array<{ hostId: string; pid: number; memory: number; cpu: number }> = [];
    for (const row of rows as Array<{ hostId: number; pid: number; memory: number; cpu: number }>) {
      const host = this.byNumeric.get(row.hostId);
      if (!host) continue;
      out.push({ hostId: host.id, pid: row.pid, memory: row.memory, cpu: row.cpu });
    }
    return out;
  }

  private requestText(
    method: "capture" | "source" | "pdf",
    waiting: Map<number, PendingText>,
    hostId: number,
    timeoutMs: number,
    extra?: unknown,
  ): Promise<string | null> {
    const token = ++this.token;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        waiting.delete(token);
        resolve(null);
      }, timeoutMs);
      waiting.set(token, { resolve, timer });
      if (extra === undefined) this.call(method, hostId, token);
      else this.call(method, hostId, token, extra);
    });
  }

  private pump(): void {
    if (this.disposed) return;
    const events: unknown = this.call("drain");
    if (!Array.isArray(events)) return;
    for (const event of events as BridgeInbound[]) {
      this.dispatch(event);
    }
  }

  private dispatch(raw: BridgeInbound): void {
    if (raw.type === "snapshot") {
      const waiting = this.pending.get(raw.token);
      if (waiting) {
        window.clearTimeout(waiting.timer);
        this.pending.delete(raw.token);
        waiting.resolve(raw.snapshot);
      }
      return;
    }
    if (raw.type === "capture" || raw.type === "source" || raw.type === "pdf") {
      const map =
        raw.type === "capture" ? this.pendingCapture : raw.type === "source" ? this.pendingSource : this.pendingPdf;
      const waiting = map.get(raw.token);
      if (waiting) {
        window.clearTimeout(waiting.timer);
        map.delete(raw.token);
        waiting.resolve(raw.type === "capture" ? raw.png : raw.type === "source" ? raw.html : raw.data);
      }
      return;
    }
    if (raw.type === "saved") {
      const waiting = this.pendingSaved.get(raw.token);
      if (waiting) {
        window.clearTimeout(waiting.timer);
        this.pendingSaved.delete(raw.token);
        waiting.resolve(raw.ok === true);
      }
      return;
    }
    if (raw.type === "size") {
      const waiting = this.pendingSize.get(raw.token);
      if (waiting) {
        window.clearTimeout(waiting.timer);
        this.pendingSize.delete(raw.token);
        waiting.resolve(
          raw.width > 0 && raw.height > 0
            ? { width: raw.width, height: raw.height, viewport: raw.viewport }
            : null,
        );
      }
      return;
    }
    if (raw.type === "article") {
      const waiting = this.pendingArticle.get(raw.token);
      if (waiting) {
        window.clearTimeout(waiting.timer);
        this.pendingArticle.delete(raw.token);
        waiting.resolve({ article: raw.article === true, length: raw.length });
      }
      return;
    }
    if (raw.type === "download-ask") {
      this.notify({ type: "download-ask", id: raw.id, filename: raw.filename });
      return;
    }
    if (raw.type === "download") {
      this.notify({ type: "download", phase: raw.phase, download: raw.download });
      return;
    }
    if (raw.type === "download-dir") {
      this.notify({ type: "download-dir", path: raw.path });
      return;
    }
    if (raw.type === "permission") {
      this.notify({
        type: "permission",
        permission: raw.permission,
        origin: raw.origin,
        granted: raw.granted,
      });
      return;
    }
    if (raw.type === "permission-ask") {
      this.notify({
        type: "permission-ask",
        requestId: raw.requestId,
        permission: raw.permission,
        origin: raw.origin,
      });
      return;
    }

    // The bridge speaks in numeric host ids; the UI speaks in tab ids.
    const host = this.byNumeric.get(raw.hostId);
    if (!host) return;
    if (raw.type === "favicon") host.setFavicon(raw.dataUrl);
    const event: EngineEvent = { ...raw, hostId: host.id };
    this.notify(event);
  }

  private notify(event: EngineEvent): void {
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

  openPath(path: string): void {
    this.call("openPath", path);
  }

  openExternal(url: string): void {
    this.call("openExternal", url);
  }

  pauseDownload(id: number): boolean {
    return this.call("pauseDownload", id) === true;
  }

  resumeDownload(id: number): boolean {
    return this.call("resumeDownload", id) === true;
  }

  cancelDownload(id: number): boolean {
    return this.call("cancelDownload", id) === true;
  }

  answerPermission(requestId: number, granted: boolean): void {
    this.call("answerPermission", requestId, granted);
  }

  setSiteRules(rules: Record<string, SiteRules>): void {
    this.call("setSiteRules", rules);
  }

  setRememberLogins(on: boolean): void {
    this.call("setRememberLogins", on === true);
  }

  setDownloadDir(dir: string): void {
    this.call("setDownloadDir", dir ?? "");
  }

  setAskDownloads(on: boolean): void {
    this.call("setAskDownloads", on === true);
  }

  answerDownload(id: number, path: string): boolean {
    return this.call("answerDownload", id, path) === true;
  }

  /**
   * Remembered permission answers, so Chromium's own permission checks agree
   * with what the user said. Not part of the shared engine contract: the frame
   * fallback has no permission prompts at all.
   */
  setPermissionDecisions(decisions: Record<string, Record<string, boolean>>): void {
    this.call("setPermissionDecisions", decisions);
  }

  openDevTools(tabId: string): boolean {
    const host = this.hosts.get(tabId);
    if (!host) return false;
    return this.call("openDevTools", host.numericId) === true;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    for (const waiting of this.pending.values()) {
      window.clearTimeout(waiting.timer);
      waiting.resolve(null);
    }
    for (const waiting of this.pendingCapture.values()) {
      window.clearTimeout(waiting.timer);
      waiting.resolve(null);
    }
    for (const waiting of this.pendingSource.values()) {
      window.clearTimeout(waiting.timer);
      waiting.resolve(null);
    }
    for (const waiting of this.pendingPdf.values()) {
      window.clearTimeout(waiting.timer);
      waiting.resolve(null);
    }
    for (const waiting of this.pendingSaved.values()) {
      window.clearTimeout(waiting.timer);
      waiting.resolve(false);
    }
    for (const waiting of this.pendingSize.values()) {
      window.clearTimeout(waiting.timer);
      waiting.resolve(null);
    }
    for (const waiting of this.pendingArticle.values()) {
      window.clearTimeout(waiting.timer);
      waiting.resolve(null);
    }
    this.pending.clear();
    this.pendingCapture.clear();
    this.pendingSource.clear();
    this.pendingPdf.clear();
    this.pendingSaved.clear();
    this.pendingSize.clear();
    this.pendingArticle.clear();
    for (const host of this.hosts.values()) host.destroy();
    this.hosts.clear();
    this.byNumeric.clear();
    this.listeners.clear();
  }
}
