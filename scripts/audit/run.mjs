#!/usr/bin/env node
/**
 * WebBat verification run.
 *
 * Starts a real Obsidian 1.15.1 (Electron 43 / Chromium 150) with a fixture
 * vault, loads the built plugin, and drives the actual browser pane over the
 * DevTools protocol: navigation, real back/forward history, tabs, find, zoom,
 * error surfaces, clipping into notes, downloads and persistence.
 *
 * Every claim in docs/verification.md comes from a check in this file. It never
 * asserts success on its own: each check records the value it observed.
 *
 * Usage: node scripts/audit/run.mjs
 *   OBSIDIAN_BIN   path to the Obsidian executable (default /tmp/obsidian/obsidian-1.15.1/obsidian)
 *   OBSIDIAN_LIBS  directory with the shared libraries Obsidian needs (default /tmp/odesk/lib)
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  connectToTarget,
  findAppTarget,
  listTargets,
  waitForCdp,
} from "./cdp.mjs";
import { startFixtureServer } from "./fixture-server.mjs";

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const OUT = path.join(ROOT, "build", "audit");
const VAULT = path.join(OUT, "vault");
const DOCS = path.join(ROOT, "docs");
const CDP_PORT = Number(process.env.WEBBAT_CDP_PORT || 9333);

const OBSIDIAN_BIN = process.env.OBSIDIAN_BIN || "/tmp/obsidian/obsidian-1.15.1/obsidian";
const OBSIDIAN_LIBS = process.env.OBSIDIAN_LIBS || "/tmp/odesk/lib";

const results = [];
let cdp = null;
let obsidian = null;
let fixture = null;
let logLines = [];

function record(section, name, ok, evidence) {
  results.push({ section, name, ok, evidence });
  const mark = ok ? "PASS" : "FAIL";
  console.log(`  [${mark}] ${name}${evidence ? ` — ${evidence}` : ""}`);
}

async function check(section, name, fn) {
  try {
    const evidence = await fn();
    record(section, name, true, evidence === undefined ? "" : String(evidence));
    return true;
  } catch (error) {
    record(section, name, false, String(error?.message || error));
    return false;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Evaluate in Obsidian's renderer. */
function app(expression, timeoutMs) {
  return cdp.evaluate(expression, timeoutMs);
}

/**
 * Poll an expression in the renderer until it is truthy. Evaluation errors count
 * as "not ready yet": the window exists before Obsidian's own `app` object does.
 */
async function waitUntil(expression, { timeoutMs = 15000, intervalMs = 150, label = expression } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await app(expression);
      if (last) return last;
    } catch (error) {
      last = `error: ${String(error?.message || error).split("\n")[0]}`;
    }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label} (last value: ${JSON.stringify(last)})`);
}

const PLUGIN = `app.plugins.plugins['webbat']`;
const VIEW = `${PLUGIN}.activeView()`;

/*
 * Screenshots come from Electron, not from CDP: under a real X display the
 * protocol's Page.captureScreenshot fails with UnknownVizError, while the
 * window's own capturePage works. The page is a separate surface, so the pane
 * shot (chrome) and the page shot are composited into what a person would see.
 */
async function screenshot(name) {
  await mkdir(DOCS, { recursive: true });
  const b64 = await app(`(async () => {
    const win = require('@electron/remote').getCurrentWindow();
    const image = await win.capturePage();
    return image.toPNG().toString('base64');
  })()`, 30000);
  const png = Buffer.from(b64, "base64");
  await writeFile(path.join(DOCS, name), png);
  return `${name} (${Math.round(png.length / 1024)} kB)`;
}

/** Capture the page's own surface, which lives in its own webContents. */
async function pageScreenshot(name, urlPrefix, attempts = 12) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const b64 = await capturePageOnce(urlPrefix);
      await writeFile(path.join(DOCS, name), Buffer.from(b64, "base64"));
      return `docs/${name}`;
    } catch (error) {
      lastError = error;
      // A freshly navigated surface needs a moment before it can be captured.
      await sleep(500);
    }
  }
  throw lastError ?? new Error("the page surface never became capturable");
}

async function capturePageOnce(urlPrefix) {
  const b64 = await app(`(async () => {
    const remote = require('@electron/remote');
    const candidates = remote.webContents.getAllWebContents()
      .filter((item) => !item.isDestroyed() && String(item.getURL()).startsWith(${JSON.stringify(urlPrefix)}))
      .reverse();
    if (candidates.length === 0) throw new Error('no live page with that URL');
    var lastError = 'none';
    for (var i = 0; i < candidates.length; i++) {
      try {
        var image = await candidates[i].capturePage();
        if (!image.isEmpty()) { return image.toPNG().toString('base64'); }
        lastError = 'empty surface';
      } catch (e) { lastError = String((e && e.message) || e); }
    }
    throw new Error('could not capture the page: ' + lastError);
  })()`, 30000);
  return b64;
}

/** Paste the page into the pane's rectangle, so one image shows the real panel. */
function composite(chromeName, pageName, outName, rect) {
  const python = process.env.WEBBAT_PYTHON || "/tmp/venv/bin/python";
  if (!existsSync(python)) return null;
  const result = spawnSync(
    python,
    [
      "-c",
      [
        "import sys",
        "from PIL import Image",
        "chrome = Image.open(sys.argv[1]).convert('RGB')",
        "page = Image.open(sys.argv[2]).convert('RGB')",
        "x, y, w, h = (int(v) for v in sys.argv[4:8])",
        "if page.size != (w, h):",
        "    page = page.resize((w, h))",
        "chrome.paste(page, (x, y))",
        "chrome.save(sys.argv[3])",
        "print(chrome.size)",
      ].join("\n"),
      path.join(DOCS, chromeName),
      path.join(DOCS, pageName),
      path.join(DOCS, outName),
      String(rect.x),
      String(rect.y),
      String(rect.width),
      String(rect.height),
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) return null;
  return `${outName} (${result.stdout.trim()})`;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  console.log("WebBat verification run\n");

  // ---------------------------------------------------------------- fixture
  fixture = await startFixtureServer();
  console.log(`fixture site: ${fixture.base}`);

  await rm(VAULT, { recursive: true, force: true });
  const pluginDir = path.join(VAULT, ".obsidian", "plugins", "webbat");
  await mkdir(pluginDir, { recursive: true });
  for (const file of ["main.js", "manifest.json", "styles.css"]) {
    await cp(path.join(ROOT, file), path.join(pluginDir, file));
  }
  await writeFile(path.join(VAULT, ".obsidian", "community-plugins.json"), JSON.stringify(["webbat"]));
  await writeFile(path.join(VAULT, ".obsidian", "app.json"), JSON.stringify({ restricted: false }));
  await writeFile(path.join(VAULT, "welcome.md"), "# Fixture vault\n\nUsed by the WebBat verification run.\n");

  // --------------------------------------------------------------- obsidian
  if (!existsSync(OBSIDIAN_BIN)) {
    throw new Error(`Obsidian not found at ${OBSIDIAN_BIN}; set OBSIDIAN_BIN`);
  }
  const display = process.env.WEBBAT_DISPLAY || ":99";
  if (!existsSync(`/tmp/.X11-unix/X${display.replace(/^:/, "")}`)) {
    throw new Error(
      `no X display at ${display}. Start Xvfb first (see docs/verification.md), or set WEBBAT_DISPLAY.`,
    );
  }
  const env = {
    ...process.env,
    DISPLAY: display,
    LD_LIBRARY_PATH: [OBSIDIAN_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
    FONTCONFIG_PATH: "/tmp/odesk/etc/fonts",
  };

  // Obsidian only opens the app window for a vault it already knows about; a
  // path argument alone leaves it on the vault picker (app://obsidian.md/starter.html).
  // Registering the vault in the profile's obsidian.json is what opens index.html.
  const profile = path.join(OUT, "profile");
  await mkdir(profile, { recursive: true });
  const vaultId = randomBytes(8).toString("hex");
  await writeFile(
    path.join(profile, "obsidian.json"),
    JSON.stringify({ vaults: { [vaultId]: { path: VAULT, ts: Date.now(), open: true } } }),
  );
  obsidian = spawn(
    OBSIDIAN_BIN,
    [
      // A real X display, not Chromium's headless Ozone platform: the headless
      // platform reports a 1×1 screen, which clamps the window and leaves the
      // pane with no area for the native page to occupy.
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-features=DialMediaRouteProvider",
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"], env },
  );
  obsidian.stdout.on("data", (chunk) => logLines.push(String(chunk)));
  obsidian.stderr.on("data", (chunk) => logLines.push(String(chunk)));

  const version = await waitForCdp(CDP_PORT, 90000);
  console.log(`devtools: ${version.Browser}`);
  const target = await findAppTarget(CDP_PORT, 60000);
  cdp = await connectToTarget(target);

  // Obsidian renders its window before its own `app` object, the vault, the
  // workspace layout and the plugin manifests are ready. Everything below needs
  // the finished state.
  await waitUntil(`typeof app !== 'undefined' && !!app.workspace`, {
    timeoutMs: 120000,
    label: "Obsidian's app object",
  });
  await app(
    `new Promise((resolve) => {
      if (app.workspace.layoutReady) resolve(true);
      else app.workspace.onLayoutReady(() => resolve(true));
    })`,
    120000,
  );

  // The headless Ozone window comes up at 200×150, which leaves the pane no
  // area at all. A real window size is part of the setup, not a cheat: without
  // it there is nowhere for the native page to be drawn.
  const windowSize = await app(`(() => {
    const win = require('@electron/remote').getCurrentWindow();
    win.setSize(1400, 900);
    win.center();
    win.show();
    // Find-in-page only reports results for a focused webContents, and nothing
    // is focused under a bare X server until someone focuses the window.
    win.focus();
    win.webContents.focus();
    return JSON.stringify({ size: win.getSize(), inner: [window.innerWidth, window.innerHeight] });
  })()`);
  await sleep(500);

  /**
   * Answer whatever Obsidian put on top of the workspace. A vault opened for the
   * first time shows "Do you trust the author of this vault?", which has no close
   * button: the harness answers it as a person would, then dismisses anything else.
   */
  async function dismissOverlays() {
    const actions = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      const action = await app(`(() => {
        const modal = document.querySelector('.modal-container .modal');
        if (!modal) return 'none';
        const trust = Array.from(modal.querySelectorAll('button'))
          .find((el) => /trust author/i.test(el.textContent || ''));
        if (trust) { trust.click(); return 'trust-author'; }
        document.querySelectorAll('.modal-close-button').forEach((el) => el.click());
        document.querySelectorAll('.modal .mod-cancel').forEach((el) => el.click());
        if (app.workspace.activeModal && typeof app.workspace.activeModal.close === 'function') {
          app.workspace.activeModal.close();
        }
        return 'dismissed';
      })()`);
      if (action === "none") break;
      actions.push(action);
      await sleep(900);
    }
    return actions;
  }
  const overlayActions = await dismissOverlays();

  // --------------------------------------------------------------- versions
  console.log("\nEnvironment");
  const versions = await app(`JSON.stringify({
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    url: location.href,
    remote: (() => { try { return !!require('@electron/remote').getCurrentWindow(); } catch (e) { return String(e.message); } })()
  })`);
  const env_info = JSON.parse(versions);
  await check("Environment", "Obsidian renderer reports Electron and Chromium", async () => {
    assert(env_info.electron?.startsWith("43."), `unexpected Electron ${env_info.electron}`);
    return `Obsidian 1.15.1, Electron ${env_info.electron}, Chromium ${env_info.chromium}, Node ${env_info.node}`;
  });
  await check("Environment", "@electron/remote is reachable from the plugin renderer", async () => {
    assert(env_info.remote === true, `remote unavailable: ${env_info.remote}`);
    return "require('@electron/remote').getCurrentWindow() returned a window";
  });

  // ----------------------------------------------------------- plugin start
  console.log("\nPlugin");
  const enabled = await app(`(async () => {
    const report = { restrictedCleared: false, loaded: false, id: null };
    report.manifests = Object.keys(app.plugins.manifests || {});
    try { if (app.plugins.setEnable) { await app.plugins.setEnable(true); report.restrictedCleared = true; } } catch (e) { report.error = String(e && e.message); }
    document.querySelectorAll('.modal-close-button').forEach((el) => el.click());
    try {
      if (!app.plugins.plugins['webbat']) {
        if (app.plugins.enablePluginAndSave) await app.plugins.enablePluginAndSave('webbat');
        else await app.plugins.enablePlugin('webbat');
      }
    } catch (e) { report.error = String(e && e.message); }
    const plugin = app.plugins.plugins['webbat'];
    report.loaded = !!plugin;
    report.id = plugin && plugin.manifest ? plugin.manifest.id : null;
    report.name = plugin && plugin.manifest ? plugin.manifest.name : null;
    report.version = plugin && plugin.manifest ? plugin.manifest.version : null;
    report.rootSplit = !!app.workspace.rootSplit;
    return JSON.stringify(report);
  })()`);
  const enabledInfo = JSON.parse(enabled);
  await check("Plugin", "WebBat loads as a community plugin", async () => {
    assert(enabledInfo.loaded, `not loaded: ${JSON.stringify(enabledInfo)}`);
    return `${enabledInfo.name} ${enabledInfo.version} (id ${enabledInfo.id})`;
  });

  await check("Plugin", "The Chromium engine starts (not the iframe fallback)", async () => {
    await waitUntil(`${PLUGIN}.engine !== null`, { label: "the engine to start" });
    const info = await app(`JSON.stringify({
      kind: ${PLUGIN}.engine.kind,
      label: ${PLUGIN}.engine.label,
      versions: ${PLUGIN}.engine.versions(),
      capabilities: ${PLUGIN}.engine.capabilities,
      downloadDirectory: ${PLUGIN}.engine.downloadDirectory
    })`);
    const engine = JSON.parse(info);
    assert(engine.kind === "chromium", `engine kind was ${engine.kind}`);
    assert(engine.capabilities.unframeableSites === true, "capabilities are those of the frame fallback");
    globalThis.__engine = engine;
    return `${engine.label}: Electron ${engine.versions.electron}, Chromium ${engine.versions.chromium}`;
  });

  // ---------------------------------------------------------------- the pane
  console.log("\nThe pane");
  await check("The pane", "Obsidian's first-run prompts were answered, not ignored", async () => {
    const actions = [...overlayActions, ...(await dismissOverlays())];
    const remaining = await app(`document.querySelectorAll('.modal-container .modal').length`);
    assert(remaining === 0, `${remaining} modal(s) left open after ${JSON.stringify(actions)}`);
    assert(
      actions.includes("trust-author"),
      `the trust prompt was never answered; actions: ${JSON.stringify(actions)}`,
    );
    return `answered ${JSON.stringify(actions)}; no modal left open`;
  });

  await check("The pane", "The window has a real size and nothing is covering the workspace", async () => {
    const state = JSON.parse(
      await app(`JSON.stringify({
        size: require('@electron/remote').getCurrentWindow().getSize(),
        inner: [window.innerWidth, window.innerHeight],
        modals: document.querySelectorAll('.modal-container .modal').length
      })`),
    );
    assert(state.inner[0] > 600, `renderer is only ${state.inner[0]}px wide: ${JSON.stringify(windowSize)}`);
    assert(state.modals === 0, `${state.modals} modal(s) still open`);
    return `${state.inner[0]}×${state.inner[1]} renderer, window ${state.size.join("×")}, no modal open`;
  });

  await check("The pane", "Opening the pane creates the WebBat view", async () => {
    const info = await app(`(async () => {
      const view = await ${PLUGIN}.activate();
      await new Promise((r) => setTimeout(r, 400));
      return JSON.stringify({
        viewType: view.getViewType(),
        displayText: view.getDisplayText(),
        leafType: view.leaf.getViewState().type,
        tabs: view.getTabs().length,
        hasAddressBar: !!view.contentEl.querySelector('input.webbat-address'),
        hasTabStrip: !!view.contentEl.querySelector('.webbat-tabstrip'),
        hasToolbar: !!view.contentEl.querySelector('.webbat-toolbar')
      });
    })()`);
    const pane = JSON.parse(info);
    assert(pane.viewType === "webbat-browser", `view type ${pane.viewType}`);
    assert(pane.tabs >= 1, "no tab was created");
    assert(pane.hasAddressBar && pane.hasTabStrip && pane.hasToolbar, "chrome is incomplete");
    return `view ${pane.viewType} "${pane.displayText}" with ${pane.tabs} tab, address bar, tab strip and toolbar`;
  });

  // --------------------------------------------------------------- loading
  const alpha = `${fixture.base}/a`;
  console.log("\nNavigation");
  await check("Navigation", "Navigating loads a real page", async () => {
    await app(`(async () => { await ${VIEW}.navigate(${JSON.stringify(alpha)}); })()`);
    await waitUntil(`${PLUGIN}.activeView().getActiveTab().url === ${JSON.stringify(alpha)}`);
    await waitUntil(`${PLUGIN}.activeView().getActiveTab().loading === false`, { label: "load to finish" });
    const tab = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`));
    assert(tab.title === "Alpha — WebBat fixture", `title was ${JSON.stringify(tab.title)}`);
    assert(tab.url === alpha, `url was ${tab.url}`);
    assert(tab.canGoBack === false, "a first page should not be able to go back");
    return `url ${tab.url}, title "${tab.title}", loading ${tab.loading}`;
  });

  await check("Navigation", "The page really rendered in an Electron WebContents (not an iframe)", async () => {
    const proof = JSON.parse(
      await app(`(async () => {
        const remote = require('@electron/remote');
        const all = remote.webContents.getAllWebContents();
        const wc = all.find((item) => String(item.getURL()).startsWith(${JSON.stringify(alpha)}));
        if (!wc) return JSON.stringify({ found: false, urls: all.map((item) => item.getURL()) });
        const text = await wc.executeJavaScript('document.body.innerText');
        const title = await wc.executeJavaScript('document.title');
        const tag = await wc.executeJavaScript('document.documentElement.tagName');
        return JSON.stringify({
          found: true,
          url: wc.getURL(),
          title,
          tag,
          hasSubframe: await wc.executeJavaScript('window.top !== window'),
          text: String(text).replace(/\\s+/g, ' ').slice(0, 120),
          viewCount: all.length
        });
      })()`),
    );
    assert(proof.found, `no WebContents had that URL; open pages: ${JSON.stringify(proof.urls)}`);
    assert(proof.tag === "HTML", `documentElement was ${proof.tag}`);
    assert(proof.hasSubframe === false, "the page is inside a frame, not a top-level webContents");
    assert(proof.text.includes("Alpha page"), `page text was ${proof.text}`);
    globalThis.__alphaProof = proof;
    return `live WebContents at ${proof.url}: title "${proof.title}", body text "${proof.text}"`;
  });

  await check("Navigation", "The native view is positioned inside the pane", async () => {
    const bounds = JSON.parse(
      await app(`JSON.stringify({
        lastBounds: ${VIEW}.lastBounds,
        viewport: (() => { const r = ${VIEW}.viewportEl.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; })()
      })`),
    );
    assert(bounds.lastBounds, "the engine was never given bounds");
    assert(bounds.viewport.width > 100 && bounds.viewport.height > 100, `viewport too small: ${JSON.stringify(bounds.viewport)}`);
    const [, geom] = bounds.lastBounds.split(":");
    const [x, y, width, height] = geom.split(",").map(Number);
    assert(Math.abs(width - bounds.viewport.width) <= 2, `width ${width} vs viewport ${bounds.viewport.width}`);
    assert(Math.abs(height - bounds.viewport.height) <= 2, `height ${height} vs viewport ${bounds.viewport.height}`);
    globalThis.__bounds = { x, y, width, height, viewport: bounds.viewport };
    return `WebContentsView at ${x},${y} ${width}×${height} matching the pane's ${bounds.viewport.width}×${bounds.viewport.height} viewport`;
  });

  await check("Navigation", "A screenshot of the pane was captured", async () => {
    const paneShot = await screenshot("pane-obsidian.png");
    await pageScreenshot("pane-page.png", alpha);
    const bounds = globalThis.__bounds;
    const joined = bounds
      ? composite("pane-obsidian.png", "pane-page.png", "screenshot.png", {
          x: Math.round(bounds.x),
          y: Math.round(bounds.y),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        })
      : null;
    return `docs/${paneShot}, docs/pane-page.png${joined ? `, composited into docs/${joined}` : ""}`;
  });

  // --------------------------------------------------------------- history
  console.log("\nHistory navigation");
  const beta = `${fixture.base}/b`;
  await check("History navigation", "Back and forward follow the browser's own history", async () => {
    await app(`(async () => { await ${VIEW}.navigate(${JSON.stringify(beta)}); })()`);
    await waitUntil(`${VIEW}.getActiveTab().url === ${JSON.stringify(beta)}`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "Beta to load" });
    const afterBeta = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`));
    assert(afterBeta.canGoBack === true, "no back entry after the second page");

    await app(`(async () => { ${VIEW}.back(); })()`);
    await waitUntil(`${VIEW}.getActiveTab().url === ${JSON.stringify(alpha)}`, { label: "real back navigation" });
    const afterBack = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`));
    assert(afterBack.canGoForward === true, "forward entry missing after going back");

    await app(`(async () => { ${VIEW}.forward(); })()`);
    await waitUntil(`${VIEW}.getActiveTab().url === ${JSON.stringify(beta)}`, { label: "real forward navigation" });
    const afterForward = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`));
    return `A → B (canGoBack ${afterBeta.canGoBack}) → back (${afterBack.url}) → forward (${afterForward.url})`;
  });

  await check("History navigation", "Reload keeps the page and the URL", async () => {
    await app(`(async () => { ${VIEW}.reload(); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "reload" });
    const tab = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`));
    assert(tab.url === beta, `url changed to ${tab.url}`);
    return `still at ${tab.url} after reload`;
  });

  // ------------------------------------------------------------------ tabs
  console.log("\nTabs");
  await check("Tabs", "A second tab opens, switches and closes independently", async () => {
    const gamma = `${fixture.base}/c`;
    await app(`(async () => { await ${VIEW}.newTab(${JSON.stringify(gamma)}, true); })()`);
    await waitUntil(`${VIEW}.getTabs().length === 2`);
    await waitUntil(`${VIEW}.getActiveTab().url === ${JSON.stringify(gamma)}`, { label: "Gamma to load" });
    await waitUntil(`${VIEW}.getTabs()[1].title.length > 0`, { label: "the second tab's title" });
    const two = JSON.parse(await app(`JSON.stringify(${VIEW}.getTabs())`));
    assert(two.length === 2, `expected 2 tabs, saw ${two.length}`);
    assert(two[1].title === "Gamma — WebBat fixture", `second tab title ${two[1].title}`);

    await app(`(async () => { ${VIEW}.activateTabIndex(0); })()`);
    await sleep(300);
    const active = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`));
    assert(active.url === beta, `switching to tab 0 landed on ${active.url}`);

    await app(`(async () => { await ${VIEW}.closeTab(${JSON.stringify(two[1].id)}); })()`);
    await waitUntil(`${VIEW}.getTabs().length === 1`, { label: "tab close" });
    const left = JSON.parse(await app(`JSON.stringify(${VIEW}.getTabs())`));
    assert(left[0].url === beta, `remaining tab is ${left[0].url}`);
    return `2 tabs (Beta, Gamma), switched to index 0, closed Gamma, ${left.length} left showing ${left[0].url}`;
  });

  // ------------------------------------------------------------- find, zoom
  console.log("\nFind and zoom");
  await check("Find and zoom", "Find in page reports real match counts", async () => {
    await app(`(async () => { await ${VIEW}.navigate(${JSON.stringify(alpha)}); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "Alpha reload" });
    await app(`(() => {
      const view = ${VIEW};
      view.openFind();
      const input = view.findInputEl;
      input.value = 'needle';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const count = await waitUntil(
      `(() => { const text = ${VIEW}.findCountEl.textContent; return /\\d+\\/\\d+/.test(text) ? text : null; })()`,
      { label: "find results" },
    );
    await app(`(() => { ${VIEW}.closeFind(); })()`);
    assert(/\/3$/.test(count), `expected 3 matches in the fixture, saw ${count}`);
    return `searching "needle" reported ${count}`;
  });

  await check("Find and zoom", "Zoom changes the page's zoom factor", async () => {
    const before = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`)).zoom;
    await app(`(() => { ${VIEW}.zoomIn(); ${VIEW}.zoomIn(); })()`);
    await sleep(300);
    const zoomed = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`)).zoom;
    await app(`(() => { ${VIEW}.resetZoom(); })()`);
    await sleep(200);
    const reset = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`)).zoom;
    assert(zoomed > before, `zoom did not increase: ${before} -> ${zoomed}`);
    assert(reset === 1, `reset zoom was ${reset}`);
    return `${before} → ${zoomed} → ${reset}`;
  });

  // ------------------------------------------------------------ error state
  console.log("\nError surfaces");
  await check("Error surfaces", "A refused connection is reported in the pane, not the console", async () => {
    await app(`(async () => { await ${VIEW}.navigate('http://127.0.0.1:1/nothing'); })()`);
    const message = await waitUntil(
      `(() => { const tab = ${VIEW}.getActiveTab(); return tab && tab.error ? tab.error : null; })()`,
      { label: "an error on the tab" },
    );
    const banner = JSON.parse(
      await app(`JSON.stringify({
        text: ${VIEW}.bannerEl.textContent,
        hidden: ${VIEW}.bannerEl.classList.contains('is-hidden'),
        pageHidden: ${VIEW}.startEl.classList.contains('is-hidden')
      })`),
    );
    assert(!banner.hidden, "the error banner is hidden");
    assert(banner.text.length > 0, "the error banner has no text");
    await screenshot("pane-error.png");
    return `tab.error "${message.slice(0, 90)}"; banner visible with "${banner.text.slice(0, 90)}"`;
  });

  await check("Error surfaces", "A blocked scheme never reaches the engine", async () => {
    const rejected = await app(`(async () => {
      document.querySelectorAll('.notice').forEach((el) => el.remove());
      const before = ${VIEW}.getActiveTab().url;
      await ${VIEW}.navigate('javascript:alert(1)');
      await new Promise((r) => setTimeout(r, 400));
      return JSON.stringify({
        before,
        after: ${VIEW}.getActiveTab().url,
        notices: Array.from(document.querySelectorAll('.notice')).map((el) => el.textContent.trim())
      });
    })()`);
    const info = JSON.parse(rejected);
    assert(info.before === info.after, `url changed to ${info.after}`);
    const notice = info.notices.find((text) => /not a page address/i.test(text));
    assert(notice, `no explanatory notice, saw ${JSON.stringify(info.notices)}`);
    return `javascript: was refused, URL unchanged, and the pane said "${notice.slice(0, 90)}"`;
  });

  // ---------------------------------------------------------------- clipping
  console.log("\nClipping to notes");
  await check("Clipping to notes", "Full page clip writes a Markdown note with URL and title", async () => {
    await app(`(async () => { await ${VIEW}.navigate(${JSON.stringify(alpha)}); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "Alpha for clipping" });
    const note = JSON.parse(
      await app(`(async () => { const result = await ${VIEW}.clip('page', false); return JSON.stringify(result); })()`, 40000),
    );
    assert(note && note.path, "clip returned nothing");
    const onDisk = await readFile(path.join(VAULT, note.path), "utf8");
    assert(onDisk.includes(`url: "${alpha}"`), "frontmatter is missing the URL");
    assert(onDisk.includes("title: \"Alpha — WebBat fixture\""), "frontmatter is missing the title");
    assert(onDisk.includes("clip: page"), "frontmatter is missing the clip kind");
    assert(onDisk.includes("# Alpha page"), "the note body has no heading from the page");
    assert(/^- first item/m.test(onDisk), "the note body lost the list markers");
    globalThis.__clipPath = note.path;
    return `${note.path} on disk, ${onDisk.length} bytes, frontmatter url + title + clip kind, body kept the heading and list`;
  });

  await check("Clipping to notes", "Selection clip quotes exactly what was selected", async () => {
    await app(`(async () => {
      const remote = require('@electron/remote');
      const wc = remote.webContents.getAllWebContents().find((item) => String(item.getURL()).startsWith(${JSON.stringify(alpha)}));
      await wc.executeJavaScript('(() => { const range = document.createRange(); range.selectNodeContents(document.getElementById("lead")); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range); })()');
    })()`);
    const note = JSON.parse(
      await app(`(async () => { const result = await ${VIEW}.clip('selection', false); return JSON.stringify(result); })()`, 40000),
    );
    assert(note && note.path, "selection clip returned nothing");
    const onDisk = await readFile(path.join(VAULT, note.path), "utf8");
    assert(onDisk.includes("> The quick brown fox jumps over the lazy dog."), `selection missing:\n${onDisk}`);
    return `${note.path} contains the selected sentence as a quote`;
  });

  await check("Clipping to notes", "Link clip writes URL, title and date without reading the page", async () => {
    const note = JSON.parse(
      await app(`(async () => { const result = await ${VIEW}.clip('link', false); return JSON.stringify(result); })()`, 20000),
    );
    const onDisk = await readFile(path.join(VAULT, note.path), "utf8");
    const today = new Date();
    const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    assert(onDisk.includes(`clipped: ${stamp}`), "no clip date in the frontmatter");
    assert(onDisk.includes(`[Alpha — WebBat fixture](${alpha})`), "no source link in the note");
    return `${note.path} with clipped: ${stamp} and the source link`;
  });

  // -------------------------------------------------------------- persistence
  console.log("\nPersistence and downloads");
  await check("Persistence", "History and the last URL are stored in the vault's plugin data", async () => {
    await sleep(1200);
    const dataPath = path.join(VAULT, ".obsidian", "plugins", "webbat", "data.json");
    const data = JSON.parse(await readFile(dataPath, "utf8"));
    const urls = (data.history ?? []).map((entry) => entry.url);
    assert(urls.includes(alpha), `history has ${JSON.stringify(urls)}`);
    assert(urls.includes(beta), "Beta was not recorded");
    assert(data.lastUrl === alpha || data.lastUrl === beta, `lastUrl was ${data.lastUrl}`);
    const visits = (data.history ?? []).find((entry) => entry.url === alpha)?.visits ?? 0;
    return `data.json holds ${data.history.length} history rows (${urls.length} unique), lastUrl "${data.lastUrl}", Alpha visited ${visits}×`;
  });

  await check("Persistence", "A download runs through Chromium and is recorded by the plugin", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${fixture.base}/download'); })()`);
    const download = await waitUntil(
      `(() => { const list = ${PLUGIN}.settings.downloads || []; const done = list.find((item) => item.state === 'completed'); return done ? JSON.stringify(done) : null; })()`,
      { timeoutMs: 30000, label: "a completed download" },
    );
    const record = JSON.parse(download);
    const exists = record.savePath ? existsSync(record.savePath) : false;
    const size = exists ? (await stat(record.savePath)).size : 0;
    assert(record.filename === "webbat-fixture.txt", `filename was ${record.filename}`);
    assert(exists, `the file was not written to ${record.savePath}`);
    assert(size > 0, "the downloaded file is empty");
    return `${record.filename} → ${record.savePath} (${size} bytes), state ${record.state}`;
  });

  await check("Persistence", "Opening the page in the default browser is wired to the engine", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        await view.navigate(${JSON.stringify(alpha)});
        await new Promise((r) => setTimeout(r, 800));
        const engine = ${PLUGIN}.engine;
        const original = engine.openExternal.bind(engine);
        const calls = [];
        engine.openExternal = (url) => { calls.push(url); };
        try { view.openExternalCurrent(); } finally { engine.openExternal = original; }
        return JSON.stringify({ calls, tabUrl: view.getActiveTab().url });
      })()`),
    );
    assert(result.calls.length === 1, `openExternal called ${result.calls.length} times`);
    assert(result.calls[0] === result.tabUrl, `${result.calls[0]} vs ${result.tabUrl}`);
    return `view.openExternalCurrent() handed ${result.calls[0]} to the engine (shell.openExternal)`;
  });

  // ------------------------------------------------------------ final shots
  await check("Screenshots", "Final pane screenshot with the page loaded", async () => {
    // Clipping opened notes in their own tabs; bring the pane back to the front
    // so the capture shows the browser, not whatever tab won the focus.
    await app(`(async () => {
      const view = ${PLUGIN}.activeView();
      await app.workspace.revealLeaf(view.leaf);
      app.workspace.setActiveLeaf(view.leaf, { focus: true });
      await ${VIEW}.navigate(${JSON.stringify(alpha)});
    })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "final load" });
    await waitUntil(`!!${VIEW}.lastBounds`, { label: "the pane to be visible again" });
    await sleep(900);
    const shot = await screenshot("pane-final.png");
    await pageScreenshot("pane-final-content.png", alpha);
    const bounds = globalThis.__bounds;
    const joined = bounds
      ? composite("pane-final.png", "pane-final-content.png", "screenshot-final.png", {
          x: Math.round(bounds.x),
          y: Math.round(bounds.y),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        })
      : null;
    assert(joined, "the pane and page images could not be composited");
    return `docs/${shot} and docs/${joined}`;
  });
}

async function cleanup() {
  try {
    cdp?.close();
  } catch {
    /* ignore */
  }
  if (obsidian && !obsidian.killed) {
    obsidian.kill("SIGTERM");
    await sleep(1500);
    if (!obsidian.killed) obsidian.kill("SIGKILL");
  }
  try {
    await fixture?.close();
  } catch {
    /* ignore */
  }
  await writeFile(path.join(OUT, "obsidian.log"), logLines.join(""));
}

function transcriptMarkdown(extra) {
  const bySection = new Map();
  for (const result of results) {
    const list = bySection.get(result.section) ?? [];
    list.push(result);
    bySection.set(result.section, list);
  }
  const lines = [];
  for (const [section, list] of bySection) {
    lines.push(`### ${section}`, "");
    for (const item of list) {
      lines.push(`- ${item.ok ? "**PASS**" : "**FAIL**"} — ${item.name}`);
      if (item.evidence) lines.push(`  - observed: \`${item.evidence.replace(/`/g, "'")}\``);
    }
    lines.push("");
  }
  lines.push(...extra);
  return lines.join("\n");
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  record("Run", "The verification run completed", false, String(error?.stack || error));
} finally {
  await cleanup();
}

const passed = results.filter((result) => result.ok).length;
const failed = results.length - passed;
exitCode = failed === 0 ? 0 : 1;

console.log(`\n${passed} passed, ${failed} failed`);
await writeFile(
  path.join(OUT, "results.json"),
  `${JSON.stringify({ passed, failed, results, startedAt: new Date().toISOString() }, null, 2)}\n`,
);
await writeFile(path.join(OUT, "results.md"), `${transcriptMarkdown([`Totals: **${passed} passed, ${failed} failed**.`]).trim()}\n`);

process.exit(exitCode);
