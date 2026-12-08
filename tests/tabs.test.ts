import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { closeTab, createTabId, dropIndex, moveTab, tabLabel } from "../src/core/tabs";

interface FakeTab {
  id: string;
}

const tabs = (...ids: string[]): FakeTab[] => ids.map((id) => ({ id }));

describe("createTabId", () => {
  it("finds the first free number", () => {
    assert.equal(createTabId([]), "tab-1");
    assert.equal(createTabId(["tab-1"]), "tab-2");
    assert.equal(createTabId(["tab-1", "tab-3"]), "tab-2");
  });

  it("supports a custom prefix", () => {
    assert.equal(createTabId([], "pane"), "pane-1");
  });
});

describe("closeTab", () => {
  it("activates the tab that slides into the closed one's place", () => {
    const result = closeTab(tabs("a", "b", "c"), "b", "b");
    assert.deepEqual(
      result.tabs.map((tab) => tab.id),
      ["a", "c"],
    );
    assert.equal(result.activeId, "c");
    assert.equal(result.wasActive, true);
    assert.equal(result.closedIndex, 1);
  });

  it("activates the previous tab when the last one closes", () => {
    const result = closeTab(tabs("a", "b", "c"), "c", "c");
    assert.equal(result.activeId, "b");
  });

  it("leaves the active tab alone when another one closes", () => {
    const result = closeTab(tabs("a", "b", "c"), "a", "c");
    assert.equal(result.activeId, "c");
    assert.equal(result.wasActive, false);
  });

  it("reports no active tab when the only tab closes", () => {
    const result = closeTab(tabs("a"), "a", "a");
    assert.deepEqual(result.tabs, []);
    assert.equal(result.activeId, null);
  });

  it("does nothing for an unknown id", () => {
    const original = tabs("a");
    const result = closeTab(original, "zzz", "a");
    assert.equal(result.closedIndex, -1);
    assert.equal(result.tabs, original);
    assert.equal(result.activeId, "a");
  });

  it("does not mutate the input", () => {
    const original = tabs("a", "b");
    closeTab(original, "a", "a");
    assert.equal(original.length, 2);
  });
});

describe("moveTab", () => {
  it("moves a tab to the right", () => {
    assert.deepEqual(
      moveTab(tabs("a", "b", "c"), 0, 2).map((tab) => tab.id),
      ["b", "c", "a"],
    );
  });

  it("moves a tab to the left", () => {
    assert.deepEqual(
      moveTab(tabs("a", "b", "c"), 2, 0).map((tab) => tab.id),
      ["c", "a", "b"],
    );
  });

  it("ignores out-of-range sources", () => {
    assert.deepEqual(
      moveTab(tabs("a", "b"), 5, 0).map((tab) => tab.id),
      ["a", "b"],
    );
  });

  it("clamps the destination", () => {
    assert.deepEqual(
      moveTab(tabs("a", "b", "c"), 0, 99).map((tab) => tab.id),
      ["b", "c", "a"],
    );
  });

  it("is a no-op for the same index", () => {
    const original = tabs("a", "b");
    assert.deepEqual(moveTab(original, 1, 1), original);
  });
});

describe("dropIndex", () => {
  it("accounts for the dragged tab being removed first", () => {
    assert.equal(dropIndex(1, 3), 2);
    assert.equal(dropIndex(2, 1), 1);
    assert.equal(dropIndex(0, 0), 0);
  });
});

describe("tabLabel", () => {
  it("prefers the page title", () => {
    assert.equal(tabLabel("  My Page  ", "https://example.com/x"), "My Page");
  });

  it("falls back to the host", () => {
    assert.equal(tabLabel("", "https://www.example.com/x"), "example.com");
    assert.equal(tabLabel("", "about:blank"), "New tab");
  });
});
