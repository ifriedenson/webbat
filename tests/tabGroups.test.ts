import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_GROUP_URLS,
  MAX_TAB_GROUPS,
  findTabGroup,
  removeTabGroup,
  sanitizeTabGroups,
  saveTabGroup,
} from "../src/core/tabGroups";
import type { TabGroup } from "../src/core/tabGroups";

const NOW = Date.UTC(2024, 4, 4, 12, 0, 0);

function group(name: string, urls: string[], createdAt = NOW): TabGroup {
  return { name, urls, createdAt };
}

describe("saveTabGroup", () => {
  it("saves a named group at the front", () => {
    const groups = saveTabGroup([], "Work", ["https://a.example/", "https://b.example/"], NOW);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].name, "Work");
    assert.deepEqual(groups[0].urls, ["https://a.example/", "https://b.example/"]);
    assert.equal(groups[0].createdAt, NOW);
  });

  it("trims the name and collapses whitespace", () => {
    const [saved] = saveTabGroup([], "  Work   today  ", ["https://a.example/"], NOW);
    assert.equal(saved.name, "Work today");
  });

  it("refuses an empty name or an empty list", () => {
    assert.deepEqual(saveTabGroup([], "   ", ["https://a.example/"], NOW), []);
    assert.deepEqual(saveTabGroup([], "Work", [], NOW), []);
    assert.deepEqual(saveTabGroup([], "Work", ["javascript:alert(1)"], NOW), []);
  });

  it("replaces a group with the same name in any letter case", () => {
    const first = saveTabGroup([], "Work", ["https://a.example/"], NOW);
    const second = saveTabGroup(first, "work", ["https://b.example/"], NOW + 1);
    assert.equal(second.length, 1);
    assert.equal(second[0].name, "work");
    assert.deepEqual(second[0].urls, ["https://b.example/"]);
  });

  it("moves a replaced group to the front", () => {
    let groups = saveTabGroup([], "Work", ["https://a.example/"], NOW);
    groups = saveTabGroup(groups, "Reading", ["https://b.example/"], NOW + 1);
    groups = saveTabGroup(groups, "Work", ["https://c.example/"], NOW + 2);
    assert.deepEqual(groups.map((item) => item.name), ["Work", "Reading"]);
  });

  it("de-duplicates URLs and drops the ones that are not http or https", () => {
    const [saved] = saveTabGroup(
      [],
      "Mixed",
      ["https://a.example/", "https://a.example/", "file:///etc/passwd", "https://b.example/"],
      NOW,
    );
    assert.deepEqual(saved.urls, ["https://a.example/", "https://b.example/"]);
  });

  it("caps the URLs in a group and the number of groups", () => {
    const many = Array.from({ length: MAX_GROUP_URLS + 5 }, (_, index) => `https://example.com/${index}`);
    const [saved] = saveTabGroup([], "Big", many, NOW);
    assert.equal(saved.urls.length, MAX_GROUP_URLS);

    let groups: TabGroup[] = [];
    for (let index = 0; index < MAX_TAB_GROUPS + 3; index++) {
      groups = saveTabGroup(groups, `Group ${index}`, ["https://a.example/"], NOW + index);
    }
    assert.equal(groups.length, MAX_TAB_GROUPS);
  });

  it("does not mutate the input", () => {
    const original: TabGroup[] = [];
    saveTabGroup(original, "Work", ["https://a.example/"], NOW);
    assert.equal(original.length, 0);
  });
});

describe("removeTabGroup and findTabGroup", () => {
  const groups = [group("Work", ["https://a.example/"]), group("Reading", ["https://b.example/"])];

  it("removes a group by name, ignoring case", () => {
    assert.deepEqual(removeTabGroup(groups, "WORK").map((item) => item.name), ["Reading"]);
  });

  it("finds a group by name, ignoring case", () => {
    assert.equal(findTabGroup(groups, "reading")?.urls[0], "https://b.example/");
    assert.equal(findTabGroup(groups, "missing"), null);
  });
});

describe("sanitizeTabGroups", () => {
  it("rejects anything that is not an array", () => {
    assert.deepEqual(sanitizeTabGroups(null), []);
    assert.deepEqual(sanitizeTabGroups("nope"), []);
  });

  it("drops rows without a name or without a usable URL", () => {
    const cleaned = sanitizeTabGroups([
      { name: "  ", urls: ["https://a.example/"] },
      { name: "Empty", urls: [] },
      { name: "Bad", urls: ["javascript:alert(1)"] },
      { name: "Good", urls: ["https://a.example/"] },
      null,
      7,
    ]);
    assert.deepEqual(cleaned.map((item) => item.name), ["Good"]);
  });

  it("keeps the first group when two names match ignoring case", () => {
    const cleaned = sanitizeTabGroups([
      { name: "Work", urls: ["https://a.example/"] },
      { name: "work", urls: ["https://b.example/"] },
    ]);
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].urls[0], "https://a.example/");
  });

  it("repairs a missing date", () => {
    const [row] = sanitizeTabGroups([{ name: "Work", urls: ["https://a.example/"] }]);
    assert.equal(typeof row.createdAt, "number");
  });
});
