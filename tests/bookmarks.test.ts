import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ROOT_FOLDER,
  addBookmark,
  deleteFolder,
  filterBookmarks,
  folderCounts,
  foldersOf,
  groupByFolder,
  hasBookmark,
  normalizeFolder,
  removeBookmark,
  renameFolder,
  sanitizeBookmarks,
} from "../src/core/bookmarks";
import type { BookmarkEntry } from "../src/types";

const NOW = Date.UTC(2024, 4, 4, 12, 0, 0);

function bookmark(url: string, title = url, folder = ROOT_FOLDER): BookmarkEntry {
  return { url, title, folder, addedAt: NOW };
}

describe("normalizeFolder", () => {
  it("keeps a plain name", () => {
    assert.equal(normalizeFolder("Reading"), "Reading");
  });

  it("falls back to the root folder when the name is empty", () => {
    assert.equal(normalizeFolder("   "), ROOT_FOLDER);
    assert.equal(normalizeFolder(""), ROOT_FOLDER);
  });

  it("removes path separators so a folder can never be a path", () => {
    assert.equal(normalizeFolder("../etc/passwd"), "etc passwd");
    assert.equal(normalizeFolder("a/b"), "a b");
  });

  it("collapses whitespace and trims dots", () => {
    assert.equal(normalizeFolder("  ...news   today... "), "news today");
  });

  it("caps the length", () => {
    assert.equal(normalizeFolder("x".repeat(200)).length, 60);
  });
});

describe("addBookmark", () => {
  it("adds a page to the root folder by default", () => {
    const { list, added } = addBookmark([], { url: "https://example.com/", title: "Example" }, NOW);
    assert.equal(added, true);
    assert.equal(list.length, 1);
    assert.equal(list[0].folder, ROOT_FOLDER);
    assert.equal(list[0].title, "Example");
    assert.equal(list[0].addedAt, NOW);
  });

  it("never adds a page that is not http or https", () => {
    const { list, added } = addBookmark([], { url: "javascript:alert(1)", title: "bad" }, NOW);
    assert.equal(added, false);
    assert.equal(list.length, 0);
  });

  it("moves an existing bookmark instead of duplicating it", () => {
    const first = addBookmark([], { url: "https://a.example/", title: "A", folder: "News" }, NOW).list;
    const second = addBookmark(first, { url: "https://a.example/", title: "A2", folder: "Work" }, NOW);
    assert.equal(second.added, false);
    assert.equal(second.list.length, 1);
    assert.equal(second.list[0].folder, "Work");
    assert.equal(second.list[0].title, "A2");
  });

  it("uses the URL as the title when none was given", () => {
    const { list } = addBookmark([], { url: "https://a.example/", title: "  " }, NOW);
    assert.equal(list[0].title, "https://a.example/");
  });

  it("does not mutate the input", () => {
    const original: BookmarkEntry[] = [];
    addBookmark(original, { url: "https://a.example/", title: "A" }, NOW);
    assert.equal(original.length, 0);
  });
});

describe("hasBookmark and removeBookmark", () => {
  const list = [bookmark("https://a.example/"), bookmark("https://b.example/")];

  it("finds a bookmark by exact URL", () => {
    assert.equal(hasBookmark(list, "https://a.example/"), true);
    assert.equal(hasBookmark(list, "https://a.example/#top"), false);
  });

  it("removes only that URL", () => {
    const next = removeBookmark(list, "https://a.example/");
    assert.deepEqual(next.map((entry) => entry.url), ["https://b.example/"]);
  });
});

describe("filterBookmarks", () => {
  const list = [
    bookmark("https://news.example/a", "Science weekly", "Reading"),
    bookmark("https://docs.example/b", "Manual", "Work"),
  ];

  it("returns everything for an empty query", () => {
    assert.equal(filterBookmarks(list, "   ").length, 2);
  });

  it("matches the title", () => {
    assert.deepEqual(filterBookmarks(list, "science").map((entry) => entry.url), ["https://news.example/a"]);
  });

  it("matches the folder", () => {
    assert.deepEqual(filterBookmarks(list, "work").map((entry) => entry.url), ["https://docs.example/b"]);
  });

  it("is case insensitive", () => {
    assert.equal(filterBookmarks(list, "MANUAL").length, 1);
  });
});

describe("groupByFolder", () => {
  const list = [
    bookmark("https://a.example/", "A", "Work"),
    bookmark("https://b.example/", "B", "Reading"),
    bookmark("https://c.example/", "C", "Work"),
  ];

  it("groups by folder, keeping first-seen order", () => {
    const groups = groupByFolder(list);
    assert.deepEqual(groups.map((group) => group.name), ["Work", "Reading"]);
    assert.equal(groups[0].items.length, 2);
  });

  it("keeps every folder visible while filtering", () => {
    const groups = groupByFolder(list, "reading");
    assert.equal(groups.length, 2);
    assert.equal(groups[0].items.length, 0);
    assert.equal(groups[1].items.length, 1);
  });

  it("lists folder names", () => {
    assert.deepEqual(foldersOf(list).sort(), ["Reading", "Work"]);
  });
});

describe("sanitizeBookmarks", () => {
  it("rejects anything that is not an array", () => {
    assert.deepEqual(sanitizeBookmarks(null), []);
    assert.deepEqual(sanitizeBookmarks({ url: "https://a.example/" }), []);
  });

  it("drops rows with unusable URLs and de-duplicates", () => {
    const cleaned = sanitizeBookmarks([
      { url: "file:///etc/passwd", title: "bad" },
      { url: "https://a.example/", title: "A", folder: "News" },
      { url: "https://a.example/", title: "again" },
      null,
      "nope",
    ]);
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].folder, "News");
  });

  it("repairs a missing folder and a missing date", () => {
    const [row] = sanitizeBookmarks([{ url: "https://a.example/" }]);
    assert.equal(row.folder, ROOT_FOLDER);
    assert.equal(typeof row.addedAt, "number");
  });
});

describe("renameFolder", () => {
  const list = [
    bookmark("https://a.example/", "A", "Work"),
    bookmark("https://b.example/", "B", "Work"),
    bookmark("https://c.example/", "C", "Reading"),
    bookmark("https://d.example/", "D", ROOT_FOLDER),
  ];

  it("renames every bookmark in the folder", () => {
    const next = renameFolder(list, "Work", "Office");
    assert.deepEqual(
      next.filter((entry) => entry.folder === "Office").map((entry) => entry.url),
      ["https://a.example/", "https://b.example/"],
    );
    assert.equal(next.some((entry) => entry.folder === "Work"), false);
  });

  it("merges into a folder that already has the name", () => {
    const next = renameFolder(list, "Work", "Reading");
    assert.equal(next.filter((entry) => entry.folder === "Reading").length, 3);
  });

  it("drops a page that already sits in the target folder", () => {
    const withDuplicate = [
      bookmark("https://a.example/", "A", "Work"),
      bookmark("https://a.example/", "A again", "Reading"),
    ];
    const next = renameFolder(withDuplicate, "Work", "Reading");
    assert.equal(next.length, 1);
    assert.equal(next[0].folder, "Reading");
  });

  it("ignores an empty name, the root folder and a no-op rename", () => {
    assert.deepEqual(renameFolder(list, "Work", "  "), list);
    assert.deepEqual(renameFolder(list, ROOT_FOLDER, "Elsewhere"), list);
    assert.deepEqual(renameFolder(list, "Work", "Work"), list);
  });

  it("does not mutate the input", () => {
    const copy = list.map((entry) => ({ ...entry }));
    renameFolder(list, "Work", "Office");
    assert.deepEqual(list, copy);
  });
});

describe("deleteFolder", () => {
  const list = [
    bookmark("https://a.example/", "A", "Work"),
    bookmark("https://b.example/", "B", "Reading"),
  ];

  it("moves the folder's bookmarks to the root folder", () => {
    const next = deleteFolder(list, "Work");
    assert.equal(next.length, 2);
    const moved = next.find((entry) => entry.url === "https://a.example/");
    const kept = next.find((entry) => entry.url === "https://b.example/");
    assert.equal(moved?.folder, ROOT_FOLDER);
    assert.equal(kept?.folder, "Reading");
  });

  it("ignores the root folder", () => {
    assert.deepEqual(deleteFolder(list, ROOT_FOLDER), list);
  });
});

describe("folderCounts", () => {
  it("lists the root folder first, then the rest by name", () => {
    const counts = folderCounts([
      bookmark("https://a.example/", "A", "Work"),
      bookmark("https://b.example/", "B", "Reading"),
      bookmark("https://c.example/", "C", "Work"),
      bookmark("https://d.example/", "D", ROOT_FOLDER),
    ]);
    assert.deepEqual(counts, [
      { folder: ROOT_FOLDER, count: 1 },
      { folder: "Reading", count: 1 },
      { folder: "Work", count: 2 },
    ]);
  });

  it("returns nothing for an empty list", () => {
    assert.deepEqual(folderCounts([]), []);
  });
});
