import esbuild from "esbuild";
import { builtinModules } from "node:module";

const production = process.argv[2] === "production";

/** Electron and Obsidian are supplied by the host app; node builtins stay external. */
const external = [
  "obsidian",
  "electron",
  "@electron/remote",
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
];

const options = {
  entryPoints: ["src/main.ts"],
  bundle: true,
  external,
  format: "cjs",
  platform: "node",
  target: "es2022",
  outfile: "main.js",
  logLevel: "info",
  treeShaking: true,
  sourcemap: production ? false : "inline",
  banner: {
    js: "/* WebBat — a real Chromium browser in an Obsidian pane. MIT licensed. */",
  },
};

if (production) {
  await esbuild.build({ ...options, minify: false });
} else {
  const ctx = await esbuild.context(options);
  await ctx.rebuild();
  await ctx.dispose();
}
