/**
 * The choices a print preview offers, and the small rules behind them.
 *
 * Chromium's `printToPDF` takes a paper size, an orientation, margins in
 * inches, a scale and a page-range string. These functions keep those values
 * honest, so a typo in the range field cannot reach the printer as a crash or
 * as a blank PDF.
 */

export type PaperName = "A4" | "Letter" | "Legal" | "A5" | "A3" | "Tabloid";
export type Orientation = "portrait" | "landscape";

/** Paper sizes in millimetres, portrait. */
export const PAPERS: Record<PaperName, { width: number; height: number }> = {
  A4: { width: 210, height: 297 },
  Letter: { width: 215.9, height: 279.4 },
  Legal: { width: 215.9, height: 355.6 },
  A5: { width: 148, height: 210 },
  A3: { width: 297, height: 420 },
  Tabloid: { width: 279.4, height: 431.8 },
};

export const PAPER_NAMES = Object.keys(PAPERS) as PaperName[];

export interface PrintMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PrintOptions {
  /** '1-3,5' or empty for every page. */
  pageRanges: string;
  paper: PaperName;
  orientation: Orientation;
  /** Inches, each side. */
  margins: PrintMargins;
  /** 1 is 100 %. */
  scale: number;
  /** Print background colours and images. */
  background: boolean;
}

export const DEFAULT_PRINT_OPTIONS: PrintOptions = {
  pageRanges: "",
  paper: "A4",
  orientation: "portrait",
  margins: { top: 0.4, right: 0.4, bottom: 0.4, left: 0.4 },
  scale: 1,
  background: true,
};

const MAX_MARGIN_INCHES = 2;
const MM_PER_INCH = 25.4;

export function isPaperName(value: unknown): value is PaperName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PAPERS, value);
}

export function isOrientation(value: unknown): value is Orientation {
  return value === "portrait" || value === "landscape";
}

/** The paper in inches, with the sides swapped for landscape. */
export function paperSizeInches(name: PaperName, orientation: Orientation): { width: number; height: number } {
  const size = PAPERS[name] ?? PAPERS.A4;
  const width = size.width / MM_PER_INCH;
  const height = size.height / MM_PER_INCH;
  return orientation === "landscape" ? { width: height, height: width } : { width, height };
}

/**
 * Read Chrome's page-range syntax: '1-3,5', '4-', '2'.
 *
 * Returns the pages to print, sorted and without repeats, clamped to the
 * document. An empty field means every page. `null` means the text is not
 * readable or nothing in it falls inside the document.
 */
export function parsePageRange(input: string, pageCount: number): number[] | null {
  if (!Number.isFinite(pageCount) || pageCount < 1) return null;
  const total = Math.floor(pageCount);
  const text = String(input ?? "").trim();
  if (!text) return Array.from({ length: total }, (_, index) => index + 1);

  const picked = new Set<number>();
  for (const raw of text.split(",")) {
    const token = raw.trim();
    // '1,,2' and a trailing comma are harmless.
    if (!token) continue;
    const match = /^(\d+)\s*(?:-\s*(\d*))?$/.exec(token);
    if (!match) return null;
    const start = Number(match[1]);
    if (!Number.isSafeInteger(start) || start < 1) return null;
    const end = match[2] === undefined ? start : match[2] === "" ? total : Number(match[2]);
    if (!Number.isSafeInteger(end) || end < start) return null;
    for (let page = start; page <= Math.min(end, total); page += 1) picked.add(page);
  }
  if (picked.size === 0) return null;
  return [...picked].sort((a, b) => a - b);
}

/**
 * How many pages a PDF has, read from its own page objects.
 *
 * The preview needs a page count before the real print, so the pane prints the
 * page once and counts. `/Type /Page` appears once per page; `/Type /Pages` is
 * the tree node and must not be counted. 0 means the bytes were not a PDF.
 */
export function countPdfPages(base64: string | null | undefined): number {
  if (!base64) return 0;
  let text = "";
  try {
    text = typeof atob === "function" ? atob(base64) : "";
  } catch {
    return 0;
  }
  if (!text) return 0;
  const pages = text.match(/\/Type\s*\/Page(?![s\w])/g);
  if (pages && pages.length > 0) return pages.length;
  const count = /\/Count\s+(\d+)/.exec(text);
  return count ? Number(count[1]) : 0;
}

/** The other direction: '1-3,5' for [1, 2, 3, 5]. */
export function formatPageRange(pages: number[]): string {
  const sorted = [...new Set(pages.filter((page) => Number.isInteger(page) && page > 0))].sort(
    (a, b) => a - b,
  );
  const parts: string[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const start = sorted[index];
    let end = start;
    while (index + 1 < sorted.length && sorted[index + 1] === end + 1) {
      index += 1;
      end = sorted[index];
    }
    parts.push(start === end ? String(start) : `${start}-${end}`);
  }
  return parts.join(",");
}

function clampMargin(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(MAX_MARGIN_INCHES, Math.max(0, Math.round(number * 100) / 100));
}

function clampScale(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_PRINT_OPTIONS.scale;
  return Math.min(2, Math.max(0.1, Math.round(number * 100) / 100));
}

/** A stored or half-typed value turned into something safe to print. */
export function normalizePrintOptions(input: unknown): PrintOptions {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const paperRaw = typeof raw.paper === "string" ? raw.paper.trim() : "";
  const paper = isPaperName(paperRaw)
    ? paperRaw
    : isPaperName(paperRaw.charAt(0).toUpperCase() + paperRaw.slice(1).toLowerCase())
      ? (paperRaw.charAt(0).toUpperCase() + paperRaw.slice(1).toLowerCase() as PaperName)
      : DEFAULT_PRINT_OPTIONS.paper;
  const marginsRaw = (raw.margins && typeof raw.margins === "object" ? raw.margins : {}) as Record<
    string,
    unknown
  >;
  return {
    pageRanges: typeof raw.pageRanges === "string" ? raw.pageRanges.trim() : "",
    paper,
    orientation: isOrientation(raw.orientation) ? raw.orientation : DEFAULT_PRINT_OPTIONS.orientation,
    margins: {
      top: clampMargin(marginsRaw.top, DEFAULT_PRINT_OPTIONS.margins.top),
      right: clampMargin(marginsRaw.right, DEFAULT_PRINT_OPTIONS.margins.right),
      bottom: clampMargin(marginsRaw.bottom, DEFAULT_PRINT_OPTIONS.margins.bottom),
      left: clampMargin(marginsRaw.left, DEFAULT_PRINT_OPTIONS.margins.left),
    },
    scale: clampScale(raw.scale),
    background: raw.background === undefined ? DEFAULT_PRINT_OPTIONS.background : raw.background === true,
  };
}
