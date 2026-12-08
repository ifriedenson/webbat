import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_HISTORY_ENTRIES,
  clearHistory,
  recordVisit,
  removeHistoryEntry,
  sanitizeHistory,
  searchHistory,
} from "../src/core/history";
import type { HistoryEntry } from "../src/types";

const HOUR = 3_600_000;
const NOW = Date.UTC(2024, 4, 4, 12, 0, 0);

function entry(url: string, title: string, lastVisit = NOW, visits = 1): HistoryEntry {
  return { url, title, visits, firstVisit: lastVisit, lastVisit };
}

describe("recordVisit", () => {
  it("adds a new page", () => {
    const next = recordVisit([], "https://example.com/", "Example", NOW);
    assert.equal(next.length, 1);
    assert.deepEqual(
      { url: next[0].url, title: next[0].title, visits: next[0].visits },
      { url: "https://example.com/", title: "Example", visits: 1 },
    );
  });

  it("folds a repeat visit into the same row", () => {
    const first = recordVisit([], "https://example.com/", "Example", NOW);
    const second = recordVisit(first, "https://example.com/", "Example — now", NOW + 1000);
    assert.equal(second.length, 1);
    assert.equal(second[0].visits, 2);
    assert.equal(second[0].lastVisit, NOW + 1000);
    assert.equal(second[0].firstVisit, NOW);
    assert.equal(second[0].title, "Example — now");
  });

  it("keeps the old title when a later visit has none", () => {
    const first = recordVisit([], "https://example.com/", "Example", NOW);
    const second = recordVisit(first, "https://example.com/", "  ", NOW + 1);
    assert.equal(second[0].title, "Example");
  });

  it("sorts newest first", () => {
    let entries: HistoryEntry[] = [];
    entries = recordVisit(entries, "https://a.com/", "A", NOW);
    entries = recordVisit(entries, "https://b.com/", "B", NOW + 5000);
    assert.deepEqual(
      entries.map((item) => item.url),
      ["https://b.com/", "https://a.com/"],
    );
  });

  it("ignores addresses that are not pages", () => {
    const entries = recordVisit([], "about:blank", "", NOW);
    assert.equal(entries.length, 0);
    assert.equal(recordVisit([], "javascript:alert(1)", "", NOW).length, 0);
  });

  it("does not mutate the input array", () => {
    const original: HistoryEntry[] = [];
    recordVisit(original, "https://example.com/", "x", NOW);
    assert.equal(original.length, 0);
  });

  it("caps the list", () => {
    const many: HistoryEntry[] = Array.from({ length: MAX_HISTORY_ENTRIES }, (_, index) =>
      entry(`https://example.com/${index}`, `Page ${index}`, NOW - index * 1000),
    );
    const next = recordVisit(many, "https://fresh.example/", "Fresh", NOW + 1000);
    assert.equal(next.length, MAX_HISTORY_ENTRIES);
    assert.equal(next[0].url, "https://fresh.example/");
  });
});

describe("searchHistory", () => {
  const history: HistoryEntry[] = [
    entry("https://developer.mozilla.org/en-US/docs/Web", "MDN Web Docs", NOW - 30 * HOUR, 5),
    entry("https://example.com/blog/web-notes", "Notes about the web", NOW - 2 * HOUR, 2),
    entry("https://unrelated.example/recipe", "Soup", NOW - 200 * HOUR, 1),
  ];

  it("prefers a host that starts with the query", () => {
    const results = searchHistory(history, "example", 5, NOW);
    assert.equal(results[0].url, "https://example.com/blog/web-notes");
  });

  it("matches titles too", () => {
    const results = searchHistory(history, "soup", 5, NOW);
    assert.deepEqual(
      results.map((item) => item.url),
      ["https://unrelated.example/recipe"],
    );
  });

  it("requires every token to match", () => {
    assert.equal(searchHistory(history, "web soup", 5, NOW).length, 0);
    assert.equal(searchHistory(history, "web docs", 5, NOW).length, 1);
  });

  it("is case insensitive", () => {
    assert.equal(searchHistory(history, "MDN", 5, NOW)[0].url, "https://developer.mozilla.org/en-US/docs/Web");
  });

  it("returns recent pages for an empty query", () => {
    const results = searchHistory(history, "", 2, NOW);
    assert.equal(results.length, 2);
    assert.equal(results[0].url, "https://example.com/blog/web-notes");
  });

  it("respects the limit", () => {
    assert.equal(searchHistory(history, "", 1, NOW).length, 1);
  });

  it("ranks a recent visit above an older identical match", () => {
    const twins: HistoryEntry[] = [
      entry("https://same.example/a", "Same", NOW - 400 * HOUR, 1),
      entry("https://same.example/b", "Same", NOW - HOUR, 1),
    ];
    assert.equal(searchHistory(twins, "same", 5, NOW)[0].url, "https://same.example/b");
  });
});

describe("history housekeeping", () => {
  it("removes one entry", () => {
    const history = [entry("https://a.com/", "A"), entry("https://b.com/", "B")];
    assert.deepEqual(
      removeHistoryEntry(history, "https://a.com/").map((item) => item.url),
      ["https://b.com/"],
    );
  });

  it("clears", () => {
    assert.deepEqual(clearHistory(), []);
  });
});

describe("sanitizeHistory", () => {
  it("rejects anything that is not an array", () => {
    assert.deepEqual(sanitizeHistory(null), []);
    assert.deepEqual(sanitizeHistory({ url: "https://a.com/" }), []);
  });

  it("drops rows with unusable URLs", () => {
    const rows = [
      { url: "javascript:alert(1)", title: "bad" },
      { url: "about:blank", title: "bad" },
      { url: 42, title: "bad" },
      null,
      "nope",
      { url: "https://good.example/", title: "Good", visits: 3, lastVisit: NOW, firstVisit: NOW },
    ];
    const cleaned = sanitizeHistory(rows);
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].url, "https://good.example/");
    assert.equal(cleaned[0].visits, 3);
  });

  it("de-duplicates URLs", () => {
    const cleaned = sanitizeHistory([
      { url: "https://a.com/", title: "one" },
      { url: "https://a.com/", title: "two" },
    ]);
    assert.equal(cleaned.length, 1);
  });

  it("repairs missing numbers", () => {
    const [row] = sanitizeHistory([{ url: "https://a.com/" }]);
    assert.equal(row.visits, 1);
    assert.equal(typeof row.lastVisit, "number");
    assert.equal(row.title, "");
  });

  it("truncates absurd titles", () => {
    const [row] = sanitizeHistory([{ url: "https://a.com/", title: "x".repeat(2000) }]);
    assert.equal(row.title.length, 500);
  });
});
