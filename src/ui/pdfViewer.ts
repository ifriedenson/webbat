/**
 * WebBat's own PDF viewer.
 *
 * Chromium's built-in PDF viewer lives in its own window and cannot be read
 * from a pane, so PDFs are drawn here with pdf.js: one canvas per page, a text
 * layer for selecting, an overlay for marks, and real inputs for form fields.
 *
 * The PDF file itself is never rewritten. Marks and field values are written to
 * `<file>.pdf.annotations.json` beside it (see core/pdfForm.ts), so they come
 * back the next time the same file is opened.
 */

import { App, Modal, Notice, setIcon } from "obsidian";

import {
  ANNOTATION_SUFFIX,
  annotationsPath,
  type HighlightAnnotation,
  type NoteAnnotation,
} from "../core/pdfAnnotations";
import { fallbackLine, isBlankSample, noTextLine, shortReason } from "../core/pdfFallback";
import {
  acceptsValue,
  addMark,
  buttonValue,
  choiceValues,
  clearPage,
  emptySidecar,
  fieldKind,
  isChosen,
  marksOnPage,
  normalizeFieldValue,
  parseSidecar,
  removeMark,
  serializeSidecar,
  valueFor,
  widgetBox,
  type PdfSidecar,
  type PdfWidget,
  type StoredValue,
} from "../core/pdfForm";

// pdf.js ships a legacy build that carries its own polyfills, and a worker that
// also runs on this thread once it is loaded beside the library. Both are
// imported for that side effect: globalThis.pdfjsWorker is what lets the bundle
// parse without a separate worker file.
// @ts-ignore - the package publishes no types for the minified entry.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.min.mjs";
// @ts-ignore - side-effect import, so the worker handler is on this thread.
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs";

interface PdfViewport {
  width: number;
  height: number;
  transform: number[];
}

interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

interface PdfRenderTask {
  promise: Promise<void>;
  cancel(): void;
}

interface PdfPage {
  getViewport(params: { scale: number }): PdfViewport;
  render(params: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }): PdfRenderTask;
  getTextContent(): Promise<{ items: PdfTextItem[] }>;
  getAnnotations(params: { intent: string }): Promise<PdfWidget[]>;
}

interface PdfDocument {
  numPages: number;
  getPage(number: number): Promise<PdfPage>;
  destroy(): Promise<void>;
}

interface PdfApi {
  getDocument(params: Record<string, unknown>): { promise: Promise<PdfDocument> };
}

const api = pdfjs as unknown as PdfApi;

export interface PdfViewerOptions {
  /** Vault path of the PDF, with or without a leading slash. */
  path: string;
  /** Shown in the header; the file name when left out. */
  title?: string;
  /** Called once the viewer is gone, so the caller can drop its reference. */
  onClose?: () => void;
}

type Tool = "select" | "highlight" | "note" | "pen";

interface PageView {
  number: number;
  page: PdfPage;
  base: PdfViewport;
  holder: HTMLDivElement;
  canvas: HTMLCanvasElement;
  textLayer: HTMLDivElement;
  overlay: HTMLCanvasElement;
  fields: HTMLDivElement;
  markers: HTMLDivElement;
  renderedScale: number;
  task: PdfRenderTask | null;
  /** True while the reader is looking at the page's text instead of its drawing. */
  textView?: boolean;
  /** The text view shown when the page could not be drawn. */
  fallback?: HTMLElement;
  /** The one line above it that says why. */
  fallbackLine?: HTMLElement;
}

interface SelectedBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

const STYLE = {
  header: "display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--background-modifier-border);",
  title: "flex:1;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
  tools: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 12px;border-bottom:1px solid var(--background-modifier-border);",
  scroller: "flex:1;overflow:auto;background:var(--background-secondary);padding:16px 0;",
  pages: "display:flex;flex-direction:column;align-items:center;gap:16px;",
  holder: "position:relative;background:white;box-shadow:0 1px 6px rgba(0,0,0,0.25);",
  layer: "position:absolute;left:0;top:0;",
  textLayer: "position:absolute;left:0;top:0;overflow:hidden;line-height:1;",
  footer: "padding:6px 12px;font-size:11px;color:var(--text-muted);border-top:1px solid var(--background-modifier-border);",
  tool: "padding:2px 10px;",
  toolOn: "padding:2px 10px;background:var(--interactive-accent);color:var(--text-on-accent);",
  field: "position:absolute;border:1px solid #2b6cb0;background:rgba(43,108,176,0.08);font:inherit;font-size:11px;color:black;",
  marker:
    "position:absolute;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;border:0;background:#e0453a;color:white;font-size:11px;line-height:20px;padding:0;cursor:help;",
  noteBox:
    "position:absolute;z-index:5;width:200px;background:var(--background-primary);border:1px solid var(--background-modifier-border);border-radius:6px;padding:6px;box-shadow:0 4px 14px rgba(0,0,0,0.3);",
};

export class PdfViewerModal extends Modal {
  private readonly options: PdfViewerOptions;
  private doc: PdfDocument | null = null;
  private pages: PageView[] = [];
  private sidecar: PdfSidecar;
  private scale = 1;
  /** Find in the document: the word, its matches and the one on screen. */
  private findText = "";
  private findMatches: Array<{ page: number; index: number }> = [];
  private findIndex = 0;
  private findCountEl: HTMLElement | null = null;
  private tool: Tool = "select";
  private observer: IntersectionObserver | null = null;
  private saveTimer: number | null = null;
  private scrollFrame = 0;
  private closed = false;
  private selection: SelectedBox[] = [];
  private statusEl: HTMLDivElement | null = null;
  private counterEl: HTMLDivElement | null = null;
  private scrollerEl: HTMLDivElement | null = null;
  private pagesEl: HTMLDivElement | null = null;
  private toolButtons = new Map<Tool, HTMLButtonElement>();
  private drawing: { page: PageView; points: Array<[number, number]> } | null = null;

  constructor(app: App, options: PdfViewerOptions) {
    super(app);
    this.options = options;
    this.sidecar = emptySidecar(options.path);
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-pdf-modal");
    this.modalEl.style.display = "flex";
    this.modalEl.style.flexDirection = "column";
    this.modalEl.style.width = "92vw";
    this.modalEl.style.height = "88vh";
    this.modalEl.style.maxWidth = "1400px";
    this.contentEl.style.display = "flex";
    this.contentEl.style.flexDirection = "column";
    this.contentEl.style.flex = "1";
    this.contentEl.style.minHeight = "0";
    this.contentEl.style.padding = "0";
    this.contentEl.empty();
    this.titleEl.setText(this.options.title || fileName(this.options.path));

    this.buildHeader();
    this.buildTools();
    const scroller = this.contentEl.createDiv({ cls: "webbat-pdf-scroller" });
    scroller.style.cssText = STYLE.scroller;
    this.scrollerEl = scroller;
    const pages = scroller.createDiv({ cls: "webbat-pdf-pages" });
    pages.style.cssText = STYLE.pages;
    this.pagesEl = pages;
    scroller.addEventListener("scroll", () => this.handleScroll());
    const footer = this.contentEl.createDiv({ cls: "webbat-pdf-footer" });
    footer.style.cssText = STYLE.footer;
    footer.setText(
      `Marks and filled values are kept in ${this.options.path}${ANNOTATION_SUFFIX}. The PDF file itself is not rewritten.`,
    );

    void this.load();
  }

  override onClose(): void {
    this.closed = true;
    this.observer?.disconnect();
    this.observer = null;
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    for (const view of this.pages) {
      try {
        view.task?.cancel();
      } catch {
        /* a cancelled task is already gone */
      }
    }
    this.pages = [];
    void this.doc?.destroy().catch(() => undefined);
    this.doc = null;
    this.contentEl.empty();
    this.options.onClose?.();
  }

  // ------------------------------------------------------------------ chrome

  private buildHeader(): void {
    const header = this.contentEl.createDiv({ cls: "webbat-pdf-header" });
    header.style.cssText = STYLE.header;

    const out = header.createEl("button", { attr: { type: "button", "aria-label": "Zoom out" } });
    out.addClass("webbat-pdf-zoom");
    setIcon(out, "zoom-out");
    out.addEventListener("click", () => this.setZoom(Math.max(0.25, Math.round((this.scale - 0.25) * 100) / 100)));

    const count = header.createDiv({ cls: "webbat-pdf-pagecount" });
    count.setText("1 / 1");
    count.style.cssText = "min-width:64px;text-align:center;font-variant-numeric:tabular-nums;";
    this.counterEl = count;

    const inButton = header.createEl("button", { attr: { type: "button", "aria-label": "Zoom in" } });
    inButton.addClass("webbat-pdf-zoom");
    setIcon(inButton, "zoom-in");
    inButton.addEventListener("click", () => this.setZoom(Math.min(4, Math.round((this.scale + 0.25) * 100) / 100)));

    for (const [label, value] of [["100%", 1], ["175%", 1.75]] as Array<[string, number]>) {
      const button = header.createEl("button", { text: label, attr: { type: "button" } });
      button.addClass("webbat-pdf-preset");
      button.addEventListener("click", () => this.setZoom(value));
    }

    const fit = header.createEl("button", { text: "Fit width", attr: { type: "button" } });
    fit.addClass("webbat-pdf-fit");
    fit.addEventListener("click", () => this.fitWidth());

    // A page box, as every PDF viewer has: type a number, press Enter.
    const goto = header.createEl("input", {
      type: "number",
      attr: { min: "1", "aria-label": "Page number", title: "Go to page" },
    });
    goto.addClass("webbat-pdf-goto");
    goto.style.cssText = "width:54px;height:24px;font-size:12px;";
    goto.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      this.goToPage(Number(goto.value));
    });
  }

  /** The page at the top of the scroller: the one the reader is looking at. */
  private visiblePage(): PageView | null {
    if (this.pages.length === 0) return null;
    const scroller = this.scrollerEl;
    if (!scroller) return this.pages[0];
    let best = this.pages[0];
    for (const view of this.pages) {
      if (this.pageTop(view) <= scroller.scrollTop + 40) best = view;
    }
    return best;
  }

  /** Show the visible page as text, or put its drawing back. */
  async toggleTextView(): Promise<void> {
    // A click that lands while the pages are still being built waits for the
    // first one instead of doing nothing.
    for (let wait = 0; wait < 40 && this.pages.length === 0 && !this.closed; wait += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    const view = this.visiblePage();
    this.contentEl.dataset.textViewClicks = String(Number(this.contentEl.dataset.textViewClicks || "0") + 1);
    if (!view) return;
    // The flag, not the box, says which way the next click goes: a page that
    // failed on its own also has a box, and the first click must still show the
    // text rather than take it away.
    if (view.textView) {
      view.fallback?.remove();
      view.fallback = undefined;
      view.fallbackLine?.remove();
      view.fallbackLine = undefined;
      view.textView = false;
      view.renderedScale = 0;
      await this.renderPage(view);
      return;
    }
    view.textView = true;
    // The box is rebuilt, so the line above it gives this reason and not the one
    // from a render that failed before.
    view.fallback?.remove();
    view.fallback = undefined;
    view.fallbackLine?.remove();
    view.fallbackLine = undefined;
    await this.showFallback(
      view,
      view.page.getViewport({ scale: this.scale }),
      "you asked for the text view",
    );
  }

  /** Scroll to a page by its number, clamped to the document. */
  goToPage(number: number): void {
    const total = this.pages.length;
    if (!Number.isFinite(number) || total === 0) return;
    const wanted = Math.min(total, Math.max(1, Math.round(number)));
    const view = this.pages.find((item) => item.number === wanted);
    if (!view || !this.scrollerEl) return;
    this.scrollerEl.scrollTop = this.pageTop(view);
    void this.renderPage(view);
  }

  private buildTools(): void {
    const bar = this.contentEl.createDiv({ cls: "webbat-pdf-tools" });
    bar.style.cssText = STYLE.tools;

    const add = (tool: Tool, label: string, icon: string): void => {
      const button = bar.createEl("button", { attr: { type: "button" } });
      button.addClass("webbat-pdf-tool");
      button.dataset.tool = tool;
      button.style.cssText = tool === this.tool ? STYLE.toolOn : STYLE.tool;
      setIcon(button, icon);
      button.createSpan({ text: label });
      button.addEventListener("click", () => this.setTool(tool));
      this.toolButtons.set(tool, button);
    };

    add("select", "Select", "mouse-pointer-2");
    add("highlight", "Highlight", "highlighter");
    add("note", "Note", "sticky-note");
    add("pen", "Pen", "pencil");

    const clear = bar.createEl("button", { text: "Clear page", attr: { type: "button" } });
    clear.addClass("webbat-pdf-clear");
    clear.addEventListener("click", () => void this.clearCurrentPage());

    // The text view, for a page that draws badly or not at all. It is the same
    // view the fallback uses, so a reader can reach it on purpose.
    const textView = bar.createEl("button", { text: "Text view", attr: { type: "button" } });
    textView.addClass("webbat-pdf-textview");
    textView.addEventListener("click", () => void this.toggleTextView());

    // Find in the document: every page's text is searched, and the count says
    // which match is on screen.
    const findShell = bar.createDiv({ cls: "webbat-pdf-find" });
    findShell.style.cssText = "display:flex;align-items:center;gap:4px;margin-left:8px;";
    const findInput = findShell.createEl("input", {
      type: "search",
      attr: { placeholder: "Find in PDF", "aria-label": "Find in PDF" },
    });
    findInput.addClass("webbat-pdf-find-input");
    findInput.style.cssText = "width:130px;height:24px;font-size:12px;";
    const findCount = findShell.createSpan({ cls: "webbat-pdf-find-count", text: "0 / 0" });
    findCount.style.cssText = "font-size:11px;color:var(--text-muted);min-width:44px;text-align:center;";
    this.findCountEl = findCount;
    findInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      void this.runPdfFind(findInput.value, !event.shiftKey);
    });
    const step = (forward: boolean): void => {
      void this.runPdfFind(findInput.value, forward);
    };
    const prev = findShell.createEl("button", { attr: { type: "button", "aria-label": "Previous match" } });
    prev.addClass("webbat-pdf-find-prev");
    setIcon(prev, "chevron-up");
    prev.addEventListener("click", () => step(false));
    const next = findShell.createEl("button", { attr: { type: "button", "aria-label": "Next match" } });
    next.addClass("webbat-pdf-find-next");
    setIcon(next, "chevron-down");
    next.addEventListener("click", () => step(true));

    const status = bar.createDiv({ cls: "webbat-pdf-status" });
    status.setText("Select text, then press Highlight.");
    status.style.cssText = "margin-left:auto;font-size:11px;color:var(--text-muted);";
    this.statusEl = status;
  }

  /**
   * Find a word in every page's text.
   *
   * The first call for a word collects the matches; later calls step through
   * them, wrapping at the ends. The page that holds the match is scrolled to.
   */
  async runPdfFind(text: string, forward = true): Promise<void> {
    const query = String(text ?? "").trim().toLowerCase();
    if (!query) {
      this.findMatches = [];
      this.findText = "";
      this.findIndex = 0;
      this.updateFindCount();
      return;
    }
    if (query !== this.findText) {
      this.findText = query;
      this.findMatches = [];
      for (const view of this.pages) {
        const body = (await this.pageText(view)).toLowerCase();
        let at = body.indexOf(query);
        while (at >= 0) {
          this.findMatches.push({ page: view.number, index: at });
          at = body.indexOf(query, at + query.length);
        }
      }
      this.findIndex = 0;
    } else if (this.findMatches.length > 0) {
      const size = this.findMatches.length;
      this.findIndex = (this.findIndex + (forward ? 1 : -1) + size) % size;
    }
    this.updateFindCount();
    const hit = this.findMatches[this.findIndex];
    if (!hit) return;
    const view = this.pages.find((item) => item.number === hit.page);
    if (view && this.scrollerEl) this.scrollerEl.scrollTop = this.pageTop(view);
  }

  private updateFindCount(): void {
    if (!this.findCountEl) return;
    const total = this.findMatches.length;
    this.findCountEl.setText(total === 0 ? "0 / 0" : `${this.findIndex + 1} / ${total}`);
  }

  /** The tool the next click on the page uses. Exposed for checks. */
  setTool(tool: Tool): void {
    this.tool = tool;
    for (const [name, button] of this.toolButtons) {
      button.style.cssText = name === tool ? STYLE.toolOn : STYLE.tool;
    }
    for (const view of this.pages) {
      const drawing = tool === "pen" || tool === "note";
      view.overlay.style.pointerEvents = drawing ? "auto" : "none";
      view.overlay.style.cursor = tool === "pen" ? "crosshair" : tool === "note" ? "cell" : "default";
      view.textLayer.style.pointerEvents = drawing ? "none" : "auto";
    }
    if (this.statusEl) {
      this.statusEl.setText(
        tool === "highlight"
          ? "Drag over the words, or select them and press Highlight."
          : tool === "note"
            ? "Click a point on the page and type the note."
            : tool === "pen"
              ? "Drag to draw; the stroke stays on that page."
              : "Select text, then press Highlight.",
      );
    }
    // Words that were already selected become a highlight the moment the tool
    // is chosen: pressing the button would otherwise drop the selection.
    if (tool === "highlight" && this.selection.length > 0) this.commitSelection();
  }

  /** Show the file at a fixed zoom, where 1 is 100%. Exposed for checks. */
  setZoom(scale: number): void {
    const next = Math.min(4, Math.max(0.25, scale));
    if (Math.abs(next - this.scale) < 0.001) return;
    this.scale = next;
    this.layoutPages();
  }

  fitWidth(): void {
    const first = this.pages[0];
    const width = this.scrollerEl?.clientWidth ?? 0;
    if (!first || width <= 0) return;
    this.setZoom(Math.max(0.25, Math.round(((width - 64) / first.base.width) * 100) / 100));
  }

  /** How many marks the sidecar holds. Exposed for checks. */
  markCount(): number {
    return this.sidecar.annotations.length;
  }

  // ------------------------------------------------------------------- load

  private async load(): Promise<void> {
    const path = this.options.path.replace(/^\/+/, "");
    try {
      const data = new Uint8Array(await this.app.vault.adapter.readBinary(path));
      const sidecarPath = annotationsPath(path);
      if (await this.app.vault.adapter.exists(sidecarPath)) {
        this.sidecar = parseSidecar(await this.app.vault.adapter.read(sidecarPath), path);
      }
      this.sidecar.source = path;
      this.doc = await api.getDocument({
        data,
        isEvalSupported: false,
        useSystemFonts: true,
        disableAutoFetch: true,
        disableFontFace: false,
        verbosity: 0,
      }).promise;
      if (this.closed) return;
      await this.buildPages();
      this.fitWidth();
      this.layoutPages();
    } catch (error) {
      this.fail(`The PDF could not be opened: ${String((error as Error)?.message || error)}`);
    }
  }

  private fail(message: string): void {
    const box = this.pagesEl ?? this.contentEl;
    box.empty();
    const card = box.createDiv({ cls: "webbat-pdf-error" });
    card.style.cssText = "padding:24px;max-width:520px;color:var(--text-normal);";
    card.createEl("h4", { text: "This PDF did not open" });
    card.createEl("p", { text: message });
    new Notice(`WebBat: ${message}`);
  }

  private async buildPages(): Promise<void> {
    if (!this.doc || !this.pagesEl) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const view = this.pages.find((item) => item.holder === entry.target);
        if (view) void this.renderPage(view);
      }
    }, { root: this.scrollerEl, rootMargin: "600px 0px" });
    this.observer = observer;

    for (let number = 1; number <= this.doc.numPages; number += 1) {
      const page = await this.doc.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const holder = this.pagesEl.createDiv({ cls: "webbat-pdf-page" });
      holder.style.cssText = STYLE.holder;
      holder.style.width = `${base.width}px`;
      holder.style.height = `${base.height}px`;
      holder.dataset.page = String(number);

      const canvas = holder.createEl("canvas", { cls: "webbat-pdf-canvas" });
      canvas.style.cssText = STYLE.layer;
      const textLayer = holder.createDiv({ cls: "webbat-pdf-text" });
      textLayer.style.cssText = STYLE.textLayer;
      const overlay = holder.createEl("canvas", { cls: "webbat-pdf-overlay" });
      overlay.style.cssText = STYLE.layer;
      overlay.style.pointerEvents = "none";
      const fields = holder.createDiv({ cls: "webbat-pdf-fields" });
      fields.style.cssText = STYLE.layer;
      const markers = holder.createDiv({ cls: "webbat-pdf-markers" });
      markers.style.cssText = STYLE.layer;

      const view: PageView = {
        number,
        page,
        base,
        holder,
        canvas,
        textLayer,
        overlay,
        fields,
        markers,
        renderedScale: 0,
        task: null,
      };
      this.pages.push(view);
      observer.observe(holder);
      this.wirePage(view);
      this.paintMarks(view);
      void this.buildFields(view);
    }
  }

  /** Resize every page to the current zoom, then draw what is on screen. */
  private layoutPages(): void {
    for (const view of this.pages) {
      const width = Math.round(view.base.width * this.scale);
      const height = Math.round(view.base.height * this.scale);
      view.holder.style.width = `${width}px`;
      view.holder.style.height = `${height}px`;
      view.canvas.style.width = `${width}px`;
      view.canvas.style.height = `${height}px`;
      view.overlay.style.width = `${width}px`;
      view.overlay.style.height = `${height}px`;
      view.textLayer.style.width = `${width}px`;
      view.textLayer.style.height = `${height}px`;
      view.fields.style.width = `${width}px`;
      view.fields.style.height = `${height}px`;
      view.markers.style.width = `${width}px`;
      view.markers.style.height = `${height}px`;
      if (Math.abs(view.renderedScale - this.scale) > 0.001) {
        view.renderedScale = 0;
        view.textLayer.empty();
        view.fields.empty();
      }
      this.paintMarks(view);
      void this.buildFields(view);
    }
    void this.renderVisible();
    this.updateCounter();
  }

  private renderVisible(): void {
    const scroller = this.scrollerEl;
    if (!scroller) return;
    const top = scroller.scrollTop - 600;
    const bottom = scroller.scrollTop + scroller.clientHeight + 600;
    for (const view of this.pages) {
      const start = this.pageTop(view);
      const end = start + view.holder.offsetHeight;
      if (end < top || start > bottom) continue;
      if (Math.abs(view.renderedScale - this.scale) > 0.001) void this.renderPage(view);
    }
  }

  /** How far down the scroller a page starts. */
  private pageTop(view: PageView): number {
    const scroller = this.scrollerEl;
    if (!scroller) return 0;
    return view.holder.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }

  private async renderPage(view: PageView): Promise<void> {
    // A page that the reader asked to show as text stays as text: a later
    // scroll or zoom must not paint the drawing back over it.
    if (!view || this.closed || view.textView) return;
    if (Math.abs(view.renderedScale - this.scale) < 0.001) return;
    if (view.task) {
      try {
        view.task.cancel();
      } catch {
        /* the task is already gone */
      }
      view.task = null;
    }
    const ratio = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const scale = this.scale;
    const pixels = view.page.getViewport({ scale: scale * ratio });
    const css = view.page.getViewport({ scale });
    view.canvas.width = Math.max(1, Math.round(pixels.width));
    view.canvas.height = Math.max(1, Math.round(pixels.height));
    view.canvas.style.width = `${Math.round(css.width)}px`;
    view.canvas.style.height = `${Math.round(css.height)}px`;
    view.overlay.width = view.canvas.width;
    view.overlay.height = view.canvas.height;
    const context = view.canvas.getContext("2d");
    if (!context) return;
    // A new zoom is a new attempt: the old text view goes away first.
    view.fallback?.remove();
    view.fallback = undefined;
    view.fallbackLine?.remove();
    view.fallbackLine = undefined;
    try {
      view.task = view.page.render({ canvasContext: context, viewport: pixels });
      await view.task.promise;
      view.renderedScale = scale;
    } catch (error) {
      // Rendering is cancelled whenever the zoom changes; that is not a fault.
      if (/RenderingCancelled/i.test(String((error as Error)?.message || error))) return;
      console.warn("WebBat: a PDF page did not render", error);
      view.renderedScale = scale;
      await this.showFallback(view, css, shortReason(error));
      return;
    } finally {
      view.task = null;
    }
    // pdf.js can resolve a render that drew nothing: a missing CJK font pack or
    // a JPEG-2000 image is skipped without an error. A page with text but no
    // ink is a page that failed, and its text is worth showing.
    if (this.canvasIsBlank(view.canvas)) {
      const text = await this.pageText(view);
      if (text) {
        view.renderedScale = scale;
        // A page that failed is retried on the next zoom; the flag is for a
        // reader who chose the text view.
        view.textView = false;
        await this.showFallback(view, css, "the page drew nothing");
        return;
      }
    }
    await this.buildTextLayer(view, css);
    this.buildFields(view);
    this.paintMarks(view);
  }

  /** True when a sample of the canvas carries no ink. */
  private canvasIsBlank(canvas: HTMLCanvasElement): boolean {
    try {
      const small = document.createElement("canvas");
      small.width = 64;
      small.height = 64;
      const context = small.getContext("2d");
      if (!context) return false;
      context.drawImage(canvas, 0, 0, 64, 64);
      const image = context.getImageData(0, 0, 64, 64);
      return isBlankSample({ data: image.data, width: 64, height: 64 }, 1);
    } catch {
      return false;
    }
  }

  /** The page's own words, joined into one line of text. */
  private async pageText(view: PageView): Promise<string> {
    try {
      const content = await view.page.getTextContent();
      return content.items
        .map((item) => (typeof (item as { str?: string }).str === "string" ? (item as { str: string }).str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    } catch {
      return "";
    }
  }

  /**
   * A page that pdf.js could not draw, shown as its text instead.
   *
   * The line above the page says why in one sentence, so a reader knows the
   * page is not blank and knows what to do about it.
   */
  private async showFallback(view: PageView, css: PdfViewport, reason: string): Promise<void> {
    if (this.closed) return;
    view.fallback?.remove();
    view.fallbackLine?.remove();
    const line = view.holder.createDiv({ cls: "webbat-pdf-fallback-line" });
    line.style.cssText =
      "position:absolute;left:0;right:0;top:-20px;font-size:11px;line-height:16px;color:var(--text-muted);";
    line.setText(fallbackLine(view.number, reason));
    view.fallbackLine = line;
    view.holder.dataset.fallback = "1";

    const box = view.holder.createDiv({ cls: "webbat-pdf-fallback" });
    box.style.cssText =
      `position:absolute;inset:0;overflow:auto;padding:28px;background:var(--background-primary);color:var(--text-normal);font-size:${Math.max(11, Math.round(this.scale * 13))}px;line-height:1.55;`;
    box.style.width = `${Math.round(css.width)}px`;
    box.style.height = `${Math.round(css.height)}px`;
    const text = await this.pageText(view);
    if (text) {
      box.createEl("p", { cls: "webbat-pdf-fallback-text", text });
    } else {
      box.createEl("p", { cls: "webbat-pdf-fallback-note", text: noTextLine(view.number, reason) });
    }
    view.fallback = box;
  }

  private async buildTextLayer(view: PageView, css: PdfViewport): Promise<void> {
    view.textLayer.empty();
    view.textLayer.style.width = `${Math.round(css.width)}px`;
    view.textLayer.style.height = `${Math.round(css.height)}px`;
    const content = await view.page.getTextContent();
    if (this.closed) return;
    for (const item of content.items) {
      if (!item.str) continue;
      const [x1, y1] = multiply(css.transform, item.transform[4], item.transform[5]);
      const fontHeight = Math.hypot(item.transform[2] * css.transform[0], item.transform[3] * css.transform[3]) || item.height;
      const span = view.textLayer.createSpan({ text: item.str });
      span.style.position = "absolute";
      span.style.left = `${x1}px`;
      span.style.top = `${y1 - fontHeight}px`;
      span.style.fontSize = `${fontHeight}px`;
      span.style.fontFamily = "sans-serif";
      span.style.whiteSpace = "pre";
      span.style.color = "transparent";
      span.style.cursor = "text";
      span.style.transformOrigin = "0 0";
    }
  }

  // ------------------------------------------------------------------ fields

  private async buildFields(view: PageView): Promise<void> {
    const ruler = view.renderedScale || this.scale;
    if (Math.abs(ruler - this.scale) > 0.001) return;
    view.fields.empty();
    let widgets: PdfWidget[] = [];
    try {
      widgets = await view.page.getAnnotations({ intent: "display" });
    } catch {
      return;
    }
    if (this.closed) return;
    const css = view.page.getViewport({ scale: this.scale });
    for (const widget of widgets) {
      if (!acceptsValue(widget)) continue;
      const box = widgetBox(widget.rect, css);
      if (box.width < 4 || box.height < 4) continue;
      const kind = fieldKind(widget);
      const value = valueFor(widget, this.sidecar.fields);
      let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      if (kind === "choice") {
        const select = view.fields.createEl("select");
        const offered = choiceValues(widget);
        const empty = select.createEl("option", { text: " " });
        empty.value = "";
        for (const item of offered) select.createEl("option", { text: item, value: item });
        select.value = String(value ?? "");
        input = select;
      } else if (kind === "checkbox" || kind === "radio") {
        const tick = view.fields.createEl("input");
        tick.type = kind === "radio" ? "radio" : "checkbox";
        tick.checked = isChosen(widget, value);
        if (kind === "radio") {
          tick.name = `webbat-pdf-${view.number}-${widget.fieldName}`;
          tick.value = buttonValue(widget);
        }
        input = tick;
      } else if (kind === "multiline") {
        const area = view.fields.createEl("textarea");
        area.value = String(value ?? "");
        input = area;
      } else {
        const line = view.fields.createEl("input");
        line.type = "text";
        line.value = String(value ?? "");
        input = line;
      }
      input.addClass("webbat-pdf-field");
      input.dataset.field = widget.fieldName;
      input.style.cssText = `${STYLE.field}left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;`;
      if (kind === "checkbox" || kind === "radio") {
        input.style.width = `${Math.max(12, Math.min(box.width, box.height))}px`;
        input.style.height = input.style.width;
      }
      if (widget.readOnly) input.disabled = true;
      const store = (): void => {
        const next = this.readField(widget, input);
        if (next === null) return;
        this.sidecar.fields[widget.fieldName] = next;
        this.scheduleSave();
      };
      input.addEventListener("input", store);
      input.addEventListener("change", store);
    }
  }

  private readField(
    widget: PdfWidget,
    input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  ): StoredValue | null {
    const kind = fieldKind(widget);
    if (kind === "checkbox") return (input as HTMLInputElement).checked;
    if (kind === "radio") return (input as HTMLInputElement).checked ? buttonValue(widget) : null;
    if (kind === "choice") {
      const select = input as HTMLSelectElement;
      if (widget.multiSelect) {
        return Array.from(select.selectedOptions).map((option) => option.value);
      }
      return normalizeFieldValue(widget, select.value);
    }
    return normalizeFieldValue(widget, input.value);
  }

  // ------------------------------------------------------------------- marks

  private wirePage(view: PageView): void {
    view.overlay.addEventListener("pointerdown", (event) => this.onPointerDown(view, event));
    view.overlay.addEventListener("pointermove", (event) => this.onPointerMove(view, event));
    view.overlay.addEventListener("pointerup", (event) => this.onPointerUp(view, event));
    view.holder.addEventListener("pointerup", () => this.captureSelection());
  }

  private fraction(view: PageView, event: PointerEvent): [number, number] {
    const box = view.overlay.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(1, box.width))),
      Math.min(1, Math.max(0, (event.clientY - box.top) / Math.max(1, box.height))),
    ];
  }

  private onPointerDown(view: PageView, event: PointerEvent): void {
    if (event.button !== 0) return;
    if (this.tool === "pen") {
      event.preventDefault();
      view.overlay.setPointerCapture(event.pointerId);
      this.drawing = { page: view, points: [this.fraction(view, event)] };
      return;
    }
    if (this.tool === "note") {
      event.preventDefault();
      this.openNoteBox(view, this.fraction(view, event));
    }
  }

  private onPointerMove(view: PageView, event: PointerEvent): void {
    if (!this.drawing || this.drawing.page !== view) return;
    event.preventDefault();
    this.drawing.points.push(this.fraction(view, event));
    this.paintMarks(view, this.drawing.points);
  }

  private onPointerUp(view: PageView, event: PointerEvent): void {
    if (!this.drawing || this.drawing.page !== view) return;
    const points = this.drawing.points;
    this.drawing = null;
    try {
      view.overlay.releasePointerCapture(event.pointerId);
    } catch {
      /* the pointer may already be gone */
    }
    if (points.length < 2) {
      this.paintMarks(view);
      return;
    }
    this.sidecar = addMark(this.sidecar, view.number, {
      kind: "freehand",
      points: points.map((point) => [round(point[0]), round(point[1])] as [number, number]),
      color: "#e0453a",
    });
    this.paintMarks(view);
    this.scheduleSave();
  }

  /** Remember what the reader selected on a page, so Highlight can use it. */
  private captureSelection(): void {
    if (this.tool === "pen" || this.tool === "note") return;
    this.selection = this.selectionBoxes();
    if (this.tool === "highlight" && this.selection.length > 0) this.commitSelection();
  }

  private selectionBoxes(): SelectedBox[] {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return [];
    const range = selection.getRangeAt(0);
    const out: SelectedBox[] = [];
    for (const view of this.pages) {
      const pageBox = view.holder.getBoundingClientRect();
      if (pageBox.width <= 0 || pageBox.height <= 0) continue;
      if (!view.holder.contains(range.commonAncestorContainer)) continue;
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width < 1 || rect.height < 1) continue;
        const x = (rect.left - pageBox.left) / pageBox.width;
        const y = (rect.top - pageBox.top) / pageBox.height;
        const width = rect.width / pageBox.width;
        const height = rect.height / pageBox.height;
        if (x < -0.05 || x > 1 || y < -0.05 || y > 1) continue;
        out.push({ page: view.number, x: clamp(x), y: clamp(y), width: clamp(width), height: clamp(height) });
      }
    }
    return out;
  }

  private commitSelection(): void {
    const boxes = this.selection.length > 0 ? this.selection : this.selectionBoxes();
    this.selection = [];
    if (boxes.length === 0) {
      if (this.statusEl) this.statusEl.setText("Select some words on the page first.");
      return;
    }
    for (const box of boxes) {
      const mark: HighlightAnnotation = {
        kind: "highlight",
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        color: "#ffd54a",
      };
      this.sidecar = addMark(this.sidecar, box.page, mark);
      const view = this.pages.find((item) => item.number === box.page);
      if (view) this.paintMarks(view);
    }
    window.getSelection()?.removeAllRanges();
    this.scheduleSave();
    if (this.statusEl) this.statusEl.setText(`${this.sidecar.annotations.length} mark(s) saved beside the PDF.`);
  }

  private openNoteBox(view: PageView, [x, y]: [number, number]): void {
    const existing = view.holder.querySelector(".webbat-pdf-notebox");
    existing?.remove();
    const box = view.holder.createDiv({ cls: "webbat-pdf-notebox" });
    box.style.cssText = `${STYLE.noteBox}left:${Math.round(x * view.holder.clientWidth)}px;top:${Math.round(y * view.holder.clientHeight)}px;`;
    const input = box.createEl("textarea", { cls: "webbat-pdf-note-input" });
    input.style.cssText = "width:100%;height:56px;resize:none;font-size:12px;";
    input.placeholder = "Note";
    const buttons = box.createDiv({ cls: "webbat-pdf-notebuttons" });
    buttons.style.cssText = "display:flex;gap:6px;justify-content:flex-end;margin-top:4px;";
    const save = buttons.createEl("button", { text: "Save", cls: "mod-cta webbat-pdf-note-save", attr: { type: "button" } });
    const cancel = buttons.createEl("button", { text: "Cancel", attr: { type: "button" } });
    const commit = (): void => {
      const text = input.value.trim();
      box.remove();
      if (!text) return;
      const mark: NoteAnnotation = { kind: "note", x: round(x), y: round(y), text };
      this.sidecar = addMark(this.sidecar, view.number, mark);
      this.paintMarks(view);
      this.scheduleSave();
      this.setTool("select");
    };
    save.addEventListener("click", commit);
    cancel.addEventListener("click", () => {
      box.remove();
      this.setTool("select");
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        box.remove();
        this.setTool("select");
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        commit();
      }
    });
    window.setTimeout(() => input.focus(), 30);
  }

  /** Draw a page's marks, plus a stroke that is still under the pen. */
  private paintMarks(view: PageView, live: Array<[number, number]> | null = null): void {
    const canvas = view.overlay;
    const context = canvas.getContext("2d");
    if (!context) return;
    const width = view.holder.clientWidth;
    const height = view.holder.clientHeight;
    if (width < 1 || height < 1) return;
    const ratio = canvas.width / width;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    for (const { annotation } of marksOnPage(this.sidecar, view.number)) {
      if (annotation.kind === "highlight") {
        context.fillStyle = annotation.color || "#ffd54a";
        context.globalAlpha = 0.35;
        context.fillRect(annotation.x * width, annotation.y * height, annotation.width * width, annotation.height * height);
        context.globalAlpha = 1;
      } else if (annotation.kind === "freehand") {
        drawStroke(context, annotation.points, width, height, annotation.color);
      }
    }
    if (live && live.length > 1) drawStroke(context, live, width, height, "#e0453a");
    this.paintMarkers(view);
  }

  private paintMarkers(view: PageView): void {
    view.markers.empty();
    let index = 0;
    for (const { annotation } of marksOnPage(this.sidecar, view.number)) {
      if (annotation.kind !== "note") continue;
      index += 1;
      const marker = view.markers.createEl("button", { cls: "webbat-pdf-marker", attr: { type: "button" } });
      marker.style.cssText = `${STYLE.marker}left:${round(annotation.x) * 100}%;top:${round(annotation.y) * 100}%;`;
      marker.setText(String(index));
      marker.title = annotation.text;
      marker.addEventListener("click", (event) => {
        event.stopPropagation();
        new Notice(annotation.text);
      });
      marker.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        const mark = marksOnPage(this.sidecar, view.number).find((item) => item.annotation === annotation);
        if (!mark) return;
        this.sidecar = removeMark(this.sidecar, mark.index);
        this.paintMarks(view);
        this.scheduleSave();
      });
    }
  }

  private async clearCurrentPage(): Promise<void> {
    const page = this.currentPage();
    if (!page) return;
    this.sidecar = clearPage(this.sidecar, page);
    const view = this.pages.find((item) => item.number === page);
    if (view) this.paintMarks(view);
    await this.save();
    if (this.statusEl) this.statusEl.setText(`Cleared the marks on page ${page}.`);
  }

  // -------------------------------------------------------------------- save

  private scheduleSave(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, 300);
  }

  private async save(): Promise<void> {
    if (this.closed) return;
    const path = annotationsPath(this.sidecar.source || this.options.path);
    try {
      await this.app.vault.adapter.write(path, serializeSidecar(this.sidecar));
    } catch (error) {
      new Notice(`WebBat: the PDF marks could not be saved: ${String((error as Error)?.message || error)}`);
    }
  }

  /** Write now instead of after the usual pause. Exposed for checks. */
  async saveNow(): Promise<void> {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    await this.save();
  }

  // ------------------------------------------------------------------ scroll

  private currentPage(): number {
    const scroller = this.scrollerEl;
    if (!scroller || this.pages.length === 0) return 1;
    const middle = scroller.scrollTop + scroller.clientHeight / 3;
    let best = this.pages[0];
    for (const view of this.pages) {
      if (this.pageTop(view) <= middle) best = view;
    }
    return best.number;
  }

  private updateCounter(): void {
    if (!this.counterEl) return;
    this.counterEl.setText(`${this.currentPage()} / ${this.pages.length || 1}`);
  }

  /** Follow the reader down the pages without work on every scroll event. */
  handleScroll(): void {
    if (this.scrollFrame) return;
    this.scrollFrame = window.requestAnimationFrame(() => {
      this.scrollFrame = 0;
      this.updateCounter();
      this.renderVisible();
    });
  }
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function round(value: number): number {
  return Math.round(clamp(value) * 1000) / 1000;
}

function multiply(transform: number[], x: number, y: number): [number, number] {
  return [transform[0] * x + transform[2] * y + transform[4], transform[1] * x + transform[3] * y + transform[5]];
}

function drawStroke(
  context: CanvasRenderingContext2D,
  points: Array<[number, number]>,
  width: number,
  height: number,
  color: string,
): void {
  if (points.length < 2) return;
  context.strokeStyle = color || "#e0453a";
  context.lineWidth = 2;
  context.lineJoin = "round";
  context.lineCap = "round";
  context.beginPath();
  context.moveTo(points[0][0] * width, points[0][1] * height);
  for (const point of points.slice(1)) context.lineTo(point[0] * width, point[1] * height);
  context.stroke();
}

function fileName(path: string): string {
  const clean = String(path ?? "").replace(/^\/+/, "");
  return clean.split("/").pop() || clean || "PDF";
}
