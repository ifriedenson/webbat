import { App, Modal } from "obsidian";
import { PLUGIN_NAME } from "../constants";

export interface DownloadAskOptions {
  filename: string;
  /** The vault folder the field starts with. */
  folder: string;
  onSave: (folder: string) => void;
  onCancel: () => void;
}

/**
 * Where a download goes, asked before the file is written.
 *
 * Chromium pauses the item until this question is answered, so closing the
 * modal any way other than Save cancels that one download: nothing is written
 * that the user did not ask for.
 */
export class DownloadAskModal extends Modal {
  private readonly options: DownloadAskOptions;
  private answered = false;

  constructor(app: App, options: DownloadAskOptions) {
    super(app);
    this.options = options;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-download-ask");
    this.titleEl.setText(`${PLUGIN_NAME}: where should this go?`);
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", { text: `Save ${this.options.filename} in this vault.` });
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "The folder is vault-relative and is created if it does not exist. Empty means the vault root.",
    });
    const input = contentEl.createEl("input", {
      type: "text",
      cls: "webbat-download-folder",
      attr: { placeholder: "WebBat downloads", "aria-label": "Vault folder for this download" },
    });
    input.value = this.options.folder;
    const path = contentEl.createEl("p", { cls: "webbat-download-path", text: "" });
    const preview = (): void => {
      const folder = input.value.trim();
      path.setText(folder ? `${folder}/${this.options.filename}` : this.options.filename);
    };
    preview();
    input.addEventListener("input", preview);

    const buttons = contentEl.createDiv({ cls: "webbat-modal-buttons" });
    const save = buttons.createEl("button", { cls: "mod-cta", text: "Save here", attr: { type: "button" } });
    const commit = (): void => {
      this.answered = true;
      this.options.onSave(input.value.trim());
      this.close();
    };
    save.addEventListener("click", commit);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit();
      }
    });
    const cancel = buttons.createEl("button", { text: "Cancel download", attr: { type: "button" } });
    cancel.addEventListener("click", () => {
      this.answered = true;
      this.options.onCancel();
      this.close();
    });
    input.focus();
    input.select();
  }

  override onClose(): void {
    this.contentEl.empty();
    if (!this.answered) {
      this.answered = true;
      this.options.onCancel();
    }
  }
}
