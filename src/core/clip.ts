/**
 * Clipping a page into a Markdown note: a small, dependency-free HTML to
 * Markdown converter, frontmatter generation, and filename/slug rules.
 * No Obsidian imports, so the whole thing is testable in plain Node.
 */

import type { ClipKind } from "../types";

export interface ClipInput {
  url: string;
  title: string;
  kind: ClipKind;
  /** Page HTML (main content region) for the `page` clip. */
  html?: string;
  /** Plain text selection for the `selection` clip. */
  selection?: string;
  now?: Date;
  folder?: string;
  /** Existing paths, so repeated clips do not overwrite each other. */
  exists?: (path: string) => boolean;
}

export interface ClipNote {
  path: string;
  content: string;
}

export const DEFAULT_CLIP_FOLDER = "Clippings";

const SKIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "object",
  "embed",
  "video",
  "audio",
  "map",
  "form",
  "input",
  "select",
  "textarea",
  "button",
  "head",
  "title",
  "meta",
  "link",
]);

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "figure",
  "figcaption",
  "nav",
  "address",
  "details",
  "summary",
  "dl",
  "dt",
  "dd",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "blockquote",
  "pre",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  frac12: "½",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  dagger: "†",
  permil: "‰",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  harr: "↔",
  rArr: "⇒",
  ne: "≠",
  le: "≤",
  ge: "≥",
  infin: "∞",
  star: "☆",
  check: "✓",
  shy: "",
  zwnj: "",
  zwj: "",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const named = NAMED_ENTITIES[body];
    return named === undefined ? match : named;
  });
}

interface OpenTag {
  kind: "open" | "close";
  name: string;
  attrs: Record<string, string>;
  selfClosing: boolean;
}

type Token = { kind: "text"; text: string } | OpenTag;

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start + 1; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (!(name in attrs)) attrs[name] = decodeEntities(value);
  }
  return attrs;
}

export function tokenizeHtml(html: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < html.length) {
    const lt = html.indexOf("<", index);
    if (lt === -1) {
      tokens.push({ kind: "text", text: decodeEntities(html.slice(index)) });
      break;
    }
    if (lt > index) tokens.push({ kind: "text", text: decodeEntities(html.slice(index, lt)) });

    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const end = html.indexOf(">", lt);
      index = end === -1 ? html.length : end + 1;
      continue;
    }
    const gt = findTagEnd(html, lt);
    if (gt === -1) {
      tokens.push({ kind: "text", text: decodeEntities(html.slice(lt)) });
      break;
    }
    const raw = html.slice(lt + 1, gt).trim();
    index = gt + 1;
    if (!raw) continue;
    const closing = raw.startsWith("/");
    const body = closing ? raw.slice(1).trim() : raw;
    const match = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(body);
    if (!match) continue;
    const name = match[1].toLowerCase();
    tokens.push({
      kind: closing ? "close" : "open",
      name,
      attrs: closing ? {} : parseAttrs(body.slice(match[1].length)),
      selfClosing: raw.endsWith("/"),
    });
  }
  return tokens;
}

function isSafeHref(href: string): boolean {
  const value = href.trim();
  if (!value) return false;
  return !/^(javascript|data|vbscript|file):/i.test(value);
}

function escapeInline(text: string): string {
  return text.replace(/\s+/g, " ");
}

/** Convert an HTML fragment into Markdown. Handles the structures web pages actually use. */
export function htmlToMarkdown(html: string): string {
  if (!html) return "";
  const blocks: string[] = [];
  let inline = "";
  let skipDepth = 0;
  let skipName = "";
  let preBuffer: string | null = null;
  let anchorText: string | null = null;
  let anchorHref = "";
  let listIndex = 0;
  const lists: Array<{ ordered: boolean; counter: number }> = [];
  let quoteStart = -1;
  let table: { header: boolean; rows: string[][]; row: string[] | null; cell: string } | null = null;

  const flush = (): void => {
    const text = inline.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").trim();
    if (text) blocks.push(text);
    inline = "";
  };

  const appendText = (text: string): void => {
    if (preBuffer !== null) {
      preBuffer += text;
      return;
    }
    // HTML collapses runs of whitespace in normal flow. Do it here so a newline
    // in the source does not become a hard break, while <br> (the only thing
    // that appends an explicit "\n" to the inline buffer) still does.
    const collapsed = text.replace(/[ \t\r\n\f]+/g, " ");
    if (anchorText !== null) anchorText += collapsed;
    else if (table?.cell !== undefined) table.cell += collapsed;
    else inline += collapsed;
  };

  const startSkip = (name: string): void => {
    if (skipDepth === 0) skipName = name;
    skipDepth++;
  };

  const endSkip = (name: string): void => {
    if (skipDepth > 0 && (skipName === name || skipDepth > 1)) skipDepth--;
    if (skipDepth === 0) skipName = "";
  };

  for (const token of tokenizeHtml(html)) {
    if (token.kind === "text") {
      if (skipDepth > 0) continue;
      appendText(token.text);
      continue;
    }

    const { name } = token;

    if (SKIP_TAGS.has(name)) {
      if (token.kind === "open" && !token.selfClosing) startSkip(name);
      else if (token.kind === "close") endSkip(name);
      continue;
    }
    if (skipDepth > 0) continue;

    if (name === "br") {
      if (preBuffer !== null) preBuffer += "\n";
      else if (anchorText !== null) anchorText += " ";
      else inline += "\n";
      continue;
    }
    if (name === "hr") {
      if (table) continue;
      flush();
      blocks.push("---");
      continue;
    }
    if (name === "img") {
      if (token.kind !== "open") continue;
      const src = token.attrs.src ?? "";
      const alt = (token.attrs.alt ?? "").trim();
      if (src && !/^data:/i.test(src)) {
        appendText(alt ? `![${alt}](${src})` : `![](${src})`);
      }
      continue;
    }

    if (name === "a") {
      if (token.kind === "open") {
        anchorHref = token.attrs.href ?? "";
        anchorText = "";
      } else if (anchorText !== null) {
        const text = anchorText.trim();
        const href = anchorHref.trim();
        anchorText = null;
        if (text && href && isSafeHref(href)) inline += `[${escapeInline(text)}](${href})`;
        else if (text) inline += escapeInline(text);
      }
      continue;
    }

    if (name === "code") {
      if (preBuffer !== null) continue;
      inline += token.kind === "open" ? "`" : "`";
      continue;
    }
    if (name === "strong" || name === "b") {
      if (preBuffer === null && anchorText === null) inline += "**";
      continue;
    }
    if (name === "em" || name === "i") {
      if (preBuffer === null && anchorText === null) inline += "*";
      continue;
    }
    if (name === "del" || name === "s" || name === "strike") {
      if (preBuffer === null && anchorText === null) inline += "~~";
      continue;
    }

    if (name === "pre") {
      if (token.kind === "open") {
        flush();
        preBuffer = "";
      } else if (preBuffer !== null) {
        const code = preBuffer.replace(/\n{3,}/g, "\n\n").trim();
        if (code) blocks.push(`\`\`\`\n${code}\n\`\`\``);
        preBuffer = null;
      }
      continue;
    }

    if (name === "blockquote") {
      if (token.kind === "open") {
        flush();
        quoteStart = blocks.length;
      } else if (quoteStart >= 0) {
        flush();
        const quoted = blocks.splice(quoteStart).map((block) =>
          block
            .split("\n")
            .map((line) => `> ${line}`.trimEnd())
            .join("\n"),
        );
        blocks.push(quoted.join("\n>\n"));
        quoteStart = -1;
      }
      continue;
    }

    if (name === "ul" || name === "ol") {
      if (token.kind === "open") {
        // Text that came before a nested list belongs to the enclosing item.
        const pending = inline.replace(/\s+/g, " ").trim();
        if (pending && lists.length > 0) {
          blocks.push(`${markerForListItem(lists, listIndex)}${pending}`);
          inline = "";
        } else {
          flush();
        }
        lists.push({ ordered: name === "ol", counter: 0 });
      } else {
        flush();
        lists.pop();
        listIndex = 0;
      }
      continue;
    }

    if (name === "li") {
      if (token.kind === "open") {
        flush();
        const current = lists[lists.length - 1];
        if (current) {
          current.counter += 1;
          listIndex = current.counter;
        }
      } else {
        // The marker is added on close, not on flush(): an item's text is only
        // complete once its closing tag arrives.
        const text = inline.replace(/\s+/g, " ").trim();
        if (text) {
          blocks.push(`${markerForListItem(lists, listIndex)}${text}`);
          inline = "";
        } else {
          flush();
        }
      }
      continue;
    }

    if (name === "table") {
      if (token.kind === "open") {
        flush();
        table = { header: false, rows: [], row: null, cell: "" };
      } else if (table) {
        flushTable(table, blocks);
        table = null;
      }
      continue;
    }

    if (table && (name === "tr" || name === "td" || name === "th")) {
      if (name === "tr") {
        if (token.kind === "open") {
          if (table.row) table.rows.push(table.row);
          table.row = [];
          table.cell = "";
        } else if (table.row) {
          table.rows.push(table.row);
          table.row = null;
        }
        continue;
      }
      if (token.kind === "open") {
        table.cell = "";
      } else if (table.row) {
        table.row.push(table.cell.replace(/\s+/g, " ").trim());
        table.cell = "";
      }
      continue;
    }

    if (/^h[1-6]$/.test(name)) {
      const level = Number(name[1]);
      if (token.kind === "open") {
        flush();
      } else {
        const text = inline.replace(/\s+/g, " ").trim();
        if (text) blocks.push(`${"#".repeat(level)} ${text}`);
        inline = "";
      }
      continue;
    }

    if (BLOCK_TAGS.has(name)) {
      if (token.kind === "close" && lists.length > 0 && (name === "div" || name === "p")) {
        const marker = markerForListItem(lists, listIndex);
        const text = inline.replace(/\s+/g, " ").trim();
        if (text) {
          blocks.push(`${marker}${text}`);
          inline = "";
        }
        continue;
      }
      flush();
      continue;
    }
  }

  flush();
  // Trim trailing whitespace only: leading spaces are meaningful (nested list
  // items), so a plain trim() here would flatten the whole list structure.
  const joined = blocks
    .map((block) => block.replace(/[ \t]+$/gm, "").trimEnd())
    .filter((block) => block.length > 0)
    .join("\n\n");

  return `${joined.replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

function markerForListItem(lists: Array<{ ordered: boolean; counter: number }>, index: number): string {
  const current = lists[lists.length - 1];
  if (!current) return "";
  const indent = "  ".repeat(Math.max(0, lists.length - 1));
  return current.ordered ? `${indent}${index}. ` : `${indent}- `;
}

function flushTable(
  table: { header: boolean; rows: string[][]; row: string[] | null; cell: string },
  blocks: string[],
): void {
  if (table.row) table.rows.push(table.row);
  const rows = table.rows.filter((row) => row.length > 0);
  if (rows.length === 0) return;
  const width = Math.max(...rows.map((row) => row.length));
  const pad = (row: string[]): string => {
    const cells = row.slice();
    while (cells.length < width) cells.push("");
    return `| ${cells.map((cell) => cell.replace(/\|/g, "\\|")).join(" | ")} |`;
  };
  const lines = [pad(rows[0]), `| ${new Array(width).fill("---").join(" | ")} |`];
  for (const row of rows.slice(1)) lines.push(pad(row));
  blocks.push(lines.join("\n"));
}

/** Drop control characters. Written as a loop so no regex holds a control range. */
function stripControlChars(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) continue;
    out += char;
  }
  return out;
}

export function sanitizeFilename(name: string, maxLength = 90): string {
  const cleaned = stripControlChars(name)
    .replace(/[\\/:*?"<>|#^[\]]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .trim();
  const safe = cleaned || "Untitled";
  return safe.length > maxLength ? safe.slice(0, maxLength).trim() : safe;
}

export function dateStamp(date: Date): string {
  const y = date.getFullYear();
  const m = `${date.getMonth() + 1}`.padStart(2, "0");
  const d = `${date.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function frontmatterValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ").trim()}"`;
}

export function buildClipNote(input: ClipInput): ClipNote {
  const now = input.now ?? new Date();
  const folder = (input.folder ?? DEFAULT_CLIP_FOLDER).replace(/^\/+|\/+$/g, "");
  const title = (input.title ?? "").trim() || input.url;
  const stamp = dateStamp(now);
  const fileName = `${stamp} ${sanitizeFilename(title)}`;

  let body: string;
  if (input.kind === "link") {
    body = `[${title}](${input.url})`;
  } else if (input.kind === "selection") {
    const selection = (input.selection ?? "").trim();
    if (!selection) {
      body = "_No text was selected on the page._";
    } else {
      body = selection
        .split(/\r?\n/)
        .map((line) => `> ${line}`.trimEnd())
        .join("\n");
    }
  } else {
    const markdown = htmlToMarkdown(input.html ?? "");
    body = markdown.trim() || "_WebBat could not read text from this page._";
  }

  const frontmatter = [
    "---",
    `title: ${frontmatterValue(title)}`,
    `url: ${frontmatterValue(input.url)}`,
    `clipped: ${stamp}`,
    `clipped_at: ${frontmatterValue(now.toISOString())}`,
    `clip: ${input.kind}`,
    "---",
    "",
  ].join("\n");

  const source = `[${title}](${input.url}) — clipped ${stamp}`;
  const content = `${frontmatter}${source}\n\n${body}\n`;

  const base = folder ? `${folder}/${fileName}` : fileName;
  return { path: uniquePath(`${base}.md`, input.exists), content };
}

export function uniquePath(path: string, exists?: (path: string) => boolean): string {
  if (!exists || !exists(path)) return path;
  const dot = path.toLowerCase().endsWith(".md") ? path.length - 3 : -1;
  const stem = dot > 0 ? path.slice(0, dot) : path;
  const ext = dot > 0 ? path.slice(dot) : "";
  for (let index = 2; index < 500; index++) {
    const candidate = `${stem} ${index}${ext}`;
    if (!exists(candidate)) return candidate;
  }
  return `${stem} ${Date.now()}${ext}`;
}
