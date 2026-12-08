import { App, Modal, Notice, Setting, setIcon } from "obsidian";
import { describeDownload, formatBytes } from "../core/downloadName";
import type { DownloadRecord } from "../types";
import type WebBatPlugin from "../main";
import { PLUGIN_NAME } from "../constants";

/** Live list of downloads, fed by the session's real will-download events. */
export class DownloadsModal extends Modal {
  private readonly plugin: WebBatPlugin;
  private unsubscribe: (() => void) | null = null;

  constructor(app: App, plugin: WebBatPlugin) {
    super(app);
    this.plugin = plugin;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-downloads-modal");
    this.render();
    this.unsubscribe = this.plugin.onDownloadsChanged(() => this.render());
  }

  override onClose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} downloads` });

    const directory = this.plugin.downloadsDirectory();
    if (directory) {
      contentEl.createEl("p", {
        cls: "setting-item-description",
        text: `Saved to ${directory}. Downloads use Chromium's own download pipeline.`,
      });
    }

    const downloads = this.plugin.settings.downloads;
    if (downloads.length === 0) {
      contentEl.createEl("p", { text: "No downloads yet. Start one from a page in the pane." });
      return;
    }

    for (const download of downloads) {
      const row = new Setting(contentEl).setName(download.filename || "download").setDesc(
        `${describeDownload(download)} — ${download.state}`,
      );
      if (download.state === "progressing" && download.totalBytes > 0) {
        const progress = document.createElement("progress");
        progress.max = 100;
        progress.value = Math.round((download.receivedBytes / download.totalBytes) * 100);
        row.nameEl.appendChild(progress);
      }
      row.addButton((button) =>
        button
          .setIcon("folder-open")
          .setTooltip("Show in folder")
          .onClick(() => {
            if (!download.savePath) {
              new Notice(`${PLUGIN_NAME}: this download has no saved file yet.`);
              return;
            }
            this.plugin.engine?.showItemInFolder(download.savePath);
          }),
      );
      row.addButton((button) =>
        button
          .setIcon("copy")
          .setTooltip("Copy source link")
          .onClick(async () => {
            await navigator.clipboard.writeText(download.url);
            new Notice(`${PLUGIN_NAME}: link copied.`);
          }),
      );
    }

    const totals = downloads.reduce((sum, item) => sum + (item.receivedBytes || 0), 0);
    const footer = contentEl.createDiv({ cls: "webbat-downloads-footer" });
    const icon = footer.createSpan();
    setIcon(icon, "hard-drive");
    footer.createSpan({ text: ` ${downloads.length} downloads, ${formatBytes(totals)} received` });

    new Setting(contentEl).addButton((button) =>
      button.setButtonText("Clear list").onClick(() => {
        this.plugin.settings.downloads = [];
        void this.plugin.saveSettings().then(() => this.render());
        new Notice(`${PLUGIN_NAME}: download list cleared. Files on disk were left alone.`);
      }),
    );
  }
}

export function recordKey(download: DownloadRecord): number {
  return download.id;
}
