import { App, Modal, Setting } from "obsidian";
import { ROOT_FOLDER, normalizeFolder } from "../core/bookmarks";
import { prettyUrl } from "../core/url";

export interface BookmarkModalResult {
  title: string;
  folder: string;
  remove: boolean;
}

export interface BookmarkModalOptions {
  url: string;
  title: string;
  folder: string;
  folders: string[];
  bookmarked: boolean;
  onSubmit: (result: BookmarkModalResult) => void;
}

/**
 * Adding a bookmark asks for a title and a folder, as a browser's star button
 * does. Editing an existing bookmark uses the same dialog, with a Remove button.
 */
export class BookmarkModal extends Modal {
  private readonly options: BookmarkModalOptions;
  private title: string;
  private folder: string;

  constructor(app: App, options: BookmarkModalOptions) {
    super(app);
    this.options = options;
    this.title = options.title;
    this.folder = normalizeFolder(options.folder || ROOT_FOLDER);
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-bookmark-modal");
    this.titleEl.setText(this.options.bookmarked ? "Edit bookmark" : "Bookmark this page");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: prettyUrl(this.options.url),
    });

    new Setting(contentEl)
      .setName("Title")
      .addText((text) =>
        text.setValue(this.title).onChange((value) => {
          this.title = value;
        }),
      );

    const known = this.options.folders.filter((name) => name && name !== this.folder);
    new Setting(contentEl)
      .setName("Folder")
      .setDesc(known.length > 0 ? `Existing folders: ${known.join(", ")}` : "A new folder is created when it is used.")
      .addText((text) =>
        text
          .setPlaceholder(ROOT_FOLDER)
          .setValue(this.folder)
          .onChange((value) => {
            this.folder = value;
          }),
      );

    const buttons = contentEl.createDiv({ cls: "webbat-modal-buttons" });
    const save = buttons.createEl("button", { cls: "mod-cta", text: "Save", attr: { type: "button" } });
    save.addEventListener("click", () => {
      this.options.onSubmit({
        title: this.title.trim() || this.options.url,
        folder: normalizeFolder(this.folder),
        remove: false,
      });
      this.close();
    });

    if (this.options.bookmarked) {
      const remove = buttons.createEl("button", { text: "Remove bookmark", attr: { type: "button" } });
      remove.addEventListener("click", () => {
        this.options.onSubmit({ title: this.title, folder: this.folder, remove: true });
        this.close();
      });
    }

    const cancel = buttons.createEl("button", { text: "Cancel", attr: { type: "button" } });
    cancel.addEventListener("click", () => this.close());
    save.focus();
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
