import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildSearchUrl,
  hostOf,
  isNavigableUrl,
  labelForUrl,
  normalizeInput,
  prettyUrl,
  sameDocument,
} from "../src/core/url";

describe("normalizeInput: things that are already addresses", () => {
  it("keeps a full https URL", () => {
    assert.deepEqual(normalizeInput("https://example.com/a?b=1#c"), {
      kind: "url",
      url: "https://example.com/a?b=1#c",
    });
  });

  it("adds https to a bare host", () => {
    assert.deepEqual(normalizeInput("example.com"), { kind: "url", url: "https://example.com/" });
  });

  it("treats a host with a path as a URL", () => {
    assert.equal(normalizeInput("obsidian.md/plugins")?.kind, "url");
    assert.equal(normalizeInput("obsidian.md/plugins")?.url, "https://obsidian.md/plugins");
  });

  it("handles localhost and ports", () => {
    assert.equal(normalizeInput("localhost:3000")?.url, "https://localhost:3000/");
    assert.equal(normalizeInput("127.0.0.1:8080/x")?.url, "https://127.0.0.1:8080/x");
  });

  it("handles a bracketed IPv6 host", () => {
    assert.equal(normalizeInput("[::1]:8080")?.url, "https://[::1]:8080/");
  });

  it("upgrades a protocol-relative address", () => {
    assert.deepEqual(normalizeInput("//example.com/x"), { kind: "url", url: "https://example.com/x" });
  });

  it("keeps about:blank", () => {
    assert.deepEqual(normalizeInput("about:blank"), { kind: "url", url: "about:blank" });
  });

  it("treats a dotted word without a known TLD as a search", () => {
    assert.equal(normalizeInput("version 1.2.3")?.kind, "search");
  });
});

describe("normalizeInput: search fallback", () => {
  it("searches for plain words", () => {
    const result = normalizeInput("electron webcontentsview");
    assert.equal(result?.kind, "search");
    assert.equal(result?.url, "https://duckduckgo.com/?q=electron%20webcontentsview");
  });

  it("encodes awkward characters", () => {
    const result = normalizeInput("a & b");
    assert.equal(result?.kind, "search");
    assert.equal(result?.url, "https://duckduckgo.com/?q=a%20%26%20b");
  });

  it("uses a custom template", () => {
    assert.equal(
      normalizeInput("cats", { searchTemplate: "https://kagi.com/search?q={query}" })?.url,
      "https://kagi.com/search?q=cats",
    );
  });

  it("falls back when a template forgets the placeholder", () => {
    assert.equal(
      normalizeInput("cats", { searchTemplate: "https://nope.example/" })?.url,
      "https://duckduckgo.com/?q=cats",
    );
  });

  it("returns null for empty input", () => {
    assert.equal(normalizeInput("   "), null);
  });
});

describe("normalizeInput: schemes that must never load", () => {
  for (const hostile of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox",
    "obsidian://open?vault=x",
    "chrome://settings",
    "file:///etc/passwd",
  ]) {
    it(`refuses ${hostile.slice(0, 28)}`, () => {
      assert.equal(normalizeInput(hostile), null);
    });
  }

  it("refuses about: pages other than blank", () => {
    assert.equal(normalizeInput("about:config"), null);
    assert.equal(normalizeInput("about:blank#x"), null);
  });

  it("allows file:// only when the setting is on", () => {
    assert.equal(normalizeInput("file:///tmp/page.html"), null);
    const allowed = normalizeInput("file:///tmp/page.html", { allowFileUrls: true });
    assert.equal(allowed?.kind, "url");
    assert.equal(allowed?.url, "file:///tmp/page.html");
  });
});

describe("isNavigableUrl", () => {
  it("accepts http, https and blank", () => {
    assert.equal(isNavigableUrl("http://example.com"), true);
    assert.equal(isNavigableUrl("https://example.com"), true);
    assert.equal(isNavigableUrl("about:blank"), true);
  });

  it("rejects everything else", () => {
    assert.equal(isNavigableUrl("javascript:1"), false);
    assert.equal(isNavigableUrl("about:config"), false);
    assert.equal(isNavigableUrl("not a url"), false);
    assert.equal(isNavigableUrl("file:///tmp/x.html"), false);
    assert.equal(isNavigableUrl("file:///tmp/x.html", { allowFileUrls: true }), true);
  });
});

describe("address bar formatting", () => {
  it("hides scheme, www and a bare slash", () => {
    assert.equal(prettyUrl("https://www.example.com/"), "example.com");
    assert.equal(prettyUrl("https://example.com/a?b=1"), "example.com/a?b=1");
    assert.equal(prettyUrl("http://localhost:3000/x"), "localhost:3000/x");
    assert.equal(prettyUrl("about:blank"), "about:blank");
  });

  it("returns unparsable input unchanged", () => {
    assert.equal(prettyUrl("nonsense"), "nonsense");
  });

  it("reads the host without www", () => {
    assert.equal(hostOf("https://www.example.com/x"), "example.com");
    assert.equal(hostOf("nonsense"), "");
  });

  it("ignores fragments when comparing documents", () => {
    assert.equal(sameDocument("https://a.com/x#1", "https://a.com/x#2"), true);
    assert.equal(sameDocument("https://a.com/x", "https://a.com/y"), false);
  });

  it("labels a blank tab", () => {
    assert.equal(labelForUrl(""), "New tab");
    assert.equal(labelForUrl("about:blank"), "New tab");
    assert.equal(labelForUrl("https://www.example.com/a"), "example.com");
  });
});

describe("buildSearchUrl", () => {
  it("trims the query", () => {
    assert.equal(buildSearchUrl("  cats  "), "https://duckduckgo.com/?q=cats");
  });
});
