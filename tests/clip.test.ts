import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildClipNote,
  dateStamp,
  decodeEntities,
  htmlToMarkdown,
  sanitizeFilename,
  uniquePath,
} from "../src/core/clip";

describe("htmlToMarkdown: block structure", () => {
  it("turns headings into hashes", () => {
    assert.equal(htmlToMarkdown("<h1>Title</h1><h3>Small</h3>"), "# Title\n\n### Small\n");
  });

  it("separates paragraphs", () => {
    assert.equal(htmlToMarkdown("<p>One</p><p>Two</p>"), "One\n\nTwo\n");
  });

  it("keeps inline emphasis", () => {
    assert.equal(
      htmlToMarkdown("<p>Hello <strong>bold</strong> and <em>soft</em>.</p>"),
      "Hello **bold** and *soft*.\n",
    );
  });

  it("keeps inline code and fenced blocks", () => {
    assert.equal(htmlToMarkdown("<p>use <code>npm i</code></p>"), "use `npm i`\n");
    assert.equal(htmlToMarkdown("<pre><code>const a = 1;</code></pre>"), "```\nconst a = 1;\n```\n");
  });

  it("turns links into Markdown links", () => {
    assert.equal(
      htmlToMarkdown('<p>See <a href="https://example.com/x">this</a>.</p>'),
      "See [this](https://example.com/x).\n",
    );
  });

  it("drops dangerous link targets but keeps the text", () => {
    assert.equal(
      htmlToMarkdown('<p><a href="javascript:alert(1)">click</a></p>'),
      "click\n",
    );
  });

  it("quotes blockquotes", () => {
    assert.equal(htmlToMarkdown("<blockquote><p>quoted</p></blockquote>"), "> quoted\n");
  });

  it("renders images with alt text", () => {
    assert.equal(htmlToMarkdown('<p><img src="a.png" alt="A cat"></p>'), "![A cat](a.png)\n");
  });

  it("renders a horizontal rule", () => {
    assert.equal(htmlToMarkdown("<p>a</p><hr><p>b</p>"), "a\n\n---\n\nb\n");
  });

  it("turns a table into a Markdown table", () => {
    const html =
      "<table><tr><th>Name</th><th>Value</th></tr><tr><td>a</td><td>b</td></tr></table>";
    assert.equal(htmlToMarkdown(html), "| Name | Value |\n| --- | --- |\n| a | b |\n");
  });

  it("pads short table rows", () => {
    const html = "<table><tr><th>A</th><th>B</th></tr><tr><td>only</td></tr></table>";
    assert.equal(htmlToMarkdown(html), "| A | B |\n| --- | --- |\n| only |  |\n");
  });
});

describe("htmlToMarkdown: lists keep their markers", () => {
  it("prefixes unordered items", () => {
    assert.equal(htmlToMarkdown("<ul><li>one</li><li>two</li></ul>"), "- one\n\n- two\n");
  });

  it("numbers ordered items", () => {
    assert.equal(htmlToMarkdown("<ol><li>first</li><li>second</li></ol>"), "1. first\n\n2. second\n");
  });

  it("indents nested items under their parent text", () => {
    assert.equal(
      htmlToMarkdown("<ul><li>parent<ul><li>child</li></ul></li></ul>"),
      "- parent\n\n  - child\n",
    );
  });

  it("keeps a wrapped item's marker when the label is a div", () => {
    assert.equal(htmlToMarkdown("<ul><li><div>wrapped</div></li></ul>"), "- wrapped\n");
  });

  it("keeps inline markup inside an item", () => {
    assert.equal(
      htmlToMarkdown('<ul><li><a href="https://a.com/">a</a> and <b>b</b></li></ul>'),
      "- [a](https://a.com/) and **b**\n",
    );
  });
});

describe("htmlToMarkdown: hostile and messy input", () => {
  it("drops script, style and form content", () => {
    const html =
      "<p>keep</p><script>alert(1)</script><style>p{}</style><form><input value=x></form>";
    assert.equal(htmlToMarkdown(html), "keep\n");
  });

  it("drops navigation and footer chrome the engine did not strip", () => {
    assert.equal(htmlToMarkdown("<nav>menu</nav><article><p>body</p></article>"), "menu\n\nbody\n");
  });

  it("decodes entities", () => {
    assert.equal(htmlToMarkdown("<p>a &amp; b &mdash; c &#65;</p>"), "a & b — c A\n");
  });

  it("survives unclosed tags", () => {
    assert.equal(htmlToMarkdown("<p>unfinished"), "unfinished\n");
  });

  it("returns an empty string for empty input", () => {
    assert.equal(htmlToMarkdown(""), "");
  });

  it("collapses whitespace", () => {
    assert.equal(htmlToMarkdown("<p>a    b\n\n   c</p>"), "a b c\n");
  });
});

describe("decodeEntities", () => {
  it("handles named, decimal and hex entities", () => {
    assert.equal(decodeEntities("&lt;&gt;&quot;&#39;&#x41;"), "<>\"'A");
  });

  it("leaves unknown entities alone", () => {
    assert.equal(decodeEntities("&notarealentity;"), "&notarealentity;");
  });

  it("refuses code points outside Unicode", () => {
    assert.equal(decodeEntities("&#x110000;"), "&#x110000;");
  });
});

describe("file names", () => {
  it("strips characters that break note paths", () => {
    assert.equal(sanitizeFilename('a/b\\c:d*e?f"g<h>i|j#k[l]m^n'), "a b c d e f g h i j k l m n");
  });

  it("trims dots and spaces at the edges", () => {
    assert.equal(sanitizeFilename("  ..hello..  "), "hello");
  });

  it("falls back for an empty title", () => {
    assert.equal(sanitizeFilename("///"), "Untitled");
  });

  it("caps the length", () => {
    assert.equal(sanitizeFilename("x".repeat(200)).length, 90);
  });

  it("stamps dates in local time", () => {
    assert.equal(dateStamp(new Date(2024, 0, 9)), "2024-01-09");
  });

  it("adds a counter instead of overwriting", () => {
    const taken = new Set(["Clippings/a.md", "Clippings/a 2.md"]);
    assert.equal(uniquePath("Clippings/a.md", (path) => taken.has(path)), "Clippings/a 3.md");
    assert.equal(uniquePath("Clippings/a.md", () => false), "Clippings/a.md");
  });
});

describe("buildClipNote", () => {
  const now = new Date(2024, 4, 4, 15, 30, 0);
  const base = {
    url: "https://example.com/article",
    title: "A Page: With Odd/Characters?",
    now,
  };

  it("writes frontmatter the vault can query", () => {
    const note = buildClipNote({ ...base, kind: "link" });
    assert.match(note.content, /^---\n/);
    assert.match(note.content, /title: "A Page: With Odd\/Characters\?"/);
    assert.match(note.content, /url: "https:\/\/example\.com\/article"/);
    assert.match(note.content, /clipped: 2024-05-04/);
    assert.match(note.content, /clipped_at: "2024-05-04T/);
    assert.match(note.content, /clip: link/);
    assert.match(note.content, /\n---\n/);
  });

  it("puts the note in the clip folder with a dated name", () => {
    const note = buildClipNote({ ...base, kind: "link" });
    assert.equal(note.path, "Clippings/2024-05-04 A Page With Odd Characters.md");
  });

  it("honours a custom folder", () => {
    const note = buildClipNote({ ...base, kind: "link", folder: "/Notes/Web/" });
    assert.equal(note.path, "Notes/Web/2024-05-04 A Page With Odd Characters.md");
  });

  it("clips the page body as Markdown with its source line", () => {
    const note = buildClipNote({
      ...base,
      title: "Doc",
      kind: "page",
      html: "<article><h1>Doc</h1><p>Body text.</p></article>",
    });
    assert.match(note.content, /\[Doc\]\(https:\/\/example\.com\/article\) — clipped 2024-05-04/);
    assert.match(note.content, /# Doc\n\nBody text\./);
  });

  it("says so when a page had no readable text", () => {
    const note = buildClipNote({ ...base, kind: "page", html: "" });
    assert.match(note.content, /could not read text from this page/);
  });

  it("quotes a selection", () => {
    const note = buildClipNote({
      ...base,
      kind: "selection",
      selection: "first line\nsecond line",
    });
    assert.match(note.content, /> first line\n> second line/);
  });

  it("notices an empty selection", () => {
    const note = buildClipNote({ ...base, kind: "selection", selection: "" });
    assert.match(note.content, /No text was selected/);
  });

  it("falls back to the URL when there is no title", () => {
    const note = buildClipNote({ url: "https://example.com/x", title: "", kind: "link", now });
    assert.match(note.content, /title: "https:\/\/example\.com\/x"/);
  });

  it("escapes quotes in frontmatter so YAML stays valid", () => {
    const note = buildClipNote({ ...base, title: 'He said "hi"', kind: "link" });
    assert.match(note.content, /title: "He said \\"hi\\""/);
  });

  it("does not overwrite an existing note", () => {
    const note = buildClipNote({
      ...base,
      kind: "link",
      exists: (path) => path === "Clippings/2024-05-04 A Page With Odd Characters.md",
    });
    assert.equal(note.path, "Clippings/2024-05-04 A Page With Odd Characters 2.md");
  });
});
