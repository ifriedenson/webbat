/**
 * PDF form fields, read from the page and kept beside the file.
 *
 * pdf.js hands over each widget annotation with its rectangle in PDF space.
 * The viewer needs a box in CSS pixels, and a value for the widget that is
 * already checked against what the PDF allows. Both are pure functions here so
 * they can be tested without a document, a canvas or Obsidian.
 *
 * Like the marks in pdfAnnotations.ts, the values are written to the sidecar
 * JSON next to the PDF: the PDF itself is never rewritten.
 */

import {
  PdfAnnotation,
  PdfAnnotationFile,
  emptyAnnotationFile,
  parseAnnotationFile,
} from "./pdfAnnotations";

/** A rectangle in PDF space: [x1, y1, x2, y2]. */
export type PdfRect = [number, number, number, number];

/** One widget annotation as pdf.js reports it. Only the used parts are typed. */
export interface PdfWidget {
  fieldName: string;
  fieldType: string;
  rect: PdfRect;
  buttonType?: string | null;
  /** The value a radio button or tick box stands for, as pdf.js reports it. */
  buttonValue?: string | null;
  fieldValue?: string | boolean | string[] | null;
  checkBox?: boolean;
  radioButton?: boolean;
  multiSelect?: boolean;
  multiLine?: boolean;
  readOnly?: boolean;
  maxLen?: number | null;
  options?: Array<{ exportValue?: string; displayValue?: string } | string>;
}

/** The parts of a pdf.js viewport that place a widget on the page. */
export interface PageViewport {
  width: number;
  height: number;
  transform: number[];
}

export interface CssBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type FieldKind = "text" | "multiline" | "checkbox" | "radio" | "choice" | "button" | "signature";

/** What a stored field value can be. */
export type StoredValue = string | boolean | string[];

/** The sidecar file: the marks from pdfAnnotations.ts plus field values. */
export interface PdfSidecar extends PdfAnnotationFile {
  /** Field values by field name, so two widgets of one radio group share one. */
  fields: Record<string, StoredValue>;
  /**
   * The page of each entry in `annotations`, in the same order. A file written
   * before pages were recorded has no list, and every mark is on page 1.
   */
  annotationPages: number[];
}

/** Apply a pdf.js transform matrix (a, b, c, d, e, f) to a point. */
export function applyTransform(transform: number[], x: number, y: number): [number, number] {
  return [
    transform[0] * x + transform[2] * y + transform[4],
    transform[1] * x + transform[3] * y + transform[5],
  ];
}

/**
 * The box a widget occupies on the page, in CSS pixels. The corners are
 * transformed and then sorted, so a flipped or rotated page still gives a box
 * with a positive width and height.
 */
export function widgetBox(rect: PdfRect, viewport: PageViewport): CssBox {
  const [ax, ay] = applyTransform(viewport.transform, rect[0], rect[1]);
  const [bx, by] = applyTransform(viewport.transform, rect[2], rect[3]);
  const left = Math.min(ax, bx);
  const top = Math.min(ay, by);
  return {
    left,
    top,
    width: Math.abs(bx - ax),
    height: Math.abs(by - ay),
  };
}

export function fieldKind(widget: PdfWidget): FieldKind {
  if (widget.fieldType === "Tx") return widget.multiLine ? "multiline" : "text";
  if (widget.fieldType === "Ch") return "choice";
  if (widget.fieldType === "Sig") return "signature";
  if (widget.fieldType === "Btn") {
    if (widget.radioButton) return "radio";
    if (widget.checkBox) return "checkbox";
    return "button";
  }
  return "text";
}

/** A widget that takes a typed answer, a tick or a choice, and can be saved. */
export function acceptsValue(widget: PdfWidget): boolean {
  const kind = fieldKind(widget);
  return kind !== "button" && kind !== "signature" && !!widget.fieldName;
}

/** The values a choice field offers. */
export function choiceValues(widget: PdfWidget): string[] {
  return (widget.options ?? [])
    .map((item) => (typeof item === "string" ? item : String(item.exportValue ?? item.displayValue ?? "")))
    .filter((value) => value.length > 0);
}

/** The value a radio button or a tick box stands for when it is chosen. */
export function buttonValue(widget: PdfWidget): string {
  if (typeof widget.buttonValue === "string" && widget.buttonValue) return widget.buttonValue;
  const value = widget.fieldValue;
  if (typeof value === "string" && value) return value;
  return "Yes";
}

/**
 * Fit one stored value to what the widget accepts: text is cut at the field's
 * own limit, a tick is true or false, and a choice must be one it offers.
 */
export function normalizeFieldValue(widget: PdfWidget, raw: unknown): StoredValue | null {
  const kind = fieldKind(widget);
  if (kind === "text" || kind === "multiline") {
    const text = String(raw ?? "");
    const limit = typeof widget.maxLen === "number" && widget.maxLen > 0 ? widget.maxLen : text.length;
    return text.slice(0, limit);
  }
  if (kind === "checkbox") {
    if (typeof raw === "boolean") return raw;
    return String(raw ?? "") === buttonValue(widget);
  }
  if (kind === "radio") {
    const text = String(raw ?? "");
    return text === buttonValue(widget) ? text : null;
  }
  if (kind === "choice") {
    const offered = choiceValues(widget);
    if (widget.multiSelect) {
      const wanted = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split("\n");
      const kept = wanted.filter((value) => offered.length === 0 || offered.includes(value));
      return kept;
    }
    const text = String(Array.isArray(raw) ? raw[0] ?? "" : raw ?? "");
    if (!text) return "";
    if (offered.length > 0 && !offered.includes(text)) return "";
    return text;
  }
  return null;
}

/**
 * What the widget showed in the PDF before anyone typed in it. A radio button
 * is chosen only when the group's value is its own; a tick box is ticked when
 * its value is anything but empty or "Off".
 */
export function initialValue(widget: PdfWidget): StoredValue | null {
  const kind = fieldKind(widget);
  const value = widget.fieldValue;
  if (kind === "radio") {
    const own = buttonValue(widget);
    return String(value ?? "") === own ? own : null;
  }
  if (kind === "checkbox") {
    if (typeof value === "boolean") return value;
    return typeof value === "string" && value !== "" && value !== "Off";
  }
  if (kind === "choice") {
    if (widget.multiSelect) {
      return Array.isArray(value) ? value.map(String) : String(value ?? "").split("\n").filter(Boolean);
    }
    return String(Array.isArray(value) ? value[0] ?? "" : value ?? "");
  }
  if (kind === "text" || kind === "multiline") {
    return Array.isArray(value) ? value.join("\n") : String(value ?? "");
  }
  return null;
}

/**
 * The value to show for a widget: what was saved beside the file, else what
 * the PDF itself holds. A saved value that the widget would refuse is ignored.
 */
export function valueFor(widget: PdfWidget, stored: Record<string, StoredValue>): StoredValue | null {
  const saved = stored[widget.fieldName];
  if (saved !== undefined) {
    const fitted = normalizeFieldValue(widget, saved);
    if (fitted !== null) return fitted;
  }
  return initialValue(widget);
}

/** True when the widget is the chosen one of its radio group. */
export function isChosen(widget: PdfWidget, value: StoredValue | null): boolean {
  if (fieldKind(widget) === "checkbox") return value === true;
  if (fieldKind(widget) === "radio") return String(value ?? "") === buttonValue(widget);
  return false;
}

export function emptySidecar(source: string): PdfSidecar {
  return { ...emptyAnnotationFile(source), fields: {}, annotationPages: [] };
}

/**
 * Read a sidecar that may predate pages and fields: marks are still read by
 * the core parser, and anything it cannot place is put on page 1.
 */
export function parseSidecar(raw: string, source: string): PdfSidecar {
  const file = parseAnnotationFile(raw, source);
  let fields: Record<string, StoredValue> = {};
  let pages: number[] = [];
  try {
    const parsed = JSON.parse(String(raw ?? "")) as Record<string, unknown>;
    if (parsed && typeof parsed.fields === "object" && parsed.fields !== null) {
      for (const [name, value] of Object.entries(parsed.fields as Record<string, unknown>)) {
        if (typeof value === "string" || typeof value === "boolean") {
          fields[name] = value;
        } else if (Array.isArray(value)) {
          fields[name] = value.map(String);
        }
      }
    }
    if (Array.isArray(parsed.annotationPages)) pages = parsed.annotationPages.map((item) => Math.max(1, Number(item) || 1));
  } catch {
    fields = {};
    pages = [];
  }
  return { ...file, fields, annotationPages: pages };
}

export function serializeSidecar(file: PdfSidecar): string {
  const body = {
    version: 1,
    source: file.source,
    annotations: file.annotations,
    annotationPages: file.annotations.map((_, index) => Math.max(1, Number(file.annotationPages[index]) || 1)),
    fields: file.fields,
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}

/** The page a mark belongs to, with 1 as the floor. */
export function pageOf(file: PdfSidecar, index: number): number {
  return Math.max(1, Number(file.annotationPages[index]) || 1);
}

/** Every mark on one page, with its position in the file. */
export function marksOnPage(
  file: PdfSidecar,
  page: number,
): Array<{ annotation: PdfAnnotation; index: number }> {
  const out: Array<{ annotation: PdfAnnotation; index: number }> = [];
  file.annotations.forEach((annotation, index) => {
    if (pageOf(file, index) === page) out.push({ annotation, index });
  });
  return out;
}

/** Add a mark to a page and keep the page list aligned with the marks. */
export function addMark(file: PdfSidecar, page: number, annotation: PdfAnnotation): PdfSidecar {
  return {
    ...file,
    annotations: [...file.annotations, annotation],
    annotationPages: [...file.annotations.map((_, index) => pageOf(file, index)), Math.max(1, page)],
  };
}

/** Remove one mark, keeping every other page with its mark. */
export function removeMark(file: PdfSidecar, index: number): PdfSidecar {
  if (index < 0 || index >= file.annotations.length) return file;
  return {
    ...file,
    annotations: file.annotations.filter((_, at) => at !== index),
    annotationPages: file.annotations.map((_, at) => pageOf(file, at)).filter((_, at) => at !== index),
  };
}

/** Remove every mark on one page. */
export function clearPage(file: PdfSidecar, page: number): PdfSidecar {
  return {
    ...file,
    annotations: file.annotations.filter((_, index) => pageOf(file, index) !== page),
    annotationPages: file.annotations.map((_, index) => pageOf(file, index)).filter((item) => item !== page),
  };
}
