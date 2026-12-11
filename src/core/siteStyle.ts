/**
 * Custom fonts and colours for one site, as Firefox allows.
 *
 * The result is a small stylesheet the engine injects into the page. It is
 * built here, not in the page, so the escaping rules are testable: a font name
 * can never close the declaration or the rule.
 */

export interface SiteStyle {
  fontFamily: string;
  textColor: string;
  background: string;
}

export const EMPTY_STYLE: SiteStyle = {
  fontFamily: "",
  textColor: "",
  background: "",
};

const MAX_FONT_LENGTH = 80;
const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A font name is a name, not CSS: no separators, braces or angle brackets. */
export function sanitizeFontFamily(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[;{}<>"'\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_FONT_LENGTH);
}

export function sanitizeColor(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const value = raw.trim();
  return COLOR_RE.test(value) ? value.toLowerCase() : "";
}

export function sanitizeSiteStyle(raw: unknown): SiteStyle {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_STYLE };
  const candidate = raw as Partial<SiteStyle>;
  return {
    fontFamily: sanitizeFontFamily(candidate.fontFamily),
    textColor: sanitizeColor(candidate.textColor),
    background: sanitizeColor(candidate.background),
  };
}

export function hasSiteStyle(style: SiteStyle): boolean {
  return !!(style.fontFamily || style.textColor || style.background);
}

/**
 * The stylesheet for one site, or an empty string when nothing is set.
 *
 * `!important` is needed because a site's own rules are more specific than a
 * plain `body` selector, and the user asked for this page to look different.
 */
export function siteStyleCss(style: SiteStyle): string {
  const clean = sanitizeSiteStyle(style);
  const rules: string[] = [];
  if (clean.fontFamily) rules.push(`font-family: ${clean.fontFamily} !important;`);
  if (clean.textColor) rules.push(`color: ${clean.textColor} !important;`);
  if (clean.background) rules.push(`background-color: ${clean.background} !important;`);
  if (rules.length === 0) return "";
  return `body {\n  ${rules.join("\n  ")}\n}\n`;
}
