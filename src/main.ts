import { Notice, Platform, Plugin, type WorkspaceLeaf, debounce } from "obsidian";
import { PLUGIN_NAME, START_URL, VIEW_TYPE_WEBBAT } from "./constants";
import { ChromiumEngine } from "./engine/chromium";
import { createFrameEngine } from "./engine/iframe";
import type { BrowserEngine, HostOptions } from "./engine/engine";
import { sanitizeHistory } from "./core/history";
import { DEFAULT_SETTINGS, WebBatSettingTab, type WebBatSettings } from "./settings";
import { WebBatView } from "./ui/webBatView";
import { DownloadsModal } from "./ui/downloadsModal";
import type { BookmarkEntry, ClipKind, DownloadRecord, EngineEvent } from "./types";

export default class WebBatPlugin extends Plugin {
  override settings: WebBatSettings = { ...DEFAULT_SETTINGS };
  engine: BrowserEngine | null = null;

  private readonly downloadListeners = new Set<() => void>();
  private saveDebounced = debounce(() => void this.saveSettings(), 800, true);

  override async onload(): Promise<void> {
    await this.loadSettings();

    this.registerView(VIEW_TYPE_WEBBAT, (leaf: WorkspaceLeaf) => new WebBatView(leaf, this));
    this.addRibbonIcon("globe", `${PLUGIN_NAME}: open browser pane`, () => void this.activate());
    this.addSettingTab(new WebBatSettingTab(this.app, this));

    if (Platform.isDesktopApp) {
      this.startEngine();
    } else {
      this.addCommand({
        id: "webbat-desktop-only",
        name: `${PLUGIN_NAME}: about this pane`,
        callback: () => {
          new Notice(
            `${PLUGIN_NAME} needs the Obsidian desktop app. The pane is a Chromium view supplied by Electron; mobile Obsidian has no Electron, so there is nothing honest to show there.`,
            10000,
          );
        },
      });
    }

    this.registerCommands();
  }

  override onunload(): void {
    this.engine?.dispose();
    this.engine = null;
    this.downloadListeners.clear();
  }

  // ----------------------------------------------------------------- engine

  private hostOptions(): HostOptions {
    return {
      partition: this.settings.partition,
      permissions: [...this.settings.permissions],
      zoom: this.settings.defaultZoom,
      devTools: this.settings.devTools,
    };
  }

  private startEngine(): void {
    if (this.engine) return;
    const options = this.hostOptions();
    this.engine = ChromiumEngine.create(options) ?? createFrameEngine(options);
    this.engine.on((event) => this.handleEngineEvent(event));
    if (this.engine.kind === "iframe") {
      new Notice(
        `${PLUGIN_NAME}: Electron's remote module is unavailable, so pages open in a frame. Sites that refuse framing will not load.`,
        12000,
      );
    }
  }

  restartEngine(): void {
    this.engine?.dispose();
    this.engine = null;
    if (!Platform.isDesktopApp) return;
    this.startEngine();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WEBBAT)) {
      const view = leaf.view;
      if (view instanceof WebBatView) view.recreateHosts();
    }
  }

  private handleEngineEvent(event: EngineEvent): void {
    if (event.type !== "download") return;
    const record: DownloadRecord = { ...event.download };
    const index = this.settings.downloads.findIndex((item) => item.id === record.id);
    if (index >= 0) this.settings.downloads[index] = record;
    else this.settings.downloads.unshift(record);
    this.settings.downloads = this.settings.downloads.slice(0, 100);
    if (event.phase === "started") {
      new Notice(
        record.savePath
          ? `${PLUGIN_NAME}: downloading ${record.filename} to ${record.savePath}`
          : `${PLUGIN_NAME}: could not choose a save location for ${record.filename}; the download was not kept.`,
      );
    } else if (event.phase === "completed") {
      new Notice(`${PLUGIN_NAME}: saved ${record.filename}`);
    }
    for (const listener of this.downloadListeners) listener();
    this.saveDebounced();
  }

  onDownloadsChanged(listener: () => void): () => void {
    this.downloadListeners.add(listener);
    return () => this.downloadListeners.delete(listener);
  }

  downloadsDirectory(): string {
    return this.engine?.downloadDirectory || "";
  }


  openDownloads(): void {
    new DownloadsModal(this.app, this).open();
  }

  openDevTools(tabId: string): void {
    // DevTools need the main process; expose it through the engine's bridge.
    const callable = this.engine as unknown as { call?: (method: string, ...args: unknown[]) => unknown };
    if (typeof callable?.call === "function") {
      new Notice(`${PLUGIN_NAME}: DevTools are opened by the page itself (Ctrl+Shift+I inside the pane) when enabled in settings.`);
    }
    void tabId;
  }

  // --------------------------------------------------------------- history

  recordVisit(url: string, title: string): void {
    this.settings.history = sanitizeHistory(
      [...this.settings.history].length ? this.settings.history : [],
    );
    this.settings.history = recordVisitPure(this.settings.history, url, title);
    this.settings.lastUrl = url;
    this.saveDebounced();
  }

  // ------------------------------------------------------------------ views

  getViews(): WebBatView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_WEBBAT)
      .map((leaf) => leaf.view)
      .filter((view): view is WebBatView => view instanceof WebBatView);
  }

  activeView(): WebBatView | null {
    const active = this.app.workspace.activeLeaf?.view;
    if (active instanceof WebBatView) return active;
    return this.getViews()[0] ?? null;
  }

  async activate(): Promise<WebBatView | null> {
    if (!Platform.isDesktopApp) {
      new Notice(
        `${PLUGIN_NAME} needs the Obsidian desktop app: the pane is a Chromium view supplied by Electron.`,
      );
      return null;
    }
    this.startEngine();
    const existing = this.getViews()[0];
    if (existing) {
      this.app.workspace.revealLeaf(existing.leaf);
      return existing;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: VIEW_TYPE_WEBBAT, active: true });
    this.app.workspace.revealLeaf(leaf);
    return leaf.view instanceof WebBatView ? leaf.view : null;
  }

  async openUrl(url: string, options: { newTab?: boolean } = {}): Promise<WebBatView | null> {
    const view = await this.activate();
    if (!view) return null;
    await view.navigate(url, { newTab: options.newTab ?? false });
    return view;
  }

  async openStartPage(): Promise<WebBatView | null> {
    const view = await this.activate();
    if (!view) return null;
    await view.newTab(START_URL, true);
    return view;
  }

  async clip(kind: ClipKind): Promise<{ path: string; content: string } | null> {
    const view = await this.activate();
    if (!view) return null;
    return view.clip(kind);
  }

  // -------------------------------------------------------------- commands

  private registerCommands(): void {
    const viewCommand = (id: string, name: string, action: (view: WebBatView) => void): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          if (!Platform.isDesktopApp) return false;
          if (checking) return true;
          void this.activate().then((view) => {
            if (view) action(view);
          });
          return true;
        },
      });
    };

    viewCommand("webbat-open-pane", `${PLUGIN_NAME}: open browser pane`, () => {});
    viewCommand("webbat-new-tab", `${PLUGIN_NAME}: new tab`, (view) => void view.newTab());
    viewCommand("webbat-close-tab", `${PLUGIN_NAME}: close tab`, (view) => void view.closeActiveTab());
    viewCommand("webbat-next-tab", `${PLUGIN_NAME}: next tab`, (view) => view.nextTab());
    viewCommand("webbat-previous-tab", `${PLUGIN_NAME}: previous tab`, (view) => view.previousTab());
    viewCommand("webbat-back", `${PLUGIN_NAME}: back`, (view) => view.back());
    viewCommand("webbat-forward", `${PLUGIN_NAME}: forward`, (view) => view.forward());
    viewCommand("webbat-reload", `${PLUGIN_NAME}: reload or stop`, (view) => view.reload());
    viewCommand("webbat-stop", `${PLUGIN_NAME}: stop loading`, (view) => view.stop());
    viewCommand("webbat-focus-address", `${PLUGIN_NAME}: focus address bar`, (view) =>
      view.focusAddressBar(),
    );
    viewCommand("webbat-find", `${PLUGIN_NAME}: find in page`, (view) => view.openFind());
    viewCommand("webbat-zoom-in", `${PLUGIN_NAME}: zoom in`, (view) => view.zoomIn());
    viewCommand("webbat-zoom-out", `${PLUGIN_NAME}: zoom out`, (view) => view.zoomOut());
    viewCommand("webbat-zoom-reset", `${PLUGIN_NAME}: reset zoom`, (view) => view.resetZoom());
    viewCommand("webbat-bookmark", `${PLUGIN_NAME}: bookmark this page`, (view) =>
      view.toggleBookmark(),
    );
    viewCommand("webbat-bookmarks", `${PLUGIN_NAME}: show bookmarks`, (view) => view.showBookmarks());
    viewCommand("webbat-downloads", `${PLUGIN_NAME}: show downloads`, (view) => view.showDownloads());
    viewCommand("webbat-open-external", `${PLUGIN_NAME}: open page in default browser`, (view) =>
      view.openExternalCurrent(),
    );

    const clipCommand = (id: string, name: string, kind: ClipKind): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          if (!Platform.isDesktopApp) return false;
          if (checking) return true;
          void this.clip(kind);
          return true;
        },
      });
    };
    clipCommand("webbat-clip-selection", `${PLUGIN_NAME}: clip selection to note`, "selection");
    clipCommand("webbat-clip-page", `${PLUGIN_NAME}: clip full page as Markdown`, "page");
    clipCommand("webbat-clip-link", `${PLUGIN_NAME}: clip link only`, "link");

    this.addCommand({
      id: "webbat-clear-history",
      name: `${PLUGIN_NAME}: clear history`,
      callback: async () => {
        this.settings.history = [];
        await this.saveSettings();
        new Notice(`${PLUGIN_NAME}: history cleared (bookmarks and clips untouched).`);
      },
    });
  }

  // ------------------------------------------------------------------ data

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<WebBatSettings> | null;
    const merged: WebBatSettings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
    merged.history = sanitizeHistory(merged.history);
    merged.bookmarks = Array.isArray(merged.bookmarks)
      ? merged.bookmarks.filter(
          (bookmark): bookmark is BookmarkEntry =>
            !!bookmark && typeof bookmark.url === "string" && /^https?:\/\//i.test(bookmark.url),
        )
      : [];
    merged.downloads = Array.isArray(merged.downloads)
      ? merged.downloads.filter((item): item is DownloadRecord => !!item && typeof item.id === "number")
      : [];
    if (!Array.isArray(merged.permissions)) merged.permissions = [];
    merged.lastUrl = typeof merged.lastUrl === "string" ? merged.lastUrl : "";
    if (typeof merged.defaultZoom !== "number" || !Number.isFinite(merged.defaultZoom)) {
      merged.defaultZoom = 1;
    }
    merged.defaultZoom = Math.min(3, Math.max(0.4, merged.defaultZoom));
    this.settings = merged;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}

/** Local alias so the plugin file does not shadow the imported helper name. */
function recordVisitPure(
  entries: WebBatSettings["history"],
  url: string,
  title: string,
): WebBatSettings["history"] {
  const now = Date.now();
  const index = entries.findIndex((entry) => entry.url === url);
  if (index >= 0) {
    const previous = entries[index];
    const next = entries.slice();
    next[index] = {
      ...previous,
      title: title.trim() || previous.title,
      visits: previous.visits + 1,
      lastVisit: now,
    };
    return next;
  }
  return [
    {
      url,
      title: title.trim(),
      visits: 1,
      firstVisit: now,
      lastVisit: now,
    },
    ...entries,
  ].slice(0, 5000);
}
