import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_CLOSED_TABS,
  orderTabs,
  pinTab,
  popClosed,
  rememberClosed,
  sessionUrls,
  type ClosedTab,
  type PinnableTab,
} from "../src/core/tabs";

interface Tab extends PinnableTab {
  title: string;
}

function tab(id: string, pinned = false): Tab {
  return { id, title: id, pinned };
}

describe("orderTabs", () => {
  it("moves pinned tabs to the front and keeps the rest in order", () => {
    const tabs = [tab("a"), tab("b", true), tab("c"), tab("d", true)];
    assert.deepEqual(orderTabs(tabs).map((item) => item.id), ["b", "d", "a", "c"]);
  });

  it("keeps the input untouched", () => {
    const tabs = [tab("a"), tab("b", true)];
    orderTabs(tabs);
    assert.deepEqual(tabs.map((item) => item.id), ["a", "b"]);
  });
});

describe("pinTab", () => {
  it("pins a tab and reorders", () => {
    const next = pinTab([tab("a"), tab("b")], "b", true);
    assert.deepEqual(next.map((item) => item.id), ["b", "a"]);
    assert.equal(next[0].pinned, true);
  });

  it("unpins a tab and keeps the strip order", () => {
    const next = pinTab([tab("a", true), tab("b")], "a", false);
    assert.deepEqual(next.map((item) => item.id), ["a", "b"]);
    assert.equal(next[0].pinned, false);
  });

  it("ignores an id that is not open", () => {
    const next = pinTab([tab("a")], "zz", true);
    assert.deepEqual(next.map((item) => item.id), ["a"]);
  });
});

describe("closed tab stack", () => {
  const closed = (url: string): ClosedTab => ({ url, title: url, pinned: false });

  it("puts the newest closed tab first", () => {
    let stack: ClosedTab[] = [];
    stack = rememberClosed(stack, closed("https://a.example/"));
    stack = rememberClosed(stack, closed("https://b.example/"));
    assert.deepEqual(stack.map((item) => item.url), ["https://b.example/", "https://a.example/"]);
  });

  it("pops the newest and gives back the rest", () => {
    const stack = [closed("https://b.example/"), closed("https://a.example/")];
    const { tab: popped, stack: rest } = popClosed(stack);
    assert.equal(popped?.url, "https://b.example/");
    assert.deepEqual(rest.map((item) => item.url), ["https://a.example/"]);
  });

  it("has nothing to pop when it is empty", () => {
    assert.deepEqual(popClosed([]), { tab: null, stack: [] });
  });

  it("keeps only the most recent entries", () => {
    let stack: ClosedTab[] = [];
    for (let index = 0; index < MAX_CLOSED_TABS + 5; index++) {
      stack = rememberClosed(stack, closed(`https://example.com/${index}`));
    }
    assert.equal(stack.length, MAX_CLOSED_TABS);
    assert.equal(stack[0].url, `https://example.com/${MAX_CLOSED_TABS + 4}`);
  });

  it("never remembers an empty URL", () => {
    assert.deepEqual(rememberClosed([], closed("")), []);
  });
});

describe("sessionUrls", () => {
  const navigable = (url: string): boolean => /^https:\/\//.test(url);

  it("keeps only pages that can be opened again", () => {
    assert.deepEqual(
      sessionUrls(["https://a.example/", "javascript:alert(1)", "about:blank", "https://b.example/"], navigable),
      ["https://a.example/", "https://b.example/"],
    );
  });

  it("drops repeats so a session does not open the same page twice", () => {
    assert.deepEqual(
      sessionUrls(["https://a.example/", "https://a.example/"], navigable),
      ["https://a.example/"],
    );
  });

  it("returns nothing for junk", () => {
    assert.deepEqual(sessionUrls(null, navigable), []);
    assert.deepEqual(sessionUrls([1, {}, null], navigable), []);
  });

  it("caps a huge session", () => {
    const many = Array.from({ length: 100 }, (_, index) => `https://example.com/${index}`);
    assert.equal(sessionUrls(many, navigable).length, 40);
  });
});
