import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { filterTabs, matchReason, type SearchableTab } from "../src/core/tabSearch";

const TABS: SearchableTab[] = [
  { id: "tab-1", title: "Alpha — WebBat fixture", url: "http://127.0.0.1:4000/a" },
  { id: "tab-2", title: "Beta notes", url: "http://127.0.0.1:4000/b" },
  { id: "tab-3", title: "", url: "https://docs.example/manual" },
];

describe("matchReason", () => {
  it("finds a word in the title first", () => {
    assert.equal(matchReason(TABS[0], "alpha"), "title");
  });

  it("falls back to the address", () => {
    assert.equal(matchReason(TABS[2], "manual"), "url");
  });

  it("says none when nothing matches", () => {
    assert.equal(matchReason(TABS[1], "zzz"), "none");
  });

  it("treats an empty query as no match reason", () => {
    assert.equal(matchReason(TABS[0], "   "), "none");
  });
});

describe("filterTabs", () => {
  it("returns every tab, in order, for an empty query", () => {
    assert.deepEqual(filterTabs(TABS, "").map((tab) => tab.id), ["tab-1", "tab-2", "tab-3"]);
    assert.deepEqual(filterTabs(TABS, "  ").map((tab) => tab.id), ["tab-1", "tab-2", "tab-3"]);
  });

  it("matches titles and addresses, case-insensitively", () => {
    assert.deepEqual(filterTabs(TABS, "BETA").map((tab) => tab.id), ["tab-2"]);
    assert.deepEqual(filterTabs(TABS, "docs.example").map((tab) => tab.id), ["tab-3"]);
  });

  it("keeps the input order when several tabs match", () => {
    assert.deepEqual(filterTabs(TABS, "127.0.0.1").map((tab) => tab.id), ["tab-1", "tab-2"]);
  });

  it("returns nothing when no tab matches", () => {
    assert.deepEqual(filterTabs(TABS, "nothing-here"), []);
  });

  it("does not mutate the input", () => {
    const copy = TABS.slice();
    filterTabs(TABS, "alpha");
    assert.deepEqual(TABS, copy);
  });
});
