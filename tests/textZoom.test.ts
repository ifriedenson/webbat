import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PAGE_SCALE_STEPS,
  TEXT_ZOOM_STEPS,
  clampTextZoom,
  nextPageScale,
  nextTextZoom,
  textZoomFactor,
} from "../src/core/textZoom";

describe("text zoom", () => {
  it("steps up and down through the list and stops at the ends", () => {
    assert.equal(nextTextZoom(100, 1), 110);
    assert.equal(nextTextZoom(100, -1), 90);
    assert.equal(nextTextZoom(200, 1), 200);
    assert.equal(nextTextZoom(80, -1), 80);
  });

  it("reads a value between two steps as the next one", () => {
    assert.equal(nextTextZoom(105, 1), 110);
    assert.equal(nextTextZoom(105, -1), 100);
  });

  it("clamps a silly value", () => {
    assert.equal(clampTextZoom(10), 50);
    assert.equal(clampTextZoom(900), 250);
    assert.equal(clampTextZoom(Number.NaN), 100);
  });

  it("turns a percentage into the factor the page uses", () => {
    assert.equal(textZoomFactor(150), 1.5);
    assert.equal(textZoomFactor(100), 1);
  });

  it("starts at 100 and never leaves 50 to 250", () => {
    assert.equal(TEXT_ZOOM_STEPS[0], 80);
    assert.equal(TEXT_ZOOM_STEPS.includes(100), true);
    assert.equal(textZoomFactor(500), 2.5);
  });
});

describe("page scale", () => {
  it("steps through the scale list", () => {
    assert.equal(nextPageScale(1, 1), 1.25);
    assert.equal(nextPageScale(1.25, -1), 1);
    assert.equal(nextPageScale(2.5, 1), 2.5);
    assert.equal(nextPageScale(1, -1), 1);
  });

  it("has 1 in the list, so a reset exists", () => {
    assert.equal(PAGE_SCALE_STEPS.includes(1), true);
  });
});
