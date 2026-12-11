import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_READING_LIST,
  addToReadingList,
  inReadingList,
  markRead,
  removeFromReadingList,
  sanitizeReadingList,
  unreadCount,
} from "../src/core/readingList";
import type { ReadingListEntry } from "../src/core/readingList";

const NOW = Date.UTC(2024, 4, 4, 12, 0, 0);

function entry(url: string, title = url, read = false, addedAt = NOW): ReadingListEntry {
  return { url, title, addedAt, read };
}

describe("addToReadingList", () => {
  it("adds a page at the front, unread", () => {
    const list = addToReadingList([], { url: "https://a.example/", title: "A" }, NOW);
    assert.equal(list.length, 1);
    assert.equal(list[0].url, "https://a.example/");
    assert.equal(list[0].title, "A");
    assert.equal(list[0].addedAt, NOW);
    assert.equal(list[0].read, false);
  });

  it("refuses a page that is not http or https", () => {
    assert.deepEqual(addToReadingList([], { url: "javascript:alert(1)", title: "bad" }, NOW), []);
    assert.deepEqual(addToReadingList([], { url: "file:///etc/passwd", title: "bad" }, NOW), []);
  });

  it("moves a saved page to the front and marks it unread again", () => {
    const first = addToReadingList([], { url: "https://a.example/", title: "A" }, NOW);
    const second = addToReadingList(first, { url: "https://b.example/", title: "B" }, NOW + 1);
    const read = markRead(second, "https://a.example/", true);
    const again = addToReadingList(read, { url: "https://a.example/", title: "A again" }, NOW + 2);
    assert.deepEqual(again.map((item) => item.url), ["https://a.example/", "https://b.example/"]);
    assert.equal(again[0].read, false);
    assert.equal(again[0].title, "A again");
    assert.equal(again.length, 2);
  });

  it("uses the URL as the title when none was given", () => {
    const [row] = addToReadingList([], { url: "https://a.example/", title: "   " }, NOW);
    assert.equal(row.title, "https://a.example/");
  });

  it("caps the list", () => {
    let list: ReadingListEntry[] = [];
    for (let index = 0; index < MAX_READING_LIST + 5; index++) {
      list = addToReadingList(list, { url: `https://example.com/${index}`, title: `Page ${index}` }, NOW + index);
    }
    assert.equal(list.length, MAX_READING_LIST);
    assert.equal(list[0].url, `https://example.com/${MAX_READING_LIST + 4}`);
  });

  it("does not mutate the input", () => {
    const original: ReadingListEntry[] = [];
    addToReadingList(original, { url: "https://a.example/", title: "A" }, NOW);
    assert.equal(original.length, 0);
  });
});

describe("removeFromReadingList and markRead", () => {
  const list = [entry("https://a.example/"), entry("https://b.example/")];

  it("removes only that URL", () => {
    assert.deepEqual(removeFromReadingList(list, "https://a.example/").map((item) => item.url), [
      "https://b.example/",
    ]);
  });

  it("marks one entry read and back", () => {
    const read = markRead(list, "https://a.example/", true);
    assert.equal(read[0].read, true);
    assert.equal(read[1].read, false);
    assert.equal(markRead(read, "https://a.example/", false)[0].read, false);
  });

  it("leaves the other entries alone", () => {
    assert.equal(list[0].read, false);
  });
});

describe("inReadingList and unreadCount", () => {
  const list = [entry("https://a.example/", "A", true), entry("https://b.example/")];

  it("finds a saved page by exact URL", () => {
    assert.equal(inReadingList(list, "https://a.example/"), true);
    assert.equal(inReadingList(list, "https://a.example/#top"), false);
  });

  it("counts the unread pages", () => {
    assert.equal(unreadCount(list), 1);
    assert.equal(unreadCount([]), 0);
  });
});

describe("sanitizeReadingList", () => {
  it("rejects anything that is not an array", () => {
    assert.deepEqual(sanitizeReadingList(null), []);
    assert.deepEqual(sanitizeReadingList({ url: "https://a.example/" }), []);
  });

  it("drops bad URLs, duplicates and junk rows", () => {
    const cleaned = sanitizeReadingList([
      { url: "javascript:alert(1)", title: "bad" },
      { url: "https://a.example/", title: "A", addedAt: NOW, read: true },
      { url: "https://a.example/", title: "again" },
      null,
      "nope",
      42,
    ]);
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].title, "A");
    assert.equal(cleaned[0].read, true);
  });

  it("repairs a missing date and a missing read flag", () => {
    const [row] = sanitizeReadingList([{ url: "https://a.example/" }]);
    assert.equal(typeof row.addedAt, "number");
    assert.equal(row.read, false);
    assert.equal(row.title, "");
  });

  it("caps the list", () => {
    const raw = Array.from({ length: MAX_READING_LIST + 10 }, (_, index) => ({
      url: `https://example.com/${index}`,
    }));
    assert.equal(sanitizeReadingList(raw).length, MAX_READING_LIST);
  });
});
