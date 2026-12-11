import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  EMPTY_STYLE,
  hasSiteStyle,
  sanitizeColor,
  sanitizeFontFamily,
  sanitizeSiteStyle,
  siteStyleCss,
} from "../src/core/siteStyle";

describe("sanitizeFontFamily", () => {
  it("keeps a plain font name", () => {
    assert.equal(sanitizeFontFamily("Georgia, serif"), "Georgia, serif");
  });

  it("removes characters that could close a declaration or a rule", () => {
    assert.equal(sanitizeFontFamily("Arial; } body { color: red"), "Arial body color: red");
    assert.equal(sanitizeFontFamily("x<script>"), "xscript");
  });

  it("caps the length and trims", () => {
    assert.equal(sanitizeFontFamily("  Inter  "), "Inter");
    assert.equal(sanitizeFontFamily("x".repeat(200)).length, 80);
  });

  it("returns an empty string for a non-string", () => {
    assert.equal(sanitizeFontFamily(42), "");
    assert.equal(sanitizeFontFamily(null), "");
  });
});

describe("sanitizeColor", () => {
  it("accepts #rgb and #rrggbb", () => {
    assert.equal(sanitizeColor("#FFF"), "#fff");
    assert.equal(sanitizeColor("#1B2C3D"), "#1b2c3d");
  });

  it("rejects anything else", () => {
    assert.equal(sanitizeColor("red"), "");
    assert.equal(sanitizeColor("#12345"), "");
    assert.equal(sanitizeColor("url(x)"), "");
    assert.equal(sanitizeColor(7), "");
  });
});

describe("sanitizeSiteStyle", () => {
  it("cleans every field", () => {
    assert.deepEqual(
      sanitizeSiteStyle({ fontFamily: " Inter ", textColor: "#ABC", background: "nope" }),
      { fontFamily: "Inter", textColor: "#abc", background: "" },
    );
  });

  it("returns the empty style for junk", () => {
    assert.deepEqual(sanitizeSiteStyle(null), EMPTY_STYLE);
    assert.deepEqual(sanitizeSiteStyle([]), EMPTY_STYLE);
    assert.deepEqual(sanitizeSiteStyle("x"), EMPTY_STYLE);
  });
});

describe("siteStyleCss", () => {
  it("returns nothing when every field is empty", () => {
    assert.equal(siteStyleCss(EMPTY_STYLE), "");
    assert.equal(hasSiteStyle(EMPTY_STYLE), false);
  });

  it("sets only the fields that are present", () => {
    const css = siteStyleCss({ fontFamily: "", textColor: "#111", background: "" });
    assert.match(css, /color: #111 !important;/);
    assert.doesNotMatch(css, /font-family/);
    assert.doesNotMatch(css, /background-color/);
  });

  it("writes one body rule with every field", () => {
    const css = siteStyleCss({ fontFamily: "Georgia, serif", textColor: "#111", background: "#fff" });
    assert.match(css, /^body \{/);
    assert.match(css, /font-family: Georgia, serif !important;/);
    assert.match(css, /background-color: #fff !important;/);
    assert.equal(css.match(/body \{/g)?.length, 1);
  });

  it("cannot be broken out of by a font name", () => {
    const css = siteStyleCss({ fontFamily: "x; } body { display: none", textColor: "", background: "" });
    // One rule, one closing brace: the font name stayed a value.
    assert.equal(css.match(/\{/g)?.length, 1);
    assert.equal(css.match(/\}/g)?.length, 1);
    assert.doesNotMatch(css, /;\s*display\s*:/);
  });
});
