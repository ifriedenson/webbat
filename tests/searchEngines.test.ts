import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SEARCH_ENGINES, engineById, resolveSearchTemplate } from "../src/core/searchEngines";
import { DEFAULT_SEARCH_TEMPLATE } from "../src/core/url";

describe("SEARCH_ENGINES", () => {
  it("offers Google, DuckDuckGo, Bing and a custom entry", () => {
    assert.deepEqual(
      SEARCH_ENGINES.map((engine) => engine.id),
      ["google", "duckduckgo", "bing", "custom"],
    );
  });

  it("keeps {query} in every built-in template", () => {
    for (const engine of SEARCH_ENGINES.filter((item) => item.id !== "custom")) {
      assert.match(engine.template, /\{query\}/);
    }
  });
});

describe("engineById", () => {
  it("finds an engine by id, ignoring case and spaces", () => {
    assert.equal(engineById(" Google ")?.name, "Google");
    assert.equal(engineById("bing")?.name, "Bing");
  });

  it("returns null for an unknown id", () => {
    assert.equal(engineById("altavista"), null);
    assert.equal(engineById(""), null);
  });
});

describe("resolveSearchTemplate", () => {
  it("uses the chosen engine's template", () => {
    assert.equal(
      resolveSearchTemplate({ searchEngine: "google", searchTemplate: "" }),
      "https://www.google.com/search?q={query}",
    );
    assert.equal(
      resolveSearchTemplate({ searchEngine: "bing", searchTemplate: "https://example.com/?q={query}" }),
      "https://www.bing.com/search?q={query}",
    );
  });

  it("uses the custom template when custom is chosen", () => {
    assert.equal(
      resolveSearchTemplate({ searchEngine: "custom", searchTemplate: "https://search.example/?q={query}" }),
      "https://search.example/?q={query}",
    );
  });

  it("ignores a custom template without {query}", () => {
    assert.equal(
      resolveSearchTemplate({ searchEngine: "custom", searchTemplate: "https://search.example/" }),
      DEFAULT_SEARCH_TEMPLATE,
    );
  });

  it("falls back to DuckDuckGo for an unknown engine", () => {
    assert.equal(
      resolveSearchTemplate({ searchEngine: "altavista", searchTemplate: "https://x.example/?q={query}" }),
      DEFAULT_SEARCH_TEMPLATE,
    );
  });
});
