import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isInsideVault, joinDownloadPath } from "../src/core/downloadTarget";

const BASE = "/home/me/Vault";

describe("joinDownloadPath", () => {
  it("puts the file in the vault folder when no folder is given", () => {
    assert.equal(joinDownloadPath(BASE, "", "file.pdf"), "/home/me/Vault/file.pdf");
  });

  it("keeps a vault-relative folder", () => {
    assert.equal(
      joinDownloadPath(BASE, "Downloads/WebBat", "file.pdf"),
      "/home/me/Vault/Downloads/WebBat/file.pdf",
    );
  });

  it("ignores a leading slash, so the folder stays inside the vault", () => {
    assert.equal(joinDownloadPath(BASE, "/Downloads", "file.pdf"), "/home/me/Vault/Downloads/file.pdf");
  });

  it("drops .. segments instead of following them", () => {
    assert.equal(
      joinDownloadPath(BASE, "../../etc", "passwd"),
      "/home/me/Vault/etc/passwd",
    );
  });

  it("sanitises the file name", () => {
    assert.equal(joinDownloadPath(BASE, "", "../../evil.exe"), "/home/me/Vault/evil.exe");
    assert.equal(joinDownloadPath(BASE, "", "a:b?.txt"), "/home/me/Vault/a_b_.txt");
  });

  it("handles a base path with a trailing slash", () => {
    assert.equal(joinDownloadPath("/home/me/Vault/", "x", "a.txt"), "/home/me/Vault/x/a.txt");
  });
});

describe("isInsideVault", () => {
  it("accepts the vault folder itself", () => {
    assert.equal(isInsideVault(BASE, BASE), true);
  });

  it("accepts a path inside the vault", () => {
    assert.equal(isInsideVault(BASE, "/home/me/Vault/Downloads/a.pdf"), true);
  });

  it("rejects a sibling folder with the same prefix", () => {
    assert.equal(isInsideVault(BASE, "/home/me/Vault2/a.pdf"), false);
  });

  it("rejects a path that climbs out", () => {
    assert.equal(isInsideVault(BASE, "/home/me/Vault/../secrets"), false);
  });

  it("rejects an empty base", () => {
    assert.equal(isInsideVault("", "/home/me/Vault/a.pdf"), false);
  });
});
