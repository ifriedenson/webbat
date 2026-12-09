import { App, PluginSettingTab, Setting } from "obsidian";
import type { BookmarkEntry, DownloadRecord, HistoryEntry } from "./types";
import {
  ALLOWABLE_PERMISSIONS,
  DEFAULT_CLIP_FOLDER,
  DEFAULT_PARTITION,
  DEFAULT_SEARCH_TEMPLATE,
  MAX_ZOOM,
  MIN_ZOOM,
  PLUGIN_NAME,
} from "./constants";
import type WebBatPlugin from "./main";

export interface WebBatSettings {
  searchTemplate: string;
  clipFolder: string;
  openClipInNewTab: boolean;
  allowFileUrls: boolean;
  defaultZoom: number;
  partition: string;
  permissions: string[];
  devTools: boolean;
  /** Last page opened in this vault, so opening the pane resumes where you were. */
  lastUrl: string;
  history: HistoryEntry[];
  bookmarks: BookmarkEntry[];
  downloads: DownloadRecord[];
}

export const DEFAULT_SETTINGS: WebBatSettings = {
  searchTemplate: DEFAULT_SEARCH_TEMPLATE,
  clipFolder: DEFAULT_CLIP_FOLDER,
  openClipInNewTab: true,
  allowFileUrls: false,
  defaultZoom: 1,
  partition: DEFAULT_PARTITION,
  permissions: [],
  devTools: false,
  lastUrl: "",
  history: [],
  bookmarks: [],
  downloads: [],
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
      .setName("Search engine URL")
      .setDesc("Used when the address bar input is not a URL. Keep {query} where the search terms go.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SEARCH_TEMPLATE)
          .setValue(this.plugin.settings.searchTemplate)
          .onChange(async (value) => {
            this.plugin.settings.searchTemplate = value.trim() || DEFAULT_SEARCH_TEMPLATE;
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
      text: "WebBat sends nothing anywhere: no telemetry, no sync, no favicon lookups through a third party. Pages you open can of course talk to their own servers. Every browser permission is denied unless you allow it here, and only for http(s) origins.",
    });
    for (const permission of ALLOWABLE_PERMISSIONS) {
      new Setting(containerEl)
        .setName(`Allow ${permission}`)
        .setDesc(`Pages may request "${permission}". Denied by default.`)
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
      .setDesc("Allows Chrome DevTools to be opened for a tab's page. Off by default.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.devTools).onChange(async (value) => {
          this.plugin.settings.devTools = value;
          await this.plugin.saveSettings();
          this.plugin.restartEngine();
        }),
      );

    new Setting(containerEl).setName(`${PLUGIN_NAME} — Engine`).setHeading();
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
        "Chromium storage partition for the pane's pages, separate from Obsidian's own session. Change it to start with empty cookies.",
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
