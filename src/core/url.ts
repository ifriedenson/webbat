/**
 * Address-bar input handling: turn what someone typed into either a URL to
 * navigate to or a search query, and refuse anything that is not a real page
 * load (javascript:, data:, vbscript:, obsidian:, ...).
 */

export const DEFAULT_SEARCH_TEMPLATE = "https://duckduckgo.com/?q={query}";

export const NAVIGABLE_PROTOCOLS = ["http:", "https:", "file:", "about:"];

export interface NormalizedInput {
  kind: "url" | "search";
  url: string;
}

export interface NormalizeOptions {
  searchTemplate?: string;
  /** file:// is opt-in from settings; local HTML is still a local page. */
  allowFileUrls?: boolean;
}

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;

/**
 * host.tld, host.tld:port, IP addresses, localhost, and bare IPv6 in brackets,
 * optionally followed by a path/query/fragment. No spaces allowed.
 */
const HOST_LIKE_RE = new RegExp(
  "^(?:" +
    "localhost" +
    "|\\[[0-9a-f:]+\\]" +
    "|(?:\\d{1,3}\\.){3}\\d{1,3}" +
    "|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}" +
    ")" +
    "(?::\\d{1,5})?" +
    "(?:[/?#][^\\s]*)?$",
  "i",
);

export function buildSearchUrl(query: string, template = DEFAULT_SEARCH_TEMPLATE): string {
  const safeTemplate = template.includes("{query}") ? template : DEFAULT_SEARCH_TEMPLATE;
  return safeTemplate.replace(/\{query\}/g, encodeURIComponent(query.trim()));
}

export function isNavigableUrl(url: string, opts: NormalizeOptions = {}): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:") return opts.allowFileUrls === true;
    if (parsed.protocol === "about:") return parsed.href === "about:blank";
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Normalise raw address-bar input.
 * Returns null for input that must not be navigated (empty, or a dangerous scheme).
 */
export function normalizeInput(raw: string, opts: NormalizeOptions = {}): NormalizedInput | null {
  const text = (raw ?? "").trim();
  if (!text) return null;

  // "localhost:3000" looks exactly like a scheme followed by junk. Anything that
  // matches the host pattern is a host, whatever its first colon suggests.
  const schemeMatch = HOST_LIKE_RE.test(text) ? null : SCHEME_RE.exec(text);
  if (schemeMatch) {
    const protocol = `${schemeMatch[1].toLowerCase()}:`;
    if (!NAVIGABLE_PROTOCOLS.includes(protocol)) return null; // javascript:, data:, vbscript:, obsidian:, chrome: ...
    if (protocol === "file:" && opts.allowFileUrls !== true) return null;
    try {
      const parsed = new URL(text);
      if (protocol === "about:" && parsed.href !== "about:blank") return null;
      return { kind: "url", url: parsed.toString() };
    } catch {
      return null;
    }
  }

  if (text.startsWith("//")) {
    if (!HOST_LIKE_RE.test(text.slice(2))) return null;
    try {
      return { kind: "url", url: new URL(`https:${text}`).toString() };
    } catch {
      return null;
    }
  }

  if (HOST_LIKE_RE.test(text)) {
    try {
      return { kind: "url", url: new URL(`https://${text}`).toString() };
    } catch {
      /* fall through to search */
    }
  }

  return { kind: "search", url: buildSearchUrl(text, opts.searchTemplate) };
}

/** Short form for the address bar: no scheme, no trailing slash, no www. */
export function prettyUrl(url: string): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "about:") return "about:blank";
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${host}${parsed.port ? `:${parsed.port}` : ""}${path}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Same document, ignoring the fragment: used to avoid duplicate history rows for anchors. */
export function sameDocument(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    ua.hash = "";
    ub.hash = "";
    return ua.toString() === ub.toString();
  } catch {
    return false;
  }
}

/** Turn a page URL into a fallback tab label when the title is not known yet. */
export function labelForUrl(url: string): string {
  if (!url) return "New tab";
  if (url === "about:blank") return "New tab";
  const host = hostOf(url);
  return host || prettyUrl(url) || "New tab";
}
