import { App, Modal, setIcon } from "obsidian";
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
 * Safari's tab overview: every open tab as a card, in one grid.
 *
 * The pane's strip is a single row, so a grid is the only way to see many tabs
 * at once without a second window.
 */
export class TabOverviewModal extends Modal {
  private readonly options: TabOverviewOptions;

  constructor(app: App, options: TabOverviewOptions) {
    super(app);
    this.options = options;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-overview-modal");
    this.render();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} tabs` });
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: `${this.options.tabs.length} open. Click a card to switch to that tab.`,
    });

    const grid = contentEl.createDiv({ cls: "webbat-overview-grid" });
    for (const tab of this.options.tabs) {
      const card = grid.createDiv({ cls: "webbat-overview-card" });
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
