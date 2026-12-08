#!/usr/bin/env node
/**
 * Test runner: bundle each tests/*.test.ts with esbuild, then run the bundles
 * through Node's built-in test runner. No test framework dependency, and the
 * tested modules are the real TypeScript sources.
 */

import esbuild from "esbuild";
import { readdir, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outdir = path.join(root, "build", "tests");

const entries = (await readdir(path.join(root, "tests")))
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => path.join("tests", name));

if (entries.length === 0) {
  console.error("No tests/*.test.ts files found.");
  process.exit(1);
}

await rm(outdir, { recursive: true, force: true });

await esbuild.build({
  entryPoints: entries,
  outdir,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: "inline",
  logLevel: "warning",
  outExtension: { ".js": ".mjs" },
});

const built = (await readdir(outdir))
  .filter((name) => name.endsWith(".mjs"))
  .sort()
  .map((name) => path.join(outdir, name));

const result = spawnSync(process.execPath, ["--test", ...built], {
  stdio: "inherit",
  cwd: root,
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
