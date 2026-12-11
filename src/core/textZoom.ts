/**
 * Text-only zoom and pinch (page) zoom.
 *
 * Text zoom changes the size of the words and leaves the layout width alone:
 * the pane multiplies each element's own font size. Page zoom is Chromium's
 * page scale: it magnifies the page without reflowing it, which is what a
 * pinch gesture does on a trackpad.
 */

export const TEXT_ZOOM_STEPS = [80, 90, 100, 110, 125, 150, 175, 200];
export const PAGE_SCALE_STEPS = [1, 1.25, 1.5, 2, 2.5];

export function clampTextZoom(percent: number): number {
  const value = Math.round(Number(percent) || 100);
  return Math.min(250, Math.max(50, value));
}

/** The next text size in the list, or the nearest one past the current value. */
export function nextTextZoom(current: number, direction: 1 | -1): number {
  const value = clampTextZoom(current);
  if (direction > 0) {
    const next = TEXT_ZOOM_STEPS.find((step) => step > value);
    return next ?? TEXT_ZOOM_STEPS[TEXT_ZOOM_STEPS.length - 1];
  }
  const lower = [...TEXT_ZOOM_STEPS].reverse().find((step) => step < value);
  return lower ?? TEXT_ZOOM_STEPS[0];
}

export function textZoomFactor(percent: number): number {
  return clampTextZoom(percent) / 100;
}

export function nextPageScale(current: number, direction: 1 | -1): number {
  const value = Number(current) || 1;
  if (direction > 0) {
    return PAGE_SCALE_STEPS.find((step) => step > value + 0.001) ?? PAGE_SCALE_STEPS[PAGE_SCALE_STEPS.length - 1];
  }
  const lower = [...PAGE_SCALE_STEPS].reverse().find((step) => step < value - 0.001);
  return lower ?? PAGE_SCALE_STEPS[0];
}
