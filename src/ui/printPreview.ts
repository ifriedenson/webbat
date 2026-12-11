import { App, Modal, Setting } from "obsidian";
import {
  DEFAULT_PRINT_OPTIONS,
  PAPER_NAMES,
  formatPageRange,
  normalizePrintOptions,
  paperSizeInches,
  parsePageRange,
  type PaperName,
  type PrintOptions,
  type PrintMargins,
} from "../core/printOptions";
import { PLUGIN_NAME } from "../constants";

export interface PrintPreviewOptions {
  /** What is being printed, shown under the title. */
  title: string;
  /** Base64 PNG of the visible page, used as the preview image. */
  previewPng: string;
  pageCount: number;
  /** A previous choice, restored when the same page is printed again. */
  initial?: unknown;
  onSave: (options: PrintOptions) => void;
}

/**
 * Chrome's print preview, as far as a pane can copy it.
 *
 * The preview is the page as it looks now, fitted into the chosen paper shape
 * with the chosen margins; the PDF that Save writes is Chromium's own print of
 * the live page, so what is on screen is an approximation of it and the modal
 * says so. The layout is inline, so the plugin needs no extra stylesheet rule.
 */
export class PrintPreviewModal extends Modal {
  private readonly options: PrintPreviewOptions;
  private current: PrintOptions;
  private paperEl!: HTMLElement;
  private imageEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private rangeNoteEl!: HTMLElement;
  private saveButton!: HTMLButtonElement;

  constructor(app: App, options: PrintPreviewOptions) {
    super(app);
    this.options = options;
    this.current = normalizePrintOptions(options.initial);
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-print-modal");
    this.modalEl.setAttr("style", "width:min(820px, 94vw);max-width:94vw;");
    this.titleEl.setText(`${PLUGIN_NAME}: print preview`);

    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", {
      cls: "webbat-print-title",
      text: this.options.title || "This page",
    });

    const body = contentEl.createDiv({ cls: "webbat-print-body" });
    body.setAttr("style", "display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start;");

    const left = body.createDiv({ cls: "webbat-print-preview" });
    left.setAttr("style", "flex:1 1 280px;min-width:0;");
    this.paperEl = left.createDiv({ cls: "webbat-print-paper" });
    this.imageEl = this.paperEl.createEl("img", {
      cls: "webbat-print-image",
      attr: { alt: "Preview of page 1" },
    });
    this.summaryEl = left.createEl("p", { cls: "setting-item-description webbat-print-summary" });

    const right = body.createDiv({ cls: "webbat-print-controls" });
    right.setAttr("style", "flex:1 1 280px;min-width:0;");

    new Setting(right)
      .setName("Pages")
      .setDesc("Use 1-3,5 or leave it blank for every page.")
      .addText((text) => {
        text
          .setPlaceholder("1-3,5")
          .setValue(this.current.pageRanges)
          .onChange((value) => {
            this.current.pageRanges = value;
            this.refresh();
          });
        text.inputEl.setAttr("style", "width:100%;");
      });

    new Setting(right)
      .setName("Paper size")
      .addDropdown((menu) => {
        const names = PAPER_NAMES.reduce<Record<string, string>>((all, name) => {
          all[name] = name;
          return all;
        }, {});
        menu
          .addOptions(names)
          .setValue(this.current.paper)
          .onChange((value) => {
            this.current.paper = value as PaperName;
            this.refresh();
          });
      });

    new Setting(right)
      .setName("Orientation")
      .addDropdown((menu) => {
        menu
          .addOptions({ portrait: "Portrait", landscape: "Landscape" })
          .setValue(this.current.orientation)
          .onChange((value) => {
            this.current.orientation = value === "landscape" ? "landscape" : "portrait";
            this.refresh();
          });
      });

    new Setting(right)
      .setName("Margins (inches)")
      .addText((text) => {
        text.setValue(String(this.current.margins.top)).onChange((value) => {
          const number = Number(value);
          const margin = Number.isFinite(number) ? Math.min(2, Math.max(0, number)) : 0;
          this.current.margins = { top: margin, right: margin, bottom: margin, left: margin };
          this.refresh();
        });
        text.inputEl.type = "number";
        text.inputEl.setAttr("min", "0");
        text.inputEl.setAttr("max", "2");
        text.inputEl.setAttr("step", "0.1");
        text.inputEl.setAttr("style", "width:90px;");
      });

    new Setting(right)
      .setName("Background graphics")
      .setDesc("Print the page's colours and pictures, not just its text.")
      .addToggle((toggle) => {
        toggle.setValue(this.current.background).onChange((value) => {
          this.current.background = value;
          this.refresh();
        });
      });

    this.rangeNoteEl = right.createDiv({
      cls: "setting-item-description webbat-print-range-note",
    });

    const buttons = contentEl.createDiv({ cls: "webbat-modal-buttons" });
    buttons.setAttr("style", "display:flex;gap:8px;justify-content:flex-end;margin-top:12px;");
    this.saveButton = buttons.createEl("button", {
      cls: "mod-cta",
      text: "Save PDF",
      attr: { type: "button" },
    });
    this.saveButton.addEventListener("click", () => this.commit());
    const cancel = buttons.createEl("button", { text: "Cancel", attr: { type: "button" } });
    cancel.addEventListener("click", () => this.close());

    // Enter saves from anywhere except a button, the way a dialog should.
    this.modalEl.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      const target = event.target as HTMLElement | null;
      if (target && target.tagName === "BUTTON") return;
      event.preventDefault();
      this.commit();
    });

    this.refresh();
  }

  /** Redraw the paper and the page count after any change. */
  private refresh(): void {
    const pageCount = Math.max(0, Math.floor(this.options.pageCount));
    const pages = parsePageRange(this.current.pageRanges, pageCount);
    const valid = !!pages && pages.length > 0;
    const size = paperSizeInches(this.current.paper, this.current.orientation);
    const margins: PrintMargins = this.current.margins;
    const horizontal = Math.min(80, (margins.left + margins.right) / size.width * 100);
    const vertical = Math.min(80, (margins.top + margins.bottom) / size.height * 100);
    const left = margins.left / size.width * 100;
    const top = margins.top / size.height * 100;
    const width = Math.max(10, 100 - horizontal);
    const height = Math.max(10, 100 - vertical);

    this.paperEl.setAttr(
      "style",
      `position:relative;width:100%;max-width:${this.current.orientation === "landscape" ? 360 : 260}px;` +
        `margin:0 auto;aspect-ratio:${size.width} / ${size.height};background:#fff;` +
        "box-shadow:0 1px 10px rgba(0,0,0,0.25);overflow:hidden;",
    );
    if (this.options.previewPng) {
      this.imageEl.setAttr(
        "style",
        `position:absolute;left:${left}%;top:${top}%;width:${width}%;height:${height}%;` +
          "object-fit:contain;background:#fff;",
      );
      this.imageEl.setAttr("src", `data:image/png;base64,${this.options.previewPng}`);
    } else {
      this.imageEl.setAttr("style", "display:none;");
    }

    if (valid) {
      const all = pages.length === pageCount;
      this.summaryEl.setText(
        `Preview of page 1 of ${pageCount}. ` +
          `${pages.length} ${pages.length === 1 ? "page" : "pages"} will be printed` +
          `${all ? "" : `: ${formatPageRange(pages)}`}.`,
      );
      this.rangeNoteEl.setText("The saved PDF is Chromium's print of the live page, not this image.");
      this.saveButton.disabled = false;
    } else {
      this.summaryEl.setText(
        pageCount === 0 ? "This page has nothing to print yet." : `Preview of page 1 of ${pageCount}.`,
      );
      this.rangeNoteEl.setText(
        pageCount === 0
          ? "Wait for the page to load, then open the preview again."
          : "That page range is not readable. Use 1-3,5, or leave it blank for every page.",
      );
      this.saveButton.disabled = true;
    }
  }

  private commit(): void {
    const pageCount = Math.max(0, Math.floor(this.options.pageCount));
    const pages = parsePageRange(this.current.pageRanges, pageCount);
    if (!pages || pages.length === 0) return;
    this.options.onSave({
      ...this.current,
      margins: { ...this.current.margins },
      pageRanges: pages.length === pageCount ? "" : formatPageRange(pages),
    });
    this.close();
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}

/** The defaults, re-exported so the caller and the modal cannot drift apart. */
export { DEFAULT_PRINT_OPTIONS };
