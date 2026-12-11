/**
 * Remembered logins: one entry per origin, stored in the plugin's data file.
 *
 * This is deliberately small: WebBat can fill a username and a password field
 * on a page it already has open, and nothing else. There is no password
 * manager, no sync and no keychain: the value is plain text in data.json, which
 * is why the feature is off until the user turns it on.
 */

import type { StoredLogin } from "../types";

export const MAX_LOGINS = 50;

export function originKey(url: string): string {
  const value = (url ?? "").trim();
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.origin;
  } catch {
    return "";
  }
}

export function findLogin(logins: StoredLogin[] | undefined, urlOrOrigin: string): StoredLogin | null {
  const origin = originKey(urlOrOrigin);
  if (!origin || !Array.isArray(logins)) return null;
  return logins.find((entry) => entry.origin === origin) ?? null;
}

/**
 * Save one login per origin; saving again replaces the old value.
 *
 * A password is stored as `secret` (encrypted with the OS keychain) and never
 * as plain text. `password` is accepted only so a row written by 0.6.0 can be
 * migrated; a new save always clears it.
 */
export function saveLogin(
  logins: StoredLogin[],
  input: { origin: string; username: string; password?: string; secret?: string },
  now: number = Date.now(),
  max = MAX_LOGINS,
): StoredLogin[] {
  const origin = originKey(input.origin);
  const username = (input.username ?? "").trim();
  const secret = typeof input.secret === "string" ? input.secret : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!origin || !username || (!secret && !password)) return logins.slice();
  const next = logins.filter((entry) => entry.origin !== origin);
  next.unshift({
    origin,
    username,
    password: secret ? "" : password,
    ...(secret ? { secret } : {}),
    savedAt: now,
  });
  return next.slice(0, max);
}

export function forgetLogin(logins: StoredLogin[], origin: string): StoredLogin[] {
  const key = originKey(origin);
  return logins.filter((entry) => entry.origin !== key);
}

/** Host shown in settings, without the scheme. */
export function originLabel(origin: string): string {
  const key = originKey(origin);
  if (!key) return (origin ?? "").trim();
  try {
    return new URL(key).host;
  } catch {
    return key;
  }
}

export function sanitizeLogins(raw: unknown): StoredLogin[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: StoredLogin[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<StoredLogin>;
    if (typeof candidate.origin !== "string") continue;
    const secret = typeof candidate.secret === "string" ? candidate.secret : "";
    const password = typeof candidate.password === "string" ? candidate.password : "";
    if (!secret && !password) continue;
    const origin = originKey(candidate.origin);
    if (!origin || seen.has(origin)) continue;
    if (typeof candidate.username !== "string") continue;
    seen.add(origin);
    out.push({
      origin,
      username: candidate.username.slice(0, 200),
      password: secret ? "" : password,
      ...(secret ? { secret } : {}),
      savedAt: Number.isFinite(candidate.savedAt) ? (candidate.savedAt as number) : Date.now(),
    });
  }
  return out.slice(0, MAX_LOGINS);
}
