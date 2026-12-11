import { App, PluginSettingTab, Setting } from "obsidian";
import type { BookmarkEntry, DownloadRecord, HistoryEntry, SiteRules, StoredLogin } from "./types";
import {
  ALLOWABLE_PERMISSIONS,
  DEFAULT_CAPTURE_FOLDER,
  DEFAULT_CLIP_FOLDER,
  DEFAULT_PARTITION,
  DEFAULT_SEARCH_TEMPLATE,
  MAX_ZOOM,
  MIN_ZOOM,
  PERMISSION_LABELS,
  PLUGIN_NAME,
} from "./constants";
import { describeRules, hostsWithRules } from "./core/siteSettings";
import { SEARCH_ENGINES } from "./core/searchEngines";
import {
  READER_FONTS,
  READER_THEMES,
  isReaderFont,
  readerTheme,
  type ReaderFontName,
  type ReaderThemeName,
} from "./core/readerTheme";
import { DEFAULT_PRINT_OPTIONS, type PrintOptions } from "./core/printOptions";
import { hasSiteStyle, type SiteStyle } from "./core/siteStyle";
import { originLabel } from "./core/logins";
import { unreadCount, type ReadingListEntry } from "./core/readingList";
import type { TabGroup } from "./core/tabGroups";
import { defaultProfiles, makeProfile, type Profile } from "./core/profiles";
import { parseSiteSearch } from "./core/siteSearch";
import type WebBatPlugin from "./main";

export interface WebBatSettings {
  searchTemplate: string;
  /** Google, DuckDuckGo, Bing or custom. The custom entry uses searchTemplate. */
  searchEngine: string;
  /** Ask the search engine for suggestions while typing. Off by default. */
  searchSuggestions: boolean;
  clipFolder: string;
  captureFolder: string;
  openClipInNewTab: boolean;
  allowFileUrls: boolean;
  defaultZoom: number;
  /** Home page for the home button. Empty means the start screen. */
  homeUrl: string;
  partition: string;
  /** Permissions allowed for every site, without asking. */
  permissions: string[];
  /** Remembered per-origin answers: { "https://example.com": { "media": true } }. */
  permissionDecisions: Record<string, Record<string, boolean>>;
  devTools: boolean;
  /** Force dark colours on every page unless a site says otherwise. */
  darkPages: boolean;
  /** Offer to remember logins. Off by default: the value is stored in plain text. */
  rememberLogins: boolean;
  logins: StoredLogin[];
  siteRules: Record<string, SiteRules>;
  /** Last page opened in this vault, so opening the pane resumes where you were. */
  lastUrl: string;
  /** Tabs that were open when the pane last closed, for "reopen last session". */
  session: string[];
  history: HistoryEntry[];
  bookmarks: BookmarkEntry[];
  downloads: DownloadRecord[];
  /** Pages kept for later. A URL and a title, not an offline copy. */
  readingList: ReadingListEntry[];
  /** Named lists of addresses, saved from the open tabs. */
  tabGroups: TabGroup[];
  /** Reader mode body text size in pixels. */
  readerFontSize: number;
  /** Reader mode column width in pixels. */
  readerWidth: number;
  /** Minutes a background tab may sit idle before it sleeps. 0 keeps it loaded. */
  sleepMinutes: number;
  /** Reader mode theme: light, sepia, grey or dark. */
  readerTheme: ReaderThemeName;
  /** Reader mode face: serif, sans or mono. */
  readerFont: ReaderFontName;
  /** Reader mode line height, 1.2 to 2.2. */
  readerLineHeight: number;
  /** The last print preview choices, restored for the next print. */
  printOptions: PrintOptions;
  /** Turn reader mode on by itself when a page looks like an article. */
  autoReader: boolean;
  /** Ask before a popup opens a tab. Off by default: a tab is the safe default. */
  askPopups: boolean;
  /** Vault folder a download asks to be saved in. Empty means the vault root. */
  downloadFolder: string;
  /** Ask where a download goes before it starts. */
  askDownloadFolder: boolean;
  /** Vault image drawn behind the start page. Empty means none. */
  startBackground: string;
  /** Turn night mode on when Obsidian's own theme is dark. */
  followObsidianTheme: boolean;
  /** Custom font and colours per host, keyed by host name. */
  siteStyles: Record<string, SiteStyle>;
  /**
   * Per-site search templates, one per line: `site url-with-{query}`. Typing
   * the site in the address bar and pressing Tab searches inside it.
   */
  siteSearch: string;
  /** Profiles keep their own cookies, storage and history. */
  profiles: Profile[];
  /** The profile the pane is using. */
  activeProfile: string;
  /** Text-only zoom in percent: words grow, the column width stays. */
  textZoom: number;
}

/** Where a download question starts. Vault-relative, created on first use. */
export const DEFAULT_DOWNLOAD_FOLDER = "WebBat downloads";

export const DEFAULT_SETTINGS: WebBatSettings = {
  searchTemplate: DEFAULT_SEARCH_TEMPLATE,
  searchEngine: "duckduckgo",
  searchSuggestions: false,
  clipFolder: DEFAULT_CLIP_FOLDER,
  captureFolder: DEFAULT_CAPTURE_FOLDER,
  openClipInNewTab: true,
  allowFileUrls: false,
  defaultZoom: 1,
  homeUrl: "",
  partition: DEFAULT_PARTITION,
  permissions: [],
  permissionDecisions: {},
  devTools: false,
  darkPages: false,
  rememberLogins: false,
  logins: [],
  siteRules: {},
  lastUrl: "",
  session: [],
  history: [],
  bookmarks: [],
  downloads: [],
  readingList: [],
  tabGroups: [],
  readerFontSize: 19,
  readerWidth: 672,
  sleepMinutes: 0,
  readerTheme: "light",
  readerFont: "serif",
  readerLineHeight: 1.7,
  printOptions: DEFAULT_PRINT_OPTIONS,
  autoReader: false,
  askPopups: false,
  downloadFolder: DEFAULT_DOWNLOAD_FOLDER,
  askDownloadFolder: false,
  startBackground: "",
  followObsidianTheme: false,
  siteStyles: {},
  // Two templates ship so the feature can be tried at once; both are editable.
  siteSearch: [
    "en.wikipedia.org https://en.wikipedia.org/w/index.php?search={query}",
    "github.com https://github.com/search?q={query}",
  ].join("\n"),
  profiles: defaultProfiles(),
  activeProfile: "default",
  textZoom: 100,
};

export class WebBatSettingTab extends PluginSettingTab {
  private readonly plugin: WebBatPlugin;

  constructor(app: App, plugin: WebBatPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  override display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName(`${PLUGIN_NAME} settings`).setHeading();
    const engine = this.plugin.engine;
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: engine
        ? `Engine: ${engine.label}. Electron ${engine.versions().electron}, Chromium ${engine.versions().chromium}.`
        : "Engine not started (WebBat needs the desktop app).",
    });

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Search`).setHeading();
    new Setting(containerEl)
      .setName("Search engine")
      .setDesc("Which engine the address bar uses when the input is not an address. Custom uses the template below.")
      .addDropdown((dropdown) => {
        for (const engine of SEARCH_ENGINES) dropdown.addOption(engine.id, engine.name);
        dropdown
          .setValue(this.plugin.settings.searchEngine)
          .onChange(async (value) => {
            this.plugin.settings.searchEngine = value;
            await this.plugin.saveSettings();
            this.display();
          });
      });
    new Setting(containerEl)
      .setName("Custom search template")
      .setDesc("Used by the Custom engine. Keep {query} where the search terms go.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SEARCH_TEMPLATE)
          .setValue(this.plugin.settings.searchTemplate)
          .onChange(async (value) => {
            this.plugin.settings.searchTemplate = value.trim() || DEFAULT_SEARCH_TEMPLATE;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Search suggestions")
      .setDesc(
        "Ask the search engine what other people typed, as you type. This sends the half-typed words to the engine, so it is off by default and only works for DuckDuckGo. Local history and bookmarks are always searched on your device.",
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.searchSuggestions).onChange(async (value) => {
          this.plugin.settings.searchSuggestions = value;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Search inside sites")
      .setDesc(
        "One site per line: the site, a space, then a URL with {query} where the words go. Type the site in the address bar, press Tab, then type the words. A short name such as wiki also works.",
      )
      .addTextArea((area) => {
        area
          .setPlaceholder("en.wikipedia.org https://en.wikipedia.org/w/index.php?search={query}")
          .setValue(this.plugin.settings.siteSearch)
          .onChange(async (value) => {
            // The box is kept as typed; only usable lines reach the address bar.
            this.plugin.settings.siteSearch = value;
            await this.plugin.saveSettings();
          });
        area.inputEl.rows = 5;
        area.inputEl.addClass("webbat-settings-textarea");
      });
    const parsedSites = parseSiteSearch(this.plugin.settings.siteSearch);
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text:
        parsedSites.length === 0
          ? "No usable template yet. A line needs a site and a URL with {query}."
          : `${parsedSites.length} template(s): ${parsedSites.map((item) => item.site).join(", ")}.`,
    });
    new Setting(containerEl)
      .setName("Home page")
      .setDesc("Where the home button goes. Empty means the WebBat start screen.")
      .addText((text) =>
        text
          .setPlaceholder("https://example.com")
          .setValue(this.plugin.settings.homeUrl)
          .onChange(async (value) => {
            this.plugin.settings.homeUrl = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Profiles`).setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "A profile keeps its own cookies, site storage, history, bookmarks and browser settings. Switching closes the pane's tabs and starts the chosen profile; private tabs are never part of a profile.",
    });
    for (const profile of this.plugin.settings.profiles) {
      const row = new Setting(containerEl)
        .setName(profile.name)
        .setDesc(
          profile.id === this.plugin.settings.activeProfile
            ? "In use. Its pages keep their own cookies and storage."
            : "Not in use.",
        );
      row.addButton((button) =>
        button
          .setButtonText("Use")
          .setDisabled(profile.id === this.plugin.settings.activeProfile)
          .onClick(async () => {
            await this.plugin.setProfile(profile.id);
            this.display();
          }),
      );
      if (profile.id !== "default" && profile.id !== this.plugin.settings.activeProfile) {
        row.addButton((button) =>
          button.setButtonText("Remove").onClick(async () => {
            this.plugin.settings.profiles = this.plugin.settings.profiles.filter(
              (item) => item.id !== profile.id,
            );
            await this.plugin.saveSettings();
            this.display();
          }),
        );
      }
    }
    new Setting(containerEl)
      .setName("New profile")
      .setDesc("A name for a new profile. It switches to it straight away.")
      .addText((text) => {
        text.setPlaceholder("Work");
        text.inputEl.addClass("webbat-profile-name");
      })
      .addButton((button) =>
        button.setButtonText("Create").onClick(async () => {
          const field = containerEl.querySelector(".webbat-profile-name") as HTMLInputElement | null;
          const name = field?.value.trim() ?? "";
          if (!name) return;
          const profile = makeProfile(name, this.plugin.settings.profiles);
          this.plugin.settings.profiles = [...this.plugin.settings.profiles, profile];
          await this.plugin.setProfile(profile.id);
          this.display();
        }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Start page`).setHeading();
    new Setting(containerEl)
      .setName("Background image")
      .setDesc("A vault image drawn behind the start page, for example Images/shelf.jpg. Empty means none.")
      .addText((text) =>
        text
          .setPlaceholder("Images/shelf.jpg")
          .setValue(this.plugin.settings.startBackground)
          .onChange(async (value) => {
            this.plugin.settings.startBackground = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Downloads`).setHeading();
    new Setting(containerEl)
      .setName("Ask where to save each download")
      .setDesc(
        "When a download starts, the pane asks for a vault folder and writes the file there. Off, files go to the system download folder.",
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.askDownloadFolder).onChange(async (value) => {
          this.plugin.settings.askDownloadFolder = value;
          await this.plugin.saveSettings();
          this.plugin.pushDownloadSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Download folder")
      .setDesc("The vault folder the question starts with. Empty means the vault root.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_DOWNLOAD_FOLDER)
          .setValue(this.plugin.settings.downloadFolder)
          .onChange(async (value) => {
            this.plugin.settings.downloadFolder = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Clipping`).setHeading();
    new Setting(containerEl)
      .setName("Clip folder")
      .setDesc("Vault folder that clips are written to. Created on first clip.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_CLIP_FOLDER)
          .setValue(this.plugin.settings.clipFolder)
          .onChange(async (value) => {
            this.plugin.settings.clipFolder = value.trim() || DEFAULT_CLIP_FOLDER;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Screenshot folder")
      .setDesc("Vault folder that page screenshots are written to.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_CAPTURE_FOLDER)
          .setValue(this.plugin.settings.captureFolder)
          .onChange(async (value) => {
            this.plugin.settings.captureFolder = value.trim() || DEFAULT_CAPTURE_FOLDER;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Open a clip when it is created")
      .setDesc("Opens the new note in its own tab next to the browser pane.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.openClipInNewTab).onChange(async (value) => {
          this.plugin.settings.openClipInNewTab = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Privacy and permissions`).setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "WebBat sends nothing anywhere: no telemetry, no sync, no favicon lookups through a third party. Pages you open can of course talk to their own servers. A page that asks for a permission gets a question in the pane and the answer is remembered for that site. The toggles below always allow a permission for every site, without asking.",
    });
    for (const permission of ALLOWABLE_PERMISSIONS) {
      new Setting(containerEl)
        .setName(`Always allow ${permission}`)
        .setDesc(`Pages may use ${PERMISSION_LABELS[permission] ?? permission} without a prompt.`)
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.permissions.includes(permission)).onChange(async (value) => {
            const set = new Set(this.plugin.settings.permissions);
            if (value) set.add(permission);
            else set.delete(permission);
            this.plugin.settings.permissions = [...set];
            await this.plugin.saveSettings();
            this.plugin.restartEngine();
          }),
        );
    }

    const remembered = Object.entries(this.plugin.settings.permissionDecisions ?? {});
    const decisions = new Setting(containerEl)
      .setName("Remembered site permissions")
      .setDesc(
        remembered.length === 0
          ? "No site has answered a permission question yet."
          : remembered
              .map(
                ([origin, answers]) =>
                  `${originLabel(origin)}: ${Object.entries(answers)
                    .map(([permission, granted]) => `${permission} ${granted ? "allowed" : "blocked"}`)
                    .join(", ")}`,
              )
              .join(" · "),
      );
    decisions.addButton((button) =>
      button.setButtonText("Forget all").onClick(async () => {
        this.plugin.settings.permissionDecisions = {};
        await this.plugin.saveSettings();
        this.display();
      }),
    );

    new Setting(containerEl)
      .setName("Ask before a popup opens a tab")
      .setDesc("Off by default: a popup opening a new tab is the safe default. On, the pane asks first.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.askPopups).onChange(async (value) => {
          this.plugin.settings.askPopups = value;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Allow file:// pages")
      .setDesc("Local HTML files open in the pane. Off by default: local files are readable by any script they load.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.allowFileUrls).onChange(async (value) => {
          this.plugin.settings.allowFileUrls = value;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Developer tools")
      .setDesc("Allows Chrome DevTools to be opened for a tab's page, from its right-click menu. Off by default.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.devTools).onChange(async (value) => {
          this.plugin.settings.devTools = value;
          await this.plugin.saveSettings();
          this.plugin.restartEngine();
        }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Reading`).setHeading();
    new Setting(containerEl)
      .setName("Night mode (force dark pages)")
      .setDesc(
        "Invert light pages so they read dark. This is a colour filter, not a site theme: colours can look odd, and images are turned back the right way round. The switch applies to every page; a site's own forced-dark setting only adds to it.",
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.darkPages).onChange(async (value) => {
          this.plugin.settings.darkPages = value;
          await this.plugin.saveSettings();
          this.plugin.refreshSiteRules();
        }),
      );

    new Setting(containerEl)
      .setName("Text-only zoom")
      .setDesc(
        "Makes the words bigger and leaves the layout width alone, unlike the page zoom that Ctrl+plus changes. Applies to the open page and to the next ones.",
      )
      .addSlider((slider) =>
        slider
          .setLimits(80, 200, 10)
          .setValue(this.plugin.settings.textZoom)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.textZoom = value;
            await this.plugin.saveSettings();
            this.plugin.applyTextZoom();
          }),
      );

    new Setting(containerEl)
      .setName("Reader text size")
      .setDesc("Body text size in reader mode, in pixels.")
      .addSlider((slider) =>
        slider
          .setLimits(14, 28, 1)
          .setValue(this.plugin.settings.readerFontSize)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.readerFontSize = value;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Reader theme")
      .setDesc("Background, text and link colours for reader mode.")
      .addDropdown((dropdown) => {
        for (const name of Object.keys(READER_THEMES)) dropdown.addOption(name, name);
        dropdown
          .setValue(this.plugin.settings.readerTheme)
          .onChange(async (value) => {
            this.plugin.settings.readerTheme = readerTheme(value).name;
            await this.plugin.saveSettings();
          });
      });
    new Setting(containerEl)
      .setName("Reader typeface")
      .setDesc("The face reader mode uses: a serif for long text, a sans for screens, or a monospace.")
      .addDropdown((dropdown) => {
        for (const name of Object.keys(READER_FONTS)) dropdown.addOption(name, name);
        dropdown.setValue(this.plugin.settings.readerFont).onChange(async (value) => {
          this.plugin.settings.readerFont = (isReaderFont(value) ? value : "serif") as ReaderFontName;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("Reader line height")
      .setDesc("Space between the lines of reader text. 1.7 is the default.")
      .addSlider((slider) =>
        slider
          .setLimits(12, 22, 1)
          .setValue(Math.round(this.plugin.settings.readerLineHeight * 10))
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.readerLineHeight = value / 10;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Reader mode for every article automatically")
      .setDesc("After a page loads, turn reader mode on when the page has an article element and enough text.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoReader).onChange(async (value) => {
          this.plugin.settings.autoReader = value;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Follow Obsidian's theme for night mode")
      .setDesc("Turn night mode on for pages while this vault's theme is dark. It reads the vault's theme, not the system's.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.followObsidianTheme).onChange(async (value) => {
          this.plugin.settings.followObsidianTheme = value;
          await this.plugin.saveSettings();
          this.plugin.refreshSiteRules();
        }),
      );
    new Setting(containerEl)
      .setName("Reader column width")
      .setDesc("Width of the reader column in pixels. Narrower lines are easier to read.")
      .addSlider((slider) =>
        slider
          .setLimits(420, 1000, 20)
          .setValue(this.plugin.settings.readerWidth)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.readerWidth = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Reading list and tab groups`).setHeading();
    const reading = new Setting(containerEl)
      .setName("Reading list")
      .setDesc(
        `${this.plugin.settings.readingList.length} pages saved, ${unreadCount(this.plugin.settings.readingList)} unread. Entries are links in this vault's plugin data, not offline copies.`,
      );
    reading.addButton((button) =>
      button.setButtonText("Clear the list").onClick(async () => {
        this.plugin.settings.readingList = [];
        await this.plugin.saveSettings();
        reading.setDesc("0 pages saved. Entries are links in this vault's plugin data, not offline copies.");
      }),
    );
    const groups = this.plugin.settings.tabGroups;
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text:
        groups.length === 0
          ? "No tab groups saved. Save the open tabs as a group from the pane's menu."
          : groups.map((group) => `${group.name} (${group.urls.length})`).join(" · "),
    });

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Logins`).setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "WebBat can fill the username and password fields of a page for you. What it remembers is stored as plain text in this vault's plugin data file. It is never sent anywhere, and there is no master password, so turn this on only for a vault you would keep a password note in.",
    });
    new Setting(containerEl)
      .setName("Remember logins")
      .setDesc("Ask to save a login when you submit a form with a password.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.rememberLogins).onChange(async (value) => {
          this.plugin.settings.rememberLogins = value;
          if (!value) this.plugin.settings.logins = [];
          this.plugin.engine?.setRememberLogins(value);
          await this.plugin.saveSettings();
          this.display();
        }),
      );
    if (this.plugin.settings.logins.length === 0) {
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text: "No saved logins.",
      });
    }
    for (const login of this.plugin.settings.logins) {
      new Setting(containerEl)
        .setName(originLabel(login.origin))
        .setDesc(`${login.username} — saved ${new Date(login.savedAt).toLocaleDateString()}`)
        .addButton((button) =>
          button.setButtonText("Forget").onClick(async () => {
            this.plugin.settings.logins = this.plugin.settings.logins.filter(
              (entry) => entry.origin !== login.origin,
            );
            await this.plugin.saveSettings();
            this.display();
          }),
        );
    }

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Site settings`).setHeading();
    const hosts = hostsWithRules(this.plugin.settings.siteRules);
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text:
        hosts.length === 0
          ? "No site has overrides. Set them per site from the pane's menu, or from a page's right-click menu."
          : hosts
              .map((host) => `${host}: ${describeRules({ ...this.plugin.settings.siteRules[host] })}`)
              .join(" · "),
    });
    const styled = Object.entries(this.plugin.settings.siteStyles ?? {}).filter(([, style]) =>
      hasSiteStyle(style),
    );
    new Setting(containerEl)
      .setName("Custom fonts and colours")
      .setDesc(
        styled.length === 0
          ? "No site has its own font or colours. Set them from the pane's site settings."
          : styled
              .map(
                ([host, style]) =>
                  `${host}: ${[style.fontFamily, style.textColor, style.background]
                    .filter((part) => !!part)
                    .join(", ")}`,
              )
              .join(" · "),
      )
      .addButton((button) =>
        button.setButtonText("Clear all").onClick(async () => {
          this.plugin.settings.siteStyles = {};
          await this.plugin.saveSettings();
          this.plugin.refreshSiteRules();
          this.display();
        }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Engine`).setHeading();
    new Setting(containerEl)
      .setName("Sleep background tabs")
      .setDesc(
        "After this many minutes in the background, a tab is unloaded to save memory and reloads when you pick it. 0 keeps every page loaded. Pinned, private and playing tabs never sleep.",
      )
      .addSlider((slider) =>
        slider
          .setLimits(0, 120, 5)
          .setValue(this.plugin.settings.sleepMinutes)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.sleepMinutes = value;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Default zoom")
      .setDesc("Zoom factor for new tabs (0.4 to 3).")
      .addSlider((slider) =>
        slider
          .setLimits(MIN_ZOOM * 100, MAX_ZOOM * 100, 10)
          .setValue(Math.round(this.plugin.settings.defaultZoom * 100))
          .onChange(async (value) => {
            this.plugin.settings.defaultZoom = value / 100;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Session partition")
      .setDesc(
        "Chromium storage partition for the pane's pages, separate from Obsidian's own session. Change it to start with empty cookies. Private tabs never use it.",
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_PARTITION)
          .setValue(this.plugin.settings.partition)
          .onChange(async (value) => {
            this.plugin.settings.partition = value.trim() || DEFAULT_PARTITION;
            await this.plugin.saveSettings();
            this.plugin.restartEngine();
          }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Data`).setHeading();
    const historySetting = new Setting(containerEl)
      .setName("History entries")
      .setDesc(`${this.plugin.settings.history.length} pages recorded, stored in this vault's plugin data.`);
    historySetting.addButton((button) =>
      button.setButtonText("Clear history").onClick(async () => {
        this.plugin.settings.history = [];
        await this.plugin.saveSettings();
        // Update the count in place: the tab is not rebuilt by hand.
        historySetting.setDesc("0 pages recorded, stored in this vault's plugin data.");
      }),
    );
    const bookmarkSetting = new Setting(containerEl)
      .setName("Bookmarks")
      .setDesc(`${this.plugin.settings.bookmarks.length} bookmarks stored in this vault.`);
    bookmarkSetting.addButton((button) =>
      button.setButtonText("Clear bookmarks").onClick(async () => {
        this.plugin.settings.bookmarks = [];
        await this.plugin.saveSettings();
        bookmarkSetting.setDesc("0 bookmarks stored in this vault.");
      }),
    );
  }
}
