/**
 * Per-site settings: block images, scripts, cookies, autoplay, and forced dark.
 *
 * Rules are keyed by host name, so example.com and www.example.com share one
 * entry. Nothing here touches Electron: the plugin resolves the rules and the
 * engine applies them to the session and to the page.
 */

import type { SiteRules } from "../types";

export const EMPTY_RULES: SiteRules = {
  blockImages: false,
  blockScripts: false,
  blockCookies: false,
  blockAutoplay: false,
  dark: false,
  zoom: 0,
};

/** The on/off rules. Zoom is a number, so it is not in this list. */
export type RuleFlag = "blockImages" | "blockScripts" | "blockCookies" | "blockAutoplay" | "dark";

export const RULE_KEYS: RuleFlag[] = [
  "blockImages",
  "blockScripts",
  "blockCookies",
  "blockAutoplay",
  "dark",
];

export function hostKey(url: string): string {
  const value = (url ?? "").trim();
  if (!value) return "";
  try {
    if (value.includes("://")) {
      return new URL(value).hostname.replace(/^www\./i, "").toLowerCase();
    }
  } catch {
    return "";
  }
  // A bare host name, as typed into the site-settings dialog.
  const bare = value.replace(/^www\./i, "").toLowerCase();
  return /^[a-z0-9.-]+$/.test(bare) ? bare : "";
}

export function rulesFor(
  rules: Record<string, SiteRules> | undefined,
  urlOrHost: string,
): SiteRules {
  const host = hostKey(urlOrHost);
  const found = rules && host ? rules[host] : undefined;
  return { ...EMPTY_RULES, ...(found ?? {}) };
}

export function hasAnyRule(rules: SiteRules): boolean {
  return RULE_KEYS.some((key) => rules[key] === true) || rules.zoom !== 0;
}

/** Write one host's rules, dropping the entry when every flag is off again. */
export function writeRules(
  all: Record<string, SiteRules>,
  urlOrHost: string,
  rules: SiteRules,
): Record<string, SiteRules> {
  const host = hostKey(urlOrHost);
  const next: Record<string, SiteRules> = { ...all };
  if (!host) return next;
  if (hasAnyRule(rules)) next[host] = { ...EMPTY_RULES, ...rules };
  else delete next[host];
  return next;
}

export function toggleRule(
  all: Record<string, SiteRules>,
  urlOrHost: string,
  key: RuleFlag,
): Record<string, SiteRules> {
  const current = rulesFor(all, urlOrHost);
  return writeRules(all, urlOrHost, { ...current, [key]: !current[key] });
}

/** Hosts with at least one rule on. */
export function hostsWithRules(all: Record<string, SiteRules> | undefined): string[] {
  if (!all) return [];
  return Object.keys(all)
    .filter((host) => all[host] && hasAnyRule({ ...EMPTY_RULES, ...all[host] }))
    .sort();
}

/** One sentence that says what is on for this site. */
export function describeRules(rules: SiteRules): string {
  const parts: string[] = [];
  if (rules.blockImages) parts.push("images blocked");
  if (rules.blockScripts) parts.push("scripts blocked");
  if (rules.blockCookies) parts.push("cookies blocked");
  if (rules.blockAutoplay) parts.push("autoplay blocked");
  if (rules.dark) parts.push("forced dark");
  if (rules.zoom !== 0) parts.push(`zoom ${Math.round(rules.zoom * 100)}%`);
  return parts.length > 0 ? parts.join(", ") : "no overrides";
}

/** Drop malformed persisted rules. */
export function sanitizeSiteRules(raw: unknown): Record<string, SiteRules> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, SiteRules> = {};
  for (const [host, value] of Object.entries(raw as Record<string, unknown>)) {
    const key = hostKey(host);
    if (!key || !value || typeof value !== "object") continue;
    const candidate = value as Partial<SiteRules>;
    const rules: SiteRules = { ...EMPTY_RULES };
    for (const flag of RULE_KEYS) rules[flag] = candidate[flag] === true;
    const zoom = typeof candidate.zoom === "number" && Number.isFinite(candidate.zoom) ? candidate.zoom : 0;
    rules.zoom = zoom >= 0.4 && zoom <= 3 && Math.abs(zoom - 1) > 0.001 ? Math.round(zoom * 100) / 100 : 0;
    if (hasAnyRule(rules)) out[key] = rules;
  }
  return out;
}
