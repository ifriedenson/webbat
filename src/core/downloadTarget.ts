/**
 * Where a download goes when it is saved into the vault.
 *
 * Chromium needs an absolute path on disk, so the plugin turns the vault's own
 * folder plus a vault-relative folder into one. The rules are here, not in the
 * UI, so a `..` in a folder name cannot escape the vault.
 */

import { sanitizeDownloadFilename } from "./downloadName";

function normalizeSlashes(value: string): string {
  return (value ?? "").replace(/\\/g, "/");
}

/** Drop empty and `..` segments; `.` segments are dropped too. */
function safeSegments(folder: string): string[] {
  return normalizeSlashes(folder)
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part && part !== "." && part !== "..");
}

/**
 * An absolute path under the vault's own folder.
 *
 * The folder is treated as vault-relative, so a leading slash is ignored and a
 * `..` segment is dropped rather than followed. The file name goes through the
 * same sanitiser a download uses, so the result is always a plain file name.
 */
export function joinDownloadPath(basePath: string, folder: string, filename: string): string {
  const base = normalizeSlashes(basePath).replace(/\/+$/, "");
  const parts = safeSegments(folder);
  const name = sanitizeDownloadFilename(filename);
  return [base, ...parts, name].filter((part) => part !== "").join("/");
}

/** True when the target is the vault folder itself or a path inside it. */
export function isInsideVault(basePath: string, target: string): boolean {
  const base = normalizeSlashes(basePath).replace(/\/+$/, "");
  if (!base) return false;
  const resolved = normalizeSlashes(target)
    .split("/")
    .reduce<string[]>((acc, part) => {
      if (!part || part === ".") return acc;
      if (part === "..") {
        acc.pop();
        return acc;
      }
      acc.push(part);
      return acc;
    }, [])
    .join("/");
  const baseResolved = base
    .split("/")
    .reduce<string[]>((acc, part) => {
      if (!part || part === ".") return acc;
      if (part === "..") {
        acc.pop();
        return acc;
      }
      acc.push(part);
      return acc;
    }, [])
    .join("/");
  return resolved === baseResolved || resolved.startsWith(`${baseResolved}/`);
}
