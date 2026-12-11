import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_DOWNLOADS,
  canCancel,
  canOpen,
  canPause,
  canResume,
  downloadTotals,
  isActiveState,
  sanitizeDownloads,
  upsertDownload,
} from "../src/core/downloads";
import { describeDownload } from "../src/core/downloadName";
import type { DownloadRecord } from "../src/types";

function record(overrides: Partial<DownloadRecord> = {}): DownloadRecord {
  return {
    id: 1,
    filename: "file.zip",
    savePath: "/home/me/Downloads/file.zip",
    url: "https://example.com/file.zip",
    mimeType: "application/zip",
    totalBytes: 1000,
    receivedBytes: 250,
    state: "progressing",
    startedAt: 1_700_000_000_000,
    canResume: false,
    paused: false,
    ...overrides,
  };
}

describe("download buttons", () => {
  it("pauses only a running download", () => {
    assert.equal(canPause(record()), true);
    assert.equal(canPause(record({ paused: true })), false);
    assert.equal(canPause(record({ state: "completed" })), false);
    assert.equal(canPause(record({ state: "interrupted" })), false);
  });

  it("resumes a paused download", () => {
    assert.equal(canResume(record({ paused: true })), true);
  });

  it("resumes an interrupted download only when Chromium says it can", () => {
    assert.equal(canResume(record({ state: "interrupted", canResume: false })), false);
    assert.equal(canResume(record({ state: "interrupted", canResume: true })), true);
  });

  it("does not resume a finished download", () => {
    assert.equal(canResume(record({ state: "completed", canResume: true })), false);
  });

  it("cancels a running or interrupted download only", () => {
    assert.equal(canCancel(record()), true);
    assert.equal(canCancel(record({ state: "interrupted" })), true);
    assert.equal(canCancel(record({ state: "completed" })), false);
    assert.equal(canCancel(record({ state: "cancelled" })), false);
  });

  it("opens a finished download that has a path", () => {
    assert.equal(canOpen(record({ state: "completed" })), true);
    assert.equal(canOpen(record({ state: "completed", savePath: "" })), false);
    assert.equal(canOpen(record()), false);
  });

  it("counts running and interrupted downloads as active", () => {
    assert.equal(isActiveState("progressing"), true);
    assert.equal(isActiveState("interrupted"), true);
    assert.equal(isActiveState("completed"), false);
    assert.equal(isActiveState("cancelled"), false);
  });
});

describe("describeDownload", () => {
  it("says a paused download is paused", () => {
    assert.equal(describeDownload(record({ paused: true })), "Paused at 250 B");
  });

  it("shows progress while running", () => {
    assert.equal(describeDownload(record()), "25% of 1000 B");
  });

  it("shows the size when finished", () => {
    assert.equal(describeDownload(record({ state: "completed", receivedBytes: 1000 })), "1000 B");
  });

  it("says when a download was cancelled", () => {
    assert.equal(describeDownload(record({ state: "cancelled" })), "Cancelled");
  });
});

describe("upsertDownload", () => {
  it("adds a new download at the front", () => {
    const list = upsertDownload([], record({ id: 2 }));
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 2);
  });

  it("replaces the same download instead of adding it twice", () => {
    const first = upsertDownload([], record({ id: 7, receivedBytes: 10 }));
    const second = upsertDownload(first, record({ id: 7, receivedBytes: 900 }));
    assert.equal(second.length, 1);
    assert.equal(second[0].receivedBytes, 900);
  });

  it("sorts newest first", () => {
    let list: DownloadRecord[] = [];
    list = upsertDownload(list, record({ id: 1, startedAt: 100 }));
    list = upsertDownload(list, record({ id: 2, startedAt: 300 }));
    list = upsertDownload(list, record({ id: 3, startedAt: 200 }));
    assert.deepEqual(list.map((item) => item.id), [2, 3, 1]);
  });

  it("caps the list", () => {
    const many = Array.from({ length: MAX_DOWNLOADS }, (_, index) =>
      record({ id: index + 1, startedAt: index }),
    );
    const next = upsertDownload(many, record({ id: 999, startedAt: 10_000 }));
    assert.equal(next.length, MAX_DOWNLOADS);
    assert.equal(next[0].id, 999);
  });

  it("does not mutate the input", () => {
    const original = [record({ id: 1 })];
    upsertDownload(original, record({ id: 2 }));
    assert.equal(original.length, 1);
  });
});

describe("downloadTotals", () => {
  it("adds up what was received and counts active downloads", () => {
    const totals = downloadTotals([
      record({ id: 1, receivedBytes: 100 }),
      record({ id: 2, receivedBytes: 900, state: "completed" }),
      record({ id: 3, receivedBytes: 5, state: "interrupted" }),
    ]);
    assert.deepEqual(totals, { count: 3, received: 1005, active: 2 });
  });
});

describe("sanitizeDownloads", () => {
  it("rejects anything that is not an array", () => {
    assert.deepEqual(sanitizeDownloads(null), []);
    assert.deepEqual(sanitizeDownloads("nope"), []);
  });

  it("drops rows without an id", () => {
    const cleaned = sanitizeDownloads([
      { filename: "no-id" },
      { id: 4, filename: "kept.zip", state: "completed" },
    ]);
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].id, 4);
  });

  it("repairs missing fields", () => {
    const [row] = sanitizeDownloads([{ id: 1 }]);
    assert.equal(row.totalBytes, 0);
    assert.equal(row.canResume, false);
    assert.equal(row.paused, false);
    assert.equal(row.state, "interrupted");
  });
});
