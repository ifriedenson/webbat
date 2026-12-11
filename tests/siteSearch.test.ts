import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  findSiteSearch,
  formatSiteSearch,
  normalizeSiteKey,
  parseSiteSearch,
  siteSearchUrl,
} from "../src/core/siteSearch";

describe("normalizeSiteKey", () => {
  it("reduces a typed address to its host", () => {
    assert.equal(normalizeSiteKey("https://www.example.com/a?b=1"), "example.com");
    assert.equal(normalizeSiteKey("  EXAMPLE.com/Path  "), "example.com");
    assert.equal(normalizeSiteKey("en.wikipedia.org"), "en.wikipedia.org");
  });

  it("refuses text that is not a host", () => {
    assert.equal(normalizeSiteKey("plain words"), "");
    assert.equal(normalizeSiteKey("localhost"), "");
    assert.equal(normalizeSiteKey(""), "");
  });
});

describe("parseSiteSearch", () => {
  it("reads one template per line, with a space or an equals sign", () => {
    const list = parseSiteSearch(
      [
        "# comments are ignored",
        "example.com https://example.com/search?q={query}",
        "wiki = https://en.wikipedia.org/w/index.php?search={query}",
        "",
      ].join("\n"),
    );
    assert.deepEqual(list, [
      { site: "example.com", template: "https://example.com/search?q={query}" },
      { site: "wiki", template: "https://en.wikipedia.org/w/index.php?search={query}" },
    ]);
  });

  it("drops a template without {query}, without http, or a duplicate site", () => {
    const list = parseSiteSearch(
      [
        "a.com https://a.com/?q={query}",
        "a.com https://a.com/other?q={query}",
        "b.com https://b.com/search",
        "c.com ftp://c.com/?q={query}",
      ].join("\n"),
    );
    assert.equal(list.length, 1);
    assert.equal(list[0].site, "a.com");
  });

  it("round-trips through the settings text", () => {
    const text = "a.com https://a.com/?q={query}\nb.com https://b.com/?s={query}";
    assert.equal(formatSiteSearch(parseSiteSearch(text)), text);
  });
});

describe("findSiteSearch", () => {
  const list = parseSiteSearch("example.com https://example.com/?q={query}");

  it("matches the host, a subdomain and a typed address", () => {
    assert.equal(findSiteSearch(list, "example.com")?.site, "example.com");
    assert.equal(findSiteSearch(list, "docs.example.com")?.site, "example.com");
    assert.equal(findSiteSearch(list, "https://example.com/page")?.site, "example.com");
  });

  it("does not match another site", () => {
    assert.equal(findSiteSearch(list, "other.com"), null);
    assert.equal(findSiteSearch(list, "notexample.com"), null);
    assert.equal(findSiteSearch(list, ""), null);
  });
});

describe("siteSearchUrl", () => {
  it("puts the escaped words where {query} is", () => {
    assert.equal(
      siteSearchUrl("https://example.com/?q={query}", "two words & a +"),
      "https://example.com/?q=two%20words%20%26%20a%20%2B",
    );
  });

  it("returns nothing for an empty search", () => {
    assert.equal(siteSearchUrl("https://example.com/?q={query}", "   "), "");
  });
});
