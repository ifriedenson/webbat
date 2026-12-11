import { App, Modal, Notice, setIcon } from "obsidian";
import { PLUGIN_NAME } from "../constants";
import { removeHistoryEntry, searchHistory } from "../core/history";
import { hostOf, prettyUrl } from "../core/url";
import { belongsToProfile } from "../core/profiles";
import type WebBatPlugin from "../main";

/**
 * History with search: the same ranking the address bar uses, so what you find
 * here is what you would find by typing the same words upstairs.
 */
export class HistoryModal extends Modal {
  private readonly plugin: WebBatPlugin;
  private query = "";
  private listEl: HTMLElement | null = null;

  constructor(app: App, plugin: WebBatPlugin) {
    super(app);
    this.plugin = plugin;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-history-modal");
    this.titleEl.setText(`${PLUGIN_NAME} history`);
    this.render();
  }

  override onClose(): void {
    this.listEl = null;
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "Stored in this vault's plugin data file. Search ranks the same way the address bar does.",
    });

    const search = contentEl.createEl("input", {
      type: "search",
      cls: "webbat-history-search",
      attr: { placeholder: "Search history", "aria-label": "Search history" },
    });
    search.value = this.query;
    search.addEventListener("input", () => {
      this.query = search.value;
      this.renderRows();
    });

    this.listEl = contentEl.createDiv({ cls: "webbat-history-list" });
    this.renderRows();

    const footer = contentEl.createDiv({ cls: "webbat-modal-buttons" });
    const clear = footer.createEl("button", { text: "Clear history", attr: { type: "button" } });
    clear.addEventListener("click", () => {
      this.plugin.settings.history = [];
      void this.plugin.saveSettings();
      this.query = "";
      this.render();
      new Notice(`${PLUGIN_NAME}: history cleared (bookmarks and clips untouched).`);
    });
    const close = footer.createEl("button", { cls: "mod-cta", text: "Close", attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
  }

  private renderRows(): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();

    // Only this profile's pages: another profile's history is its own.
    const mine = this.plugin.settings.history.filter((entry) =>
      belongsToProfile(entry, this.plugin.settings.activeProfile),
    );
    const entries = searchHistory(mine, this.query, 200);
    if (entries.length === 0) {
      list.createEl("p", {
        cls: "webbat-history-empty",
        text: this.query ? "No page matches that search." : "No pages visited yet.",
      });
      return;
    }

    for (const entry of entries) {
      const row = list.createDiv({ cls: "webbat-history-row" });

      const main = row.createDiv({ cls: "webbat-history-main" });
      main.createSpan({ cls: "webbat-history-title", text: entry.title || prettyUrl(entry.url) });
      main.createSpan({
        cls: "webbat-history-url",
        text: `${hostOf(entry.url)} — ${new Date(entry.lastVisit).toLocaleDateString()} — ${entry.visits} visit${entry.visits === 1 ? "" : "s"}`,
      });
      main.addEventListener("click", () => {
        void this.plugin.openUrl(entry.url);
        this.close();
      });

      const remove = row.createEl("button", {
        cls: "webbat-history-remove",
        attr: { "aria-label": "Forget this page", title: "Forget this page", type: "button" },
      });
      setIcon(remove, "trash");
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        this.plugin.settings.history = removeHistoryEntry(this.plugin.settings.history, entry.url);
        void this.plugin.saveSettings();
        this.renderRows();
      });

      row.addEventListener("click", () => {
        void this.plugin.openUrl(entry.url);
        this.close();
      });
    }
  }
}
