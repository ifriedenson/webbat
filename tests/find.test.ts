import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatFindCount, hasSearchableText, stepMatch } from "../src/core/find";

describe("formatFindCount", () => {
  it("shows the current match and the total", () => {
    assert.equal(formatFindCount(12, 3), "3/12");
    assert.equal(formatFindCount(1, 1), "1/1");
  });

  it("says there are no results", () => {
    assert.equal(formatFindCount(0, 0), "0 results");
    assert.equal(formatFindCount(-4, 2), "0 results");
  });

  it("never shows a match number above the total", () => {
    assert.equal(formatFindCount(3, 99), "3/3");
  });

  it("never shows a match number below one", () => {
    assert.equal(formatFindCount(5, 0), "1/5");
  });
});

describe("stepMatch", () => {
  it("moves forward and wraps", () => {
    assert.equal(stepMatch(1, 1, 3), 2);
    assert.equal(stepMatch(3, 1, 3), 1);
  });

  it("moves backward and wraps", () => {
    assert.equal(stepMatch(2, -1, 3), 1);
    assert.equal(stepMatch(1, -1, 3), 3);
  });

  it("returns zero when there is nothing to step through", () => {
    assert.equal(stepMatch(1, 1, 0), 0);
    assert.equal(stepMatch(1, -1, 0), 0);
  });

  it("clamps an out-of-range start before stepping", () => {
    assert.equal(stepMatch(99, 1, 4), 1);
    assert.equal(stepMatch(0, 1, 4), 2);
  });
});

describe("hasSearchableText", () => {
  it("ignores whitespace-only text", () => {
    assert.equal(hasSearchableText("   "), false);
    assert.equal(hasSearchableText(""), false);
  });

  it("accepts real text", () => {
    assert.equal(hasSearchableText("needle"), true);
  });
});
