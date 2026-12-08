import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_FILENAME_LENGTH,
  describeDownload,
  downloadProgress,
  extensionOf,
  formatBytes,
  sanitizeDownloadFilename,
  uniqueDownloadName,
} from "../src/core/downloadName";

describe("sanitizeDownloadFilename", () => {
  it("keeps an ordinary name", () => {
    assert.equal(sanitizeDownloadFilename("report-2024.pdf"), "report-2024.pdf");
  });

  it("drops directory traversal from a server-supplied name", () => {
    assert.equal(sanitizeDownloadFilename("../../etc/passwd"), "passwd");
    assert.equal(sanitizeDownloadFilename("..\\..\\Windows\\system32\\evil.dll"), "evil.dll");
  });

  it("flattens absolute paths", () => {
    assert.equal(sanitizeDownloadFilename("/tmp/x/file.txt"), "file.txt");
  });

  it("replaces characters Windows rejects", () => {
    assert.equal(sanitizeDownloadFilename('a<b>c:d"e|f?g*h.txt'), "a_b_c_d_e_f_g_h.txt");
  });

  it("removes control characters", () => {
    assert.equal(sanitizeDownloadFilename("in\u0000v\u001falid.txt"), "invalid.txt");
  });

  it("neutralises reserved device names", () => {
    assert.equal(sanitizeDownloadFilename("CON"), "_CON");
    assert.equal(sanitizeDownloadFilename("con.txt"), "_con.txt");
    assert.equal(sanitizeDownloadFilename("LPT1.log"), "_LPT1.log");
  });

  it("strips leading dots and trailing dots or spaces", () => {
    assert.equal(sanitizeDownloadFilename("...hidden.txt"), "hidden.txt");
    assert.equal(sanitizeDownloadFilename("name.txt. "), "name.txt");
  });

  it("falls back when nothing usable is left", () => {
    assert.equal(sanitizeDownloadFilename(""), "download");
    assert.equal(sanitizeDownloadFilename("..."), "download");
  });

  it("truncates the stem but keeps the extension", () => {
    const name = sanitizeDownloadFilename(`${"a".repeat(400)}.tar.gz`);
    assert.equal(name.length, MAX_FILENAME_LENGTH);
    assert.ok(name.endsWith(".gz"));
  });
});

describe("uniqueDownloadName", () => {
  it("leaves a free name alone", () => {
    assert.equal(uniqueDownloadName("a.txt", []), "a.txt");
  });

  it("adds a counter before the extension", () => {
    assert.equal(uniqueDownloadName("a.txt", ["a.txt"]), "a (1).txt");
    assert.equal(uniqueDownloadName("a.txt", ["a.txt", "a (1).txt"]), "a (2).txt");
  });

  it("works with no extension", () => {
    assert.equal(uniqueDownloadName("README", ["README"]), "README (1)");
  });
});

describe("extensionOf", () => {
  it("reads the last extension", () => {
    assert.equal(extensionOf("archive.tar.gz"), ".gz");
    assert.equal(extensionOf("a.txt"), ".txt");
  });

  it("ignores dotfiles and trailing dots", () => {
    assert.equal(extensionOf(".bashrc"), "");
    assert.equal(extensionOf("file."), "");
    assert.equal(extensionOf("noext"), "");
  });
});

describe("formatBytes", () => {
  it("formats bytes and kilobytes", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(-5), "0 B");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(1024), "1 kB");
    assert.equal(formatBytes(1536), "1.5 kB");
  });

  it("formats megabytes", () => {
    assert.equal(formatBytes(1024 * 1024), "1 MB");
    assert.equal(formatBytes(1024 * 1024 * 12.5), "12.5 MB");
  });

  it("does not use decimals for large numbers", () => {
    assert.equal(formatBytes(1024 * 1024 * 900), "900 MB");
  });

  it("handles nonsense", () => {
    assert.equal(formatBytes(Number.NaN), "0 B");
  });
});

describe("downloadProgress", () => {
  it("reports a fraction", () => {
    assert.equal(downloadProgress(50, 100), 0.5);
  });

  it("clamps and tolerates unknown totals", () => {
    assert.equal(downloadProgress(200, 100), 1);
    assert.equal(downloadProgress(5, 0), 0);
    assert.equal(downloadProgress(5, Number.NaN), 0);
  });
});

describe("describeDownload", () => {
  it("describes progress", () => {
    assert.equal(
      describeDownload({ state: "progressing", receivedBytes: 1024 * 1024, totalBytes: 2 * 1024 * 1024 }),
      "50% of 2 MB",
    );
  });

  it("describes a completed download by its size", () => {
    assert.equal(describeDownload({ state: "completed", receivedBytes: 2048, totalBytes: 0 }), "2 kB");
  });

  it("describes the failure states", () => {
    assert.equal(describeDownload({ state: "cancelled", receivedBytes: 1, totalBytes: 10 }), "Cancelled");
    assert.equal(
      describeDownload({ state: "interrupted", receivedBytes: 1024, totalBytes: 4096 }),
      "Interrupted at 1 kB",
    );
  });
});
