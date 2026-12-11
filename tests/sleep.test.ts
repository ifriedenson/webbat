import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { shouldSleep, sleepCandidates, type SleepCandidate } from "../src/core/sleep";

const NOW = Date.UTC(2024, 4, 4, 12, 0, 0);
const MINUTE = 60_000;

function tab(overrides: Partial<SleepCandidate> = {}): SleepCandidate {
  return {
    sleeping: false,
    private: false,
    pinned: false,
    audible: false,
    lastActive: NOW - 30 * MINUTE,
    ...overrides,
  };
}

describe("shouldSleep", () => {
  it("is off when the setting is zero or negative", () => {
    assert.equal(shouldSleep(tab(), NOW, 0), false);
    assert.equal(shouldSleep(tab(), NOW, -5), false);
  });

  it("sleeps an idle background tab", () => {
    assert.equal(shouldSleep(tab(), NOW, 15), true);
  });

  it("keeps a tab that was used inside the window", () => {
    assert.equal(shouldSleep(tab({ lastActive: NOW - 5 * MINUTE }), NOW, 15), false);
  });

  it("sleeps exactly at the threshold", () => {
    assert.equal(shouldSleep(tab({ lastActive: NOW - 15 * MINUTE }), NOW, 15), true);
    assert.equal(shouldSleep(tab({ lastActive: NOW - 15 * MINUTE + 1 }), NOW, 15), false);
  });

  it("never sleeps a private, pinned, audible or already sleeping tab", () => {
    assert.equal(shouldSleep(tab({ private: true }), NOW, 15), false);
    assert.equal(shouldSleep(tab({ pinned: true }), NOW, 15), false);
    assert.equal(shouldSleep(tab({ audible: true }), NOW, 15), false);
    assert.equal(shouldSleep(tab({ sleeping: true }), NOW, 15), false);
  });
});

describe("sleepCandidates", () => {
  const tabs = [
    { id: "tab-1", ...tab({ lastActive: NOW - 40 * MINUTE }) },
    { id: "tab-2", ...tab({ lastActive: NOW - 40 * MINUTE }) },
    { id: "tab-3", ...tab({ lastActive: NOW - 40 * MINUTE, pinned: true }) },
    { id: "tab-4", ...tab({ lastActive: NOW - 2 * MINUTE }) },
  ];

  it("lists the idle tabs in order", () => {
    assert.deepEqual(sleepCandidates(tabs, "tab-1", NOW, 15), ["tab-2"]);
  });

  it("never includes the active tab", () => {
    assert.deepEqual(sleepCandidates(tabs, null, NOW, 15), ["tab-1", "tab-2"]);
  });

  it("returns nothing when the feature is off", () => {
    assert.deepEqual(sleepCandidates(tabs, null, NOW, 0), []);
  });
});
