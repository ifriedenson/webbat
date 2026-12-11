/**
 * Per-site search templates, the way Chrome does it: type the site, press Tab,
 * type the words, and the pane searches inside that site.
 *
 * A template is a URL with `{query}` where the words go. The site key is the
 * host you type, without `www.` or a scheme.
 */

export interface SiteSearch {
  /** A normalised host, for example `en.wikipedia.org`. */
  site: string;
  /** A URL with `{query}` in it. */
  template: string;
}

/**
 * The host a person means by what they typed. A full host (`en.wikipedia.org`)
 * and a short keyword (`wiki`) both count, the way Chrome accepts a keyword
 * for tab-to-search.
 */
export function normalizeSiteKey(raw: string): string {
  let value = String(raw ?? "").trim().toLowerCase();
  if (!value) return "";
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.replace(/^www\./, "");
  value = value.split(/[/?#]/)[0];
  value = value.replace(/^\.+|\.+$/g, "");
  if (!/^[a-z0-9.-]+$/.test(value)) return "";
  if (value.includes(".")) return /\.[a-z]{2,}$/.test(value) ? value : "";
  // A short keyword is allowed, but not a machine-only name such as localhost.
  return value.length > 1 && value !== "localhost" ? value : "";
}

/** A template that can be used, or null. */
export function validTemplate(raw: string): string | null {
  const text = String(raw ?? "").trim();
  if (!/^https?:\/\//i.test(text)) return null;
  if (!text.includes("{query}")) return null;
  try {
    new URL(text.replace(/\{query\}/g, "x"));
    return text;
  } catch {
    return null;
  }
}

/**
 * Read the settings box: one template per line, `site url`, with `=` or spaces
 * between them. A `#` line is a comment. Bad lines are skipped, not guessed at.
 */
export function parseSiteSearch(text: string): SiteSearch[] {
  const out: SiteSearch[] = [];
  const seen = new Set<string>();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const cut = trimmed.search(/[\s=]/);
    if (cut <= 0) continue;
    const site = normalizeSiteKey(trimmed.slice(0, cut));
    // `site = url` and `site url` both separate the two, with any spacing.
    const template = validTemplate(trimmed.slice(cut).replace(/^[\s=]+/, ""));
    if (!site || !template || seen.has(site)) continue;
    seen.add(site);
    out.push({ site, template });
  }
  return out;
}

/** Write the list back into the settings box. */
export function formatSiteSearch(list: SiteSearch[]): string {
  return list.map((item) => `${item.site} ${item.template}`).join("\n");
}

/**
 * The template for what the address bar holds, or null. An exact host wins;
 * a typed address on that host also matches, as does a subdomain of it.
 */
export function findSiteSearch(list: SiteSearch[], typed: string): SiteSearch | null {
  const key = normalizeSiteKey(typed);
  if (!key) return null;
  for (const item of list) {
    if (item.site === key) return item;
  }
  for (const item of list) {
    if (key.endsWith(`.${item.site}`)) return item;
  }
  return null;
}

/** The address to open for a search, with the words escaped. */
export function siteSearchUrl(template: string, query: string): string {
  const words = String(query ?? "").trim();
  if (!words) return "";
  return template.replace(/\{query\}/g, encodeURIComponent(words));
}
