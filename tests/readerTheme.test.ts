import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { READER_THEMES, isReaderTheme, readerTheme } from "../src/core/readerTheme";

describe("readerTheme", () => {
  it("returns the named theme", () => {
    assert.equal(readerTheme("sepia").background, "#f4ecd8");
    assert.equal(readerTheme("dark").color, "#d8d8d8");
  });

  it("falls back to light for an unknown name", () => {
    assert.equal(readerTheme("neon").name, "light");
    assert.equal(readerTheme("").name, "light");
  });

  it("gives every theme a background, a text colour and a link colour", () => {
    for (const theme of Object.values(READER_THEMES)) {
      assert.match(theme.background, /^#[0-9a-f]{6}$/i);
      assert.match(theme.color, /^#[0-9a-f]{6}$/i);
      assert.match(theme.link, /^#[0-9a-f]{6}$/i);
    }
  });

  it("keeps the text and the background apart", () => {
    for (const theme of Object.values(READER_THEMES)) {
      assert.notEqual(theme.background.toLowerCase(), theme.color.toLowerCase());
    }
  });
});

describe("isReaderTheme", () => {
  it("accepts the four names", () => {
    for (const name of ["light", "sepia", "grey", "dark"]) {
      assert.equal(isReaderTheme(name), true);
    }
  });

  it("rejects anything else, including inherited names", () => {
    assert.equal(isReaderTheme("blue"), false);
    assert.equal(isReaderTheme("toString"), false);
  });
});
