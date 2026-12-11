import { App, Modal, Notice, Setting, setIcon } from "obsidian";
import { describeDownload, downloadProgress, formatBytes } from "../core/downloadName";
import { canCancel, canOpen, canPause, canResume, downloadTotals } from "../core/downloads";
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
    const focusedId = document.activeElement?.closest<HTMLElement>("[data-download-id]");
    const keepFocus = focusedId?.getAttribute("data-download-id") ?? null;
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

    const engine = this.plugin.engine;
    for (const download of downloads) {
      const row = new Setting(contentEl)
        .setName(download.filename || "download")
        .setDesc(`${describeDownload(download)} — ${download.state}`);
      row.settingEl.setAttr("data-download-id", String(download.id));

      if (download.state === "progressing") {
        const bar = row.nameEl.createEl("progress", { cls: "webbat-download-progress" });
        bar.max = 100;
        bar.value = Math.round(downloadProgress(download.receivedBytes, download.totalBytes) * 100);
      }

      if (canOpen(download)) {
        row.addButton((button) =>
          button
            .setIcon("file")
            .setTooltip("Open the file")
            .onClick(() => {
              if (!engine) return;
              engine.openPath(download.savePath);
            }),
        );
      }
      if (canPause(download)) {
        row.addButton((button) =>
          button
            .setIcon("pause")
            .setTooltip("Pause")
            .onClick(() => {
              const ok = engine?.pauseDownload(download.id) ?? false;
              new Notice(
                ok
                  ? `${PLUGIN_NAME}: paused ${download.filename}.`
                  : `${PLUGIN_NAME}: Chromium would not pause ${download.filename}.`,
              );
            }),
        );
      }
      if (canResume(download)) {
        row.addButton((button) =>
          button
            .setIcon("play")
            .setTooltip("Resume")
            .onClick(() => {
              const ok = engine?.resumeDownload(download.id) ?? false;
              new Notice(
                ok
                  ? `${PLUGIN_NAME}: resuming ${download.filename}.`
                  : `${PLUGIN_NAME}: this download cannot be resumed.`,
              );
            }),
        );
      }
      if (canCancel(download)) {
        row.addButton((button) =>
          button
            .setIcon("x")
            .setTooltip("Cancel")
            .onClick(() => {
              const ok = engine?.cancelDownload(download.id) ?? false;
              if (!ok) new Notice(`${PLUGIN_NAME}: this download has already stopped.`);
            }),
        );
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
            engine?.showItemInFolder(download.savePath);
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

    if (keepFocus) {
      contentEl
        .querySelector<HTMLElement>(`[data-download-id="${keepFocus}"] button`)
        ?.focus();
    }

    const totals = downloadTotals(downloads);
    const footer = contentEl.createDiv({ cls: "webbat-downloads-footer" });
    const icon = footer.createSpan();
    setIcon(icon, "hard-drive");
    footer.createSpan({
      text: ` ${totals.count} downloads, ${formatBytes(totals.received)} received${totals.active > 0 ? `, ${totals.active} unfinished` : ""}`,
    });

    new Setting(contentEl).addButton((button) =>
      button.setButtonText("Clear finished").onClick(() => {
        const keep = this.plugin.settings.downloads.filter(
          (item) => item.state === "progressing" || item.state === "interrupted",
        );
        const removed = this.plugin.settings.downloads.length - keep.length;
        this.plugin.settings.downloads = keep;
        void this.plugin.saveSettings().then(() => this.render());
        new Notice(`${PLUGIN_NAME}: removed ${removed} finished download${removed === 1 ? "" : "s"} from the list. Files on disk were left alone.`);
      }),
    );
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
