import { App, Modal, Notice, setIcon } from "obsidian";
import { deleteFolder, folderCounts, removeBookmark, renameFolder } from "../core/bookmarks";
import { prettyUrl } from "../core/url";
import { PLUGIN_NAME } from "../constants";
import type WebBatPlugin from "../main";

/**
 * Chrome's bookmark manager: every bookmark, grouped by folder.
 *
 * Folders are names on bookmarks, not objects, so renaming a folder renames
 * every bookmark in it and deleting one moves its bookmarks to the bar root.
 */
export class BookmarksModal extends Modal {
  private readonly plugin: WebBatPlugin;
  private readonly openUrl: (url: string) => void;
  private renaming: string | null = null;

  constructor(app: App, plugin: WebBatPlugin, openUrl: (url: string) => void) {
    super(app);
    this.plugin = plugin;
    this.openUrl = openUrl;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-bookmarks-modal");
    this.render();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const bookmarks = this.plugin.settings.bookmarks;
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} bookmarks` });
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text:
        bookmarks.length === 0
          ? "No bookmarks yet. Use the star in the toolbar to keep a page."
          : `${bookmarks.length} bookmarks in ${folderCounts(bookmarks).length} folders. Stored in this vault's plugin data.`,
    });

    for (const { folder, count } of folderCounts(bookmarks)) {
      const section = contentEl.createDiv({ cls: "webbat-bm-folder" });
      const head = section.createDiv({ cls: "webbat-bm-head" });
      head.createEl("h4", { text: folder });
      head.createSpan({ cls: "webbat-bm-count", text: `${count}` });

      if (folder !== "Bookmarks") {
        const actions = head.createDiv({ cls: "webbat-bm-actions" });
        const rename = actions.createEl("button", {
          cls: "webbat-icon-button",
          attr: { type: "button", "aria-label": `Rename the folder ${folder}`, title: "Rename folder" },
        });
        setIcon(rename, "pencil");
        rename.addEventListener("click", () => {
          this.renaming = folder;
          this.render();
        });

        const remove = actions.createEl("button", {
          cls: "webbat-icon-button",
          attr: { type: "button", "aria-label": `Delete the folder ${folder}`, title: "Delete folder (bookmarks move to the bar)" },
        });
        setIcon(remove, "trash");
        remove.addEventListener("click", () => {
          this.plugin.settings.bookmarks = deleteFolder(this.plugin.settings.bookmarks, folder);
          void this.plugin.saveSettings();
          new Notice(`${PLUGIN_NAME}: folder "${folder}" removed; its bookmarks moved to the bar.`);
          this.render();
        });
      }

      if (this.renaming === folder) {
        const form = section.createDiv({ cls: "webbat-bm-rename" });
        const input = form.createEl("input", {
          type: "text",
          attr: { placeholder: "New folder name", "aria-label": "New folder name", maxlength: "60" },
        });
        input.value = folder;
        const save = form.createEl("button", { cls: "mod-cta", text: "Rename", attr: { type: "button" } });
        const commit = (): void => {
          const name = input.value.trim();
          if (!name) return;
          this.plugin.settings.bookmarks = renameFolder(this.plugin.settings.bookmarks, folder, name);
          void this.plugin.saveSettings();
          this.renaming = null;
          this.render();
        };
        save.addEventListener("click", commit);
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        });
        input.focus();
      }

      for (const bookmark of bookmarks.filter((entry) => entry.folder === folder)) {
        const row = section.createDiv({ cls: "webbat-bm-row" });
        const open = row.createEl("button", {
          cls: "webbat-bm-title",
          text: bookmark.title || prettyUrl(bookmark.url),
          attr: { type: "button" },
        });
        open.addEventListener("click", () => {
          this.openUrl(bookmark.url);
          this.close();
        });
        row.createSpan({ cls: "webbat-bm-url", text: prettyUrl(bookmark.url) });
        const remove = row.createEl("button", {
          cls: "webbat-icon-button",
          attr: { type: "button", "aria-label": "Delete this bookmark", title: "Delete bookmark" },
        });
        setIcon(remove, "trash");
        remove.addEventListener("click", () => {
          this.plugin.settings.bookmarks = removeBookmark(this.plugin.settings.bookmarks, bookmark.url);
          void this.plugin.saveSettings();
          this.render();
        });
      }
    }
  }
}
