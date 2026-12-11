import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  localSuggestions,
  mergeSuggestions,
  parseSuggestions,
  suggestionEndpoint,
} from "../src/core/suggest";

describe("suggestionEndpoint", () => {
  it("knows DuckDuckGo", () => {
    assert.equal(suggestionEndpoint("https://duckduckgo.com/?q={query}"), "https://duckduckgo.com/ac/");
    assert.equal(suggestionEndpoint("https://html.duckduckgo.com/html/?q={query}"), "https://duckduckgo.com/ac/");
  });

  it("says nothing for an engine it does not know", () => {
    assert.equal(suggestionEndpoint("https://www.google.com/search?q={query}"), null);
    assert.equal(suggestionEndpoint("https://search.example/?q={query}"), null);
    assert.equal(suggestionEndpoint("not a url"), null);
  });

  it("does not treat a lookalike host as DuckDuckGo", () => {
    assert.equal(suggestionEndpoint("https://duckduckgo.com.evil.test/?q={query}"), null);
  });
});

describe("parseSuggestions", () => {
  it("reads the phrase objects DuckDuckGo returns", () => {
    assert.deepEqual(parseSuggestions([{ phrase: "cats" }, { phrase: "cats and dogs" }]), [
      "cats",
      "cats and dogs",
    ]);
  });

  it("reads plain strings", () => {
    assert.deepEqual(parseSuggestions(["one", "two"]), ["one", "two"]);
  });

  it("drops repeats, blanks and junk", () => {
    assert.deepEqual(parseSuggestions(["a", "A", "  ", null, 3, { phrase: "" }]), ["a"]);
  });

  it("returns nothing for a payload that is not a list", () => {
    assert.deepEqual(parseSuggestions({ phrase: "x" }), []);
    assert.deepEqual(parseSuggestions(null), []);
  });
});

describe("mergeSuggestions", () => {
  const searchUrl = (query: string): string => `https://duckduckgo.com/?q=${encodeURIComponent(query)}`;

  it("keeps local rows first and adds engine rows after them", () => {
    const merged = mergeSuggestions(
      [{ url: "https://example.com/", title: "Example", kind: "history" }],
      ["example news"],
      searchUrl,
      8,
    );
    assert.equal(merged[0].title, "Example");
    assert.equal(merged[1].kind, "search");
    assert.equal(merged[1].url, "https://duckduckgo.com/?q=example%20news");
  });

  it("does not repeat a phrase the local rows already show", () => {
    const merged = mergeSuggestions(
      [{ url: "https://example.com/", title: "Example", kind: "bookmark" }],
      ["example", "Example"],
      searchUrl,
      8,
    );
    assert.equal(merged.length, 1);
  });

  it("respects the limit", () => {
    const merged = mergeSuggestions([], ["a", "b", "c", "d"], searchUrl, 2);
    assert.equal(merged.length, 2);
  });
});

describe("localSuggestions", () => {
  const bookmarks = [
    { url: "https://docs.example/guide", title: "Guide" },
    { url: "https://news.example/", title: "News" },
  ];
  const history = [
    { url: "https://docs.example/api", title: "API" },
    { url: "https://docs.example/guide", title: "Guide again" },
    { url: "https://other.example/", title: "Other" },
  ];

  it("puts a matching bookmark before a matching history row", () => {
    const rows = localSuggestions("docs", bookmarks, history, 6);
    assert.equal(rows[0].kind, "bookmark");
    assert.equal(rows[0].url, "https://docs.example/guide");
  });

  it("does not list the same URL twice", () => {
    const rows = localSuggestions("guide", bookmarks, history, 6);
    assert.equal(rows.filter((row) => row.url === "https://docs.example/guide").length, 1);
  });

  it("returns everything for an empty query", () => {
    assert.equal(localSuggestions("", bookmarks, history, 3).length, 3);
  });
});
