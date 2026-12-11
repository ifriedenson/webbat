import { App, Modal, Notice, setIcon } from "obsidian";
import {
  deleteFolder,
  folderCounts,
  foldersOf,
  normalizeFolder,
  removeBookmark,
  renameFolder,
} from "../core/bookmarks";
import { mergeBookmarks, parseBookmarksHtml } from "../core/importBookmarks";
import { ImportBookmarksModal } from "./importBookmarksModal";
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
  /** The bookmark whose title and folder are being edited, by URL. */
  private editing: string | null = null;

  constructor(app: App, plugin: WebBatPlugin, openUrl: (url: string) => void) {
    super(app);
    this.plugin = plugin;
    this.openUrl = openUrl;
  }

  /** Read a browser's export and merge it, without moving what is already here. */
  private showImport(): void {
    new ImportBookmarksModal(this.app, {
      onImport: (html) => {
        const imported = parseBookmarksHtml(html);
        const merged = mergeBookmarks(this.plugin.settings.bookmarks, imported);
        this.plugin.settings.bookmarks = merged.bookmarks;
        void this.plugin.saveSettings();
        new Notice(
          `${PLUGIN_NAME}: imported ${merged.added} bookmark(s); ${merged.skipped} were already there or not readable.`,
        );
        this.render();
      },
    }).open();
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

    const tools = contentEl.createDiv({ cls: "webbat-bm-tools" });
    const importButton = tools.createEl("button", {
      cls: "webbat-bm-import",
      text: "Import a bookmarks file",
      attr: { type: "button" },
    });
    importButton.addEventListener("click", () => this.showImport());

    for (const { folder, count } of folderCounts(bookmarks)) {
      // Not "webbat-bm-folder": that class is the bookmarks-bar chip, and its
      // inline-flex box would squeeze every folder into one clipped line.
      const section = contentEl.createDiv({ cls: "webbat-bm-section" });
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
        const edit = row.createEl("button", {
          cls: "webbat-bm-edit webbat-icon-button",
          attr: { type: "button", "aria-label": "Edit this bookmark", title: "Edit title or folder" },
        });
        setIcon(edit, "pencil");
        edit.addEventListener("click", () => {
          this.editing = bookmark.url;
          this.render();
        });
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

        if (this.editing === bookmark.url) {
          const form = section.createDiv({ cls: "webbat-bm-editform" });
          const title = form.createEl("input", {
            type: "text",
            cls: "webbat-bm-edittitle",
            attr: { placeholder: "Title", "aria-label": "Bookmark title", maxlength: "200" },
          });
          title.value = bookmark.title;
          const folderInput = form.createEl("input", {
            type: "text",
            cls: "webbat-bm-editfolder",
            attr: {
              placeholder: "Folder",
              "aria-label": "Bookmark folder",
              maxlength: "60",
              list: "webbat-bm-folders",
            },
          });
          folderInput.value = normalizeFolder(bookmark.folder);
          const list = form.createEl("datalist", { attr: { id: "webbat-bm-folders" } });
          for (const name of foldersOf(bookmarks)) list.createEl("option", { attr: { value: name } });
          const save = form.createEl("button", { cls: "mod-cta", text: "Save", attr: { type: "button" } });
          const commit = (): void => {
            const nextTitle = title.value.trim() || bookmark.title || bookmark.url;
            const nextFolder = normalizeFolder(folderInput.value);
            this.plugin.settings.bookmarks = this.plugin.settings.bookmarks.map((entry) =>
              entry.url === bookmark.url ? { ...entry, title: nextTitle, folder: nextFolder } : entry,
            );
            this.editing = null;
            void this.plugin.saveSettings();
            new Notice(`${PLUGIN_NAME}: bookmark updated.`);
            this.render();
          };
          save.addEventListener("click", commit);
          for (const field of [title, folderInput]) {
            field.addEventListener("keydown", (event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              }
            });
          }
          title.focus();
        }
      }
    }
  }
}
