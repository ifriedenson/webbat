import { App, Modal, Notice, setIcon } from "obsidian";
import { markRead, removeFromReadingList, unreadCount } from "../core/readingList";
import { prettyUrl } from "../core/url";
import { PLUGIN_NAME } from "../constants";
import type WebBatPlugin from "../main";

/**
 * Safari's reading list: pages kept for later, newest first.
 *
 * An entry is a URL and a title in the vault's plugin data. It is not an
 * offline copy: opening one loads the page again.
 */
export class ReadingListModal extends Modal {
  private readonly plugin: WebBatPlugin;
  private readonly openUrl: (url: string) => void;

  constructor(app: App, plugin: WebBatPlugin, openUrl: (url: string) => void) {
    super(app);
    this.plugin = plugin;
    this.openUrl = openUrl;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-reading-modal");
    this.render();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const entries = this.plugin.settings.readingList;
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} reading list` });
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text:
        entries.length === 0
          ? "Nothing saved yet. Use the reading list button in the toolbar to keep a page for later."
          : `${entries.length} saved, ${unreadCount(entries)} unread. Entries are links in this vault's plugin data, not offline copies.`,
    });

    for (const entry of entries) {
      const row = contentEl.createDiv({ cls: "webbat-reading-row" });
      if (!entry.read) row.addClass("is-unread");
      const text = row.createDiv({ cls: "webbat-reading-text" });
      const title = text.createEl("button", {
        cls: "webbat-reading-title",
        text: entry.title || prettyUrl(entry.url),
        attr: { type: "button" },
      });
      title.addEventListener("click", () => {
        this.openUrl(entry.url);
        this.close();
      });
      text.createSpan({ cls: "webbat-reading-url", text: prettyUrl(entry.url) });

      const actions = row.createDiv({ cls: "webbat-reading-actions" });
      const read = actions.createEl("button", {
        cls: "webbat-icon-button",
        attr: {
          type: "button",
          "aria-label": entry.read ? "Mark unread" : "Mark read",
          title: entry.read ? "Mark unread" : "Mark read",
        },
      });
      setIcon(read, entry.read ? "circle" : "check");
      read.addEventListener("click", () => {
        this.plugin.settings.readingList = markRead(this.plugin.settings.readingList, entry.url, !entry.read);
        void this.plugin.saveSettings();
        this.render();
      });

      const remove = actions.createEl("button", {
        cls: "webbat-icon-button",
        attr: { type: "button", "aria-label": "Remove from the reading list", title: "Remove" },
      });
      setIcon(remove, "trash");
      remove.addEventListener("click", () => {
        this.plugin.settings.readingList = removeFromReadingList(this.plugin.settings.readingList, entry.url);
        void this.plugin.saveSettings();
        this.render();
      });
    }

    if (entries.length > 0) {
      const footer = contentEl.createDiv({ cls: "webbat-reading-footer" });
      const clear = footer.createEl("button", { text: "Clear the list", attr: { type: "button" } });
      clear.addEventListener("click", () => {
        this.plugin.settings.readingList = [];
        void this.plugin.saveSettings();
        new Notice(`${PLUGIN_NAME}: reading list cleared.`);
        this.render();
      });
    }
  }
}
