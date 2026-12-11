/**
 * Simple PDF annotations, kept beside the file.
 *
 * WebBat does not rewrite the PDF: it stores what the reader drew in a JSON
 * file next to the PDF, in the vault, and draws it again when the same PDF is
 * opened. Coordinates are fractions of the page image (0 to 1), so the marks
 * stay in place at any window size.
 */

export interface HighlightAnnotation {
  kind: "highlight";
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
}

export interface NoteAnnotation {
  kind: "note";
  x: number;
  y: number;
  text: string;
}

export interface FreehandAnnotation {
  kind: "freehand";
  points: Array<[number, number]>;
  color: string;
}

export type PdfAnnotation = HighlightAnnotation | NoteAnnotation | FreehandAnnotation;

export interface PdfAnnotationFile {
  version: 1;
  source: string;
  annotations: PdfAnnotation[];
}

export const ANNOTATION_SUFFIX = ".annotations.json";

export function annotationsPath(pdfPath: string): string {
  const clean = String(pdfPath ?? "").replace(/^\/+/, "");
  return `${clean}${ANNOTATION_SUFFIX}`;
}

function unit(value: number): number {
  return Math.min(1, Math.max(0, Number(value) || 0));
}

/** Keep a mark inside the page image and drop one that has no size. */
export function normalizeAnnotation(raw: unknown): PdfAnnotation | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const kind = String(item.kind ?? "");
  if (kind === "highlight") {
    const x = unit(Number(item.x));
    const y = unit(Number(item.y));
    const width = unit(Number(item.width));
    const height = unit(Number(item.height));
    if (width <= 0.001 || height <= 0.001) return null;
    return { kind, x, y, width, height, color: String(item.color || "#ffd54a") };
  }
  if (kind === "note") {
    const text = String(item.text ?? "").trim();
    if (!text) return null;
    return { kind, x: unit(Number(item.x)), y: unit(Number(item.y)), text: text.slice(0, 2000) };
  }
  if (kind === "freehand") {
    const points = Array.isArray(item.points)
      ? item.points
          .filter((point): point is [number, number] => Array.isArray(point) && point.length === 2)
          .map((point) => [unit(Number(point[0])), unit(Number(point[1]))] as [number, number])
      : [];
    if (points.length < 2) return null;
    return { kind, points, color: String(item.color || "#e0453a") };
  }
  return null;
}

export function emptyAnnotationFile(source: string): PdfAnnotationFile {
  return { version: 1, source, annotations: [] };
}

/** Read a sidecar file's text, tolerating anything malformed. */
export function parseAnnotationFile(raw: string, source: string): PdfAnnotationFile {
  try {
    const parsed = JSON.parse(String(raw ?? ""));
    const list = Array.isArray(parsed?.annotations)
      ? parsed.annotations
          .map(normalizeAnnotation)
          .filter((item: PdfAnnotation | null): item is PdfAnnotation => item !== null)
      : [];
    return { version: 1, source, annotations: list };
  } catch {
    return emptyAnnotationFile(source);
  }
}

export function serializeAnnotationFile(file: PdfAnnotationFile): string {
  return `${JSON.stringify({ version: 1, source: file.source, annotations: file.annotations }, null, 2)}\n`;
}

export function annotationCount(file: PdfAnnotationFile): number {
  return file.annotations.length;
}
