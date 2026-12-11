import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  forgetLogin,
  findLogin,
  originKey,
  originLabel,
  sanitizeLogins,
  saveLogin,
} from "../src/core/logins";
import type { StoredLogin } from "../src/types";

const NOW = Date.UTC(2024, 4, 4, 12, 0, 0);

function login(origin: string, username = "me", password = "secret"): StoredLogin {
  return { origin, username, password, savedAt: NOW };
}

describe("originKey", () => {
  it("keeps scheme, host and port", () => {
    assert.equal(originKey("https://example.com:8443/login?x=1"), "https://example.com:8443");
  });

  it("refuses anything that is not a web page", () => {
    assert.equal(originKey(""), "");
    assert.equal(originKey("javascript:alert(1)"), "");
    assert.equal(originKey("file:///etc/passwd"), "");
  });
});

describe("findLogin", () => {
  const logins = [login("https://example.com")];

  it("finds the entry for a page on the same origin", () => {
    assert.equal(findLogin(logins, "https://example.com/account")?.username, "me");
  });

  it("does not match another origin", () => {
    assert.equal(findLogin(logins, "https://example.com.evil.test/"), null);
    assert.equal(findLogin(logins, "http://example.com/"), null);
  });

  it("returns nothing when the list is missing", () => {
    assert.equal(findLogin(undefined, "https://example.com/"), null);
  });
});

describe("saveLogin", () => {
  it("adds one entry per origin", () => {
    const list = saveLogin([], { origin: "https://example.com", username: "me", password: "p" }, NOW);
    assert.equal(list.length, 1);
    assert.equal(list[0].savedAt, NOW);
  });

  it("replaces the old value for the same origin", () => {
    const first = saveLogin([], { origin: "https://example.com", username: "old", password: "a" }, NOW);
    const second = saveLogin(first, { origin: "https://example.com/login", username: "new", password: "b" }, NOW);
    assert.equal(second.length, 1);
    assert.equal(second[0].username, "new");
    assert.equal(second[0].password, "b");
  });

  it("refuses an entry without a username or a password", () => {
    assert.deepEqual(saveLogin([], { origin: "https://example.com", username: " ", password: "p" }, NOW), []);
    assert.deepEqual(saveLogin([], { origin: "https://example.com", username: "me", password: "" }, NOW), []);
  });

  it("caps the list", () => {
    let list: StoredLogin[] = [];
    for (let index = 0; index < 60; index++) {
      list = saveLogin(list, { origin: `https://site${index}.example`, username: "me", password: "p" }, NOW, 50);
    }
    assert.equal(list.length, 50);
  });
});

describe("forgetLogin", () => {
  it("removes the entry for one origin only", () => {
    const list = [login("https://a.example"), login("https://b.example")];
    assert.deepEqual(forgetLogin(list, "https://a.example/x").map((item) => item.origin), ["https://b.example"]);
  });
});

describe("originLabel", () => {
  it("shows the host and port", () => {
    assert.equal(originLabel("https://example.com:8443"), "example.com:8443");
  });

  it("falls back to the raw text", () => {
    assert.equal(originLabel("nonsense"), "nonsense");
  });
});

describe("sanitizeLogins", () => {
  it("rejects anything that is not an array", () => {
    assert.deepEqual(sanitizeLogins(null), []);
    assert.deepEqual(sanitizeLogins({ origin: "https://a.example" }), []);
  });

  it("drops rows without a usable origin or a password", () => {
    const cleaned = sanitizeLogins([
      { origin: "file:///etc/passwd", username: "a", password: "b" },
      { origin: "https://a.example", username: "a" },
      { origin: "https://b.example", username: "me", password: "p" },
    ]);
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].origin, "https://b.example");
  });

  it("de-duplicates origins", () => {
    const cleaned = sanitizeLogins([
      { origin: "https://a.example", username: "one", password: "x" },
      { origin: "https://a.example", username: "two", password: "y" },
    ]);
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].username, "one");
  });
});
