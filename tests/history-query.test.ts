import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { countByDay, dayKey, filterHistory, removeRange } from "../src/core/history";
import type { HistoryEntry } from "../src/types";

function entry(url: string, title: string, at: Date): HistoryEntry {
  return { url, title, visits: 1, firstVisit: at.getTime(), lastVisit: at.getTime() };
}

const tenthLate = new Date(2026, 11, 10, 23, 0); // 10 December 2026, 23:00 local
const eleventh = new Date(2026, 11, 11, 9, 30);
const firstEarly = new Date(2026, 11, 1, 0, 5);

const rows: HistoryEntry[] = [
  entry("https://example.com/alpha", "Alpha page", tenthLate),
  entry("https://beta.example.org/", "Beta fixture", eleventh),
  entry("https://gamma.example.net/start", "", firstEarly),
];

describe("dayKey", () => {
  it("uses the local calendar day", () => {
    assert.equal(dayKey(new Date(2026, 11, 10, 23, 0).getTime()), "2026-12-10");
    assert.equal(dayKey(new Date(2026, 0, 2, 0, 1).getTime()), "2026-01-02");
  });
});

describe("filterHistory", () => {
  it("matches a title, an address, and ignores case", () => {
    assert.deepEqual(
      filterHistory(rows, { text: "alpha", from: "", to: "" }).map((row) => row.url),
      ["https://example.com/alpha"],
    );
    assert.deepEqual(
      filterHistory(rows, { text: "BETA.EXAMPLE", from: "", to: "" }).map((row) => row.url),
      ["https://beta.example.org/"],
    );
    assert.deepEqual(
      filterHistory(rows, { text: "FIXTURE", from: "", to: "" }).map((row) => row.url),
      ["https://beta.example.org/"],
    );
  });

  it("returns every row for an empty filter", () => {
    assert.equal(filterHistory(rows, { text: "", from: "", to: "" }).length, 3);
    assert.equal(filterHistory(rows, { text: "   ", from: "", to: "" }).length, 3);
  });

  it("keeps a day range, inclusive at both ends", () => {
    assert.deepEqual(
      filterHistory(rows, { text: "", from: "2026-12-10", to: "" }).map((row) => row.url),
      ["https://example.com/alpha", "https://beta.example.org/"],
    );
    assert.deepEqual(
      filterHistory(rows, { text: "", from: "", to: "2026-12-10" }).map((row) => row.url),
      ["https://example.com/alpha", "https://gamma.example.net/start"],
    );
  });

  it("keeps a visit at 23:00 on the last day", () => {
    const kept = filterHistory(rows, { text: "", from: "2026-12-10", to: "2026-12-10" });
    assert.deepEqual(kept.map((row) => row.url), ["https://example.com/alpha"]);
  });

  it("combines the words and the range", () => {
    assert.deepEqual(
      filterHistory(rows, { text: "beta", from: "2026-12-01", to: "2026-12-10" }),
      [],
    );
    assert.deepEqual(
      filterHistory(rows, { text: "beta", from: "2026-12-11", to: "2026-12-11" }).map(
        (row) => row.url,
      ),
      ["https://beta.example.org/"],
    );
  });

  it("handles an empty list", () => {
    assert.deepEqual(filterHistory([], { text: "alpha", from: "", to: "" }), []);
  });
});

describe("removeRange", () => {
  it("keeps everything outside the days", () => {
    assert.deepEqual(
      removeRange(rows, { text: "", from: "2026-12-10", to: "2026-12-10" }).map((row) => row.url),
      ["https://beta.example.org/", "https://gamma.example.net/start"],
    );
  });

  it("keeps every row when it is given no days", () => {
    assert.equal(removeRange(rows, { text: "alpha", from: "", to: "" }).length, 3);
  });

  it("removes from a start day only, and up to an end day only", () => {
    assert.deepEqual(
      removeRange(rows, { text: "", from: "2026-12-11", to: "" }).map((row) => row.url),
      ["https://example.com/alpha", "https://gamma.example.net/start"],
    );
    assert.deepEqual(
      removeRange(rows, { text: "", from: "", to: "2026-12-01" }).map((row) => row.url),
      ["https://example.com/alpha", "https://beta.example.org/"],
    );
  });
});

describe("countByDay", () => {
  it("counts the visits of each day", () => {
    assert.deepEqual(countByDay(rows), {
      "2026-12-10": 1,
      "2026-12-11": 1,
      "2026-12-01": 1,
    });
  });
});
