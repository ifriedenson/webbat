import { App, Modal, Notice, setIcon } from "obsidian";
import { removeTabGroup, saveTabGroup } from "../core/tabGroups";
import { prettyUrl } from "../core/url";
import { PLUGIN_NAME } from "../constants";
import type WebBatPlugin from "../main";

export interface TabGroupsOptions {
  /** The tabs open now, so "save" has something to save. */
  currentUrls: string[];
  onOpenGroup: (name: string) => void;
}

/**
 * Safari's tab groups: a named set of addresses that can be reopened later.
 *
 * A group is a saved list of URLs in the vault's plugin data. It is not a live
 * set of tabs and it does not sync: opening one closes the tabs that are not
 * pinned and opens the group's pages.
 */
export class TabGroupsModal extends Modal {
  private readonly plugin: WebBatPlugin;
  private readonly options: TabGroupsOptions;
  private name = "";

  constructor(app: App, plugin: WebBatPlugin, options: TabGroupsOptions) {
    super(app);
    this.plugin = plugin;
    this.options = options;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-groups-modal");
    this.render();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} tab groups` });

    const form = contentEl.createDiv({ cls: "webbat-groups-form" });
    const input = form.createEl("input", {
      type: "text",
      cls: "webbat-groups-name",
      attr: { placeholder: "Group name", "aria-label": "Group name", maxlength: "60" },
    });
    input.value = this.name;
    input.addEventListener("input", () => {
      this.name = input.value;
    });
    const save = form.createEl("button", {
      cls: "mod-cta",
      text: `Save the ${this.options.currentUrls.length} open tab${this.options.currentUrls.length === 1 ? "" : "s"}`,
      attr: { type: "button" },
    });
    const doSave = (): void => {
      const name = this.name.trim();
      if (!name) {
        new Notice(`${PLUGIN_NAME}: give the group a name first.`);
        input.focus();
        return;
      }
      if (this.options.currentUrls.length === 0) {
        new Notice(`${PLUGIN_NAME}: there are no pages open to save.`);
        return;
      }
      this.plugin.settings.tabGroups = saveTabGroup(
        this.plugin.settings.tabGroups,
        name,
        this.options.currentUrls,
      );
      void this.plugin.saveSettings();
      new Notice(`${PLUGIN_NAME}: saved the group "${name}".`);
      this.name = "";
      this.render();
    };
    save.addEventListener("click", doSave);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        doSave();
      }
    });

    const groups = this.plugin.settings.tabGroups;
    if (groups.length === 0) {
      contentEl.createEl("p", {
        cls: "setting-item-description",
        text: "No groups yet. Open the pages you want, name the group, and save it.",
      });
      return;
    }

    for (const group of groups) {
      const row = contentEl.createDiv({ cls: "webbat-groups-row" });
      const text = row.createDiv({ cls: "webbat-groups-text" });
      text.createSpan({ cls: "webbat-groups-title", text: group.name });
      text.createSpan({
        cls: "webbat-groups-urls",
        text: `${group.urls.length} page${group.urls.length === 1 ? "" : "s"} — ${group.urls
          .slice(0, 3)
          .map((url) => prettyUrl(url))
          .join(", ")}${group.urls.length > 3 ? ", …" : ""}`,
      });

      const actions = row.createDiv({ cls: "webbat-groups-actions" });
      const open = actions.createEl("button", {
        cls: "webbat-icon-button",
        attr: { type: "button", "aria-label": `Open the group ${group.name}`, title: "Open this group" },
      });
      setIcon(open, "folder-open");
      open.addEventListener("click", () => {
        this.options.onOpenGroup(group.name);
        this.close();
      });

      const remove = actions.createEl("button", {
        cls: "webbat-icon-button",
        attr: { type: "button", "aria-label": `Delete the group ${group.name}`, title: "Delete this group" },
      });
      setIcon(remove, "trash");
      remove.addEventListener("click", () => {
        this.plugin.settings.tabGroups = removeTabGroup(this.plugin.settings.tabGroups, group.name);
        void this.plugin.saveSettings();
        this.render();
      });
    }
  }
}
