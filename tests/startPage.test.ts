import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ROOT_FOLDER } from "../src/core/bookmarks";
import { MAX_FAVOURITES, MAX_FREQUENT, MAX_READING, buildStartPage } from "../src/core/startPage";
import type { ReadingListEntry } from "../src/core/readingList";
import type { BookmarkEntry, HistoryEntry } from "../src/types";

const NOW = Date.UTC(2024, 4, 4, 12, 0, 0);

function bookmark(url: string, title = url, folder = ROOT_FOLDER, addedAt = NOW): BookmarkEntry {
  return { url, title, folder, addedAt };
}

function visit(url: string, visits: number, lastVisit = NOW, title = url): HistoryEntry {
  return { url, title, visits, firstVisit: NOW - 1000, lastVisit };
}

function saved(url: string, read = false, title = url): ReadingListEntry {
  return { url, title, addedAt: NOW, read };
}

describe("buildStartPage", () => {
  it("shows the bookmarks bar root as favourites, newest first", () => {
    const data = buildStartPage({
      bookmarks: [
        bookmark("https://old.example/", "Old", ROOT_FOLDER, NOW - 10),
        bookmark("https://new.example/", "New", ROOT_FOLDER, NOW),
        bookmark("https://filed.example/", "Filed", "Work", NOW + 10),
      ],
      history: [],
      readingList: [],
    });
    assert.deepEqual(data.favourites.map((item) => item.url), [
      "https://new.example/",
      "https://old.example/",
    ]);
  });

  it("treats an empty folder name as the root too", () => {
    const data = buildStartPage({
      bookmarks: [bookmark("https://a.example/", "A", "")],
      history: [],
      readingList: [],
    });
    assert.equal(data.favourites.length, 1);
  });

  it("caps favourites at the limit", () => {
    const bookmarks = Array.from({ length: MAX_FAVOURITES + 4 }, (_, index) =>
      bookmark(`https://example.com/${index}`, `Page ${index}`, ROOT_FOLDER, NOW + index),
    );
    const data = buildStartPage({ bookmarks, history: [], readingList: [] });
    assert.equal(data.favourites.length, MAX_FAVOURITES);
    assert.equal(data.favourites[0].url, `https://example.com/${MAX_FAVOURITES + 3}`);
  });

  it("honours a smaller limit", () => {
    const bookmarks = Array.from({ length: 5 }, (_, index) => bookmark(`https://example.com/${index}`));
    const data = buildStartPage({ bookmarks, history: [], readingList: [] }, 2);
    assert.equal(data.favourites.length, 2);
  });

  it("ranks frequent pages by visits, then by the last visit", () => {
    const data = buildStartPage({
      bookmarks: [],
      history: [
        visit("https://rare.example/", 1, NOW),
        visit("https://often.example/", 9, NOW - 100),
        visit("https://tie.example/", 9, NOW),
      ],
      readingList: [],
    });
    assert.deepEqual(data.frequent.map((item) => item.url), [
      "https://tie.example/",
      "https://often.example/",
      "https://rare.example/",
    ]);
    assert.equal(data.frequent[0].visits, 9);
  });

  it("leaves favourites out of the frequent list", () => {
    const data = buildStartPage({
      bookmarks: [bookmark("https://a.example/", "A")],
      history: [visit("https://a.example/", 20), visit("https://b.example/", 2)],
      readingList: [],
    });
    assert.deepEqual(data.frequent.map((item) => item.url), ["https://b.example/"]);
  });

  it("caps the frequent list", () => {
    const history = Array.from({ length: MAX_FREQUENT + 5 }, (_, index) =>
      visit(`https://example.com/${index}`, index + 1),
    );
    const data = buildStartPage({ bookmarks: [], history, readingList: [] });
    assert.equal(data.frequent.length, MAX_FREQUENT);
  });

  it("shows only unread reading list pages, newest first", () => {
    const data = buildStartPage({
      bookmarks: [],
      history: [],
      readingList: [
        saved("https://new.example/", false, "New"),
        saved("https://done.example/", true, "Done"),
        saved("https://next.example/", false, "Next"),
      ],
    });
    assert.deepEqual(data.reading.map((item) => item.url), [
      "https://new.example/",
      "https://next.example/",
    ]);
  });

  it("caps the reading list section", () => {
    const readingList = Array.from({ length: MAX_READING + 3 }, (_, index) =>
      saved(`https://example.com/${index}`),
    );
    const data = buildStartPage({ bookmarks: [], history: [], readingList });
    assert.equal(data.reading.length, MAX_READING);
  });

  it("falls back to the URL when a title is empty", () => {
    const data = buildStartPage({
      bookmarks: [bookmark("https://a.example/", "  ")],
      history: [visit("https://b.example/", 1, NOW, "")],
      readingList: [saved("https://c.example/", false, "")],
    });
    assert.equal(data.favourites[0].title, "https://a.example/");
    assert.equal(data.frequent[0].title, "https://b.example/");
    assert.equal(data.reading[0].title, "https://c.example/");
  });

  it("returns empty sections for empty input", () => {
    const data = buildStartPage({ bookmarks: [], history: [], readingList: [] });
    assert.deepEqual(data, { favourites: [], frequent: [], reading: [] });
  });
});
