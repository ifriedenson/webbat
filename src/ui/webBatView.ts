import {
  ItemView,
  type Menu,
  Menu as ObsidianMenu,
  Notice,
  type WorkspaceLeaf,
  normalizePath,
  setIcon,
} from "obsidian";
import type { ClipKind, EngineEvent, PageSnapshot, Rect, TabInfo } from "../types";
import { MAX_ZOOM, MIN_ZOOM, PLUGIN_NAME, START_URL, VIEW_TYPE_WEBBAT } from "../constants";
import { normalizeInput, prettyUrl } from "../core/url";
import { searchHistory } from "../core/history";
import { createTabId, closeTab, dropIndex, moveTab, tabLabel } from "../core/tabs";
import { buildClipNote } from "../core/clip";
import type { PageHost } from "../engine/engine";
import type WebBatPlugin from "../main";

interface Tab {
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

interface TabRefs {
  root: HTMLElement;
  favicon: HTMLElement;
  title: HTMLElement;
  close: HTMLElement;
}

interface Suggestion {
  url: string;
  title: string;
  kind: "history" | "bookmark";
}

export class WebBatView extends ItemView {
  private readonly plugin: WebBatPlugin;
  private readonly tabs: Tab[] = [];
  private activeId: string | null = null;
  private readonly hosts = new Map<string, PageHost>();
  private readonly tabRefs = new Map<string, TabRefs>();

  private toolbarEl!: HTMLElement;
  private tabStripEl!: HTMLElement;
  private addressEl!: HTMLInputElement;
  private backEl!: HTMLElement;
  private forwardEl!: HTMLElement;
  private reloadEl!: HTMLElement;
  private suggestEl!: HTMLElement;
  private findBarEl!: HTMLElement;
  private findInputEl!: HTMLInputElement;
  private findCountEl!: HTMLElement;
  private viewportEl!: HTMLElement;
  private startEl!: HTMLElement;
  private bannerEl!: HTMLElement;

  private unsubscribe: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private bodyObserver: MutationObserver | null = null;
  private suggestions: Suggestion[] = [];
  private suggestionIndex = -1;
  private dragFrom = -1;
  private lastBounds = "";
  private restored = false;
  private pendingState: { tabs?: string[]; activeIndex?: number } | null = null;
  private lastRecordedUrl = new Map<string, string>();

  constructor(leaf: WorkspaceLeaf, plugin: WebBatPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  override getViewType(): string {
    return VIEW_TYPE_WEBBAT;
  }

  override getDisplayText(): string {
    return PLUGIN_NAME;
  }

  override getIcon(): string {
    return "globe";
  }

  override getState(): Record<string, unknown> {
    return {
      tabs: this.tabs.map((tab) => tab.url),
      activeIndex: Math.max(0, this.tabs.findIndex((tab) => tab.id === this.activeId)),
    };
  }

  override async setState(state: unknown, result: Parameters<ItemView["setState"]>[1]): Promise<void> {
    if (state && typeof state === "object") {
      const candidate = state as { tabs?: unknown; activeIndex?: unknown };
      this.pendingState = {
        tabs: Array.isArray(candidate.tabs) ? candidate.tabs.filter((url): url is string => typeof url === "string") : [],
        activeIndex: typeof candidate.activeIndex === "number" ? candidate.activeIndex : 0,
      };
    }
    await super.setState(state, result);
  }

  override async onOpen(): Promise<void> {
    this.buildUi();
    this.unsubscribe = this.plugin.engine?.on((event) => this.handleEvent(event)) ?? null;
    this.observeLayout();
    this.registerDomEvent(window, "resize", () => this.queueSync());
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.queueSync()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.queueSync()));
    this.registerInterval(window.setInterval(() => this.syncBounds(), 1200));
    if (this.scope) {
      this.scope.register(["Mod"], "f", () => {
        this.openFind();
        return false;
      });
      this.scope.register(["Mod"], "l", () => {
        this.focusAddressBar();
        return false;
      });
      this.scope.register(["Mod"], "t", () => {
        void this.newTab();
        return false;
      });
      this.scope.register(["Mod"], "w", () => {
        void this.closeActiveTab();
        return false;
      });
    }
    this.restoreTabs();
  }

  override async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    this.bodyObserver?.disconnect();
    this.destroyHosts();
    this.tabRefs.clear();
  }

  // ------------------------------------------------------------------ state

  getTabs(): TabInfo[] {
    return this.tabs.map((tab) => ({
      id: tab.id,
      url: tab.url,
      title: tab.title,
      favicon: tab.favicon,
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      zoom: tab.zoom,
      error: tab.error,
    }));
  }

  getActiveTab(): TabInfo | null {
    const tab = this.activeTab();
    if (!tab) return null;
    return this.getTabs().find((item) => item.id === tab.id) ?? null;
  }

  private activeTab(): Tab | null {
    if (!this.activeId) return null;
    return this.tabs.find((tab) => tab.id === this.activeId) ?? null;
  }

  private restoreTabs(): void {
    if (this.restored) return;
    this.restored = true;
    const state = this.pendingState;
    const urls = state?.tabs?.filter((url) => typeof url === "string") ?? [];
    const valid = urls.filter((url) => url === START_URL || !!normalizeInput(url, { allowFileUrls: true }));
    if (valid.length === 0) {
      // No saved layout: resume the last page this vault visited, if any.
      const last = this.plugin.settings.lastUrl;
      const resume = last && normalizeInput(last, { allowFileUrls: true }) ? last : START_URL;
      void this.newTab(resume);
      return;
    }
    const index = Math.min(Math.max(0, state?.activeIndex ?? 0), valid.length - 1);
    valid.forEach((url, position) => {
      void this.newTab(url, position === index);
    });
  }

  // --------------------------------------------------------------------- ui

  private buildUi(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("webbat");
    root.toggleClass("webbat-fallback", this.plugin.engine?.kind === "iframe");

    this.tabStripEl = root.createDiv({ cls: "webbat-tabstrip" });
    this.tabStripEl.addEventListener("dragover", (event) => this.onTabDragOver(event));
    this.tabStripEl.addEventListener("drop", (event) => this.onTabDrop(event));

    this.toolbarEl = root.createDiv({ cls: "webbat-toolbar" });

    this.backEl = this.iconButton(this.toolbarEl, "arrow-left", "Back", () => this.back());
    this.forwardEl = this.iconButton(this.toolbarEl, "arrow-right", "Forward", () => this.forward());
    this.reloadEl = this.iconButton(this.toolbarEl, "rotate-cw", "Reload", () => this.reload());

    const addressShell = this.toolbarEl.createDiv({ cls: "webbat-address-shell" });
    this.addressEl = addressShell.createEl("input", {
      type: "text",
      cls: "webbat-address",
      attr: {
        spellcheck: "false",
        autocomplete: "off",
        placeholder: "Search or enter an address",
        "aria-label": "Address bar",
      },
    });
    this.suggestEl = addressShell.createDiv({ cls: "webbat-suggest is-hidden" });

    this.addressEl.addEventListener("focus", () => {
      this.addressEl.select();
      this.updateSuggestions();
    });
    this.addressEl.addEventListener("input", () => this.updateSuggestions());
    this.addressEl.addEventListener("keydown", (event) => this.onAddressKeydown(event));
    this.addressEl.addEventListener("blur", () => {
      window.setTimeout(() => this.hideSuggestions(), 120);
    });

    this.iconButton(this.toolbarEl, "search", "Find in page", () => this.openFind());
    this.iconButton(this.toolbarEl, "scissors", "Clip this page", (event) => this.showClipMenu(event));
    this.iconButton(this.toolbarEl, "more-horizontal", "More", (event) => this.showMoreMenu(event));

    this.findBarEl = root.createDiv({ cls: "webbat-findbar is-hidden" });
    const findShell = this.findBarEl.createDiv({ cls: "webbat-find-shell" });
    this.findInputEl = findShell.createEl("input", {
      type: "text",
      cls: "webbat-find-input",
      attr: { placeholder: "Find in page", "aria-label": "Find in page" },
    });
    this.findInputEl.addEventListener("input", () => {
      this.runFind(this.findInputEl.value, true, false);
    });
    this.findInputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.runFind(this.findInputEl.value, !event.shiftKey, true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        this.closeFind();
      }
    });
    this.findCountEl = findShell.createSpan({ cls: "webbat-find-count", text: "" });
    this.iconButton(findShell, "chevron-up", "Previous match", () => this.runFind(this.findInputEl.value, false, true));
    this.iconButton(findShell, "chevron-down", "Next match", () => this.runFind(this.findInputEl.value, true, true));
    this.iconButton(findShell, "x", "Close find", () => this.closeFind());

    this.bannerEl = root.createDiv({ cls: "webbat-banner is-hidden" });

    this.viewportEl = root.createDiv({ cls: "webbat-viewport" });
    this.startEl = this.viewportEl.createDiv({ cls: "webbat-start" });
    this.renderStart();

    this.renderTabs();
    this.renderToolbar();
  }

  private iconButton(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: (event: MouseEvent) => void,
  ): HTMLElement {
    const button = parent.createEl("button", {
      cls: "webbat-icon-button",
      attr: { "aria-label": label, title: label, type: "button" },
    });
    setIcon(button, icon);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      onClick(event);
    });
    return button;
  }

  private renderStart(): void {
    this.startEl.empty();
    this.startEl.createEl("h3", { text: `${PLUGIN_NAME}: start somewhere` });
    const form = this.startEl.createDiv({ cls: "webbat-start-form" });
    const input = form.createEl("input", {
      type: "text",
      cls: "webbat-start-input",
      attr: { placeholder: "Search or enter an address", "aria-label": "Address" },
    });
    const go = form.createEl("button", { cls: "webbat-start-go", text: "Open", attr: { type: "button" } });
    const submit = async (): Promise<void> => {
      const value = input.value.trim();
      if (!value) return;
      await this.navigate(value);
    };
    go.addEventListener("click", () => void submit());
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void submit();
      }
    });

    const bookmarks = this.plugin.settings.bookmarks;
    if (bookmarks.length > 0) {
      const section = this.startEl.createDiv({ cls: "webbat-start-section" });
      section.createEl("h4", { text: "Bookmarks" });
      const list = section.createDiv({ cls: "webbat-start-grid" });
      for (const bookmark of bookmarks.slice(0, 18)) {
        const link = list.createEl("button", { cls: "webbat-start-link", attr: { type: "button" } });
        link.createSpan({ cls: "webbat-start-link-title", text: bookmark.title || prettyUrl(bookmark.url) });
        link.createSpan({ cls: "webbat-start-link-url", text: prettyUrl(bookmark.url) });
        link.addEventListener("click", () => void this.navigate(bookmark.url));
      }
    }

    const recent = searchHistory(this.plugin.settings.history, "", 8);
    if (recent.length > 0) {
      const section = this.startEl.createDiv({ cls: "webbat-start-section" });
      section.createEl("h4", { text: "Recent" });
      const list = section.createDiv({ cls: "webbat-start-grid" });
      for (const entry of recent) {
        const link = list.createEl("button", { cls: "webbat-start-link", attr: { type: "button" } });
        link.createSpan({ cls: "webbat-start-link-title", text: entry.title || prettyUrl(entry.url) });
        link.createSpan({ cls: "webbat-start-link-url", text: prettyUrl(entry.url) });
        link.addEventListener("click", () => void this.navigate(entry.url));
      }
    }

    if (this.plugin.engine?.kind === "iframe") {
      this.startEl.createEl("p", {
        cls: "webbat-start-note",
        text: "Frame mode: WebBat could not reach Electron's remote module, so pages render in an iframe. Sites that refuse framing will not load, and clips cannot read page text.",
      });
    }
  }

  private renderTabs(): void {
    const strip = this.tabStripEl;
    strip.empty();
    this.tabRefs.clear();

    for (const tab of this.tabs) {
      const root = strip.createDiv({ cls: "webbat-tab" });
      root.setAttr("draggable", "true");
      if (tab.id === this.activeId) root.addClass("is-active");
      if (tab.loading) root.addClass("is-loading");
      if (tab.error) root.addClass("has-error");

      const favicon = root.createDiv({ cls: "webbat-tab-favicon" });
      if (tab.favicon) {
        const image = favicon.createEl("img", { attr: { alt: "", src: tab.favicon } });
        image.addEventListener("error", () => {
          image.remove();
          favicon.addClass("is-empty");
        });
      } else {
        favicon.addClass("is-empty");
      }

      const title = root.createSpan({ cls: "webbat-tab-title", text: tabLabel(tab.title, tab.url) });
      const close = root.createEl("button", {
        cls: "webbat-tab-close",
        attr: { "aria-label": "Close tab", title: "Close tab", type: "button" },
      });
      setIcon(close, "x");

      root.addEventListener("mousedown", (event) => {
        if (event.button === 0 && event.target !== close) this.activateTab(tab.id);
      });
      root.addEventListener("auxclick", (event) => {
        if (event.button === 1) void this.closeTab(tab.id);
      });
      close.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void this.closeTab(tab.id);
      });
      root.addEventListener("dragstart", (event) => {
        this.dragFrom = this.tabs.findIndex((item) => item.id === tab.id);
        root.addClass("is-dragging");
        event.dataTransfer?.setData("text/plain", tab.id);
      });
      root.addEventListener("dragend", () => {
        this.dragFrom = -1;
        root.removeClass("is-dragging");
        this.tabStripEl.querySelectorAll(".is-drop-target").forEach((el) => el.removeClass("is-drop-target"));
      });

      this.tabRefs.set(tab.id, { root, favicon, title, close });
    }

    const add = strip.createEl("button", {
      cls: "webbat-tab-new",
      attr: { "aria-label": "New tab", title: "New tab", type: "button" },
    });
    setIcon(add, "plus");
    add.addEventListener("click", () => void this.newTab());
  }

  private renderToolbar(): void {
    const tab = this.activeTab();
    this.backEl.toggleClass("is-disabled", !tab?.canGoBack);
    this.forwardEl.toggleClass("is-disabled", !tab?.canGoForward);
    setIcon(this.reloadEl, tab?.loading ? "x" : "rotate-cw");
    this.reloadEl.setAttr("aria-label", tab?.loading ? "Stop loading" : "Reload");
    this.reloadEl.setAttr("title", tab?.loading ? "Stop loading" : "Reload");

    if (document.activeElement !== this.addressEl) {
      const url = tab?.url && tab.url !== START_URL ? prettyUrl(tab.url) : "";
      this.addressEl.value = url;
    }

    const showStart = !tab || !tab.url || tab.url === START_URL;
    if (this.startEl) this.startEl.toggleClass("is-hidden", !showStart);

    if (this.plugin.engine?.kind === "iframe") {
      this.showBanner(
        "Frame mode: @electron/remote is unavailable, so pages render in an iframe. Pages that refuse framing cannot load here, and clips cannot read page text.",
      );
    } else if (tab?.error) {
      this.showBanner(tab.error);
    } else {
      this.hideBanner();
    }
  }

  private showBanner(text: string): void {
    this.bannerEl.setText(text);
    this.bannerEl.removeClass("is-hidden");
  }

  private hideBanner(): void {
    this.bannerEl.addClass("is-hidden");
  }

  // ------------------------------------------------------------- navigation

  async newTab(url: string = START_URL, activate = true): Promise<Tab | null> {
    const engine = this.plugin.engine;
    if (!engine) {
      new Notice(`${PLUGIN_NAME} needs the desktop app: the pane is a Chromium view that Electron provides.`);
      return null;
    }
    const id = createTabId(this.tabs.map((tab) => tab.id));
    const host = engine.createHost(id, {
      partition: this.plugin.settings.partition,
      permissions: [...this.plugin.settings.permissions],
      zoom: this.plugin.settings.defaultZoom,
      devTools: this.plugin.settings.devTools,
    });
    if (!host) {
      new Notice(`${PLUGIN_NAME}: the browser engine could not open a tab.`);
      return null;
    }
    host.attach(this.viewportEl);
    this.hosts.set(id, host);
    const tab: Tab = {
      id,
      url: START_URL,
      title: "",
      favicon: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      zoom: this.plugin.settings.defaultZoom,
      error: null,
    };
    this.tabs.push(tab);
    if (activate || !this.activeId) this.activeId = id;
    this.renderTabs();
    this.renderToolbar();
    if (url && url !== START_URL) {
      this.loadInTab(tab, url);
    }
    this.queueSync();
    if (activate) this.focusAddressBarSoon();
    return tab;
  }

  async closeTab(id: string): Promise<void> {
    const result = closeTab(this.tabs, id, this.activeId);
    if (result.closedIndex < 0) return;
    const host = this.hosts.get(id);
    host?.destroy();
    this.hosts.delete(id);
    this.tabs.splice(0, this.tabs.length, ...result.tabs);
    this.activeId = result.activeId;
    if (this.tabs.length === 0) {
      await this.newTab();
      return;
    }
    this.renderTabs();
    this.renderToolbar();
    this.queueSync();
  }

  async closeActiveTab(): Promise<void> {
    if (this.activeId) await this.closeTab(this.activeId);
  }

  activateTab(id: string): void {
    if (!this.tabs.some((tab) => tab.id === id)) return;
    this.activeId = id;
    this.renderTabs();
    this.renderToolbar();
    this.queueSync();
    this.hosts.get(id)?.focus();
  }

  activateTabIndex(index: number): void {
    const tab = this.tabs[index];
    if (tab) this.activateTab(tab.id);
  }

  nextTab(): void {
    if (this.tabs.length < 2) return;
    const index = this.tabs.findIndex((tab) => tab.id === this.activeId);
    this.activateTabIndex((index + 1) % this.tabs.length);
  }

  previousTab(): void {
    if (this.tabs.length < 2) return;
    const index = this.tabs.findIndex((tab) => tab.id === this.activeId);
    this.activateTabIndex((index - 1 + this.tabs.length) % this.tabs.length);
  }

  private loadInTab(tab: Tab, url: string): void {
    const host = this.hosts.get(tab.id);
    if (!host) return;
    tab.url = url;
    tab.title = "";
    tab.error = null;
    tab.loading = true;
    this.lastRecordedUrl.delete(tab.id);
    host.load(url);
    this.renderTabs();
    this.renderToolbar();
    this.queueSync();
  }

  async navigate(raw: string, options: { newTab?: boolean; explicit?: boolean } = {}): Promise<void> {
    const target = normalizeInput(raw, {
      searchTemplate: this.plugin.settings.searchTemplate,
      allowFileUrls: this.plugin.settings.allowFileUrls,
    });
    if (!target) {
      new Notice(`${PLUGIN_NAME}: that is not a page address (only http, https${this.plugin.settings.allowFileUrls ? ", file" : ""} and about:blank open here).`);
      return;
    }
    let tab = this.activeTab();
    if (!tab || options.newTab) {
      tab = await this.newTab();
    }
    if (!tab) return;
    this.loadInTab(tab, target.url);
  }

  back(): void {
    const tab = this.activeTab();
    if (!tab) return;
    this.hosts.get(tab.id)?.back();
  }

  forward(): void {
    const tab = this.activeTab();
    if (!tab) return;
    this.hosts.get(tab.id)?.forward();
  }

  reload(): void {
    const tab = this.activeTab();
    if (!tab) return;
    const host = this.hosts.get(tab.id);
    if (tab.loading) host?.stop();
    else if (tab.url && tab.url !== START_URL) host?.reload(false);
  }

  stop(): void {
    const tab = this.activeTab();
    if (tab) this.hosts.get(tab.id)?.stop();
  }

  focusAddressBar(): void {
    this.addressEl.focus();
    this.addressEl.select();
  }

  private focusAddressBarSoon(): void {
    window.setTimeout(() => this.focusAddressBar(), 40);
  }

  // ------------------------------------------------------------- suggestions

  private updateSuggestions(): void {
    const query = this.addressEl.value.trim();
    const history = searchHistory(this.plugin.settings.history, query, 6);
    const bookmarks = this.plugin.settings.bookmarks
      .filter((bookmark) => {
        if (!query) return true;
        const needle = query.toLowerCase();
        return (
          bookmark.url.toLowerCase().includes(needle) ||
          (bookmark.title ?? "").toLowerCase().includes(needle)
        );
      })
      .slice(0, 4);

    this.suggestions = [
      ...bookmarks.map((bookmark) => ({ url: bookmark.url, title: bookmark.title, kind: "bookmark" as const })),
      ...history.map((entry) => ({ url: entry.url, title: entry.title, kind: "history" as const })),
    ].slice(0, 8);

    const typed = normalizeInput(query, {
      searchTemplate: this.plugin.settings.searchTemplate,
      allowFileUrls: this.plugin.settings.allowFileUrls,
    });
    if (query && typed) {
      this.suggestions.unshift({
        url: typed.url,
        title: typed.kind === "search" ? `Search for "${query}"` : typed.url,
        kind: "history",
      });
    }

    this.suggestionIndex = -1;
    this.renderSuggestions();
  }

  private renderSuggestions(): void {
    this.suggestEl.empty();
    if (this.suggestions.length === 0) {
      this.hideSuggestions();
      return;
    }
    this.suggestEl.removeClass("is-hidden");
    this.suggestions.forEach((suggestion, index) => {
      const row = this.suggestEl.createDiv({ cls: "webbat-suggest-item" });
      if (index === this.suggestionIndex) row.addClass("is-selected");
      row.createSpan({ cls: "webbat-suggest-title", text: suggestion.title || prettyUrl(suggestion.url) });
      row.createSpan({ cls: "webbat-suggest-url", text: prettyUrl(suggestion.url) });
      if (suggestion.kind === "bookmark") {
        const star = row.createSpan({ cls: "webbat-suggest-star" });
        setIcon(star, "star");
      }
      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        void this.navigate(suggestion.url);
        this.hideSuggestions();
        this.addressEl.blur();
      });
    });
  }

  private hideSuggestions(): void {
    this.suggestEl.addClass("is-hidden");
    this.suggestions = [];
    this.suggestionIndex = -1;
  }

  private onAddressKeydown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (this.suggestions.length === 0) return;
      this.suggestionIndex = (this.suggestionIndex + 1) % this.suggestions.length;
      this.renderSuggestions();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (this.suggestions.length === 0) return;
      this.suggestionIndex =
        this.suggestionIndex <= 0 ? this.suggestions.length - 1 : this.suggestionIndex - 1;
      this.renderSuggestions();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const suggestion = this.suggestionIndex >= 0 ? this.suggestions[this.suggestionIndex] : null;
      const value = suggestion ? suggestion.url : this.addressEl.value;
      this.hideSuggestions();
      this.addressEl.blur();
      void this.navigate(value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      this.hideSuggestions();
      const tab = this.activeTab();
      this.addressEl.value = tab?.url && tab.url !== START_URL ? prettyUrl(tab.url) : "";
      this.addressEl.blur();
    }
  }

  // ------------------------------------------------------------------- find

  openFind(): void {
    this.findBarEl.removeClass("is-hidden");
    this.findInputEl.focus();
    this.findInputEl.select();
    this.queueSync();
  }

  closeFind(): void {
    this.findBarEl.addClass("is-hidden");
    this.findInputEl.value = "";
    this.findCountEl.setText("");
    const tab = this.activeTab();
    if (tab) this.hosts.get(tab.id)?.stopFind();
    this.queueSync();
  }

  private runFind(text: string, forward: boolean, findNext: boolean): void {
    const tab = this.activeTab();
    if (!tab) return;
    this.hosts.get(tab.id)?.find(text, forward, findNext);
    // The engine focuses the page to make Chromium run the search; give the
    // caret back to the search box so typing keeps landing here.
    if (document.activeElement !== this.findInputEl) this.findInputEl.focus();
  }

  // ------------------------------------------------------------------- zoom

  zoomIn(): void {
    this.zoomBy(0.1);
  }

  zoomOut(): void {
    this.zoomBy(-0.1);
  }

  resetZoom(): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) return;
    tab.zoom = host.setZoom(1);
    this.renderTabs();
    new Notice(`${PLUGIN_NAME}: zoom 100%`);
  }

  private zoomBy(delta: number): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) return;
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round((tab.zoom + delta) * 100) / 100));
    tab.zoom = host.setZoom(next);
    new Notice(`${PLUGIN_NAME}: zoom ${Math.round(tab.zoom * 100)}%`);
  }

  // ------------------------------------------------------------------- clip

  private showClipMenu(event: MouseEvent): void {
    const menu = new ObsidianMenu();
    menu.addItem((item) =>
      item
        .setTitle("Clip selection")
        .setIcon("text-select")
        .onClick(() => void this.clip("selection", true)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Clip full page as Markdown")
        .setIcon("file-text")
        .onClick(() => void this.clip("page", true)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Clip link only")
        .setIcon("link")
        .onClick(() => void this.clip("link", true)),
    );
    menu.showAtMouseEvent(event);
  }

  async clip(kind: ClipKind, announce = true): Promise<{ path: string; content: string } | null> {
    const tab = this.activeTab();
    if (!tab) {
      new Notice(`${PLUGIN_NAME}: there is no page to clip.`);
      return null;
    }
    const host = this.hosts.get(tab.id);
    let snapshot: PageSnapshot | null = null;
    if (kind !== "link") {
      snapshot = host ? await host.snapshot() : null;
      if (!snapshot || (kind === "page" && !snapshot.html)) {
        new Notice(
          `${PLUGIN_NAME}: this page could not be read for a ${kind} clip${this.plugin.engine?.kind === "iframe" ? " in frame mode" : ""}. A link clip still works.`,
        );
        if (kind === "page") return null;
      }
    }

    const url = snapshot?.url || tab.url;
    const title = snapshot?.title || tab.title || url;
    const folder = this.plugin.settings.clipFolder;
    const note = buildClipNote({
      url,
      title,
      kind,
      html: snapshot?.html,
      selection: snapshot?.selection,
      folder,
      exists: (path) => this.app.vault.getAbstractFileByPath(path) !== null,
    });
    const path = normalizePath(note.path);
    await this.ensureFolder(folder);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing) {
      new Notice(`${PLUGIN_NAME}: ${path} already exists.`);
      return null;
    }
    const file = await this.app.vault.create(path, note.content);
    if (this.plugin.settings.openClipInNewTab) {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.openFile(file);
    }
    if (announce) new Notice(`${PLUGIN_NAME}: clipped to ${path}`);
    return { path, content: note.content };
  }

  private async ensureFolder(folder: string): Promise<void> {
    const path = normalizePath(folder);
    if (!path || path === "/" || path === ".") return;
    if (this.app.vault.getAbstractFileByPath(path)) return;
    try {
      await this.app.vault.createFolder(path);
    } catch (error) {
      if (!this.app.vault.getAbstractFileByPath(path)) {
        console.warn(`${PLUGIN_NAME}: could not create the clip folder`, error);
      }
    }
  }

  // -------------------------------------------------------------- bookmarks

  toggleBookmark(): void {
    const tab = this.activeTab();
    if (!tab || !tab.url || tab.url === START_URL) {
      new Notice(`${PLUGIN_NAME}: open a page first.`);
      return;
    }
    const existing = this.plugin.settings.bookmarks.findIndex((bookmark) => bookmark.url === tab.url);
    if (existing >= 0) {
      this.plugin.settings.bookmarks.splice(existing, 1);
      new Notice(`${PLUGIN_NAME}: bookmark removed.`);
    } else {
      this.plugin.settings.bookmarks.unshift({
        url: tab.url,
        title: tab.title || tab.url,
        addedAt: Date.now(),
      });
      new Notice(`${PLUGIN_NAME}: bookmarked.`);
    }
    void this.plugin.saveSettings();
    this.renderStart();
  }

  showBookmarks(event?: MouseEvent): void {
    const menu = new ObsidianMenu();
    const bookmarks = this.plugin.settings.bookmarks;
    if (bookmarks.length === 0) {
      menu.addItem((item) => item.setTitle("No bookmarks yet").setDisabled(true));
    }
    for (const bookmark of bookmarks) {
      menu.addItem((item) =>
        item
          .setTitle(bookmark.title || prettyUrl(bookmark.url))
          .setIcon("star")
          .onClick(() => void this.navigate(bookmark.url)),
      );
    }
    if (bookmarks.length > 0) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("Remove all bookmarks")
          .setIcon("trash")
          .onClick(() => {
            this.plugin.settings.bookmarks = [];
            void this.plugin.saveSettings();
            this.renderStart();
          }),
      );
    }
    if (event) menu.showAtMouseEvent(event);
  }

  showDownloads(): void {
    this.plugin.openDownloads();
  }

  // ------------------------------------------------------------------- menu

  private showMoreMenu(event: MouseEvent): void {
    const menu: Menu = new ObsidianMenu();
    menu.addItem((item) => item.setTitle("Zoom in").setIcon("zoom-in").onClick(() => this.zoomIn()));
    menu.addItem((item) => item.setTitle("Zoom out").setIcon("zoom-out").onClick(() => this.zoomOut()));
    menu.addItem((item) => item.setTitle("Reset zoom").setIcon("refresh-ccw").onClick(() => this.resetZoom()));
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("Bookmark this page").setIcon("star").onClick(() => this.toggleBookmark()),
    );
    menu.addItem((item) =>
      item.setTitle("Bookmarks").setIcon("bookmark").onClick(() => this.showBookmarks()),
    );
    menu.addItem((item) => item.setTitle("Downloads").setIcon("download").onClick(() => this.showDownloads()));
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Open page in default browser")
        .setIcon("external-link")
        .onClick(() => this.openExternalCurrent()),
    );
    menu.addItem((item) =>
      item.setTitle("Copy page URL").setIcon("copy").onClick(async () => {
        const tab = this.activeTab();
        if (!tab || !tab.url) return;
        await navigator.clipboard.writeText(tab.url);
        new Notice(`${PLUGIN_NAME}: URL copied.`);
      }),
    );
    if (this.plugin.settings.devTools) {
      menu.addItem((item) =>
        item.setTitle("Open DevTools for this tab").setIcon("terminal").onClick(() => {
          const tab = this.activeTab();
          if (!tab) return;
          this.plugin.openDevTools(tab.id);
        }),
      );
    }
    menu.addSeparator();
    const engine = this.plugin.engine;
    menu.addItem((item) =>
      item
        .setTitle(
          engine
            ? `Engine: ${engine.kind === "chromium" ? "Chromium" : "frame fallback"}`
            : "Engine: not started",
        )
        .setDisabled(true),
    );
    menu.showAtMouseEvent(event);
  }

  openExternalCurrent(): void {
    const tab = this.activeTab();
    if (!tab || !tab.url || tab.url === START_URL) return;
    this.plugin.engine?.openExternal(tab.url);
  }

  // ----------------------------------------------------------------- events

  private handleEvent(event: EngineEvent): void {
    if (event.type === "download" || event.type === "permission" || event.type === "download-dir") return;
    const tab = this.tabs.find((item) => item.id === event.hostId);
    if (!tab) return;

    switch (event.type) {
      case "loading-start":
        tab.loading = true;
        break;
      case "loading-stop":
        tab.loading = false;
        this.recordHistory(tab);
        break;
      case "navigated":
        tab.url = event.url === "about:blank" ? START_URL : event.url;
        tab.canGoBack = event.canGoBack;
        tab.canGoForward = event.canGoForward;
        tab.error = null;
        tab.loading = true;
        this.recordHistory(tab);
        break;
      case "title":
        tab.title = event.title;
        break;
      case "favicon":
        tab.favicon = event.dataUrl;
        break;
      case "find":
        this.findCountEl.setText(
          event.matches > 0 ? `${event.active}/${event.matches}` : "0 results",
        );
        return;
      case "failed":
        tab.loading = false;
        tab.error =
          event.code === -3
            ? ""
            : `${PLUGIN_NAME}: ${event.description || "the page did not load"} (${event.code}) ${prettyUrl(event.url)}`;
        break;
      case "blocked":
        new Notice(`${PLUGIN_NAME}: blocked a navigation. ${event.reason}`);
        break;
      case "popup-blocked":
        new Notice(`${PLUGIN_NAME}: blocked a popup. Popups are not supported in this version.`);
        break;
      case "crashed":
        tab.loading = false;
        tab.error = `${PLUGIN_NAME}: this tab's page crashed (${event.reason}). Reload to try again.`;
        break;
      case "zoom":
        tab.zoom = event.zoom;
        break;
      default:
        return;
    }

    if (event.type === "title" || event.type === "favicon") {
      const refs = this.tabRefs.get(tab.id);
      if (refs && event.type === "title") refs.title.setText(tabLabel(tab.title, tab.url));
      if (refs && event.type === "favicon") {
        this.renderTabs();
        this.renderToolbar();
        return;
      }
    }

    if (event.type === "navigated") this.renderTabs();
    this.renderToolbar();
    this.queueSync();
  }

  private recordHistory(tab: Tab): void {
    const url = tab.url;
    if (!url || url === START_URL) return;
    const previous = this.lastRecordedUrl.get(tab.id);
    if (previous === url) return;
    this.lastRecordedUrl.set(tab.id, url);
    this.plugin.recordVisit(url, tab.title || url);
  }

  // ---------------------------------------------------------------- layout

  private observeLayout(): void {
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.queueSync());
      this.resizeObserver.observe(this.viewportEl);
      this.resizeObserver.observe(this.contentEl);
    }
    if (typeof IntersectionObserver !== "undefined") {
      this.intersectionObserver = new IntersectionObserver(() => this.queueSync());
      this.intersectionObserver.observe(this.viewportEl);
    }
    if (typeof MutationObserver !== "undefined") {
      this.bodyObserver = new MutationObserver(() => this.syncBounds());
      this.bodyObserver.observe(document.body, { childList: true });
    }
  }

  private queueSync(): void {
    window.requestAnimationFrame(() => this.syncBounds());
  }

  private isObscured(): boolean {
    // Obsidian menus and modals live above the leaf; the native page cannot be
    // layered under them, so the page steps aside instead of covering them.
    return !!document.querySelector(".modal-container .modal") || !!document.querySelector(".menu");
  }

  private activeForWindow(): boolean {
    const active = this.app.workspace.getMostRecentLeaf();
    if (active && active !== this.leaf) return false;
    return true;
  }

  private syncBounds(): void {
    if (!this.viewportEl || !this.tabs.length) return;
    const rect = this.viewportEl.getBoundingClientRect();
    const visible =
      rect.width > 4 &&
      rect.height > 4 &&
      !this.isObscured() &&
      this.activeForWindow() &&
      this.contentEl.offsetParent !== null;
    const tab = this.activeTab();
    const showPage = !!tab && !!tab.url && tab.url !== START_URL && !tab.error;
    const target: Rect | null =
      visible && showPage && tab
        ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
        : null;

    for (const [id, host] of this.hosts) {
      const isActive = !!tab && id === tab.id;
      if (isActive && target) {
        const key = `${id}:${target.x},${target.y},${target.width},${target.height}`;
        if (key !== this.lastBounds) {
          host.setBounds(target);
          this.lastBounds = key;
        }
      } else {
        host.setBounds(null);
        if (isActive) this.lastBounds = "";
      }
    }
  }

  private destroyHosts(): void {
    for (const host of this.hosts.values()) host.destroy();
    this.hosts.clear();
    this.lastBounds = "";
  }

  /** Called when settings that change the engine are saved. */
  recreateHosts(): void {
    const urls = this.tabs.map((tab) => tab.url);
    const activeIndex = Math.max(0, this.tabs.findIndex((tab) => tab.id === this.activeId));
    this.destroyHosts();
    this.tabs.splice(0, this.tabs.length);
    this.tabRefs.clear();
    this.activeId = null;
    this.restored = true;
    urls.forEach((url, index) => {
      void this.newTab(url, index === activeIndex);
    });
  }

  // ------------------------------------------------------------------ tabs

  private onTabDragOver(event: DragEvent): void {
    if (this.dragFrom < 0) return;
    event.preventDefault();
    this.tabStripEl.querySelectorAll(".is-drop-target").forEach((el) => el.removeClass("is-drop-target"));
    const slot = this.dropSlotAt(event.clientX);
    const candidate = this.tabStripEl.children[slot] as HTMLElement | undefined;
    candidate?.addClass("is-drop-target");
  }

  private onTabDrop(event: DragEvent): void {
    if (this.dragFrom < 0) return;
    event.preventDefault();
    const from = this.dragFrom;
    this.dragFrom = -1;
    const slot = this.dropSlotAt(event.clientX);
    const next = moveTab(this.tabs, from, dropIndex(from, slot));
    this.tabs.splice(0, this.tabs.length, ...next);
    this.renderTabs();
    this.queueSync();
  }

  private dropSlotAt(clientX: number): number {
    const tabs = Array.from(this.tabStripEl.querySelectorAll<HTMLElement>(".webbat-tab"));
    for (let index = 0; index < tabs.length; index++) {
      const box = tabs[index].getBoundingClientRect();
      if (clientX < box.left + box.width / 2) return index;
    }
    return tabs.length;
  }
}
