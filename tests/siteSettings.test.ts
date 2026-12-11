import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  EMPTY_RULES,
  describeRules,
  hasAnyRule,
  hostKey,
  hostsWithRules,
  rulesFor,
  sanitizeSiteRules,
  toggleRule,
  writeRules,
} from "../src/core/siteSettings";
import type { SiteRules } from "../src/types";

describe("hostKey", () => {
  it("takes the host from a URL and drops www", () => {
    assert.equal(hostKey("https://www.example.com/a?b=c"), "example.com");
    assert.equal(hostKey("http://Example.COM:8080/"), "example.com");
  });

  it("accepts a bare host name", () => {
    assert.equal(hostKey("example.com"), "example.com");
    assert.equal(hostKey("www.example.com"), "example.com");
  });

  it("refuses anything that is not a host", () => {
    assert.equal(hostKey(""), "");
    assert.equal(hostKey("javascript:alert(1)"), "");
    assert.equal(hostKey("file:///etc/passwd"), "");
    assert.equal(hostKey("not a host"), "");
  });
});

describe("rulesFor", () => {
  const all: Record<string, SiteRules> = {
    "example.com": { ...EMPTY_RULES, blockImages: true },
  };

  it("returns no overrides for an unknown host", () => {
    assert.deepEqual(rulesFor(all, "https://other.example/"), EMPTY_RULES);
  });

  it("finds the rules for a page URL, with or without www", () => {
    assert.equal(rulesFor(all, "https://www.example.com/page").blockImages, true);
    assert.equal(rulesFor(all, "example.com").blockImages, true);
  });

  it("does not let a caller change the stored rules", () => {
    const rules = rulesFor(all, "example.com");
    rules.blockImages = false;
    assert.equal(all["example.com"].blockImages, true);
  });
});

describe("writeRules and toggleRule", () => {
  it("stores a host once a flag is on", () => {
    const next = writeRules({}, "https://example.com/", { ...EMPTY_RULES, blockScripts: true });
    assert.equal(next["example.com"].blockScripts, true);
  });

  it("removes the host when every flag is off again", () => {
    const on = writeRules({}, "example.com", { ...EMPTY_RULES, blockCookies: true });
    const off = writeRules(on, "example.com", EMPTY_RULES);
    assert.deepEqual(off, {});
  });

  it("toggles one flag and leaves the others alone", () => {
    let all: Record<string, SiteRules> = writeRules({}, "example.com", {
      ...EMPTY_RULES,
      dark: true,
    });
    all = toggleRule(all, "example.com", "blockImages");
    assert.equal(all["example.com"].dark, true);
    assert.equal(all["example.com"].blockImages, true);
    all = toggleRule(all, "example.com", "blockImages");
    assert.equal(all["example.com"].blockImages, false);
    assert.equal(all["example.com"].dark, true);
  });

  it("ignores a host it cannot read", () => {
    assert.deepEqual(toggleRule({}, "javascript:alert(1)", "dark"), {});
  });
});

describe("describeRules and hostsWithRules", () => {
  it("says when nothing is set", () => {
    assert.equal(describeRules(EMPTY_RULES), "no overrides");
    assert.equal(hasAnyRule(EMPTY_RULES), false);
  });

  it("lists what is on", () => {
    const text = describeRules({ ...EMPTY_RULES, blockImages: true, dark: true });
    assert.equal(text, "images blocked, forced dark");
  });

  it("lists only hosts with a real override, sorted", () => {
    const hosts = hostsWithRules({
      "b.example": { ...EMPTY_RULES, dark: true },
      "a.example": { ...EMPTY_RULES, blockScripts: true },
      "c.example": { ...EMPTY_RULES },
    });
    assert.deepEqual(hosts, ["a.example", "b.example"]);
  });
});

describe("sanitizeSiteRules", () => {
  it("rejects anything that is not an object", () => {
    assert.deepEqual(sanitizeSiteRules(null), {});
    assert.deepEqual(sanitizeSiteRules([]), {});
    assert.deepEqual(sanitizeSiteRules("nope"), {});
  });

  it("keeps only real flags, and drops hosts with none", () => {
    const cleaned = sanitizeSiteRules({
      "https://www.example.com/": { blockImages: "yes", dark: 1, blockScripts: true },
      "empty.example": { dark: false },
      "javascript:alert(1)": { dark: true },
    });
    assert.deepEqual(Object.keys(cleaned), ["example.com"]);
    assert.equal(cleaned["example.com"].blockScripts, true);
    assert.equal(cleaned["example.com"].blockImages, false);
    assert.equal(cleaned["example.com"].dark, false);
  });
});

describe("per-site zoom", () => {
  it("keeps a zoom rule and reports it in one sentence", () => {
    const rules = writeRules({}, "https://example.com/page", { ...EMPTY_RULES, zoom: 1.25 });
    assert.equal(rules["example.com"].zoom, 1.25);
    assert.match(describeRules(rules["example.com"]), /zoom 125%/);
  });

  it("counts a zoom alone as a real override", () => {
    assert.equal(hasAnyRule({ ...EMPTY_RULES, zoom: 1.5 }), true);
    assert.equal(hasAnyRule({ ...EMPTY_RULES }), false);
    assert.deepEqual(hostsWithRules({ "a.example": { ...EMPTY_RULES, zoom: 0.8 } }), ["a.example"]);
  });

  it("drops the host again when the zoom goes back to 100 %", () => {
    const zoomed = writeRules({}, "a.example", { ...EMPTY_RULES, zoom: 1.4 });
    const reset = writeRules(zoomed, "a.example", { ...EMPTY_RULES, zoom: 0 });
    assert.deepEqual(reset, {});
  });

  it("sanitizes a saved zoom and rejects nonsense", () => {
    const cleaned = sanitizeSiteRules({
      "a.example": { zoom: 1.3 },
      "b.example": { zoom: 9 },
      "c.example": { zoom: "big" },
      "d.example": { zoom: 1 },
    });
    assert.equal(cleaned["a.example"].zoom, 1.3);
    assert.equal(cleaned["b.example"], undefined);
    assert.equal(cleaned["c.example"], undefined);
    assert.equal(cleaned["d.example"], undefined);
  });
});
