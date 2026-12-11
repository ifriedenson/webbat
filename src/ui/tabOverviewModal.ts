import { App, Modal, setIcon } from "obsidian";
import { filterTabs } from "../core/tabSearch";
import type { TabInfo } from "../types";
import { PLUGIN_NAME } from "../constants";
import { prettyUrl } from "../core/url";

export interface TabOverviewOptions {
  tabs: TabInfo[];
  activeId: string | null;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
}

/**
 * Safari's tab overview and Chrome's tab search in one place: every open tab
 * as a card, with a filter box over the titles and addresses.
 *
 * The pane's strip is a single row, so a grid is the only way to see many tabs
 * at once without a second window.
 */
export class TabOverviewModal extends Modal {
  private readonly options: TabOverviewOptions;
  private query = "";
  private listEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;

  constructor(app: App, options: TabOverviewOptions) {
    super(app);
    this.options = options;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-overview-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} tabs` });

    const search = contentEl.createEl("input", {
      type: "search",
      cls: "webbat-overview-search",
      attr: { placeholder: "Search tabs", "aria-label": "Search tabs" },
    });
    search.addEventListener("input", () => {
      this.query = search.value;
      this.renderList();
    });
    this.countEl = contentEl.createEl("p", { cls: "setting-item-description" });
    this.listEl = contentEl.createDiv({ cls: "webbat-overview-grid" });
    this.renderList();
    search.focus();
  }

  override onClose(): void {
    this.contentEl.empty();
    this.listEl = null;
    this.countEl = null;
  }

  private renderList(): void {
    const list = this.listEl;
    if (!list) return;
    const tabs = filterTabs(this.options.tabs, this.query);
    if (this.countEl) {
      this.countEl.setText(
        this.query.trim()
          ? `${tabs.length} of ${this.options.tabs.length} tabs match "${this.query.trim()}".`
          : `${this.options.tabs.length} open. Click a card to switch to that tab.`,
      );
    }
    list.empty();
    if (tabs.length === 0) {
      list.createEl("p", { cls: "setting-item-description", text: "No tab matches that." });
      return;
    }
    for (const tab of tabs) {
      const card = list.createDiv({ cls: "webbat-overview-card" });
      if (tab.id === this.options.activeId) card.addClass("is-active");
      if (tab.private) card.addClass("is-private");

      const head = card.createDiv({ cls: "webbat-overview-head" });
      const favicon = head.createDiv({ cls: "webbat-overview-favicon" });
      if (tab.favicon) {
        favicon.createEl("img", { attr: { alt: "", src: tab.favicon } });
      } else {
        setIcon(favicon, tab.private ? "eye-off" : "globe");
      }
      head.createSpan({ cls: "webbat-overview-title", text: tab.title || prettyUrl(tab.url) });

      const close = head.createEl("button", {
        cls: "webbat-icon-button",
        attr: { type: "button", "aria-label": "Close tab", title: "Close tab" },
      });
      setIcon(close, "x");
      close.addEventListener("click", (event) => {
        event.stopPropagation();
        this.options.onClose(tab.id);
        this.close();
      });

      card.createSpan({ cls: "webbat-overview-url", text: prettyUrl(tab.url) });
      card.addEventListener("click", () => {
        this.options.onActivate(tab.id);
        this.close();
      });
    }
  }
}
