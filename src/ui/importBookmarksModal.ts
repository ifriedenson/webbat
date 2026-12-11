import { App, Modal } from "obsidian";
import { PLUGIN_NAME } from "../constants";

export interface ImportBookmarksOptions {
  /** Called with the file's HTML. The caller parses and merges it. */
  onImport: (html: string) => void;
}

/**
 * Import a bookmarks file.
 *
 * The browser's export is an HTML file on disk, outside the vault, so the pane
 * reads it through a file input: Chromium hands the renderer the bytes the
 * user picked and nothing else. Pasting the HTML works too, for a file the
 * vault already holds.
 */
export class ImportBookmarksModal extends Modal {
  private readonly options: ImportBookmarksOptions;

  constructor(app: App, options: ImportBookmarksOptions) {
    super(app);
    this.options = options;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-import-modal");
    this.titleEl.setText(`${PLUGIN_NAME}: import bookmarks`);
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", {
      text: "Choose the bookmarks file Chrome, Firefox or Safari exported, or paste its contents below.",
    });
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "Only http and https addresses are kept. A page that is already bookmarked is left where it is.",
    });

    const picker = contentEl.createEl("input", {
      type: "file",
      cls: "webbat-import-file",
      attr: { accept: ".html,.htm,text/html" },
    });
    const area = contentEl.createEl("textarea", {
      cls: "webbat-import-text",
      attr: { placeholder: "<!DOCTYPE NETSCAPE-Bookmark-file-1> ...", rows: "8" },
    });
    picker.addEventListener("change", async () => {
      const file = picker.files?.[0];
      if (!file) return;
      try {
        area.value = await file.text();
      } catch {
        area.value = "";
      }
    });

    const buttons = contentEl.createDiv({ cls: "webbat-modal-buttons" });
    const confirm = buttons.createEl("button", { cls: "mod-cta", text: "Import", attr: { type: "button" } });
    confirm.addEventListener("click", () => {
      const html = area.value;
      this.close();
      this.options.onImport(html);
    });
    const cancel = buttons.createEl("button", { text: "Cancel", attr: { type: "button" } });
    cancel.addEventListener("click", () => this.close());
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
