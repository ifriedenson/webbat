import {
  ItemView,
  type App,
  FuzzySuggestModal,
  type Menu,
  Menu as ObsidianMenu,
  Modal,
  type TFile,
  type WorkspaceLeaf,
  normalizePath,
  requestUrl,
  setIcon,
} from "obsidian";
import type {
  ClipKind,
  ContextTarget,
  EngineEvent,
  HistoryEntry,
  PageSnapshot,
  Rect,
  SiteRules,
  TabInfo,
} from "../types";
import { MAX_ZOOM, MIN_ZOOM, PLUGIN_NAME, START_URL, VIEW_TYPE_WEBBAT } from "../constants";
import { buildSearchUrl, normalizeInput, prettyUrl } from "../core/url";
import { searchHistory } from "../core/history";
import {
  createTabId,
  closeTab,
  dropIndex,
  moveTab,
  orderTabs,
  rememberClosed,
  popClosed,
  sessionUrls,
  tabLabel,
  type ClosedTab,
} from "../core/tabs";
import {
  ROOT_FOLDER,
  addBookmark,
  foldersOf,
  groupByFolder,
  hasBookmark,
  normalizeFolder,
  removeBookmark,
} from "../core/bookmarks";
import { formatFindCount } from "../core/find";
import { buildClipNote, dateStamp, htmlToMarkdown, sanitizeFilename } from "../core/clip";
import { EMPTY_RULES, hostKey } from "../core/siteSettings";
import {
  localSuggestions,
  mergeSuggestions,
  parseSuggestions,
  suggestionEndpoint,
  type Suggestion,
} from "../core/suggest";
import { addToReadingList, inReadingList, removeFromReadingList } from "../core/readingList";
import { findTabGroup } from "../core/tabGroups";
import { PrintPreviewModal } from "./printPreview";
import { countPdfPages, normalizePrintOptions, type PrintOptions } from "../core/printOptions";
import { buildStartPage } from "../core/startPage";
import { BookmarkModal } from "./bookmarkModal";
import { HistoryModal } from "./historyModal";
import { SiteSettingsModal } from "./siteSettingsModal";
import { ReadingListModal } from "./readingListModal";
import { TabOverviewModal } from "./tabOverviewModal";
import { TabGroupsModal } from "./tabGroupsModal";
import { ShortcutsModal } from "./shortcutsModal";
import { TaskManagerModal, type TaskRow } from "./taskManagerModal";
import { BookmarksModal } from "./bookmarksModal";
import { sleepCandidates } from "../core/sleep";
import { readerFontFamily, readerTheme } from "../core/readerTheme";
import { siteStyleCss } from "../core/siteStyle";
import { mergeBookmarks, parseBookmarksHtml } from "../core/importBookmarks";
import { AskModal } from "./askModal";
import { ImportBookmarksModal } from "./importBookmarksModal";
import { findSiteSearch, parseSiteSearch, siteSearchUrl, type SiteSearch } from "../core/siteSearch";
import { clampTextZoom, nextPageScale, nextTextZoom } from "../core/textZoom";
import { belongsToProfile, makeProfile } from "../core/profiles";
import { PdfViewerModal } from "./pdfViewer";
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
  pinned: boolean;
  private: boolean;
  /** The user asked for night mode on this page, whatever the global switch says. */
  dark: boolean;
  reader: boolean;
  /** The page is playing audio right now. */
  audible: boolean;
  /** The user muted this tab. */
  muted: boolean;
  /** The page was unloaded to save memory; it reloads when the tab is picked. */
  sleeping: boolean;
  /** True when the page was frozen rather than unloaded: its state is kept. */
  frozen?: boolean;
  /** The page's own media is playing, as the engine last reported it. */
  mediaPlaying: boolean;
  /** The pane is reading the page aloud. */
  listening: boolean;
  /** When the tab was last the active one, for the sleep timer. */
  lastActive: number;
}

interface TabRefs {
  root: HTMLElement;
  favicon: HTMLElement;
  title: HTMLElement;
  close: HTMLElement;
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
  private bookmarksBarEl!: HTMLElement;
  private bookmarkEl!: HTMLElement;
  /** Thin line over the pane, drawn above the native page. */
  private progressEl!: HTMLElement;
  /** Play/pause chip beside the page while a tab plays sound. */
  private mediaChipEl!: HTMLElement;
  private mediaChipTitleEl!: HTMLElement;
  private addressShellEl!: HTMLElement;
  /** The site chip the address bar shows after Tab, if any. */
  private siteChipEl!: HTMLElement;
  private profileEl!: HTMLElement;
  private pendingSiteSearch: SiteSearch | null = null;
  /** Page scale from pinch zoom, 1 to 5. Text zoom is a setting. */
  private pinchScale = 1;
  private mediaChipButton!: HTMLElement;
  /** Card shown in the pane when a page fails, instead of an empty rectangle. */
  private errorEl!: HTMLElement;

  private unsubscribe: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private bodyObserver: MutationObserver | null = null;
  private suggestions: Suggestion[] = [];
  private suggestionIndex = -1;
  private suggestTimer: number | null = null;
  private suggestToken = 0;
  private dragFrom = -1;
  private lastBounds = "";
  private restored = false;
  private pendingState: { tabs?: string[]; activeIndex?: number } | null = null;
  private lastRecordedUrl = new Map<string, string>();
  /** The URL last filled into each tab, so a reload does not fight the user's typing. */
  private lastFilled = new Map<string, string>();
  /** Tabs closed by the user, newest first, for "restore closed tab". */
  private closedTabs: ClosedTab[] = [];
  private lastFolder = ROOT_FOLDER;
  /** null means "show it when there is something in it", as a fresh browser does. */
  private bookmarksBarVisible: boolean | null = null;
  /** Whether the start page was on screen at the last render. */
  private startShown = false;
  /** Checks once a minute whether a background tab should sleep. */
  private sleepTimer: number | null = null;
  /** The strip under the tab strip where the pane's own notices appear. */
  private toastBarEl: HTMLElement | null = null;
  private toastTimer: number | null = null;
  /** The tab whose page asked for full screen, if any. */
  private fullscreenTab: string | null = null;
  private notedFullscreen = false;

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
    this.sleepTimer = window.setInterval(() => this.sleepIdleTabs(), 60000);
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
      this.scope.register(["Mod", "Shift"], "t", () => {
        void this.restoreClosedTab();
        return false;
      });
      this.scope.register([], "Escape", () => {
        // A page in full screen takes its own Escape; this only gives the pane
        // its chrome back when the page never told us it left.
        if (!this.fullscreenTab) return true;
        this.fullscreenTab = null;
        this.queueSync();
        this.notify(`${PLUGIN_NAME}: left the full-window page view.`);
        return false;
      });
    }
    this.restoreTabs();
  }

  override async onClose(): Promise<void> {
    if (this.sleepTimer !== null) window.clearInterval(this.sleepTimer);
    this.sleepTimer = null;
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
      pinned: tab.pinned,
      private: tab.private,
      dark: tab.dark,
      reader: tab.reader,
      audible: tab.audible,
      muted: tab.muted,
      sleeping: tab.sleeping,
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
    this.reloadEl.addEventListener("contextmenu", (event) => {
      // Right-click reload is "reload without cache", as in every browser.
      event.preventDefault();
      this.showReloadMenu(event);
    });
    this.iconButton(this.toolbarEl, "home", "Home", () => void this.goHome());

    const addressShell = this.toolbarEl.createDiv({ cls: "webbat-address-shell" });
    this.addressShellEl = addressShell;
    this.siteChipEl = addressShell.createSpan({ cls: "webbat-site-chip is-hidden" });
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

    this.bookmarkEl = this.iconButton(this.toolbarEl, "star", "Bookmark this page", () =>
      this.toggleBookmark(),
    );
    this.iconButton(this.toolbarEl, "bookmark-plus", "Save to the reading list", () =>
      this.toggleReadingList(),
    );
    this.profileEl = this.toolbarEl.createEl("button", {
      cls: "webbat-profile",
      attr: { "aria-label": "Profile", title: "Profile", type: "button" },
    });
    this.profileEl.addEventListener("click", () => this.showProfilePicker());
    this.iconButton(this.toolbarEl, "layout-grid", "Tab overview", () => this.showTabOverview());
    this.iconButton(this.toolbarEl, "search", "Find in page", () => this.openFind());
    this.iconButton(this.toolbarEl, "scissors", "Clip this page", (event) => this.showClipMenu(event));
    this.iconButton(this.toolbarEl, "download", "Downloads", () => this.showDownloads());
    this.iconButton(this.toolbarEl, "more-horizontal", "More", (event) => this.showMoreMenu(event));

    this.bookmarksBarEl = root.createDiv({ cls: "webbat-bookmarksbar is-hidden" });

    this.toastBarEl = root.createDiv({ cls: "webbat-toastbar is-hidden" });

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

    this.progressEl = root.createDiv({ cls: "webbat-progress is-hidden" });

    this.mediaChipEl = root.createDiv({ cls: "webbat-media-chip is-hidden" });
    this.mediaChipButton = this.mediaChipEl.createEl("button", {
      cls: "webbat-media-button",
      attr: { type: "button", "aria-label": "Pause the page's media", title: "Play or pause the page's media" },
    });
    setIcon(this.mediaChipButton, "pause");
    this.mediaChipTitleEl = this.mediaChipEl.createSpan({ cls: "webbat-media-title", text: "" });
    this.mediaChipButton.addEventListener("click", (event) => {
      event.preventDefault();
      this.togglePageMedia();
    });

    this.viewportEl = root.createDiv({ cls: "webbat-viewport" });
    this.errorEl = this.viewportEl.createDiv({ cls: "webbat-error is-hidden" });
    this.startEl = this.viewportEl.createDiv({ cls: "webbat-start" });
    this.renderStart();

    this.renderTabs();
    this.renderToolbar();
    this.renderBookmarksBar();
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

    // A background image from the vault, drawn behind the start page.
    const background = (this.plugin.settings.startBackground ?? "").trim();
    if (background) {
      const file = this.app.vault.getAbstractFileByPath(normalizePath(background));
      if (file) {
        try {
          const resource = this.app.vault.adapter.getResourcePath(normalizePath(background));
          this.startEl.style.backgroundImage = `url("${resource.replace(/"/g, '%22')}")`;
          this.startEl.addClass("has-background");
        } catch {
          this.startEl.style.backgroundImage = "";
          this.startEl.removeClass("has-background");
        }
      } else {
        this.startEl.style.backgroundImage = "";
        this.startEl.removeClass("has-background");
      }
    } else {
      this.startEl.style.backgroundImage = "";
      this.startEl.removeClass("has-background");
    }

    // The start page follows Safari's: favourites, then what you visit most,
    // then what you kept for later. All three come from the vault, not a server.
    const start = buildStartPage({
      bookmarks: this.plugin.settings.bookmarks,
      history: this.plugin.settings.history,
      readingList: this.plugin.settings.readingList,
    });
    const addSection = (
      title: string,
      links: Array<{ url: string; title: string }>,
      extra?: { label: string; onClick: () => void },
    ): void => {
      if (links.length === 0) return;
      const section = this.startEl.createDiv({ cls: "webbat-start-section" });
      const head = section.createDiv({ cls: "webbat-start-head" });
      head.createEl("h4", { text: title });
      if (extra) {
        const more = head.createEl("button", { cls: "webbat-start-more", text: extra.label, attr: { type: "button" } });
        more.addEventListener("click", () => extra.onClick());
      }
      const list = section.createDiv({ cls: "webbat-start-grid" });
      for (const link of links) {
        const button = list.createEl("button", { cls: "webbat-start-link", attr: { type: "button" } });
        button.createSpan({ cls: "webbat-start-link-title", text: link.title || prettyUrl(link.url) });
        button.createSpan({ cls: "webbat-start-link-url", text: prettyUrl(link.url) });
        button.addEventListener("click", () => void this.navigate(link.url));
      }
    };
    addSection("Favourites", start.favourites);
    addSection("Frequently visited", start.frequent);
    addSection("Reading list", start.reading, { label: "Show all", onClick: () => this.showReadingList() });
    if (start.favourites.length === 0 && start.frequent.length === 0 && start.reading.length === 0) {
      this.startEl.createEl("p", {
        cls: "webbat-start-note",
        text: "Favourites come from the bookmarks bar, frequently visited from your own history, and the reading list from pages you saved. Nothing here leaves the vault.",
      });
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
      if (tab.pinned) root.addClass("is-pinned");
      if (tab.private) root.addClass("is-private");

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

      if (tab.pinned) {
        const pin = root.createSpan({ cls: "webbat-tab-pin", attr: { "aria-label": "Pinned tab", title: "Pinned tab" } });
        setIcon(pin, "pin");
      }
      if (tab.private) {
        const dot = root.createSpan({
          cls: "webbat-tab-private",
          attr: { "aria-label": "Private tab", title: "Private tab: nothing is written to history" },
        });
        dot.setText("\u25cf");
      }

      if (tab.sleeping) {
        root.addClass("is-sleeping");
        const zzz = root.createSpan({
          cls: "webbat-tab-flag",
          attr: { title: "Asleep: the page is unloaded and reloads when you pick the tab", "aria-label": "Tab asleep" },
        });
        setIcon(zzz, "moon");
      }
      if (tab.audible || tab.muted) {
        const sound = root.createEl("button", {
          cls: "webbat-tab-sound",
          attr: {
            type: "button",
            "aria-label": tab.muted ? "Unmute tab" : "Mute tab",
            title: tab.muted ? "Muted — click to unmute" : "Playing audio — click to mute",
          },
        });
        setIcon(sound, tab.muted ? "volume-x" : "volume-2");
        sound.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.toggleMute(tab.id);
        });
      }

      const title = root.createSpan({ cls: "webbat-tab-title", text: tabLabel(tab.title, tab.url) });
      if (tab.dark) {
        const moon = root.createSpan({ cls: "webbat-tab-flag", attr: { title: "Night mode on for this page", "aria-label": "Night mode on" } });
        setIcon(moon, "moon");
      }
      if (tab.reader) {
        const book = root.createSpan({ cls: "webbat-tab-flag", attr: { title: "Reader mode on", "aria-label": "Reader mode on" } });
        setIcon(book, "book-open");
      }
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
      root.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        this.showTabMenu(event, tab.id);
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
    if (this.startEl) {
      this.startEl.toggleClass("is-hidden", !showStart);
      // The start page is built when it comes back into view, so a page saved
      // to the reading list or a new bookmark shows up without a reload.
      if (showStart && !this.startShown) this.renderStart();
    }
    this.startShown = showStart;
    this.bookmarkEl?.toggleClass("is-active", !!tab && hasBookmark(this.plugin.settings.bookmarks, tab.url));
    if (this.profileEl) {
      const active = this.plugin.settings.profiles.find(
        (item) => item.id === this.plugin.settings.activeProfile,
      );
      const name = active?.name ?? "Default";
      this.profileEl.setText(name);
      this.profileEl.setAttr("title", `Profile: ${name}`);
    }

    if (this.plugin.engine?.kind === "iframe") {
      this.showBanner(
        "Frame mode: @electron/remote is unavailable, so pages render in an iframe. Pages that refuse framing cannot load here, and clips cannot read page text.",
      );
    } else {
      // A failed page already has its own card with the same words; a banner
      // above it would only repeat them.
      this.hideBanner();
    }
    this.renderPageState(tab);
  }

  /**
   * The page's own state, drawn where the native view cannot cover it.
   *
   * A load shows a thin progress line; a failure shows a card with the reason
   * and a retry; a tab that plays sound shows a play/pause chip.
   */
  private renderPageState(tab: Tab | null): void {
    const loading = !!tab?.loading && !!tab.url && tab.url !== START_URL && !tab.error;
    this.progressEl?.toggleClass("is-hidden", !loading);
    this.renderMediaChip();

    const message = tab?.error ?? "";
    const showError = !!message && !!tab?.url && tab.url !== START_URL;
    if (!this.errorEl) return;
    this.errorEl.toggleClass("is-hidden", !showError);
    if (!showError) {
      if (this.errorEl.dataset.message) {
        this.errorEl.empty();
        this.errorEl.dataset.message = "";
      }
      return;
    }
    if (this.errorEl.dataset.message === message) return;
    this.errorEl.dataset.message = message;
    this.errorEl.empty();
    const card = this.errorEl.createDiv({ cls: "webbat-error-card" });
    card.createEl("h4", { text: "This page did not load" });
    card.createEl("p", { cls: "webbat-error-text", text: message });
    card.createEl("p", { cls: "webbat-error-url", text: prettyUrl(tab?.url ?? "") });
    const buttons = card.createDiv({ cls: "webbat-modal-buttons" });
    const retry = buttons.createEl("button", { cls: "mod-cta", text: "Try again", attr: { type: "button" } });
    retry.addEventListener("click", () => this.retryPage());
    const start = buttons.createEl("button", { text: "Start page", attr: { type: "button" } });
    start.addEventListener("click", () => void this.goHome());
  }

  /** Try the failed address again, without the cache. */
  private retryPage(): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) return;
    tab.error = null;
    tab.loading = true;
    this.renderToolbar();
    host.reload(true);
    this.queueSync();
  }

  private renderMediaChip(): void {
    if (!this.mediaChipEl) return;
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    const show =
      !!tab && !!host && (tab.mediaPlaying || tab.audible) && !!tab.url && tab.url !== START_URL && !tab.sleeping;
    this.mediaChipEl.toggleClass("is-hidden", !show);
    if (!show || !tab) return;
    this.mediaChipTitleEl.setText(tab.title || prettyUrl(tab.url));
    setIcon(this.mediaChipButton, tab.mediaPlaying ? "pause" : "play");
    this.mediaChipButton.setAttr("aria-label", tab.mediaPlaying ? "Pause the page's media" : "Play the page's media");
  }

  /** Play or pause the page's own media elements. */
  private togglePageMedia(): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) return;
    host.media(tab.mediaPlaying ? "pause" : "play");
  }

  /** The vault's theme, when the setting says to follow it. */
  private vaultDark(): boolean {
    return this.plugin.settings.followObsidianTheme === true && this.plugin.vaultIsDark();
  }

  /** The search template the picker chose. */
  private searchTemplate(): string {
    return this.plugin.searchTemplate();
  }

  private showBanner(text: string): void {
    this.bannerEl.setText(text);
    this.bannerEl.removeClass("is-hidden");
  }

  private hideBanner(): void {
    this.bannerEl.addClass("is-hidden");
  }

  // ------------------------------------------------------------- navigation

  async newTab(
    url: string = START_URL,
    activate = true,
    options: { private?: boolean; pinned?: boolean; dark?: boolean } = {},
  ): Promise<Tab | null> {
    const engine = this.plugin.engine;
    if (!engine) {
      this.notify(`${PLUGIN_NAME} needs the desktop app: the pane is a Chromium view that Electron provides.`);
      return null;
    }
    const id = createTabId(this.tabs.map((tab) => tab.id));
    const privateTab = options.private === true;
    const explicitDark = options.dark === true;
    const rules = this.plugin.rulesForUrl(url);
    const host = engine.createHost(id, {
      // hostOptions decides the partition (a private tab gets a throwaway one).
      ...this.plugin.hostOptions(privateTab),
      // Night mode comes from three places: this page's own switch, the site's
      // rule, and the global setting. tab.dark keeps only the explicit choice.
      dark: explicitDark || rules.dark || this.plugin.settings.darkPages || this.vaultDark(),
      rules,
    });
    if (!host) {
      this.notify(`${PLUGIN_NAME}: the browser engine could not open a tab.`);
      return null;
    }
    host.attach(this.viewportEl);
    if (rules.zoom) host.setZoom(rules.zoom);
    this.hosts.set(id, host);
    const tab: Tab = {
      id,
      url: START_URL,
      title: "",
      favicon: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      // A zoom saved for this host wins over the default, so a site you made
      // bigger stays bigger in the next tab.
      zoom: rules.zoom || this.plugin.settings.defaultZoom,
      error: null,
      pinned: options.pinned === true,
      private: privateTab,
      dark: explicitDark,
      reader: false,
      audible: false,
      muted: false,
      sleeping: false,
      mediaPlaying: false,
      listening: false,
      lastActive: Date.now(),
    };
    this.tabs.push(tab);
    if (tab.pinned) this.tabs.splice(0, this.tabs.length, ...orderTabs(this.tabs));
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
    const closing = this.tabs.find((tab) => tab.id === id);
    if (!closing) return;
    const result = closeTab(this.tabs, id, this.activeId);
    if (result.closedIndex < 0) return;
    // A private tab leaves no trace once it is gone, so it is not remembered.
    if (!closing.private && closing.url && closing.url !== START_URL) {
      this.closedTabs = rememberClosed(this.closedTabs, {
        url: closing.url,
        title: closing.title,
        pinned: closing.pinned,
      });
    }
    const host = this.hosts.get(id);
    host?.destroy();
    this.hosts.delete(id);
    this.lastFilled.delete(id);
    this.lastRecordedUrl.delete(id);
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
    const tab = this.tabs.find((item) => item.id === id);
    if (!tab) return;
    this.activeId = id;
    tab.lastActive = Date.now();
    if (tab.sleeping) this.wakeTab(tab);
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

  async newPrivateTab(url: string = START_URL): Promise<Tab | null> {
    const tab = await this.newTab(url, true, { private: true });
    if (tab) {
      this.notify(
        `${PLUGIN_NAME}: private tab. Nothing from it is written to history, and its cookies live in memory until it closes.`,
      );
    }
    return tab;
  }

  async duplicateActiveTab(): Promise<void> {
    const tab = this.activeTab();
    if (!tab) return;
    const copy = await this.newTab(tab.url, true, {
      private: tab.private,
      dark: tab.dark,
      pinned: tab.pinned,
    });
    if (copy) copy.zoom = this.hosts.get(copy.id)?.setZoom(tab.zoom) ?? copy.zoom;
  }

  pinActiveTab(): void {
    const tab = this.activeTab();
    if (!tab) return;
    tab.pinned = !tab.pinned;
    this.tabs.splice(0, this.tabs.length, ...orderTabs(this.tabs));
    this.renderTabs();
    this.queueSync();
    this.notify(`${PLUGIN_NAME}: tab ${tab.pinned ? "pinned" : "unpinned"}.`);
  }

  async restoreClosedTab(): Promise<void> {
    const { tab, stack } = popClosed(this.closedTabs);
    this.closedTabs = stack;
    if (!tab) {
      this.notify(`${PLUGIN_NAME}: there is no closed tab to restore.`);
      return;
    }
    const opened = await this.newTab(tab.url, true, { pinned: tab.pinned });
    if (opened) this.notify(`${PLUGIN_NAME}: restored ${tabLabel(tab.title, tab.url)}.`);
  }

  async reopenSession(): Promise<void> {
    const urls = sessionUrls(
      this.plugin.settings.session,
      (url) => url === START_URL || !!normalizeInput(url, { allowFileUrls: true }),
    );
    if (urls.length === 0) {
      this.notify(`${PLUGIN_NAME}: there is no saved session to reopen.`);
      return;
    }
    urls.forEach((url, index) => void this.newTab(url, index === 0));
    this.notify(`${PLUGIN_NAME}: reopened ${urls.length} tab(s) from the last session.`);
  }

  hardReload(): void {
    const tab = this.activeTab();
    if (!tab) return;
    if (!tab.url || tab.url === START_URL) {
      this.reload();
      return;
    }
    this.hosts.get(tab.id)?.hardReload();
  }

  async goHome(): Promise<void> {
    const home = (this.plugin.settings.homeUrl ?? "").trim();
    if (home) {
      await this.navigate(home);
      return;
    }
    const tab = this.activeTab();
    if (!tab) {
      await this.newTab();
      return;
    }
    // The start screen is the pane's own DOM, so hiding the page is enough: the
    // page gives up its rectangle in syncBounds and the overlay is shown again.
    tab.url = START_URL;
    tab.title = "";
    tab.error = null;
    tab.canGoBack = false;
    tab.canGoForward = false;
    this.renderTabs();
    this.renderToolbar();
    this.queueSync();
  }

  findNext(): void {
    if (!this.findInputEl.value) {
      this.openFind();
      return;
    }
    this.runFind(this.findInputEl.value, true, true);
  }

  findPrevious(): void {
    if (!this.findInputEl.value) {
      this.openFind();
      return;
    }
    this.runFind(this.findInputEl.value, false, true);
  }

  private showTabMenu(event: MouseEvent, id: string): void {
    const tab = this.tabs.find((item) => item.id === id);
    if (!tab) return;
    const menu = new ObsidianMenu();
    menu.addItem((item) =>
      item
        .setTitle("Duplicate tab")
        .setIcon("copy")
        .onClick(async () => {
          this.activateTab(id);
          await this.duplicateActiveTab();
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle("Close other tabs")
        .setIcon("x-circle")
        .onClick(async () => {
          this.activateTab(id);
          await this.closeOtherTabs();
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle(tab.muted ? "Unmute tab" : "Mute tab")
        .setIcon(tab.muted ? "volume-x" : "volume-2")
        .onClick(() => this.toggleMute(id)),
    );
    if (id !== this.activeId && !tab.sleeping) {
      menu.addItem((item) =>
        item
          .setTitle("Put this tab to sleep")
          .setIcon("moon")
          .onClick(() => this.sleepTab(id)),
      );
    }
    menu.addItem((item) =>
      item
        .setTitle(tab.pinned ? "Unpin tab" : "Pin tab")
        .setIcon("pin")
        .onClick(() => {
          tab.pinned = !tab.pinned;
          this.tabs.splice(0, this.tabs.length, ...orderTabs(this.tabs));
          this.renderTabs();
          this.queueSync();
        }),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Close tab")
        .setIcon("x")
        .onClick(() => void this.closeTab(id)),
    );
    menu.showAtMouseEvent(event);
  }

  private showReloadMenu(event: MouseEvent): void {
    const menu = new ObsidianMenu();
    menu.addItem((item) =>
      item.setTitle("Reload").setIcon("rotate-cw").onClick(() => this.reload()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Reload without cache")
        .setIcon("refresh-ccw")
        .onClick(() => this.hardReload()),
    );
    menu.addItem((item) =>
      item.setTitle("Stop loading").setIcon("x").onClick(() => this.stop()),
    );
    menu.showAtMouseEvent(event);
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
      searchTemplate: this.searchTemplate(),
      allowFileUrls: this.plugin.settings.allowFileUrls,
    });
    if (!target) {
      this.notify(`${PLUGIN_NAME}: that is not a page address (only http, https${this.plugin.settings.allowFileUrls ? ", file" : ""} and about:blank open here).`);
      return;
    }
    let tab = this.activeTab();
    if (!tab || options.newTab) {
      tab = await this.newTab();
    }
    if (!tab) return;
    // A PDF opens in WebBat's own viewer, so marks and filled fields can be kept
    // beside the file instead of in Chromium's viewer.
    if (/^https?:\/\//i.test(target.url) && /\.pdf(?:$|[?#])/i.test(target.url)) {
      if (await this.openPdfUrl(target.url)) {
        this.clearSiteSearch();
        return;
      }
    }
    this.clearSiteSearch();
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
    const site = this.pendingSiteSearch;
    if (site) {
      // With a site chip up, the only row is the search inside that site.
      const url = siteSearchUrl(site.template, query);
      this.suggestions = url ? [{ url, title: `Search ${site.site} for "${query}"`, kind: "search" }] : [];
      this.suggestionIndex = this.suggestions.length > 0 ? 0 : -1;
      this.renderSuggestions();
      return;
    }
    const local = localSuggestions(
      query,
      this.plugin.settings.bookmarks,
      searchHistory(this.mine(), query, 6),
      8,
    );

    const typed = normalizeInput(query, {
      searchTemplate: this.searchTemplate(),
      allowFileUrls: this.plugin.settings.allowFileUrls,
    });
    if (query && typed) {
      local.unshift({
        url: typed.url,
        title: typed.kind === "search" ? `Search for "${query}"` : typed.url,
        kind: "search",
      });
    }

    this.suggestions = local.slice(0, 8);
    this.suggestionIndex = -1;
    this.renderSuggestions();
    this.scheduleRemoteSuggestions(query);
  }

  /**
   * Ask the search engine for suggestions, 200 ms after typing stops.
   * Off unless the user turned it on, and only for an engine whose endpoint is
   * known: the half-typed words leave the machine, and that is their choice.
   */
  private scheduleRemoteSuggestions(query: string): void {
    if (this.suggestTimer !== null) {
      window.clearTimeout(this.suggestTimer);
      this.suggestTimer = null;
    }
    if (!this.plugin.settings.searchSuggestions || query.length < 2) return;
    const endpoint = suggestionEndpoint(this.searchTemplate());
    if (!endpoint) return;
    const token = ++this.suggestToken;
    this.suggestTimer = window.setTimeout(() => {
      void this.fetchSuggestions(query, endpoint, token);
    }, 200);
  }

  private async fetchSuggestions(query: string, endpoint: string, token: number): Promise<void> {
    try {
      const response = await requestUrl({
        url: `${endpoint}?q=${encodeURIComponent(query)}&type=list`,
        method: "GET",
        throw: false,
      });
      // A late answer for an older query must not replace what is on screen.
      if (token !== this.suggestToken) return;
      if (this.addressEl.value.trim() !== query) return;
      const phrases = parseSuggestions(response.json);
      if (phrases.length === 0) return;
      this.suggestions = mergeSuggestions(
        this.suggestions,
        phrases,
        (phrase) => buildSearchUrl(phrase, this.searchTemplate()),
        8,
      );
      this.renderSuggestions();
    } catch {
      // A suggestion request that fails leaves the local rows in place.
    }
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
    if (event.key === "Tab" && !event.shiftKey) {
      // Chrome's tab-to-search: the site you typed becomes a chip, and what you
      // type next searches inside it instead of being treated as an address.
      const match = findSiteSearch(
        parseSiteSearch(this.plugin.settings.siteSearch),
        this.addressEl.value,
      );
      if (match) {
        event.preventDefault();
        this.startSiteSearch(match);
        return;
      }
    }
    if (event.key === "Backspace" && this.pendingSiteSearch && !this.addressEl.value) {
      event.preventDefault();
      this.clearSiteSearch();
      return;
    }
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

  /** Put the site up as a chip and empty the address bar for the words. */
  private startSiteSearch(site: SiteSearch): void {
    this.pendingSiteSearch = site;
    this.addressEl.value = "";
    this.addressEl.setAttr("placeholder", `Search ${site.site}`);
    this.siteChipEl.setText(site.site);
    this.siteChipEl.removeClass("is-hidden");
    this.addressShellEl?.addClass("is-site-search");
    this.updateSuggestions();
  }

  private clearSiteSearch(): void {
    this.pendingSiteSearch = null;
    this.siteChipEl.addClass("is-hidden");
    this.siteChipEl.setText("");
    this.addressShellEl?.removeClass("is-site-search");
    this.addressEl.setAttr("placeholder", "Search or enter an address");
    this.updateSuggestions();
  }

  /** The history rows this profile owns. Older rows have none and are default. */
  private mine(): HistoryEntry[] {
    const profile = this.plugin.settings.activeProfile;
    return this.plugin.settings.history.filter((entry) => belongsToProfile(entry, profile));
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
    this.plugin.setSiteZoom(tab.url, tab.zoom);
    this.renderTabs();
    this.notify(`${PLUGIN_NAME}: zoom 100%`);
  }

  private zoomBy(delta: number): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) return;
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round((tab.zoom + delta) * 100) / 100));
    tab.zoom = host.setZoom(next);
    // The zoom is remembered for the host, so a new tab to the same site keeps it.
    this.plugin.setSiteZoom(tab.url, tab.zoom);
    this.notify(`${PLUGIN_NAME}: zoom ${Math.round(tab.zoom * 100)}%`);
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
      this.notify(`${PLUGIN_NAME}: there is no page to clip.`);
      return null;
    }
    const host = this.hosts.get(tab.id);
    let snapshot: PageSnapshot | null = null;
    if (kind !== "link") {
      snapshot = host ? await host.snapshot() : null;
      if (!snapshot || (kind === "page" && !snapshot.html)) {
        this.notify(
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
      this.notify(`${PLUGIN_NAME}: ${path} already exists.`);
      return null;
    }
    const file = await this.app.vault.create(path, note.content);
    if (this.plugin.settings.openClipInNewTab) {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.openFile(file);
    }
    if (announce) this.notify(`${PLUGIN_NAME}: clipped to ${path}`);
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
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return;
    }
    const existing = this.plugin.settings.bookmarks.find((bookmark) => bookmark.url === tab.url);
    new BookmarkModal(this.app, {
      url: tab.url,
      title: tab.title || tab.url,
      folder: existing ? normalizeFolder(existing.folder) : this.lastFolder,
      folders: foldersOf(this.plugin.settings.bookmarks),
      bookmarked: !!existing,
      onSubmit: (result) => {
        if (result.remove) {
          this.plugin.settings.bookmarks = removeBookmark(this.plugin.settings.bookmarks, tab.url);
          this.notify(`${PLUGIN_NAME}: bookmark removed.`);
        } else {
          const updated = addBookmark(this.plugin.settings.bookmarks, {
            url: tab.url,
            title: result.title,
            folder: result.folder,
          });
          this.plugin.settings.bookmarks = updated.list;
          this.lastFolder = normalizeFolder(result.folder);
          this.notify(
            updated.added
              ? `${PLUGIN_NAME}: bookmarked to ${this.lastFolder}.`
              : `${PLUGIN_NAME}: bookmark updated.`,
          );
        }
        void this.plugin.saveSettings();
        this.renderStart();
        this.renderBookmarksBar();
        this.renderToolbar();
      },
    }).open();
  }

  showBookmarks(event?: MouseEvent): void {
    const menu = new ObsidianMenu();
    const bookmarks = this.plugin.settings.bookmarks;
    if (bookmarks.length === 0) {
      menu.addItem((item) => item.setTitle("No bookmarks yet").setDisabled(true));
    }
    const groups = groupByFolder(bookmarks);
    for (const group of groups) {
      if (groups.length > 1) {
        menu.addItem((item) => item.setTitle(group.name).setIsLabel(true));
      }
      for (const bookmark of group.items) {
        menu.addItem((item) =>
          item
            .setTitle(bookmark.title || prettyUrl(bookmark.url))
            .setIcon("star")
            .onClick(() => void this.navigate(bookmark.url)),
        );
      }
    }
    if (bookmarks.length > 0) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("Open all in tabs")
          .setIcon("external-link")
          .onClick(() => this.openAllInTabs(bookmarks)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Remove all bookmarks")
          .setIcon("trash")
          .onClick(() => {
            this.plugin.settings.bookmarks = [];
            void this.plugin.saveSettings();
            this.renderStart();
            this.renderBookmarksBar();
            this.renderToolbar();
          }),
      );
    }
    if (event) {
      menu.showAtMouseEvent(event);
    } else {
      // Called from a command: open under the toolbar, where the star is.
      const box = this.toolbarEl.getBoundingClientRect();
      menu.showAtPosition({ x: box.right - 220, y: box.bottom + 4 });
    }
  }

  toggleBookmarksBar(): void {
    const next = !this.bookmarksBarShown();
    this.bookmarksBarVisible = next;
    this.renderBookmarksBar();
    this.notify(`${PLUGIN_NAME}: bookmarks bar ${next ? "shown" : "hidden"}.`);
  }

  private bookmarksBarShown(): boolean {
    if (this.bookmarksBarVisible !== null) return this.bookmarksBarVisible;
    return this.plugin.settings.bookmarks.length > 0;
  }

  /** The bar: folder chips, plus the root folder's bookmarks as buttons. */
  private renderBookmarksBar(): void {
    const bar = this.bookmarksBarEl;
    if (!bar) return;
    bar.empty();
    const show = this.bookmarksBarShown();
    bar.toggleClass("is-hidden", !show);
    if (!show) return;

    const bookmarks = this.plugin.settings.bookmarks;
    if (bookmarks.length === 0) {
      bar.createSpan({
        cls: "webbat-bm-empty",
        text: "No bookmarks yet. The star in the toolbar adds one.",
      });
      return;
    }

    const groups = groupByFolder(bookmarks);
    const root = groups.find((group) => group.name === ROOT_FOLDER);
    for (const bookmark of (root?.items ?? []).slice(0, 12)) {
      const chip = bar.createEl("button", {
        cls: "webbat-bm-item",
        attr: { type: "button", title: bookmark.title || bookmark.url },
      });
      const icon = chip.createSpan({ cls: "webbat-bm-icon" });
      setIcon(icon, "star");
      chip.createSpan({ cls: "webbat-bm-label", text: bookmark.title || prettyUrl(bookmark.url) });
      chip.addEventListener("click", (event) => {
        event.preventDefault();
        void this.navigate(bookmark.url);
      });
      chip.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        this.showBookmarkItemMenu(event, bookmark.url);
      });
    }

    for (const group of groups.filter((entry) => entry.name !== ROOT_FOLDER)) {
      const chip = bar.createEl("button", {
        cls: "webbat-bm-folder",
        attr: { type: "button", title: `${group.items.length} bookmark(s) in ${group.name}` },
      });
      const icon = chip.createSpan({ cls: "webbat-bm-icon" });
      setIcon(icon, "folder");
      chip.createSpan({ cls: "webbat-bm-label", text: group.name });
      chip.addEventListener("click", (event) => {
        event.preventDefault();
        this.showFolderMenu(group.name, event);
      });
    }
  }

  private showFolderMenu(folder: string, event: MouseEvent): void {
    const menu = new ObsidianMenu();
    const items = this.plugin.settings.bookmarks.filter(
      (bookmark) => normalizeFolder(bookmark.folder) === folder,
    );
    menu.addItem((item) => item.setTitle(folder).setIsLabel(true));
    if (items.length === 0) {
      menu.addItem((item) => item.setTitle("This folder is empty").setDisabled(true));
    }
    for (const bookmark of items) {
      menu.addItem((item) =>
        item
          .setTitle(bookmark.title || prettyUrl(bookmark.url))
          .setIcon("star")
          .onClick(() => void this.navigate(bookmark.url)),
      );
    }
    if (items.length > 1) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("Open all in tabs")
          .setIcon("external-link")
          .onClick(() => this.openAllInTabs(items)),
      );
    }
    menu.showAtMouseEvent(event);
  }

  private showBookmarkItemMenu(event: MouseEvent, url: string): void {
    const bookmark = this.plugin.settings.bookmarks.find((entry) => entry.url === url);
    if (!bookmark) return;
    const menu = new ObsidianMenu();
    menu.addItem((item) => item.setTitle("Open").setIcon("external-link").onClick(() => void this.navigate(url)));
    menu.addItem((item) =>
      item.setTitle("Open in private tab").setIcon("eye-off").onClick(() => void this.newPrivateTab(url)),
    );
    menu.addItem((item) =>
      item.setTitle("Copy link").setIcon("copy").onClick(() => void this.copyText(url)),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Remove bookmark")
        .setIcon("trash")
        .onClick(() => {
          this.plugin.settings.bookmarks = removeBookmark(this.plugin.settings.bookmarks, url);
          void this.plugin.saveSettings();
          this.renderStart();
          this.renderBookmarksBar();
          this.renderToolbar();
        }),
    );
    menu.showAtMouseEvent(event);
  }

  private openAllInTabs(bookmarks: Array<{ url: string }>): void {
    bookmarks.forEach((bookmark, index) => {
      void this.newTab(bookmark.url, index === 0);
    });
  }

  // ------------------------------------------------------ reading and a note

  showHistory(): void {
    new HistoryModal(this.app, this.plugin).open();
  }

  showSiteSettings(): void {
    const tab = this.activeTab();
    if (!tab || !tab.url || tab.url === START_URL) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return;
    }
    const host = hostKey(tab.url);
    if (!host) {
      this.notify(`${PLUGIN_NAME}: this page has no site to configure.`);
      return;
    }
    new SiteSettingsModal(this.app, {
      host,
      rules: this.plugin.rulesForUrl(tab.url),
      onSave: (rules: SiteRules) => {
        this.plugin.setSiteRules(host, rules);
        this.applyRulesToTabs();
      },
      onForget: () => {
        this.plugin.setSiteRules(host, { ...EMPTY_RULES });
        this.applyRulesToTabs();
      },
      style: this.plugin.siteStyleFor(host),
      onStyle: (style) => this.plugin.setSiteStyle(host, style),
    }).open();
  }

  toggleDark(): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) return;
    tab.dark = !tab.dark;
    host.setDark(tab.dark || this.plugin.settings.darkPages || this.plugin.rulesForUrl(tab.url).dark);
    this.renderTabs();
    this.notify(`${PLUGIN_NAME}: night mode ${tab.dark ? "on" : "off"} for this page.`);
  }

  toggleReader(): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open an article first.`);
      return;
    }
    host.reader(this.readerOptions());
  }

  /** Text size, column width, face, line height and the theme's colours. */
  private readerOptions(): {
    fontSize: number;
    width: number;
    background: string;
    color: string;
    link: string;
    fontFamily: string;
    lineHeight: number;
  } {
    const theme = readerTheme(this.plugin.settings.readerTheme);
    return {
      fontSize: this.plugin.settings.readerFontSize,
      width: this.plugin.settings.readerWidth,
      background: theme.background,
      color: theme.color,
      link: theme.link,
      fontFamily: readerFontFamily(this.plugin.settings.readerFont),
      lineHeight: this.plugin.settings.readerLineHeight,
    };
  }

  /**
   * Turn reader mode on by itself when the page looks like an article.
   *
   * The page answers two questions: is there an article element, and is there
   * enough text to be worth reading? Both have to be true.
   */
  private async maybeAutoReader(tab: Tab): Promise<void> {
    if (!this.plugin.settings.autoReader || tab.reader || tab.private) return;
    if (!/^https?:/i.test(tab.url)) return;
    const host = this.hosts.get(tab.id);
    if (!host) return;
    const check = await host.article();
    if (!check || !check.article || check.length < 500) return;
    if (tab.reader) return;
    host.reader(this.readerOptions());
    this.notify(`${PLUGIN_NAME}: reader mode turned on for this article.`);
  }

  // ------------------------------------------------- reading list and groups

  /** Save the page for later, or take it off the list again. */
  toggleReadingList(): void {
    const tab = this.activeTab();
    if (!tab || !tab.url || tab.url === START_URL || !/^https?:/i.test(tab.url)) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return;
    }
    const list = this.plugin.settings.readingList;
    if (inReadingList(list, tab.url)) {
      this.plugin.settings.readingList = removeFromReadingList(list, tab.url);
      this.notify(`${PLUGIN_NAME}: removed from the reading list.`);
    } else {
      this.plugin.settings.readingList = addToReadingList(list, { url: tab.url, title: tab.title });
      this.notify(`${PLUGIN_NAME}: saved to the reading list.`);
    }
    void this.plugin.saveSettings();
  }

  showReadingList(): void {
    new ReadingListModal(this.app, this.plugin, (url) => void this.navigate(url)).open();
  }

  showTabOverview(): void {
    new TabOverviewModal(this.app, {
      tabs: this.getTabs(),
      activeId: this.activeId,
      onActivate: (id) => this.activateTab(id),
      onClose: (id) => void this.closeTab(id),
    }).open();
  }

  showTabGroups(): void {
    new TabGroupsModal(this.app, this.plugin, {
      currentUrls: this.tabs
        .filter((tab) => !tab.private && tab.url && tab.url !== START_URL)
        .map((tab) => tab.url),
      onOpenGroup: (name) => void this.openTabGroup(name),
    }).open();
  }

  showShortcuts(): void {
    new ShortcutsModal(this.app).open();
  }

  // ------------------------------------------- mute, sleep, PDF and the tasks

  /** Mute or unmute one tab's audio. */
  toggleMute(id: string): void {
    const tab = this.tabs.find((item) => item.id === id);
    const host = tab ? this.hosts.get(id) : null;
    if (!tab || !host) return;
    tab.muted = host.setMuted(!tab.muted);
    if (!tab.muted) tab.audible = false;
    this.renderTabs();
    this.notify(`${PLUGIN_NAME}: ${tab.muted ? "muted" : "unmuted"} this tab.`);
  }

  /**
   * Put a background tab to sleep and keep its place in the strip.
   *
   * Chromium's own lifecycle state is used first: a frozen page keeps its
   * document, its scroll position and its form values, and only its timers
   * stop, which is what a browser does with a sleeping tab. When the engine
   * cannot freeze (the frame fallback, or a page whose DevTools channel is
   * taken), the page is unloaded instead and reloads when the tab is picked.
   */
  async sleepTab(id: string): Promise<void> {
    const tab = this.tabs.find((item) => item.id === id);
    if (!tab || tab.sleeping || tab.id === this.activeId) return;
    const host = this.hosts.get(id);
    if (host && !tab.private) {
      const frozen = await host.freeze();
      if (frozen) {
        host.setBounds(null);
        tab.sleeping = true;
        tab.frozen = true;
        tab.audible = false;
        tab.loading = false;
        this.renderTabs();
        this.queueSync();
        return;
      }
    }
    host?.destroy();
    this.hosts.delete(id);
    this.lastFilled.delete(id);
    this.lastRecordedUrl.delete(id);
    tab.sleeping = true;
    tab.frozen = false;
    tab.audible = false;
    tab.loading = false;
    this.renderTabs();
    this.queueSync();
  }

  /** Bring a sleeping tab back: thaw a frozen page, or load the address again. */
  private wakeTab(tab: Tab): void {
    const engine = this.plugin.engine;
    if (!engine) return;
    const frozenHost = this.hosts.get(tab.id);
    if (frozenHost && tab.frozen) {
      tab.frozen = false;
      tab.sleeping = false;
      void frozenHost.thaw();
      this.renderTabs();
      this.queueSync();
      return;
    }
    if (this.hosts.has(tab.id)) return;
    const rules = this.plugin.rulesForUrl(tab.url);
    const host = engine.createHost(tab.id, {
      ...this.plugin.hostOptions(tab.private),
      dark: tab.dark || rules.dark || this.plugin.settings.darkPages || this.vaultDark(),
      rules,
    });
    if (!host) return;
    host.attach(this.viewportEl);
    host.setZoom(tab.zoom);
    this.hosts.set(tab.id, host);
    tab.sleeping = false;
    tab.loading = true;
    if (tab.url && tab.url !== START_URL) host.load(tab.url);
    this.renderTabs();
    this.queueSync();
  }

  /** Called once a minute: sleep the tabs the setting says are idle. */
  sleepIdleTabs(): void {
    const minutes = this.plugin.settings.sleepMinutes;
    if (!minutes || minutes <= 0) return;
    const ids = sleepCandidates(this.tabs, this.activeId, Date.now(), minutes);
    for (const id of ids) this.sleepTab(id);
  }

  /**
   * The print preview: the page, the paper, the range, then a PDF in the vault.
   *
   * Chrome shows a preview before it prints; a pane cannot show the system
   * dialog, so it shows its own. The image is the visible page fitted into the
   * chosen paper; the PDF that Save writes is Chromium's own print of the live
   * page, and the modal says so.
   */
  async showPrintPreview(): Promise<void> {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return;
    }
    const preview = (await host.capture()) ?? "";
    // One print of the page tells the preview how many pages it has, so a
    // range like "2-3" can be checked before the real print.
    const probe = await host.printToPDF({});
    const pageCount = countPdfPages(probe) || 1;
    new PrintPreviewModal(this.app, {
      title: tab.title || prettyUrl(tab.url),
      previewPng: preview,
      pageCount,
      initial: this.plugin.settings.printOptions,
      onSave: (options) => {
        this.plugin.settings.printOptions = options;
        void this.plugin.saveSettings();
        void this.savePdf(options);
      },
    }).open();
  }

  /** Chromium's print-to-PDF, written into the vault as a real PDF. */
  async savePdf(options?: PrintOptions): Promise<string | null> {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return null;
    }
    const chosen = options ? normalizePrintOptions(options) : null;
    const data = await host.printToPDF(
      chosen
        ? {
            pageRanges: chosen.pageRanges,
            pageSize: chosen.paper,
            landscape: chosen.orientation === "landscape",
            margins: chosen.margins,
            scale: chosen.scale,
            printBackground: chosen.background,
          }
        : undefined,
    );
    if (!data) {
      this.notify(`${PLUGIN_NAME}: this engine could not print the page.`);
      return null;
    }
    const folder = this.plugin.settings.captureFolder;
    await this.ensureFolder(folder);
    const label = sanitizeFilename(hostKey(tab.url) || "page");
    const stamp = dateStamp(new Date());
    const base = normalizePath(folder ? `${folder}/${stamp} ${label}` : `${stamp} ${label}`);
    let path = `${base}.pdf`;
    for (let index = 2; this.app.vault.getAbstractFileByPath(path); index++) {
      path = `${base} ${index}.pdf`;
    }
    const file = await this.app.vault.createBinary(path, base64Bytes(data));
    this.notify(`${PLUGIN_NAME}: saved the page as ${file.path}`);
    return file.path;
  }

  /** Per-tab process id, memory and CPU, as Electron reports them. */
  showTaskManager(): void {
    const metrics = this.plugin.engine?.metrics() ?? [];
    const byHost = new Map(metrics.map((row) => [row.hostId, row]));
    const rows: TaskRow[] = this.tabs.map((tab) => {
      const metric = byHost.get(tab.id);
      return {
        id: tab.id,
        title: tab.title,
        url: tab.url,
        pid: metric?.pid ?? 0,
        memory: metric?.memory ?? 0,
        cpu: metric?.cpu ?? 0,
        sleeping: tab.sleeping,
        active: tab.id === this.activeId,
      };
    });
    new TaskManagerModal(
      this.app,
      rows,
      (id) => this.sleepTab(id),
      (id) => this.endProcess(id),
    ).open();
  }

  showBookmarksManager(): void {
    new BookmarksModal(this.app, this.plugin, (url) => void this.navigate(url)).open();
  }

  showTabSearch(): void {
    this.showTabOverview();
  }


  /**
   * Switch to a saved group: the unpinned tabs make way for the group's pages.
   * Pinned tabs stay, as they do in Safari.
   */
  async openTabGroup(name: string): Promise<void> {
    const group = findTabGroup(this.plugin.settings.tabGroups, name);
    if (!group || group.urls.length === 0) {
      this.notify(`${PLUGIN_NAME}: that group is empty.`);
      return;
    }
    const others = this.tabs.filter((tab) => !tab.pinned);
    const landing = others[0] ?? null;
    for (const tab of others.slice(1)) await this.closeTab(tab.id);
    if (landing) {
      this.activateTab(landing.id);
      await this.navigate(group.urls[0]);
    } else {
      await this.newTab(group.urls[0], true);
    }
    for (const url of group.urls.slice(1)) await this.newTab(url, false);
    this.notify(`${PLUGIN_NAME}: opened the group "${group.name}" (${group.urls.length} pages).`);
  }

  /** Push the site's rules and the current night-mode state to every page. */
  applyRulesToTabs(): void {
    for (const tab of this.tabs) {
      const host = this.hosts.get(tab.id);
      if (!host) continue;
      const rules = this.plugin.rulesForUrl(tab.url);
      host.setRules(rules);
      host.setDark(tab.dark || this.plugin.settings.darkPages || rules.dark || this.vaultDark());
      this.applySiteStyle(tab);
    }
  }

  /** Put every tab's custom stylesheet back. */
  applySiteStyles(): void {
    for (const tab of this.tabs) this.applySiteStyle(tab);
  }

  /** One tab's font and colour overrides, as a stylesheet the engine inserts. */
  private applySiteStyle(tab: Tab): void {
    const host = this.hosts.get(tab.id);
    if (!host) return;
    if (!/^https?:/i.test(tab.url)) {
      host.setStyle("");
      return;
    }
    host.setStyle(siteStyleCss(this.plugin.siteStyleFor(tab.url)));
  }

  async capturePage(): Promise<string | null> {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return null;
    }
    const png = await host.capture();
    if (!png) {
      this.notify(`${PLUGIN_NAME}: this engine could not capture the page.`);
      return null;
    }
    const folder = this.plugin.settings.captureFolder;
    await this.ensureFolder(folder);
    const label = sanitizeFilename(hostKey(tab.url) || "page");
    const stamp = dateStamp(new Date());
    const base = normalizePath(folder ? `${folder}/${stamp} ${label}` : `${stamp} ${label}`);
    // Captures are images, not notes, so the clip helper's .md counter does not
    // apply here: number the file before its extension instead.
    let path = `${base}.png`;
    for (let index = 2; this.app.vault.getAbstractFileByPath(path); index++) {
      path = `${base} ${index}.png`;
    }
    const file = await this.app.vault.createBinary(path, base64Bytes(png));
    this.notify(`${PLUGIN_NAME}: screenshot saved to ${file.path}`);
    return file.path;
  }

  async copyPageMarkdown(): Promise<void> {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return;
    }
    const snapshot = await host.snapshot();
    if (!snapshot || !snapshot.html) {
      this.notify(`${PLUGIN_NAME}: this page could not be read as Markdown.`);
      return;
    }
    const markdown = `${htmlToMarkdown(snapshot.html).trim()}\n`;
    await navigator.clipboard.writeText(markdown);
    this.notify(`${PLUGIN_NAME}: ${markdown.length.toLocaleString()} characters of Markdown copied.`);
  }

  // ---------------------------------------------------------- page menu

  private showPageMenu(target: ContextTarget): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) return;
    const menu = new ObsidianMenu();
    let any = false;

    if (target.linkUrl) {
      any = true;
      menu.addItem((item) =>
        item
          .setTitle("Open link in new tab")
          .setIcon("external-link")
          .onClick(() => void this.newTab(target.linkUrl, true)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Open link in background tab")
          .setIcon("plus")
          .onClick(() => void this.openBackgroundTab(target.linkUrl)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Open link in private tab")
          .setIcon("eye-off")
          .onClick(() => void this.newPrivateTab(target.linkUrl)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Copy link")
          .setIcon("copy")
          .onClick(() => void this.copyText(target.linkUrl)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Save link")
          .setIcon("download")
          .onClick(() => host.downloadUrl(target.linkUrl)),
      );
      menu.addSeparator();
    }

    if (target.mediaUrl) {
      any = true;
      menu.addItem((item) =>
        item
          .setTitle("Open image in new tab")
          .setIcon("image")
          .onClick(() => void this.newTab(target.mediaUrl, true)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Copy image address")
          .setIcon("copy")
          .onClick(() => void this.copyText(target.mediaUrl)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Save image")
          .setIcon("download")
          .onClick(() => host.downloadUrl(target.mediaUrl)),
      );
      menu.addSeparator();
    }

    if (target.selectionText) {
      any = true;
      menu.addItem((item) =>
        item
          .setTitle("Copy selection")
          .setIcon("copy")
          .onClick(() => void this.copyText(target.selectionText)),
      );
      menu.addItem((item) =>
        item
          .setTitle(`Search the web for "${trimForMenu(target.selectionText)}"`)
          .setIcon("search")
          .onClick(() =>
            void this.navigate(buildSearchUrl(target.selectionText, this.searchTemplate())),
          ),
      );
      menu.addItem((item) =>
        item
          .setTitle("Clip selection to note")
          .setIcon("scissors")
          .onClick(() => void this.clip("selection", true)),
      );
      menu.addSeparator();
    }

    if (!any) {
      menu.addItem((item) =>
        item.setTitle("Back").setIcon("arrow-left").setDisabled(!tab.canGoBack).onClick(() => this.back()),
      );
      menu.addItem((item) =>
        item
          .setTitle("Forward")
          .setIcon("arrow-right")
          .setDisabled(!tab.canGoForward)
          .onClick(() => this.forward()),
      );
      menu.addItem((item) => item.setTitle("Reload").setIcon("rotate-cw").onClick(() => this.reload()));
      menu.addSeparator();
    }

    menu.addItem((item) =>
      item.setTitle("View page source").setIcon("code").onClick(async () => {
        const source = await host.source();
        if (!source) {
          this.notify(`${PLUGIN_NAME}: this engine could not read the page source.`);
          return;
        }
        new SourceModal(this.app, tab.url, source).open();
      }),
    );
    menu.addItem((item) =>
      item
        .setTitle("Save page as Markdown note")
        .setIcon("file-text")
        .onClick(() => void this.clip("page", true)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Save page as an HTML file")
        .setIcon("save")
        .onClick(() => void this.savePageHtml()),
    );
    menu.addItem((item) =>
      item.setTitle("Print this page").setIcon("printer").onClick(() => this.printPage()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Capture the whole page")
        .setIcon("camera")
        .onClick(() => void this.captureFullPage()),
    );
    menu.addItem((item) =>
      item
        .setTitle(tab.listening ? "Stop reading this page" : "Listen to this page")
        .setIcon(tab.listening ? "volume-x" : "volume-2")
        .onClick(() => this.toggleListen()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Night mode for this page")
        .setIcon("moon")
        .setChecked(tab.dark)
        .onClick(() => this.toggleDark()),
    );
    menu.addItem((item) =>
      item.setTitle("Site settings for this host").setIcon("settings").onClick(() => this.showSiteSettings()),
    );
    if (this.plugin.settings.devTools) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("Inspect")
          .setIcon("terminal")
          .onClick(() => {
            const tab = this.activeTab();
            if (tab && this.plugin.openDevTools(tab.id)) return;
            this.notify(
              `${PLUGIN_NAME}: DevTools could not open here. Click the page, then press Ctrl+Shift+I (Cmd+Alt+I on macOS).`,
            );
          }),
      );
    }

    // The engine reports page coordinates; the menu needs window coordinates.
    const box = this.viewportEl.getBoundingClientRect();
    menu.showAtPosition({ x: box.left + target.x, y: box.top + target.y });
  }

  private async copyText(text: string): Promise<void> {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    this.notify(`${PLUGIN_NAME}: copied.`);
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
    menu.addItem((item) =>
      item
        .setTitle("Show or hide the bookmarks bar")
        .setIcon("panel-top")
        .onClick(() => this.toggleBookmarksBar()),
    );
    menu.addItem((item) => item.setTitle("History").setIcon("history").onClick(() => this.showHistory()));
    menu.addItem((item) => item.setTitle("Downloads").setIcon("download").onClick(() => this.showDownloads()));
    menu.addItem((item) =>
      item.setTitle("Save this page as PDF").setIcon("file-down").onClick(() => void this.savePdf()),
    );
    menu.addItem((item) =>
      item.setTitle("Bookmark manager").setIcon("bookmark").onClick(() => this.showBookmarksManager()),
    );
    menu.addItem((item) =>
      item.setTitle("Task manager").setIcon("activity").onClick(() => this.showTaskManager()),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Save to the reading list")
        .setIcon("bookmark-plus")
        .setChecked(inReadingList(this.plugin.settings.readingList, this.activeTab()?.url ?? ""))
        .onClick(() => this.toggleReadingList()),
    );
    menu.addItem((item) =>
      item.setTitle("Reading list").setIcon("book-open").onClick(() => this.showReadingList()),
    );
    menu.addItem((item) =>
      item.setTitle("Tab overview").setIcon("layout-grid").onClick(() => this.showTabOverview()),
    );
    menu.addItem((item) =>
      item.setTitle("Tab groups").setIcon("folder").onClick(() => this.showTabGroups()),
    );
    menu.addItem((item) =>
      item.setTitle("Keyboard shortcuts").setIcon("keyboard").onClick(() => this.showShortcuts()),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Night mode for this page")
        .setIcon("moon")
        .setChecked(!!this.activeTab()?.dark)
        .onClick(() => this.toggleDark()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Reader mode")
        .setIcon("book-open")
        .setChecked(!!this.activeTab()?.reader)
        .onClick(() => this.toggleReader()),
    );
    menu.addItem((item) =>
      item.setTitle("Site settings for this host").setIcon("settings").onClick(() => this.showSiteSettings()),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("Capture this page").setIcon("camera").onClick(() => void this.capturePage()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Capture the whole page")
        .setIcon("camera")
        .onClick(() => void this.captureFullPage()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Copy page text as Markdown")
        .setIcon("clipboard")
        .onClick(() => void this.copyPageMarkdown()),
    );
    menu.addItem((item) =>
      item.setTitle("Print this page").setIcon("printer").onClick(() => this.printPage()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Save page as an HTML file")
        .setIcon("save")
        .onClick(() => void this.savePageHtml()),
    );
    menu.addItem((item) =>
      item
        .setTitle(this.activeTab()?.listening ? "Stop reading this page" : "Listen to this page")
        .setIcon("volume-2")
        .onClick(() => this.toggleListen()),
    );
    menu.addItem((item) =>
      item.setTitle("Import a bookmarks file").setIcon("upload").onClick(() => this.showImportBookmarks()),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("New private tab").setIcon("eye-off").onClick(() => void this.newPrivateTab()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Restore closed tab")
        .setIcon("history")
        .onClick(() => void this.restoreClosedTab()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Reopen last session")
        .setIcon("rotate-ccw")
        .onClick(() => void this.reopenSession()),
    );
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
        this.notify(`${PLUGIN_NAME}: URL copied.`);
      }),
    );
    if (this.plugin.settings.devTools) {
      menu.addItem((item) =>
        item
          .setTitle("Open DevTools for this tab")
          .setIcon("terminal")
          .onClick(() =>
            this.notify(
              `${PLUGIN_NAME}: DevTools open inside the page with Ctrl+Shift+I when the setting is on.`,
            ),
          ),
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
    if (
      event.type === "download" ||
      event.type === "permission" ||
      event.type === "download-dir" ||
      // The plugin answers permission questions and offers to save logins.
      event.type === "permission-ask" ||
      // A download question is answered by the plugin, which owns the vault path.
      event.type === "download-ask" ||
      event.type === "login-captured"
    ) {
      return;
    }
    const tab = this.tabs.find((item) => item.id === event.hostId);
    if (!tab) return;

    switch (event.type) {
      case "loading-start":
        tab.loading = true;
        tab.error = null;
        break;
      case "loading-stop":
        tab.loading = false;
        // A new document starts with its own font sizes, so the text zoom is
        // put back after every load rather than once per tab.
        this.hosts.get(tab.id)?.setTextZoom(clampTextZoom(this.plugin.settings.textZoom));
        this.recordHistory(tab);
        void this.fillSavedLogin(tab);
        // An injected stylesheet lives with the page, so it is put back after
        // every load rather than once per tab.
        this.applySiteStyle(tab);
        void this.maybeAutoReader(tab);
        break;
      case "navigated":
        tab.url = event.url === "about:blank" ? START_URL : event.url;
        tab.canGoBack = event.canGoBack;
        tab.canGoForward = event.canGoForward;
        tab.error = null;
        tab.loading = true;
        tab.reader = false;
        // A page on a host with a saved zoom opens at that zoom.
        const savedZoom = this.plugin.siteZoom(tab.url);
        if (savedZoom && Math.abs(savedZoom - tab.zoom) > 0.001) {
          const pageHost = this.hosts.get(tab.id);
          if (pageHost) tab.zoom = pageHost.setZoom(savedZoom);
        }
        this.recordHistory(tab);
        break;
      case "title":
        tab.title = event.title;
        break;
      case "favicon":
        tab.favicon = event.dataUrl;
        break;
      case "find":
        this.findCountEl.setText(formatFindCount(event.matches, event.active));
        return;
      case "failed":
        tab.loading = false;
        // -3 is an abort, which is what a replaced or stopped navigation
        // reports. It says nothing about the page now loading, so it must not
        // wipe a real failure that arrived first.
        if (event.code !== -3) {
          tab.error = `${PLUGIN_NAME}: ${event.description || "the page did not load"} (${event.code}) ${prettyUrl(event.url)}`;
        }
        break;
      case "blocked":
        this.notify(`${PLUGIN_NAME}: blocked a navigation. ${event.reason}`);
        break;
      case "popup": {
        // window.open and target=_blank become a real tab of this pane. With
        // the question on, the tab waits for an answer first.
        const url = event.url;
        if (!this.plugin.settings.askPopups) {
          void this.newTab(url, true);
          return;
        }
        new AskModal(this.app, {
          title: `${PLUGIN_NAME}: allow this popup?`,
          body: `The page asked to open ${prettyUrl(url)}. Opening it here adds one tab of this pane; nothing else happens.`,
          detail: url,
          confirmText: "Open it",
          cancelText: "Block it",
          onConfirm: () => void this.newTab(url, true),
        }).open();
        return;
      }
      case "media":
        tab.mediaPlaying = event.playing;
        this.renderToolbar();
        return;
      case "popup-blocked":
        this.notify(
          `${PLUGIN_NAME}: blocked a popup${event.url ? ` (${prettyUrl(event.url)})` : ""}. Only http and https pages open in a tab.`,
        );
        return;
      case "crashed":
        tab.loading = false;
        // A crash we asked for from the task manager keeps that message: it
        // says why the page stopped, which the generic one cannot.
        if (!/process was ended/.test(tab.error ?? "")) {
          tab.error = `${PLUGIN_NAME}: this tab's page crashed (${event.reason}). Reload to try again.`;
        }
        break;
      case "zoom":
        tab.zoom = event.zoom;
        break;
      case "audible":
        tab.audible = event.audible;
        this.renderTabs();
        return;
      case "fullscreen":
        this.setPageFullscreen(event.on ? tab.id : null);
        return;
      case "dark":
        tab.dark = event.on;
        this.renderTabs();
        return;
      case "reader":
        tab.reader = event.on;
        this.renderTabs();
        this.notify(`${PLUGIN_NAME}: reader mode ${event.on ? "on" : "off"}.`);
        return;
      case "context-menu":
        this.activateTab(tab.id);
        this.showPageMenu(event.target);
        return;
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

  /** The page asked for full screen; give it the whole Obsidian window. */
  private setPageFullscreen(hostId: string | null): void {
    this.fullscreenTab = hostId;
    if (hostId && !this.notedFullscreen) {
      this.notedFullscreen = true;
      this.notify(
        `${PLUGIN_NAME}: the page is full screen inside the Obsidian window. Press Esc in the page to leave it.`,
        8000,
      );
    }
    this.queueSync();
  }

  /** Put a remembered login into the page's form, once per page load. */
  private async fillSavedLogin(tab: Tab): Promise<void> {
    if (tab.private) return;
    const login = this.plugin.loginFor(tab.url);
    const host = this.hosts.get(tab.id);
    if (!login || !host) return;
    const key = `${tab.id}:${tab.url}`;
    if (this.lastFilled.get(tab.id) === key) return;
    this.lastFilled.set(tab.id, key);
    // The password is decrypted only when it is about to be typed, so it is
    // never held in the data file in the clear.
    const password = await this.plugin.loginPassword(login);
    if (!password) return;
    host.fillLogin(login.username, password);
  }

  private recordHistory(tab: Tab): void {
    // A private tab leaves no trace: no history row, and no last-visited page.
    if (tab.private) return;
    const url = tab.url;
    if (!url || url === START_URL) return;
    const previous = this.lastRecordedUrl.get(tab.id);
    if (previous === url) return;
    this.lastRecordedUrl.set(tab.id, url);
    this.plugin.recordVisit(url, tab.title || url);
  }

  // ---------------------------------------------------------- text and pinch

  /** Text-only zoom on every open page: the words grow, the width does not. */
  applyTextZoom(percent = clampTextZoom(this.plugin.settings.textZoom)): void {
    for (const tab of this.tabs) this.hosts.get(tab.id)?.setTextZoom(percent);
  }

  textZoomStep(direction: 1 | -1): void {
    const next = nextTextZoom(this.plugin.settings.textZoom, direction);
    this.plugin.settings.textZoom = next;
    void this.plugin.saveSettings();
    this.applyTextZoom(next);
    this.notify(`${PLUGIN_NAME}: text ${next}%`);
  }

  resetTextZoom(): void {
    this.plugin.settings.textZoom = 100;
    void this.plugin.saveSettings();
    this.applyTextZoom(100);
    this.notify(`${PLUGIN_NAME}: text 100%`);
  }

  /** Pinch zoom keeps the layout: Chromium scales the visual viewport only. */
  pinchStep(direction: 1 | -1): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!host) return;
    this.pinchScale = host.setPinch(nextPageScale(this.pinchScale, direction));
    this.notify(`${PLUGIN_NAME}: pinch zoom ${Math.round(this.pinchScale * 100)}%`);
  }

  resetPinch(): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!host) return;
    this.pinchScale = host.setPinch(1);
    this.notify(`${PLUGIN_NAME}: pinch zoom 100%`);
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
      this.bodyObserver = new MutationObserver(() => {
        if (this.plugin.settings.followObsidianTheme) this.applyRulesToTabs();
        this.syncBounds();
      });
      // The theme is a class on Obsidian's body, so the class is watched as well
      // as the children: a theme change is the only time night mode moves.
      this.bodyObserver.observe(document.body, {
        childList: true,
        attributes: true,
        attributeFilter: ["class"],
      });
    }
  }

  /**
   * A short message inside the pane, under the tab strip, not over it and not
   * over the page. The page moves down while the message is there, because the
   * page is a native view that would otherwise sit on top of it.
   */
  notify(message: string, ms = 4500): void {
    const bar = this.toastBarEl;
    if (!bar) return;
    bar.setText(message);
    bar.removeClass("is-hidden");
    this.syncBounds();
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastTimer = null;
      bar.addClass("is-hidden");
      bar.empty();
      this.syncBounds();
    }, ms);
  }

  private queueSync(): void {
    window.requestAnimationFrame(() => this.syncBounds());
  }

  private isObscured(): boolean {
    // Obsidian menus and modals live above the leaf; the native page cannot be
    // layered under them, so the page steps aside instead of covering them.
    // A menu or modal that has closed can stay in the DOM for a frame, and a
    // hidden one must not keep the page out of sight.
    const covers = Array.from(document.querySelectorAll(".modal-container .modal, .menu"));
    return covers.some((element) => this.isShown(element as HTMLElement));
  }

  /** True when an element still takes space on the screen. */
  private isShown(element: HTMLElement): boolean {
    if (!element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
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
    const fullscreen = !!tab && this.fullscreenTab === tab.id && showPage && !this.isObscured();
    // A page in full screen takes the whole window, not the screen: Obsidian
    // owns the window, and the plugin cannot leave it from the renderer.
    const pageRect: Rect = fullscreen
      ? { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }
      : { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    const target: Rect | null = tab && showPage && (fullscreen || visible) ? pageRect : null;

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
    const snapshot = this.tabs.map((tab) => ({
      url: tab.url,
      pinned: tab.pinned,
      private: tab.private,
      dark: tab.dark,
    }));
    const activeIndex = Math.max(0, this.tabs.findIndex((tab) => tab.id === this.activeId));
    this.destroyHosts();
    this.tabs.splice(0, this.tabs.length);
    this.tabRefs.clear();
    this.activeId = null;
    this.fullscreenTab = null;
    this.restored = true;
    snapshot.forEach((tab, index) => {
      void this.newTab(tab.url, index === activeIndex, tab);
    });
  }

  // ---------------------------------------------------------------- profiles

  /** The toolbar picker: the profiles, then a new one. */
  showProfilePicker(): void {
    const menu = new ObsidianMenu();
    for (const profile of this.plugin.settings.profiles) {
      const current = profile.id === this.plugin.settings.activeProfile;
      menu.addItem((item) =>
        item
          .setTitle(current ? `${profile.name} (in use)` : profile.name)
          .setChecked(current)
          .onClick(() => void this.plugin.setProfile(profile.id)),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("New profile…")
        .setIcon("plus")
        .onClick(() => this.promptNewProfile()),
    );
    const rect = this.profileEl?.getBoundingClientRect();
    if (rect) menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
    else menu.showAtMouseEvent(new MouseEvent("click"));
  }

  private promptNewProfile(): void {
    const modal = new Modal(this.app);
    modal.titleEl.setText("New profile");
    const body = modal.contentEl.createDiv({ cls: "webbat-profile-new" });
    body.createEl("p", {
      text: "A profile keeps its own cookies, site storage and history. The pane's tabs close and the new profile starts empty.",
    });
    const input = body.createEl("input", {
      type: "text",
      attr: { placeholder: "Work", "aria-label": "Profile name" },
    });
    const create = (): void => {
      const name = input.value.trim();
      if (!name) return;
      modal.close();
      void (async () => {
        const profile = makeProfile(name, this.plugin.settings.profiles);
        this.plugin.settings.profiles = [...this.plugin.settings.profiles, profile];
        await this.plugin.saveSettings();
        await this.plugin.setProfile(profile.id);
      })();
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        create();
      }
    });
    const buttons = body.createDiv({ cls: "webbat-modal-buttons" });
    const add = buttons.createEl("button", { cls: "mod-cta", text: "Create", attr: { type: "button" } });
    add.addEventListener("click", create);
    const cancel = buttons.createEl("button", { text: "Cancel", attr: { type: "button" } });
    cancel.addEventListener("click", () => modal.close());
    modal.open();
    input.focus();
  }

  /** A profile switch starts a new engine, so the old tabs cannot be kept. */
  resetForProfile(): void {
    for (const tab of this.tabs) this.tabRefs.delete(tab.id);
    this.tabs.splice(0, this.tabs.length);
    this.hosts.clear();
    this.activeId = null;
    this.pinchScale = 1;
    this.clearSiteSearch();
    this.renderTabs();
    void this.newTab();
  }

  // -------------------------------------------------------------------- pdf

  /** Open a PDF that is already in the vault, in WebBat's viewer. */
  showPdf(path: string): void {
    const clean = path.replace(/^\/+/, "");
    new PdfViewerModal(this.app, { path: clean, title: clean.split("/").pop() ?? clean }).open();
  }

  /** Fetch a PDF address and keep it in the vault, then show it. */
  private async openPdfUrl(url: string): Promise<boolean> {
    try {
      const response = await requestUrl({ url, method: "GET", throw: false });
      if (response.status !== 200) return false;
      const folder = (this.plugin.settings.downloadFolder || "").replace(/^\/+|\/+$/g, "");
      let name = "document.pdf";
      try {
        name = decodeURIComponent(new URL(url).pathname.split("/").pop() || name);
      } catch {
        /* keep the fallback name */
      }
      if (!/\.pdf$/i.test(name)) name = `${sanitizeFilename(name)}.pdf`;
      if (folder) await this.app.vault.adapter.mkdir(folder).catch(() => undefined);
      const path = normalizePath(folder ? `${folder}/${name}` : name);
      await this.app.vault.adapter.writeBinary(path, response.arrayBuffer);
      this.showPdf(path);
      return true;
    } catch {
      // A PDF that cannot be fetched here (a login, a local file) still opens:
      // the pane falls back to Chromium's own viewer for it.
      return false;
    }
  }

  /** Pick a PDF from this vault for the viewer. */
  showPdfPicker(): void {
    const files = this.app.vault.getFiles().filter((file: TFile) => /\.pdf$/i.test(file.path));
    if (files.length === 0) {
      this.notify(`${PLUGIN_NAME}: this vault has no PDF.`);
      return;
    }
    const modal = new (class extends FuzzySuggestModal<TFile> {
      constructor(app: App, private readonly pick: (file: TFile) => void) {
        super(app);
      }
      getItems(): TFile[] {
        return files;
      }
      getItemText(file: TFile): string {
        return file.path;
      }
      onChooseItem(file: TFile): void {
        this.pick(file);
      }
    })(this.app, (file) => this.showPdf(file.path));
    modal.setPlaceholder("Open a PDF from this vault");
    modal.open();
  }

  // ------------------------------------------------- 0.5.0 pane actions

  /** Open a link without taking the pane away from the page being read. */
  async openBackgroundTab(url: string): Promise<void> {
    const tab = await this.newTab(url, false);
    if (tab) this.notify(`${PLUGIN_NAME}: opened ${prettyUrl(url)} in a background tab.`);
  }

  /** Close every tab but this one. Pinned tabs stay, as in Chrome. */
  async closeOtherTabs(): Promise<void> {
    const keep = new Set(this.tabs.filter((tab) => tab.pinned || tab.id === this.activeId).map((tab) => tab.id));
    const doomed = this.tabs.filter((tab) => !keep.has(tab.id)).map((tab) => tab.id);
    if (doomed.length === 0) {
      this.notify(`${PLUGIN_NAME}: there is no other tab to close.`);
      return;
    }
    for (const id of doomed) await this.closeTab(id);
    const pinned = this.tabs.filter((tab) => tab.pinned).length;
    this.notify(
      `${PLUGIN_NAME}: closed ${doomed.length} other tab(s)${pinned > 0 ? `; ${pinned} pinned stayed` : ""}.`,
    );
  }

  /** Electron's print call: the system dialog, which the pane cannot draw itself. */
  printPage(): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return;
    }
    if (!host.print()) {
      this.notify(`${PLUGIN_NAME}: this engine could not open the print dialog.`);
    }
  }

  /** Chromium's own page save, into one HTML file in the vault. */
  async savePageHtml(): Promise<string | null> {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return null;
    }
    const folder = this.plugin.settings.clipFolder;
    await this.ensureFolder(folder);
    const label = sanitizeFilename(hostKey(tab.url) || "page");
    const stamp = dateStamp(new Date());
    const base = normalizePath(folder ? `${folder}/${stamp} ${label}` : `${stamp} ${label}`);
    let path = `${base}.html`;
    for (let index = 2; this.app.vault.getAbstractFileByPath(path); index++) {
      path = `${base} ${index}.html`;
    }
    const absolute = this.plugin.vaultAbsolutePath(path);
    if (!absolute) {
      this.notify(`${PLUGIN_NAME}: this vault has no folder on disk, so the page could not be saved.`);
      return null;
    }
    const ok = await host.savePage(absolute);
    if (!ok) {
      this.notify(`${PLUGIN_NAME}: this engine could not save the page.`);
      return null;
    }
    // The file is written by Chromium, so the vault index learns about it here.
    await this.app.vault.adapter.stat(normalizePath(folder)).catch(() => undefined);
    this.notify(`${PLUGIN_NAME}: saved the page as ${path}`);
    return path;
  }

  /** Read the page aloud, or stop reading it. */
  toggleListen(): void {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return;
    }
    if (tab.listening) {
      host.stopSpeak();
      tab.listening = false;
      this.renderToolbar();
      this.notify(`${PLUGIN_NAME}: stopped reading the page.`);
      return;
    }
    void this.startListening(tab, host);
  }

  private async startListening(tab: Tab, host: PageHost): Promise<void> {
    const snapshot = await host.snapshot();
    const text = snapshot
      ? (snapshot.selection.trim() || htmlToMarkdown(snapshot.html)).replace(/[#*_>`\[\]()]/g, " ").replace(/\s+/g, " ").trim()
      : "";
    if (text.length < 40) {
      this.notify(`${PLUGIN_NAME}: this page has no text to read aloud.`);
      return;
    }
    host.speak(text);
    tab.listening = true;
    this.renderToolbar();
    this.notify(`${PLUGIN_NAME}: reading this page aloud. The same command stops it.`);
  }

  /**
   * A screenshot of the whole page: scroll one screenful at a time, capture
   * each, then draw them into one canvas. The tail is cropped so the last
   * screenful does not repeat what the one before it already showed.
   */
  async captureFullPage(): Promise<string | null> {
    const tab = this.activeTab();
    const host = tab ? this.hosts.get(tab.id) : null;
    if (!tab || !host) {
      this.notify(`${PLUGIN_NAME}: open a page first.`);
      return null;
    }
    // A modal or a menu hides the page, and a hidden page captures as empty.
    // Give the pane its rectangle back before the first screenful.
    this.queueSync();
    await new Promise((resolve) => window.setTimeout(resolve, 250));
    // A dialog can leave the native view without a rectangle for a moment, and
    // a hidden page captures as an empty image: wait for the box to come back.
    for (let wait = 0; wait < 20; wait += 1) {
      const box = this.viewportEl.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) break;
      this.queueSync();
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    const size = (await host.pageSize()) ?? (await host.pageSize());
    if (!size) {
      this.notify(`${PLUGIN_NAME}: this engine could not measure the page.`);
      return null;
    }
    const viewport = size.viewport || this.viewportEl.clientHeight || 800;
    const step = Math.max(200, viewport - 4);
    const shots: string[] = [];
    for (let y = 0; y < size.height && shots.length < 60; y += step) {
      host.scrollTo(y);
      await new Promise((resolve) => window.setTimeout(resolve, 220));
      let png = await host.capture();
      // A screenful that comes back empty is worth one more try: the page may
      // still be painting after the scroll.
      if (!png) {
        await new Promise((resolve) => window.setTimeout(resolve, 350));
        png = await host.capture();
      }
      if (png) shots.push(png);
    }
    host.scrollTo(0);
    if (shots.length === 0) {
      this.notify(`${PLUGIN_NAME}: this engine could not capture the page.`);
      return null;
    }
    const stitched = await stitchShots(shots, viewport, size.height, step);
    if (!stitched) {
      this.notify(`${PLUGIN_NAME}: the screenfuls could not be stitched into one image.`);
      return null;
    }
    const folder = this.plugin.settings.captureFolder;
    await this.ensureFolder(folder);
    const label = sanitizeFilename(hostKey(tab.url) || "page");
    const stamp = dateStamp(new Date());
    const base = normalizePath(folder ? `${folder}/${stamp} ${label} full` : `${stamp} ${label} full`);
    let path = `${base}.png`;
    for (let index = 2; this.app.vault.getAbstractFileByPath(path); index++) {
      path = `${base} ${index}.png`;
    }
    const file = await this.app.vault.createBinary(path, base64Bytes(stitched));
    this.notify(`${PLUGIN_NAME}: whole page saved to ${file.path} (${shots.length} screenfuls).`);
    return file.path;
  }

  /** A browser's exported bookmarks file, merged into this vault's list. */
  showImportBookmarks(): void {
    new ImportBookmarksModal(this.app, {
      onImport: (html) => {
        const imported = parseBookmarksHtml(html);
        const merged = mergeBookmarks(this.plugin.settings.bookmarks, imported);
        this.plugin.settings.bookmarks = merged.bookmarks;
        void this.plugin.saveSettings();
        this.notify(
          `${PLUGIN_NAME}: imported ${merged.added} bookmark(s); ${merged.skipped} were already there or not readable.`,
        );
        this.renderStart();
        this.renderBookmarksBar();
        this.renderToolbar();
      },
    }).open();
  }

  /** End one tab's renderer, leaving the tab in place with a reload offer. */
  endProcess(id: string): void {
    const tab = this.tabs.find((item) => item.id === id);
    const host = tab ? this.hosts.get(id) : null;
    if (!tab || !host) return;
    host.crash();
    tab.loading = false;
    tab.mediaPlaying = false;
    tab.error = `${PLUGIN_NAME}: this tab's process was ended from the task manager.`;
    this.renderTabs();
    this.renderToolbar();
    this.queueSync();
    this.notify(`${PLUGIN_NAME}: ended the process for this tab. Try again reloads it.`);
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

/**
 * Draw the captured screenfuls into one PNG.
 *
 * Each image is wider and taller than the CSS viewport by the device scale
 * factor, so the step is scaled the same way. The last screenful is cropped to
 * what is left of the page, which stops the tail appearing twice.
 */
async function stitchShots(
  shots: string[],
  viewport: number,
  pageHeight: number,
  step: number,
): Promise<string | null> {
  try {
    const images: HTMLImageElement[] = [];
    for (const data of shots) {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("a screenful could not be read as an image"));
      });
      images.push(image);
    }
    const first = images[0];
    const scale = viewport > 0 ? first.naturalHeight / viewport : 1;
    const width = first.naturalWidth;
    const height = Math.min(32000, Math.max(first.naturalHeight, Math.round(pageHeight * scale)));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    for (let index = 0; index < images.length; index++) {
      const image = images[index];
      const offset = Math.round(index * step * scale);
      const slice = Math.min(image.naturalHeight, height - offset);
      if (slice <= 0) break;
      context.drawImage(image, 0, 0, image.naturalWidth, slice, 0, offset, image.naturalWidth, slice);
    }
    const url = canvas.toDataURL("image/png");
    return url.slice(url.indexOf(",") + 1);
  } catch {
    return null;
  }
}

/** Keep a menu title short enough to read. */
function trimForMenu(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 32 ? `${flat.slice(0, 32)}\u2026` : flat;
}

/** Base64 PNG from the engine into the bytes the vault writes. */
function base64Bytes(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer as ArrayBuffer;
}

/**
 * The page's HTML, shown as text. A real view-source tab would need a second
 * privileged webContents; this keeps the source in the pane you already have.
 */
class SourceModal extends Modal {
  private readonly url: string;
  private readonly source: string;

  constructor(app: App, url: string, source: string) {
    super(app);
    this.url = url;
    this.source = source;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-source-modal");
    this.titleEl.setText(`Source: ${prettyUrl(this.url)}`);
    this.contentEl.createEl("p", {
      cls: "setting-item-description",
      text: `${this.source.length.toLocaleString()} characters of HTML, as the page holds it now.`,
    });
    const pre = this.contentEl.createEl("pre", { cls: "webbat-source" });
    pre.createEl("code", { text: this.source });
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
