import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_PROFILE_ID,
  belongsToProfile,
  defaultProfiles,
  makeProfile,
  profileById,
  profilePartition,
} from "../src/core/profiles";

describe("profilePartition", () => {
  it("keeps the default profile on the pane's own partition", () => {
    assert.equal(profilePartition(DEFAULT_PROFILE_ID, "persist:webbat"), "persist:webbat");
    assert.equal(profilePartition("", "persist:webbat"), "persist:webbat");
  });

  it("gives every other profile its own persistent partition", () => {
    assert.equal(profilePartition("work", "persist:webbat"), "persist:webbat-profile-work");
    assert.notEqual(
      profilePartition("work", "persist:webbat"),
      profilePartition("home", "persist:webbat"),
    );
  });
});

describe("makeProfile", () => {
  it("makes a name and a matching id", () => {
    assert.deepEqual(makeProfile("Work", defaultProfiles()), { id: "work", name: "Work" });
  });

  it("keeps names and ids unique", () => {
    const list = [...defaultProfiles(), makeProfile("Work", defaultProfiles())];
    const second = makeProfile("work", list);
    assert.equal(second.name, "work 2");
    assert.equal(second.id, "work-2");
  });

  it("falls back to a numbered name when the box is empty", () => {
    const made = makeProfile("  ", defaultProfiles());
    assert.equal(made.name, "Profile 2");
    assert.equal(made.id, "profile-2");
  });
});

describe("profileById", () => {
  it("returns the default when the id is unknown", () => {
    const list = [{ id: "default", name: "Default" }, { id: "work", name: "Work" }];
    assert.equal(profileById(list, "gone").id, "default");
    assert.equal(profileById(list, "work").name, "Work");
  });
});

describe("belongsToProfile", () => {
  it("counts a row with no profile as the default one", () => {
    assert.equal(belongsToProfile({}, "default"), true);
    assert.equal(belongsToProfile({}, "work"), false);
    assert.equal(belongsToProfile({ profile: "work" }, "work"), true);
    assert.equal(belongsToProfile({ profile: "work" }, ""), false);
  });
});
