/**
 * Decisions for a PDF page that pdf.js could not draw.
 *
 * pdf.js can leave a white sheet without throwing: a missing CJK font pack or a
 * JPEG-2000 image is skipped, and the render promise still resolves. These
 * helpers look at a small sample of the drawn canvas to tell a real page from a
 * blank one, and turn an error into one short line a reader can act on.
 */

export interface PixelSample {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

/** A channel this light is paper, not ink. */
const PAPER = 245;

/**
 * True when the sampled image carries no ink: fully transparent, all white, or
 * so close to a blank sheet that nothing on it can be read.
 */
export function isBlankSample(sample: PixelSample, step = 4): boolean {
  const { data, width, height } = sample;
  if (width < 1 || height < 1 || data.length < 4) return true;
  const stride = Math.max(1, Math.trunc(step));
  let total = 0;
  let ink = 0;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const i = (y * width + x) * 4;
      total += 1;
      if (data[i + 3] < 8) continue;
      if (data[i] < PAPER || data[i + 1] < PAPER || data[i + 2] < PAPER) ink += 1;
    }
  }
  if (total === 0) return true;
  // A real page carries text or a picture; a few stray pixels are not content.
  return ink / total < 0.001;
}

/** The first sentence of an error, at most `max` characters, lower case. */
export function shortReason(value: unknown, max = 120): string {
  let text = "";
  if (typeof value === "string") text = value;
  else if (value && typeof (value as { message?: unknown }).message === "string") {
    text = String((value as { message: string }).message);
  }
  text = text
    .replace(/^Error:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "no reason was given";
  const stop = text.search(/[.!?](\s|$)/);
  if (stop > 0) text = text.slice(0, stop);
  text = text.replace(/[.;:,]+$/, "").trim();
  if (text.length > max) text = `${text.slice(0, max - 1).trimEnd()}…`;
  if (!text) return "no reason was given";
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** The line shown over a page that fell back to its extracted text. */
export function fallbackLine(page: number, reason: string): string {
  return `Page ${page} did not draw with pdf.js (${reason}); showing its text instead.`;
}

/** The line shown in place of a page that has no drawing and no readable text. */
export function noTextLine(page: number, reason: string): string {
  return `Page ${page} did not draw: ${reason}. Nothing on it could be read.`;
}
