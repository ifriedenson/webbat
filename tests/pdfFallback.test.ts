import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fallbackLine, isBlankSample, noTextLine, shortReason } from "../src/core/pdfFallback";

/** A sample of one colour, with an optional block of ink in the middle. */
function sample(size: number, ink: number): { data: Uint8ClampedArray; width: number; height: number } {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    data[i * 4] = 255;
    data[i * 4 + 1] = 255;
    data[i * 4 + 2] = 255;
    data[i * 4 + 3] = 255;
  }
  const half = Math.floor(size / 2);
  for (let y = half - ink; y < half + ink; y += 1) {
    for (let x = half - ink; x < half + ink; x += 1) {
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const i = (y * size + x) * 4;
      data[i] = 10;
      data[i + 1] = 10;
      data[i + 2] = 10;
    }
  }
  return { data, width: size, height: size };
}

describe("isBlankSample", () => {
  it("calls a white sheet blank", () => {
    assert.equal(isBlankSample(sample(32, 0)), true);
  });

  it("calls a transparent sheet blank", () => {
    const { data, width, height } = sample(32, 0);
    for (let i = 3; i < data.length; i += 4) data[i] = 0;
    assert.equal(isBlankSample({ data, width, height }), true);
  });

  it("sees text or a picture as content", () => {
    assert.equal(isBlankSample(sample(32, 2), 1), false);
  });

  it("treats an empty or missing sample as blank", () => {
    assert.equal(isBlankSample({ data: new Uint8ClampedArray(0), width: 0, height: 0 }), true);
  });

  it("ignores a single stray pixel", () => {
    const { data, width, height } = sample(64, 0);
    data[0] = 0;
    data[1] = 0;
    data[2] = 0;
    assert.equal(isBlankSample({ data, width, height }, 1), true);
  });
});

describe("shortReason", () => {
  it("keeps the first sentence and drops the noise", () => {
    assert.equal(shortReason(new Error("Error:   Failed to load font.  Details follow.")), "failed to load font");
  });

  it("cuts a long message to the limit", () => {
    const long = "x".repeat(400);
    const out = shortReason(long, 40);
    assert.equal(out.length, 40);
    assert.ok(out.endsWith("…"));
  });

  it("has something to say when nothing was given", () => {
    assert.equal(shortReason(""), "no reason was given");
    assert.equal(shortReason(null), "no reason was given");
  });
});

describe("fallback lines", () => {
  it("names the page and the reason", () => {
    assert.equal(
      fallbackLine(3, "failed to load font"),
      "Page 3 did not draw with pdf.js (failed to load font); showing its text instead.",
    );
    assert.equal(
      noTextLine(3, "failed to load font"),
      "Page 3 did not draw: failed to load font. Nothing on it could be read.",
    );
  });
});
