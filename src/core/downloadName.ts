/** Download filename hygiene and display helpers. Pure, so naming rules are testable. */

export const MAX_FILENAME_LENGTH = 180;

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot === filename.length - 1) return "";
  const ext = filename.slice(dot);
  return ext.length <= 16 ? ext : "";
}

/**
 * Reduce a server-supplied filename to something safe to write to disk:
 * no path separators, no traversal, no control characters, no reserved
 * Windows device names, and a length cap that keeps the extension intact.
 *
 * This function is also evaluated inside Electron's main process (Chromium
 * needs a save path synchronously), so it must not reference module scope.
 * That is why the extension split and the length limit are written out here.
 */
export function sanitizeDownloadFilename(raw: string, maxLength = 180): string {
  const flattened = (raw ?? "").replace(/\\/g, "/");
  const basename = flattened.slice(flattened.lastIndexOf("/") + 1);
  // Control characters cannot appear in a file name. A loop keeps the check
  // readable here and avoids a regular expression with a control range.
  let printable = "";
  for (const char of basename) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) continue;
    printable += char;
  }
  let name = printable
    .replace(/[<>:"|?*]/g, "_")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();

  if (!name) name = "download";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(name)) name = `_${name}`;

  if (name.length > maxLength) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && dot > name.length - 17 ? name.slice(dot) : "";
    const stem = ext ? name.slice(0, -ext.length) : name;
    name = `${stem.slice(0, Math.max(1, maxLength - ext.length))}${ext}`;
  }
  return name;
}

/**
 * Insert " (1)", " (2)", ... before the extension until the name is free.
 * Self-contained for the same reason as sanitizeDownloadFilename.
 */
export function uniqueDownloadName(filename: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(filename)) return filename;
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 && dot > filename.length - 17 ? filename.slice(dot) : "";
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  for (let index = 1; index < 1000; index++) {
    const candidate = `${stem} (${index})${ext}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "kB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const rounded = value >= 100 || unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}

export function downloadProgress(received: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(1, received / total));
}

export function describeDownload(download: {
  state: string;
  receivedBytes: number;
  totalBytes: number;
  paused?: boolean;
}): string {
  if (download.paused === true) return `Paused at ${formatBytes(download.receivedBytes)}`;
  switch (download.state) {
    case "completed":
      return formatBytes(download.receivedBytes || download.totalBytes);
    case "cancelled":
      return "Cancelled";
    case "interrupted":
      return `Interrupted at ${formatBytes(download.receivedBytes)}`;
    case "progressing": {
      const progress = downloadProgress(download.receivedBytes, download.totalBytes);
      if (download.totalBytes > 0) {
        return `${Math.round(progress * 100)}% of ${formatBytes(download.totalBytes)}`;
      }
      return formatBytes(download.receivedBytes);
    }
    default:
      return download.state;
  }
}
