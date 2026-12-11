import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ROOT_FOLDER } from "../src/core/bookmarks";
import { decodeEntities, mergeBookmarks, parseBookmarksHtml } from "../src/core/importBookmarks";
import type { BookmarkEntry } from "../src/types";

const NOW = Date.UTC(2024, 4, 4, 12, 0, 0);

const SAMPLE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000">Work</H3>
    <DL><p>
        <DT><A HREF="https://docs.example/a" ADD_DATE="1700000001">Docs &amp; notes</A>
        <DT><H3>Deep</H3>
        <DL><p>
            <DT><A HREF="https://deep.example/x">Deep page</A>
        </DL><p>
        <DT><A HREF="https://docs.example/b">Second</A>
    </DL><p>
    <DT><A HREF="https://root.example/">Root page</A>
    <DT><A HREF="javascript:alert(1)">Bad</A>
    <DT><A HREF="https://docs.example/a">Again</A>
</DL><p>`;

describe("decodeEntities", () => {
  it("decodes the five basic entities", () => {
    assert.equal(decodeEntities("a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39;"), `a & b <c> "d" 'e'`);
  });

  it("decodes numeric entities", () => {
    assert.equal(decodeEntities("&#65;&#x42;"), "AB");
  });

  it("leaves an unknown entity alone", () => {
    assert.equal(decodeEntities("&nope;"), "&nope;");
  });
});

describe("parseBookmarksHtml", () => {
  const parsed = parseBookmarksHtml(SAMPLE);

  it("reads every http and https bookmark", () => {
    assert.deepEqual(
      parsed.map((entry) => entry.url),
      ["https://docs.example/a", "https://deep.example/x", "https://docs.example/b", "https://root.example/"],
    );
  });

  it("uses the nearest folder for each bookmark", () => {
    assert.equal(parsed[0].folder, "Work");
    assert.equal(parsed[1].folder, "Deep");
    assert.equal(parsed[2].folder, "Work");
    assert.equal(parsed[3].folder, ROOT_FOLDER);
  });

  it("decodes the title", () => {
    assert.equal(parsed[0].title, "Docs & notes");
  });

  it("skips a javascript: link and a duplicate", () => {
    assert.equal(parsed.some((entry) => entry.url.startsWith("javascript:")), false);
    assert.equal(parsed.filter((entry) => entry.url === "https://docs.example/a").length, 1);
  });

  it("returns nothing for junk", () => {
    assert.deepEqual(parseBookmarksHtml(""), []);
    assert.deepEqual(parseBookmarksHtml("<p>not a bookmark file</p>"), []);
  });

  it("falls back to the url when the title is empty", () => {
    const [entry] = parseBookmarksHtml('<DL><DT><A HREF="https://a.example/">  </A></DL>');
    assert.equal(entry.title, "https://a.example/");
  });
});

describe("mergeBookmarks", () => {
  const existing: BookmarkEntry[] = [
    { url: "https://keep.example/", title: "Keep", addedAt: NOW, folder: "Reading" },
  ];

  it("appends new pages and keeps the existing order", () => {
    const result = mergeBookmarks(
      existing,
      [
        { url: "https://new.example/", title: "New", folder: "Work" },
        { url: "https://keep.example/", title: "Keep again", folder: "Work" },
      ],
      NOW,
    );
    assert.equal(result.added, 1);
    assert.equal(result.skipped, 1);
    assert.deepEqual(result.bookmarks.map((entry) => entry.url), [
      "https://keep.example/",
      "https://new.example/",
    ]);
    assert.equal(result.bookmarks[0].folder, "Reading");
    assert.equal(result.bookmarks[1].folder, "Work");
  });

  it("skips a page that is not http or https", () => {
    const result = mergeBookmarks([], [{ url: "file:///etc/passwd", title: "bad", folder: "" }], NOW);
    assert.equal(result.added, 0);
    assert.equal(result.skipped, 1);
  });

  it("does not mutate the existing list", () => {
    const copy = existing.map((entry) => ({ ...entry }));
    mergeBookmarks(existing, [{ url: "https://new.example/", title: "New", folder: "" }], NOW);
    assert.deepEqual(existing, copy);
  });

  it("caps the merged list", () => {
    const many: BookmarkEntry[] = Array.from({ length: 5000 }, (_, index) => ({
      url: `https://full.example/${index}`,
      title: `Page ${index}`,
      addedAt: NOW,
      folder: ROOT_FOLDER,
    }));
    const result = mergeBookmarks(many, [{ url: "https://extra.example/", title: "Extra", folder: "" }], NOW);
    assert.equal(result.bookmarks.length, 5000);
    assert.equal(result.added, 0);
  });
});
