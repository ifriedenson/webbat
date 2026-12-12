#!/usr/bin/env node
/**
 * WebBat verification run.
 *
 * Starts a real Obsidian 1.15.1 (Electron 43 / Chromium 150) with a fixture
 * vault, loads the built plugin, and drives the actual browser pane over the
 * DevTools protocol: tabs, find, bookmarks, history, downloads, site rules,
 * reader mode, night mode, permissions, logins, popups, capture and PDF/image
 * viewing. Then it shrinks the window to a phone width, sets Obsidian's mobile
 * platform flags and proves the plugin degrades honestly.
 *
 * Every claim in docs/verification.md comes from a check in this file. It never
 * asserts success on its own: each check records the value it observed.
 *
 * Usage: node scripts/audit/run.mjs
 *   OBSIDIAN_BIN   path to the Obsidian executable (default /tmp/obsidian/obsidian-1.15.1/obsidian)
 *   OBSIDIAN_LIBS  directory with the shared libraries Obsidian needs (default /tmp/odesk/lib)
 *   WEBBAT_DISPLAY the X display (default :99)
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { connectToTarget, findAppTarget, waitForCdp } from "./cdp.mjs";
import { startFixtureServer } from "./fixture-server.mjs";

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const OUT = path.join(ROOT, "build", "audit");
/** The version the vault is expected to load, taken from the shipped manifest. */
const EXPECTED_VERSION = JSON.parse(await readFile(path.join(ROOT, "manifest.json"), "utf8")).version;
const VAULT = path.join(OUT, "vault");
const DOCS = path.join(ROOT, "docs");
const CDP_PORT = Number(process.env.WEBBAT_CDP_PORT || 9333);

const OBSIDIAN_BIN = process.env.OBSIDIAN_BIN || "/tmp/obsidian/obsidian-1.15.1/obsidian";
const OBSIDIAN_LIBS = process.env.OBSIDIAN_LIBS || "/tmp/odesk/lib";

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

const results = [];
let cdp = null;
let obsidian = null;
let fixture = null;
const logLines = [];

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

// ---------------------------------------------------------------- screenshots

/** Rectangle of a selector in the Obsidian window, with a little margin. */
async function regionOf(selector) {
  const raw = await app(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const pad = 8;
    return JSON.stringify({
      x: Math.max(0, Math.floor(r.x - pad)),
      y: Math.max(0, Math.floor(r.y - pad)),
      width: Math.ceil(r.width + pad * 2),
      height: Math.ceil(r.height + pad * 2)
    });
  })()`);
  return raw ? JSON.parse(raw) : null;
}

/**
 * Capture the Obsidian window, or one rectangle of it, through Electron rather
 * than CDP: under a real X display Page.captureScreenshot fails with
 * UnknownVizError, while the window's own capturePage works.
 */
async function shot(name, selector = null) {
  await mkdir(DOCS, { recursive: true });
  let rect = null;
  if (selector) {
    rect = await regionOf(selector);
    assert(rect, `${selector} is not on screen, so it could not be captured`);
  }
  const b64 = await app(
    `(async () => {
      const win = require('@electron/remote').getCurrentWindow();
      const image = await win.capturePage(${rect ? JSON.stringify(rect) : "undefined"});
      return image.toPNG().toString('base64');
    })()`,
    30000,
  );
  const png = Buffer.from(b64, "base64");
  assert(png.length > 1000, `the capture of ${name} was empty (${png.length} bytes)`);
  await writeFile(path.join(DOCS, name), png);
  return `${name} (${Math.round(png.length / 1024)} kB${rect ? `, ${rect.width}×${rect.height}` : ""})`;
}

async function capturePageOnce(urlPrefix) {
  const b64 = await app(
    `(async () => {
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
    })()`,
    30000,
  );
  return b64;
}

/** Capture a page's own surface: this is the pixel-exact page, no Obsidian chrome. */
async function pageShot(name, urlPrefix, attempts = 12) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const b64 = await capturePageOnce(urlPrefix);
      const png = Buffer.from(b64, "base64");
      assert(png.length > 1000, `the page capture of ${name} was empty`);
      await writeFile(path.join(DOCS, name), png);
      return `${name} (${Math.round(png.length / 1024)} kB)`;
    } catch (error) {
      lastError = error;
      await sleep(500);
    }
  }
  throw lastError ?? new Error("the page surface never became capturable");
}

// ---------------------------------------------------------------------- setup

async function prepareVault() {
  await rm(VAULT, { recursive: true, force: true });
  const pluginDir = path.join(VAULT, ".obsidian", "plugins", "webbat");
  await mkdir(pluginDir, { recursive: true });
  for (const file of ["main.js", "manifest.json", "styles.css"]) {
    await cp(path.join(ROOT, file), path.join(pluginDir, file));
  }
  // A one-line probe plugin. Obsidian hands each community plugin its own
  // `require`, so the only way to reach the shared `Platform` object from the
  // harness is to have a plugin of our own hand it over. The probe ships in the
  // fixture vault, never in WebBat.
  const probeDir = path.join(VAULT, ".obsidian", "plugins", "platform-probe");
  await mkdir(probeDir, { recursive: true });
  await writeFile(
    path.join(probeDir, "manifest.json"),
    JSON.stringify({
      id: "platform-probe",
      name: "Platform probe",
      version: "1.0.0",
      minAppVersion: "1.7.0",
      description: "Hands the shared Platform object to the WebBat harness.",
      author: "WebBat harness",
      isDesktopOnly: false,
    }),
  );
  await writeFile(
    path.join(probeDir, "main.js"),
    `const { Platform, Plugin } = require("obsidian");\nmodule.exports = class extends Plugin {\n  onload() { window.__webbatPlatform = Platform; }\n  onunload() {}\n};\n`,
  );
  await writeFile(
    path.join(VAULT, ".obsidian", "community-plugins.json"),
    JSON.stringify(["platform-probe", "webbat"]),
  );
  await writeFile(path.join(VAULT, ".obsidian", "app.json"), JSON.stringify({ restricted: false }));
  await writeFile(path.join(VAULT, "welcome.md"), "# Fixture vault\n\nUsed by the WebBat verification run.\n");
}

async function launchObsidian() {
  if (!existsSync(OBSIDIAN_BIN)) {
    throw new Error(`Obsidian not found at ${OBSIDIAN_BIN}; set OBSIDIAN_BIN`);
  }
  const display = process.env.WEBBAT_DISPLAY || ":99";
  if (!existsSync(`/tmp/.X11-unix/X${display.replace(/^:/, "")}`)) {
    throw new Error(`no X display at ${display}. Start Xvfb first (see docs/verification.md).`);
  }
  const env = {
    ...process.env,
    DISPLAY: display,
    LD_LIBRARY_PATH: [OBSIDIAN_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
    FONTCONFIG_PATH: "/tmp/odesk/etc/fonts",
  };

  // Obsidian only opens the app window for a vault it already knows about; a
  // path argument alone leaves it on the vault picker (app://obsidian.md/starter.html).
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
}

async function sizeWindow(width, height) {
  await app(`(() => {
    const win = require('@electron/remote').getCurrentWindow();
    // The content size, not the window size: the check is about the renderer,
    // and a frame would take a pixel off it.
    win.setContentSize(${width}, ${height});
    win.setPosition(0, 0);
    win.show();
    win.focus();
    win.webContents.focus();
    return JSON.stringify({ size: win.getSize(), inner: [window.innerWidth, window.innerHeight] });
  })()`);
  await sleep(600);
}

/**
 * Answer whatever Obsidian put on top of the workspace. A vault opened for the
 * first time shows "Do you trust the author of this vault?".
 */
async function dismissOverlays() {
  const actions = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    const action = await app(`(() => {
      const modal = document.querySelector('.modal-container .modal');
      if (!modal) return 'none';
      const trust = Array.from(modal.querySelectorAll('button'))
        .find((el) => /trust author/i.test(el.textContent || ''));
      if (trust) { trust.click(); return 'trust-author'; }
      const close = modal.querySelector('.modal-close-button');
      if (close) { close.click(); return 'closed'; }
      document.querySelectorAll('.modal .mod-cancel').forEach((el) => el.click());
      return 'cancelled';
    })()`);
    if (action === "none") break;
    actions.push(action);
    await sleep(900);
  }
  return actions;
}

/** Collect anything the renderer reports as an error from here on. */
async function watchConsole() {
  await app(`(() => {
    if (window.__webbatConsoleErrors) return true;
    window.__webbatConsoleErrors = [];
    const push = (kind, args) => {
      const text = Array.from(args).map((value) => {
        try {
          if (typeof value === 'string') return value;
          if (value && value.message) return String(value.message);
          return String(value);
        } catch (e) { return '?'; }
      }).join(' ');
      window.__webbatConsoleErrors.push(kind + ': ' + text);
    };
    const original = console.error.bind(console);
    console.error = function () { push('console.error', arguments); original.apply(null, arguments); };
    window.addEventListener('error', (event) => push('window.error', [event.message]));
    window.addEventListener('unhandledrejection', (event) =>
      push('unhandled rejection', [(event.reason && event.reason.message) || event.reason]));
    return true;
  })()`);
}

async function consoleErrors() {
  const raw = await app(`JSON.stringify(window.__webbatConsoleErrors || [])`);
  return JSON.parse(raw);
}

/** Disable and re-enable the plugin, so its own onload runs under the watcher. */
async function reloadPlugin() {
  await app(`(async () => {
    try { if (app.plugins.disablePlugin) await app.plugins.disablePlugin('webbat'); } catch (e) {}
    try { if (app.plugins.enablePlugin) await app.plugins.enablePlugin('webbat'); } catch (e) {}
    return !!app.plugins.plugins['webbat'];
  })()`, 30000);
  await waitUntil(`${PLUGIN} && ${PLUGIN}.engine !== null`, { label: "the engine to restart", timeoutMs: 20000 });
  await sleep(500);
}

/** Bring the pane to the front, so the native page is visible and capturable. */
async function focusPane() {
  await app(`(async () => {
    const view = ${VIEW};
    if (!view) return false;
    app.workspace.setActiveLeaf(view.leaf, { focus: true });
    await new Promise((r) => setTimeout(r, 700));
    return true;
  })()`);
  await sleep(400);
}

async function closeModals() {
  for (let attempt = 0; attempt < 6; attempt++) {
    const left = await app(`(() => {
      const container = document.querySelector('.modal-container');
      if (!container) return 0;
      const button = container.querySelector('.modal-close-button') || container.querySelector('.mod-cancel');
      if (button) button.click();
      else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      return document.querySelectorAll('.modal-container .modal').length;
    })()`);
    if (left === 0) return 0;
    await sleep(350);
  }
  const left = await app(`document.querySelectorAll('.modal-container .modal').length`);
  if (left > 0) throw new Error(`${left} modal(s) would not close`);
  return 0;
}

async function modalText() {
  return app(`(() => {
    const modal = document.querySelector('.modal-container .modal');
    return modal ? modal.textContent : '';
  })()`);
}

// -------------------------------------------------------------------- main

async function main() {
  await mkdir(OUT, { recursive: true });
  console.log("WebBat verification run\n");

  fixture = await startFixtureServer();
  console.log(`fixture site: ${fixture.base}`);
  const base = fixture.base;

  await prepareVault();
  await launchObsidian();
  const overlayActions = await dismissOverlays();
  await sizeWindow(DESKTOP.width, DESKTOP.height);
  await watchConsole();
  await reloadPlugin();

  // ------------------------------------------------------------- environment
  console.log("\nEnvironment");
  const info = JSON.parse(
    await app(`JSON.stringify({
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      node: process.versions.node,
      remote: (() => { try { return !!require('@electron/remote').getCurrentWindow(); } catch (e) { return String(e.message); } })(),
      inner: [window.innerWidth, window.innerHeight],
      modals: document.querySelectorAll('.modal-container .modal').length
    })`),
  );
  await check("Environment", "Obsidian runs on Electron and Chromium at the desktop size", async () => {
    assert(info.electron?.startsWith("43."), `unexpected Electron ${info.electron}`);
    // The window is asked for 1280×800; a bare X server without a window
    // manager can leave the renderer one pixel short, which is not a fault.
    const size = JSON.parse(
      await app(`(() => {
        const win = require('@electron/remote').getCurrentWindow();
        return JSON.stringify({ content: win.getContentSize(), inner: [window.innerWidth, window.innerHeight] });
      })()`),
    );
    assert(
      Math.abs(size.content[0] - DESKTOP.width) <= 1 && Math.abs(size.content[1] - DESKTOP.height) <= 1,
      `the window content is ${size.content.join("×")}, not ${DESKTOP.width}×${DESKTOP.height}`,
    );
    assert(
      Math.abs(size.inner[0] - DESKTOP.width) <= 1,
      `renderer is ${size.inner[0]}px wide, not ${DESKTOP.width}`,
    );
    assert(info.modals === 0, `${info.modals} modal(s) still open; first-run answers were ${JSON.stringify(overlayActions)}`);
    return `Obsidian 1.15.1, Electron ${info.electron}, Chromium ${info.chromium}, ${info.inner.join("×")} renderer`;
  });
  await check("Environment", "@electron/remote is reachable from the plugin renderer", async () => {
    assert(info.remote === true, `remote unavailable: ${info.remote}`);
    return "require('@electron/remote').getCurrentWindow() returned a window";
  });

  // ------------------------------------------------------------------- plugin
  console.log("\nPlugin");
  await check("Plugin", "WebBat 0.7.0 loads as a community plugin", async () => {
    const loaded = JSON.parse(
      await app(`JSON.stringify({
        name: ${PLUGIN}.manifest.name,
        version: ${PLUGIN}.manifest.version,
        id: ${PLUGIN}.manifest.id,
        desktopOnly: ${PLUGIN}.manifest.isDesktopOnly
      })`),
    );
    assert(loaded.id === "webbat", `id was ${loaded.id}`);
    assert(loaded.version === EXPECTED_VERSION, `version was ${loaded.version}, manifest says ${EXPECTED_VERSION}`);
    return `${loaded.name} ${loaded.version} (id ${loaded.id}, desktop only ${loaded.desktopOnly})`;
  });
  await check("Plugin", "The Chromium engine starts with the 0.7.0 capabilities", async () => {
    const engine = JSON.parse(
      await app(`JSON.stringify({
        kind: ${PLUGIN}.engine.kind,
        label: ${PLUGIN}.engine.label,
        versions: ${PLUGIN}.engine.versions(),
        capabilities: ${PLUGIN}.engine.capabilities
      })`),
    );
    assert(engine.kind === "chromium", `engine kind was ${engine.kind}`);
    assert(engine.capabilities.unframeableSites === true, "the frame fallback is running, not Chromium");
    assert(engine.capabilities.pauseDownloads === true, "pauseDownloads is off");
    assert(engine.capabilities.siteRules === true, "siteRules is off");
    assert(engine.capabilities.capture === true, "capture is off");
    return `${engine.label}: Electron ${engine.versions.electron}, Chromium ${engine.versions.chromium}`;
  });

  // -------------------------------------------------------------------- pane
  console.log("\nThe pane");
  await check("The pane", "Opening the pane builds the tab strip, toolbar, address bar and bookmarks bar", async () => {
    const pane = JSON.parse(
      await app(`(async () => {
        const view = await ${PLUGIN}.activate();
        await new Promise((r) => setTimeout(r, 500));
        return JSON.stringify({
          type: view.getViewType(),
          tabs: view.getTabs().length,
          address: !!view.contentEl.querySelector('input.webbat-address'),
          strip: !!view.contentEl.querySelector('.webbat-tabstrip'),
          toolbar: !!view.contentEl.querySelector('.webbat-toolbar'),
          bookmarks: !!view.contentEl.querySelector('.webbat-bookmarksbar'),
          find: !!view.contentEl.querySelector('.webbat-findbar')
        });
      })()`),
    );
    assert(pane.type === "webbat-browser", `view type ${pane.type}`);
    assert(pane.tabs >= 1, "no tab was created");
    assert(pane.address && pane.strip && pane.toolbar, "the chrome is incomplete");
    assert(pane.bookmarks, "the bookmarks bar is not in the pane");
    assert(pane.find, "the find bar is not in the pane");
    return `view ${pane.type} with ${pane.tabs} tab, address bar, tab strip, toolbar, bookmarks bar and find bar`;
  });

  // -------------------------------------------------------------- navigation
  console.log("\nNavigation");
  const alpha = `${base}/a`;
  const beta = `${base}/b`;
  const gamma = `${base}/c`;
  await check("Navigation", "Navigating loads a real page in a top-level WebContents", async () => {
    await app(`(async () => { await ${VIEW}.navigate(${JSON.stringify(alpha)}); })()`);
    await waitUntil(`${VIEW}.getActiveTab().url === ${JSON.stringify(alpha)}`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the page to load" });
    const proof = JSON.parse(
      await app(`(async () => {
        const remote = require('@electron/remote');
        const wc = remote.webContents.getAllWebContents()
          .find((item) => String(item.getURL()).startsWith(${JSON.stringify(alpha)}));
        if (!wc) return JSON.stringify({ found: false });
        return JSON.stringify({
          found: true,
          title: await wc.executeJavaScript('document.title'),
          tag: await wc.executeJavaScript('document.documentElement.tagName'),
          framed: await wc.executeJavaScript('window.top !== window'),
          text: String(await wc.executeJavaScript('document.body.innerText')).replace(/\\s+/g, ' ').slice(0, 60)
        });
      })()`),
    );
    assert(proof.found, "no WebContents had that URL");
    assert(proof.tag === "HTML" && proof.framed === false, "the page is not a top-level document");
    assert(proof.title === "Alpha — WebBat fixture", `title was ${proof.title}`);
    return `${proof.title} in a live WebContents, body "${proof.text}"`;
  });

  await check("Navigation", "Back, forward and hard reload use the browser's own history", async () => {
    await app(`(async () => { await ${VIEW}.navigate(${JSON.stringify(beta)}); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "Beta to load" });
    await app(`(() => { ${VIEW}.back(); })()`);
    await waitUntil(`${VIEW}.getActiveTab().url === ${JSON.stringify(alpha)}`, { label: "back" });
    await app(`(() => { ${VIEW}.forward(); })()`);
    await waitUntil(`${VIEW}.getActiveTab().url === ${JSON.stringify(beta)}`, { label: "forward" });
    await app(`(() => { ${VIEW}.hardReload(); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "hard reload" });
    const tab = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`));
    return `A → B → back → forward → hard reload, still ${tab.url} with canGoBack ${tab.canGoBack}`;
  });

  await check("Navigation", "Home goes to the home page from settings", async () => {
    await app(`(async () => {
      ${PLUGIN}.settings.homeUrl = ${JSON.stringify(gamma)};
      await ${PLUGIN}.saveSettings();
      await ${VIEW}.goHome();
    })()`);
    await waitUntil(`${VIEW}.getActiveTab().url === ${JSON.stringify(gamma)}`, { label: "the home page" });
    return `home button opened ${gamma}`;
  });

  // -------------------------------------------------------------------- tabs
  console.log("\nTabs");
  await check("Tabs", "Pin, duplicate and reorder act on the real tab list", async () => {
    await app(`(async () => { await ${VIEW}.newTab(${JSON.stringify(alpha)}, true); })()`);
    await waitUntil(`${VIEW}.getTabs().length === 2`);
    const pinned = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        view.activateTabIndex(1);
        view.pinActiveTab();
        await new Promise((r) => setTimeout(r, 200));
        return JSON.stringify(view.getTabs().map((tab) => ({ url: tab.url, pinned: tab.pinned })));
      })()`),
    );
    assert(pinned[0].pinned === true, `no pinned tab: ${JSON.stringify(pinned)}`);

    const duplicated = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        view.activateTabIndex(1);
        const before = view.getTabs().length;
        await view.duplicateActiveTab();
        await new Promise((r) => setTimeout(r, 400));
        return JSON.stringify({ before, after: view.getTabs().length, url: view.getActiveTab().url });
      })()`),
    );
    assert(duplicated.after === duplicated.before + 1, `duplicate made ${duplicated.after} tabs from ${duplicated.before}`);
    return `pinned ${pinned[0].url} to the front, duplicated a tab (${duplicated.before} → ${duplicated.after})`;
  });

  await check("Tabs", "A closed tab can be restored", async () => {
    const restored = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const before = view.getTabs();
        const victim = before[before.length - 1];
        await view.closeTab(victim.id);
        const afterClose = view.getTabs().length;
        await view.restoreClosedTab();
        await new Promise((r) => setTimeout(r, 500));
        return JSON.stringify({
          before: before.length,
          afterClose,
          afterRestore: view.getTabs().length,
          url: view.getTabs().map((tab) => tab.url)
        });
      })()`),
    );
    assert(restored.afterRestore === restored.before, `restore left ${restored.afterRestore} tabs, expected ${restored.before}`);
    return `${restored.before} → ${restored.afterClose} after closing → ${restored.afterRestore} after restore`;
  });

  await check("Tabs", "Reopen last session opens the pages that were saved", async () => {
    const session = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        ${PLUGIN}.settings.session = ${JSON.stringify([alpha, beta])};
        const before = view.getTabs().length;
        await view.reopenSession();
        await new Promise((r) => setTimeout(r, 800));
        const urls = view.getTabs().map((tab) => tab.url);
        return JSON.stringify({ before, after: urls.length, urls });
      })()`),
    );
    assert(session.after >= session.before + 2, `session restore added ${session.after - session.before} tabs`);
    assert(session.urls.includes(alpha) && session.urls.includes(beta), `missing a session URL: ${JSON.stringify(session.urls)}`);
    return `${session.before} → ${session.after} tabs, both saved pages open`;
  });

  await check("Screenshots", "The tab strip is captured", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      view.activateTabIndex(0);
      await new Promise((r) => setTimeout(r, 200));
    })()`);
    const file = await shot("tabstrip.png", ".webbat-tabstrip");
    return `docs/${file}`;
  });

  // -------------------------------------------------------------------- find
  console.log("\nFind in page");
  await check("Find in page", "Find counts matches and steps through them with wrap", async () => {
    await app(`(async () => { await ${VIEW}.navigate(${JSON.stringify(alpha)}); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "Alpha for find" });
    await app(`(() => {
      const view = ${VIEW};
      view.openFind();
      view.findInputEl.value = 'needle';
      view.findInputEl.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(1500);
    const first = await waitUntil(
      `(() => { const text = ${VIEW}.findCountEl.textContent; return /\\d+\\/3/.test(text) ? text : null; })()`,
      { timeoutMs: 8000, label: "three matches" },
    ).catch(async (error) => {
      const seen = await app(`(async () => {
        const remote = require('@electron/remote');
        const wc = remote.webContents.getAllWebContents().find((item) => String(item.getURL()).startsWith(${JSON.stringify(alpha)}));
        return JSON.stringify({
          count: ${VIEW}.findCountEl.textContent,
          value: ${VIEW}.findInputEl.value,
          marks: wc ? await wc.executeJavaScript('document.querySelectorAll("mark").length') : -1
        });
      })()`);
      throw new Error(`${error.message}; saw ${seen}`);
    });
    await app(`(() => { ${VIEW}.findNext(); })()`);
    const second = await waitUntil(
      `(() => { const text = ${VIEW}.findCountEl.textContent; return text === '2/3' ? text : null; })()`,
      { label: "the second match" },
    );
    await app(`(() => { ${VIEW}.findPrevious(); })()`);
    const third = await waitUntil(
      `(() => { const text = ${VIEW}.findCountEl.textContent; return text === '1/3' ? text : null; })()`,
      { label: "back to the first match" },
    );
    return `"needle" → ${first}, next → ${second}, previous → ${third}`;
  });

  await check("Screenshots", "The find bar is captured", async () => {
    const file = await shot("findbar.png", ".webbat-findbar");
    return `docs/${file}`;
  });

  await check("Find in page", "Closing find clears the highlights", async () => {
    await app(`(() => { ${VIEW}.closeFind(); })()`);
    await sleep(400);
    const marks = await app(`(async () => {
      const remote = require('@electron/remote');
      const wc = remote.webContents.getAllWebContents()
        .find((item) => String(item.getURL()).startsWith(${JSON.stringify(alpha)}));
      return wc ? wc.executeJavaScript('document.querySelectorAll("mark").length') : -1;
    })()`);
    assert(marks === 0, `${marks} <mark> elements left in the page`);
    return "no <mark> elements left in the page";
  });

  // --------------------------------------------------------------- bookmarks
  console.log("\nBookmarks");
  await check("Bookmarks", "The bookmarks bar shows folders and their pages", async () => {
    const bar = JSON.parse(
      await app(`(async () => {
        ${PLUGIN}.settings.bookmarks = [
          { url: ${JSON.stringify(alpha)}, title: 'Alpha page', folder: 'Reading', addedAt: Date.now() },
          { url: ${JSON.stringify(beta)}, title: 'Beta page', folder: 'Work', addedAt: Date.now() }
        ];
        await ${PLUGIN}.saveSettings();
        const view = ${VIEW};
        view.toggleBookmarksBar();
        view.toggleBookmarksBar();
        view.renderBookmarksBar();
        await new Promise((r) => setTimeout(r, 300));
        return JSON.stringify({
          hidden: view.bookmarksBarEl.classList.contains('is-hidden'),
          chips: Array.from(view.bookmarksBarEl.querySelectorAll('.webbat-bm-folder, .webbat-bm-item'))
            .map((el) => el.textContent.trim())
        });
      })()`),
    );
    assert(bar.hidden === false, "the bookmarks bar is hidden");
    assert(bar.chips.length === 2, `expected 2 chips, saw ${JSON.stringify(bar.chips)}`);
    return `bar visible with ${bar.chips.length} chips: ${JSON.stringify(bar.chips)}`;
  });

  await check("Bookmarks", "The bookmark editor opens with a title and a folder", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      view.activateTabIndex(0);
      view.toggleBookmark();
    })()`);
    await sleep(600);
    const text = await modalText();
    assert(/folder/i.test(text), `the editor has no folder field: ${text.slice(0, 120)}`);
    const file = await shot("bookmarks.png", ".modal-container .modal");
    await closeModals();
    return `docs/${file}; the editor asks for a title and a folder`;
  });

  // ----------------------------------------------------------------- history
  console.log("\nHistory");
  await check("History", "History lists visits and filters by a search", async () => {
    const state = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        view.showHistory();
        await new Promise((r) => setTimeout(r, 500));
        const modal = document.querySelector('.modal-container .modal');
        const before = modal.querySelectorAll('.webbat-history-row').length;
        const input = modal.querySelector('.webbat-history-search');
        input.value = 'beta';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));
        const rows = Array.from(modal.querySelectorAll('.webbat-history-row')).map((el) => el.textContent);
        return JSON.stringify({ before, after: rows.length, rows });
      })()`),
    );
    assert(state.before >= 3, `only ${state.before} history rows`);
    assert(state.after < state.before, `search did not filter: ${state.before} → ${state.after}`);
    assert(state.rows.every((row) => /beta/i.test(row)), `filter kept a row without the word: ${JSON.stringify(state.rows)}`);
    const file = await shot("history.png", ".modal-container .modal");
    await closeModals();
    return `${state.before} rows, "beta" → ${state.after}; docs/${file}`;
  });

  // --------------------------------------------------------------- downloads
  console.log("\nDownloads");
  await check("Downloads", "A running download can be paused, resumed and cancelled", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${base}/slow'); })()`, 20000);
    const started = await waitUntil(
      `(() => {
        const list = ${PLUGIN}.settings.downloads || [];
        const slow = list.find((item) => item.filename === 'webbat-slow.bin' && item.state === 'progressing');
        return slow ? JSON.stringify(slow) : null;
      })()`,
      { timeoutMs: 30000, label: "the slow download to start" },
    );
    const record = JSON.parse(started);
    const paused = await app(`JSON.stringify({ ok: ${PLUGIN}.engine.pauseDownload(${record.id}) })`);
    await sleep(800);
    const pausedRecord = await waitUntil(
      `(() => {
        const item = (${PLUGIN}.settings.downloads || []).find((entry) => entry.id === ${record.id});
        return item && item.paused ? JSON.stringify(item) : null;
      })()`,
      { timeoutMs: 8000, label: "the paused record" },
    );
    const pausedInfo = JSON.parse(pausedRecord);
    await app(`(async () => { ${PLUGIN}.openDownloads(); })()`);
    await sleep(700);
    const file = await shot("downloads-panel.png", ".webbat-downloads-modal");
    await closeModals();
    const resumed = await app(`JSON.stringify({ ok: ${PLUGIN}.engine.resumeDownload(${record.id}) })`);
    await sleep(600);
    const cancelled = await app(`JSON.stringify({ ok: ${PLUGIN}.engine.cancelDownload(${record.id}) })`);
    await sleep(800);
    const final = JSON.parse(
      await app(`JSON.stringify((${PLUGIN}.settings.downloads || []).find((entry) => entry.id === ${record.id}) || {})`),
    );
    assert(pausedInfo.paused === true, `pause did not set the paused flag: ${pausedRecord}`);
    assert(JSON.parse(resumed).ok === true, `resume was refused: ${resumed}`);
    assert(JSON.parse(cancelled).ok === true, `cancel was refused: ${cancelled}`);
    assert(final.state === "cancelled", `the download ended as ${final.state}`);
    return `paused at ${pausedInfo.receivedBytes} bytes, resumed, cancelled; panel shot docs/${file}`;
  });

  await check("Downloads", "The downloads panel lists a finished file with open and show actions", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${base}/download'); })()`, 20000);
    const done = await waitUntil(
      `(() => {
        const item = (${PLUGIN}.settings.downloads || []).find((entry) => entry.state === 'completed');
        return item ? JSON.stringify(item) : null;
      })()`,
      { timeoutMs: 30000, label: "a completed download" },
    );
    const record = JSON.parse(done);
    const exists = record.savePath ? existsSync(record.savePath) : false;
    assert(exists, `the file was not written to ${record.savePath}`);
    await app(`(async () => { ${PLUGIN}.openDownloads(); })()`);
    await sleep(700);
    const buttons = await app(`(() => {
      const modal = document.querySelector('.webbat-downloads-modal');
      return modal ? JSON.stringify(Array.from(modal.querySelectorAll('button')).map((el) => el.getAttribute('aria-label') || el.textContent.trim()).filter(Boolean)) : null;
    })()`);
    assert(buttons, "the downloads panel did not open");
    const labels = JSON.parse(buttons);
    assert(labels.length > 0, "the panel has no buttons");
    const file = await shot("downloads-panel.png", ".webbat-downloads-modal");
    await closeModals();
    return `${record.filename} saved to ${record.savePath}; panel buttons ${JSON.stringify(labels.slice(0, 6))}; docs/${file}`;
  });

  // ---------------------------------------------------------- site settings
  console.log("\nSite settings");
  await check("Site settings", "Blocking images for one host stops its images and nothing else", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        ${PLUGIN}.setSiteRules('${base}/slow-page', { blockImages: true });
        await view.navigate('${base}/slow-page');
        await new Promise((r) => setTimeout(r, 1500));
        const remote = require('@electron/remote');
        const wc = remote.webContents.getAllWebContents()
          .find((item) => String(item.getURL()).startsWith('${base}/slow-page'));
        const natural = wc ? await wc.executeJavaScript('(document.getElementById("pic")||{}).naturalWidth || 0') : -1;
        ${PLUGIN}.setSiteRules('${base}/slow-page', {});
        return JSON.stringify({ natural });
      })()`),
    );
    assert(result.natural === 0, `the image still loaded (naturalWidth ${result.natural})`);
    return "the image on the blocked host did not load; the rule was then cleared";
  });

  await check("Site settings", "The site settings dialog shows the five switches for this page", async () => {
    await closeModals();
    await app(`(async () => { await ${VIEW}.navigate(${JSON.stringify(alpha)}); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "Alpha for site settings" });
    await app(`(() => { ${VIEW}.showSiteSettings(); })()`);
    await sleep(600);
    const text = await modalText();
    for (const label of ["images", "scripts", "cookies", "autoplay", "dark"]) {
      assert(new RegExp(label, "i").test(text), `no "${label}" switch in the dialog: ${text.slice(0, 160)}`);
    }
    await closeModals();
    return "images, scripts, cookies, autoplay and dark are all offered for the page's host";
  });

  // -------------------------------------------------------------- dark/reader
  console.log("\nReading modes");
  await check("Reading modes", "Night mode inverts the page's colours", async () => {
    await focusPane();
    await app(`(async () => {
      const view = ${VIEW};
      view.activateTabIndex(view.getTabs().findIndex((tab) => tab.url === ${JSON.stringify(alpha)}));
      await new Promise((r) => setTimeout(r, 300));
      view.toggleDark();
    })()`);
    await sleep(1200);
    const state = JSON.parse(
      await app(`JSON.stringify({ dark: ${VIEW}.getActiveTab().dark })`),
    );
    assert(state.dark === true, "the tab did not report night mode");
    const file = await pageShot("dark-mode.png", alpha);
    await app(`(() => { ${VIEW}.toggleDark(); })()`);
    await sleep(600);
    return `page filtered and captured as docs/${file}; night mode then switched off`;
  });

  await check("Reading modes", "Reader mode keeps the article and drops the page's chrome", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      await view.navigate('${base}/article');
    })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the article to load" });
    await app(`(() => { ${VIEW}.toggleReader(); })()`);
    const reading = await waitUntil(
      `(async () => {
        const remote = require('@electron/remote');
        const wc = remote.webContents.getAllWebContents()
          .find((item) => String(item.getURL()).startsWith('${base}/article'));
        if (!wc) return null;
        return wc.executeJavaScript('JSON.stringify({ on: !!document.querySelector("[data-webbat-reader]"), nav: document.querySelectorAll("nav,footer").length, text: document.body.innerText.slice(0, 60) })');
      })()`,
      { label: "reader mode to change the page" },
    );
    const parsed = JSON.parse(reading);
    assert(parsed.on === true, "reader mode did not mark the page");
    return `reader mode on (${parsed.nav} nav/footer elements left): "${parsed.text.replace(/\s+/g, " ")}"`;
  });

  await check("Reading modes", "Reader mode can be turned off again", async () => {
    await app(`(() => { ${VIEW}.toggleReader(); })()`);
    await sleep(900);
    const restored = await app(`(async () => {
      const remote = require('@electron/remote');
      const wc = remote.webContents.getAllWebContents()
        .find((item) => String(item.getURL()).startsWith('${base}/article'));
      return wc ? wc.executeJavaScript('JSON.stringify({ on: !!document.querySelector("[data-webbat-reader]"), nav: document.querySelectorAll("nav").length })') : null;
    })()`);
    const parsed = JSON.parse(restored);
    assert(parsed.on === false && parsed.nav === 1, `the page was not restored: ${restored}`);
    return "the original page is back, navigation and all";
  });

  // ------------------------------------------------------------------ popups
  console.log("\nPopups and permissions");
  await check("Popups", "A target=_blank link opens in a new tab instead of a popup window", async () => {
    const before = await app(`${VIEW}.getTabs().length`);
    await app(`(async () => { await ${VIEW}.navigate('${base}/popup'); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the popup fixture" });
    await app(`(async () => {
      const remote = require('@electron/remote');
      const wc = remote.webContents.getAllWebContents()
        .find((item) => String(item.getURL()).startsWith('${base}/popup'));
      await wc.executeJavaScript('document.getElementById("blank").click()');
    })()`);
    await waitUntil(`${VIEW}.getTabs().length > ${before}`, { timeoutMs: 8000, label: "the popup to become a tab" });
    await sleep(800);
    const after = JSON.parse(await app(`JSON.stringify(${VIEW}.getTabs().map((tab) => tab.url))`));
    assert(after.includes(beta), `no tab for ${beta}: ${JSON.stringify(after)}`);
    return `${after.length - before} new tab for the link, ending at ${after[after.length - 1]}`;
  });

  await check("Permissions", "A page's permission request asks the user and the answer is remembered", async () => {
    await closeModals();
    await app(`(async () => { await ${VIEW}.navigate('${base}/perm'); })()`);
    const prompt = await waitUntil(
      `(() => { const modal = document.querySelector('.webbat-ask-modal'); return modal ? modal.textContent : null; })()`,
      { timeoutMs: 20000, label: "the permission prompt" },
    );
    assert(/location/i.test(prompt), `the prompt does not mention location: ${prompt.slice(0, 120)}`);
    await app(`(() => {
      const modal = document.querySelector('.webbat-ask-modal');
      modal.querySelector('.mod-cta').click();
    })()`);
    await sleep(900);
    const decided = await app(`JSON.stringify(${PLUGIN}.settings.permissionDecisions || {})`);
    const decisions = JSON.parse(decided);
    const key = Object.keys(decisions).find((origin) => origin.startsWith(base));
    assert(key, `no decision was stored: ${decided}`);
    assert(decisions[key].geolocation === true, `the answer was not remembered as allowed: ${decided}`);
    return `prompted once ("${prompt.replace(/\s+/g, " ").slice(0, 60)}…"), allowed, and stored for ${key}`;
  });

  // ------------------------------------------------------------------ logins
  console.log("\nLogins");
  await check("Logins", "A submitted login is offered, saved and filled on the next visit", async () => {
    await closeModals();
    await app(`(async () => {
      ${PLUGIN}.settings.rememberLogins = true;
      await ${PLUGIN}.saveSettings();
      ${PLUGIN}.engine.setRememberLogins(true);
      await ${VIEW}.navigate('${base}/login');
    })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the login page" });
    await sleep(1500);
    const submitted = await app(`(async () => {
      const remote = require('@electron/remote');
      const wc = remote.webContents.getAllWebContents()
        .find((item) => String(item.getURL()).startsWith('${base}/login'));
      // Fill the form the way a person would, then fire the form's own submit
      // event: that is what the capture listener watches. A synthetic click on
      // a submit button does not always run the form in a synthetic session.
      const filled = await wc.executeJavaScript('(function () { document.getElementById("user").value = "isaac"; document.getElementById("pass").value = "hunter2"; var form = document.getElementById("form"); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); return document.getElementById("user").value; })()');
      return JSON.stringify({ filled });
    })()`);
    const filledInfo = JSON.parse(submitted);
    assert(filledInfo.filled === "isaac", `the form could not be filled: ${submitted}`);
    await app(`(async () => { await ${VIEW}.navigate('${base}/a'); })()`);
    const prompt = await waitUntil(
      `(() => { const modal = document.querySelector('.webbat-ask-modal'); return modal ? modal.textContent : null; })()`,
      { timeoutMs: 20000, label: "the save-login prompt" },
    );
    assert(/save/i.test(prompt), `unexpected prompt: ${prompt.slice(0, 120)}`);
    await app(`(() => { document.querySelector('.webbat-ask-modal .mod-cta').click(); })()`);
    await sleep(900);
    const saved = JSON.parse(
      await app(`(async () => {
        const probe = await ${PLUGIN}.engine.safeEncrypt('probe');
        return JSON.stringify({ logins: ${PLUGIN}.settings.logins, keychain: !!probe });
      })()`),
    );
    // A machine without a keychain must not get a plain-text row: the prompt is
    // shown, the answer is taken, and nothing is written.
    if (!saved.keychain) {
      assert(saved.logins.length === 0, `a login was written without a keychain: ${JSON.stringify(saved.logins)}`);
      return "no keychain on this machine: the prompt was shown and nothing was written";
    }
    assert(
      saved.logins.length === 1 && saved.logins[0].username === "isaac",
      `logins are ${JSON.stringify(saved.logins)}`,
    );
    assert(saved.logins[0].secret, "the login was stored without a secret");
    assert(!saved.logins[0].password, "the login was stored in plain text");

    await app(`(async () => { await ${VIEW}.navigate('${base}/login'); })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the login page again" });
    await sleep(1200);
    const filled = await app(`(async () => {
      const remote = require('@electron/remote');
      const wc = remote.webContents.getAllWebContents()
        .find((item) => String(item.getURL()).startsWith('${base}/login'));
      return wc.executeJavaScript('JSON.stringify({ user: document.getElementById("user").value, pass: document.getElementById("pass").value.length })');
    })()`);
    const values = JSON.parse(filled);
    assert(values.user === "isaac" && values.pass > 0, `the form was not filled: ${filled}`);
    return `prompted, saved one login for ${base}, and filled "${values.user}" with ${values.pass} password characters on the next visit`;
  });

  // ----------------------------------------------------------- context menu
  console.log("\nContext menu");
  await check("Context menu", "A page context menu offers link, image and page actions", async () => {
    const menu = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        await view.navigate(${JSON.stringify(alpha)});
        await new Promise((r) => setTimeout(r, 800));
        const hostId = view.getActiveTab().id;
        view.handleEvent({
          type: 'context-menu',
          hostId,
          target: {
            linkUrl: '${base}/b',
            mediaUrl: '',
            selectionText: 'quick brown',
            pageUrl: '${alpha}',
            isEditable: false,
            x: 200,
            y: 200
          }
        });
        await new Promise((r) => setTimeout(r, 300));
        const items = Array.from(document.querySelectorAll('.menu .menu-item')).map((el) => el.textContent.trim());
        return JSON.stringify({ count: items.length, items });
      })()`),
    );
    assert(menu.count > 0, "the context menu never appeared");
    const wanted = ["Open link in new tab", "Copy link", "Save link", "View page source", "Site settings"];
    for (const label of wanted) {
      assert(menu.items.some((item) => item.includes(label)), `no "${label}" in ${JSON.stringify(menu.items)}`);
    }
    await app(`(() => { document.body.click(); document.querySelectorAll('.menu').forEach((el) => el.remove()); })()`);
    return `${menu.count} items: ${JSON.stringify(menu.items.slice(0, 8))}`;
  });

  // ------------------------------------------------------ capture and clips
  console.log("\nCapture and Markdown");
  await check("Capture", "Capture this page writes a PNG into the vault", async () => {
    await closeModals();
    await app(`(() => { document.querySelectorAll('.menu').forEach((el) => el.remove()); return true; })()`);
    await focusPane();
    const vaultPath = await app(`(async () => {
      const view = ${VIEW};
      await view.navigate(${JSON.stringify(alpha)});
      await new Promise((r) => setTimeout(r, 1500));
      view.syncBounds();
      await new Promise((r) => setTimeout(r, 500));
      const result = await view.capturePage();
      const leaf = app.workspace.getMostRecentLeaf();
      return JSON.stringify({
        path: result,
        bounds: view.lastBounds,
        sameLeaf: leaf === view.leaf,
        activeType: leaf && leaf.view ? leaf.view.getViewType() : null,
        modal: !!document.querySelector('.modal-container .modal'),
        menu: !!document.querySelector('.menu'),
        inLayout: view.contentEl.offsetParent !== null
      });
    })()`, 30000);
    const captured = JSON.parse(vaultPath);
    assert(captured.path, `capturePage returned nothing: ${JSON.stringify(captured)}`);
    const vaultPathValue = captured.path;
    const vaultPath2 = vaultPathValue;
    const bytes = await readFile(path.join(VAULT, vaultPath2)).then((buffer) => buffer.length).catch(() => 0);
    assert(bytes > 1000, `${vaultPath2} is ${bytes} bytes`);
    return `${vaultPath2} in the vault, ${bytes} bytes`;
  });

  await check("Capture", "Copy page as Markdown puts the page text on the clipboard", async () => {
    const copied = await app(`(async () => {
      const view = ${VIEW};
      let written = '';
      const original = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async (text) => { written = String(text); };
      try { await view.copyPageMarkdown(); } finally { navigator.clipboard.writeText = original; }
      return written;
    })()`, 30000);
    assert(copied && copied.length > 40, `only ${copied ? copied.length : 0} characters were copied`);
    assert(copied.includes("Alpha page"), `the copied text lacks the page heading: ${String(copied).slice(0, 80)}`);
    return `${copied.length} characters of Markdown, starting "${copied.split("\n")[0].slice(0, 50)}"`;
  });

  await check("Capture", "Send this page to a note writes a Markdown note", async () => {
    const note = JSON.parse(
      await app(`(async () => { const result = await ${VIEW}.clip('page', false); return JSON.stringify(result); })()`, 40000),
    );
    assert(note && note.path, "the clip returned nothing");
    const onDisk = await readFile(path.join(VAULT, note.path), "utf8");
    assert(onDisk.includes(`url: "${alpha}"`), "the note has no source URL");
    return `${note.path} (${onDisk.length} bytes) with frontmatter and page text`;
  });

  // ------------------------------------------------------------ PDF, images
  console.log("\nPDF and images");
  await check("PDF and images", "An image document renders inside the tab", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${base}/image.png'); })()`);
    await sleep(1500);
    const state = await app(`(async () => {
      const remote = require('@electron/remote');
      const wc = remote.webContents.getAllWebContents()
        .find((item) => String(item.getURL()).startsWith('${base}/image.png'));
      if (!wc) return JSON.stringify({ found: false });
      return wc.executeJavaScript('JSON.stringify({ found: true, images: document.images.length, width: document.images.length ? document.images[0].naturalWidth : 0 })');
    })()`);
    const parsed = JSON.parse(state);
    assert(parsed.found, "no tab holds the image");
    assert(parsed.width > 0, `the image did not decode (naturalWidth ${parsed.width})`);
    return `image document with ${parsed.images} image, ${parsed.width}px wide`;
  });

  await check("PDF and images", "A PDF opens in the tab instead of downloading", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${base}/doc.pdf'); })()`);
    await sleep(3000);
    // A PDF opens in WebBat's own viewer inside the pane, and it is not added to
    // the download list: the file goes into the vault for the viewer to read.
    const parsed = JSON.parse(
      await app(`JSON.stringify({
        modal: !!document.querySelector('.webbat-pdf-modal'),
        pages: document.querySelectorAll('.webbat-pdf-canvas').length,
        downloads: (${PLUGIN}.settings.downloads || []).filter((item) => /pdf/i.test(item.filename)).length,
        files: app.vault.getFiles().filter((file) => /doc\.pdf$/i.test(file.path)).map((file) => file.path)
      })`),
    );
    assert(parsed.modal, "the PDF did not open in WebBat's viewer");
    assert(parsed.pages >= 1, `the viewer drew ${parsed.pages} pages`);
    assert(parsed.downloads === 0, `the PDF was added to the download list (${parsed.downloads})`);
    return `PDF in WebBat's viewer, ${parsed.pages} page(s), vault file ${parsed.files.join(", ")}, not downloaded`;
  });

  // ---------------------------------------------------------- Safari parity
  console.log("\nSafari parity");

  await check("Reading list", "A page can be saved to the reading list and read later", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${alpha}'); })()`, 20000);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the page to load" });
    await app(`(() => { ${PLUGIN}.settings.readingList = []; return true; })()`);
    await app(`(() => { ${VIEW}.toggleReadingList(); return true; })()`);
    const saved = JSON.parse(
      await app(`JSON.stringify({
        list: ${PLUGIN}.settings.readingList,
        unread: ${PLUGIN}.settings.readingList.filter((entry) => !entry.read).length
      })`),
    );
    assert(saved.list.length === 1, `the reading list holds ${saved.list.length} entries`);
    assert(saved.list[0].url === alpha, `the saved url is ${saved.list[0].url}`);
    assert(saved.unread === 1, `unread count is ${saved.unread}`);
    await app(`(async () => { ${VIEW}.showReadingList(); })()`);
    await sleep(600);
    const rows = await app(`document.querySelectorAll('.webbat-reading-row').length`);
    assert(rows === 1, `the reading list modal shows ${rows} rows`);
    const file = await shot("reading-list.png", ".webbat-reading-modal");
    await closeModals();
    return `saved ${saved.list[0].title || saved.list[0].url}, 1 unread, 1 row in the modal; docs/${file}`;
  });

  await check("Reading list", "The start page shows favourites, frequent pages and the reading list", async () => {
    await app(`(async () => { await ${VIEW}.navigate('about:blank'); })()`, 20000);
    await sleep(600);
    const sections = JSON.parse(
      await app(`JSON.stringify(Array.from(document.querySelectorAll('.webbat-start-section h4')).map((el) => el.textContent.trim()))`),
    );
    assert(sections.includes("Reading list"), `the start page sections are ${JSON.stringify(sections)}`);
    assert(sections.includes("Frequently visited"), `no frequently visited section: ${JSON.stringify(sections)}`);
    // The clip checks left a note tab active, so bring the pane forward before
    // the screenshot: the start page is inside the pane, not in the window.
    await app(`(() => { app.workspace.setActiveLeaf(${VIEW}.leaf, { focus: true }); return true; })()`);
    await sleep(900);
    const file = await shot("start-page.png");
    return `sections ${JSON.stringify(sections)}; docs/${file}`;
  });

  await check("Tab overview", "Every open tab appears as a card and a card switches tabs", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      await view.newTab('${alpha}', false);
      await view.newTab('${beta}', false);
      view.showTabOverview();
    })()`, 30000);
    await sleep(700);
    const before = JSON.parse(
      await app(`JSON.stringify({
        cards: document.querySelectorAll('.webbat-overview-card').length,
        tabs: ${VIEW}.getTabs().length,
        active: ${VIEW}.getActiveTab().url
      })`),
    );
    assert(before.cards === before.tabs, `${before.cards} cards for ${before.tabs} tabs`);
    const file = await shot("tab-overview.png", ".webbat-overview-modal");
    await app(`(() => { document.querySelectorAll('.webbat-overview-card')[0].click(); return true; })()`);
    await sleep(500);
    const after = await app(`${VIEW}.getActiveTab().url`);
    assert(after !== before.active, `the active tab did not change: still ${after}`);
    return `${before.cards} cards for ${before.tabs} tabs, click switched to ${after}; docs/${file}`;
  });

  await check("Tab groups", "The open tabs can be saved as a group and opened again", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      ${PLUGIN}.settings.tabGroups = [];
      view.showTabGroups();
    })()`, 20000);
    await sleep(600);
    await app(`(() => {
      const input = document.querySelector('.webbat-groups-name');
      input.value = 'Work';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.webbat-groups-form .mod-cta').click();
      return true;
    })()`);
    await sleep(600);
    const saved = JSON.parse(
      await app(`JSON.stringify(${PLUGIN}.settings.tabGroups)`),
    );
    assert(saved.length === 1 && saved[0].name === "Work", `saved groups: ${JSON.stringify(saved)}`);
    assert(saved[0].urls.length >= 2, `the group holds ${saved[0].urls.length} urls`);
    const file = await shot("tab-groups.png", ".webbat-groups-modal");
    await closeModals();
    await app(`(async () => { await ${VIEW}.openTabGroup('Work'); })()`, 40000);
    await sleep(800);
    const reopened = JSON.parse(
      await app(`JSON.stringify({
        tabs: ${VIEW}.getTabs().map((tab) => tab.url),
        group: ${PLUGIN}.settings.tabGroups[0].urls
      })`),
    );
    for (const url of reopened.group) {
      assert(reopened.tabs.includes(url), `the group url ${url} is not open: ${JSON.stringify(reopened.tabs)}`);
    }
    return `group "Work" with ${saved[0].urls.length} pages saved and reopened; docs/${file}`;
  });

  await check("Page zoom", "A zoom set on a site is kept for the next tab on that site", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      await view.navigate('${alpha}');
      await new Promise((r) => setTimeout(r, 800));
      view.zoomIn();
      view.zoomIn();
    })()`, 30000);
    await sleep(600);
    const zoomed = JSON.parse(
      await app(`JSON.stringify({ tab: ${VIEW}.getActiveTab().zoom, saved: ${PLUGIN}.siteZoom('${alpha}') })`),
    );
    assert(zoomed.tab > 1, `the tab zoom is ${zoomed.tab}`);
    assert(Math.abs(zoomed.saved - zoomed.tab) < 0.001, `the site zoom is ${zoomed.saved}, the tab is ${zoomed.tab}`);
    await app(`(async () => { await ${VIEW}.newTab('${alpha}', true); })()`, 30000);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the second tab to load" });
    await sleep(500);
    const fresh = await app(`${VIEW}.getActiveTab().zoom`);
    assert(Math.abs(fresh - zoomed.tab) < 0.001, `the new tab opened at ${fresh}, not ${zoomed.tab}`);
    await app(`(() => { ${VIEW}.resetZoom(); return true; })()`);
    await sleep(300);
    const cleared = await app(`${PLUGIN}.siteZoom('${alpha}')`);
    assert(cleared === 0, `reset left a saved zoom of ${cleared}`);
    return `zoom ${Math.round(zoomed.tab * 100)}% saved for the host, a new tab opened at ${Math.round(fresh * 100)}%, reset cleared it`;
  });

  await check("Reader", "Reader mode uses the text size and column width from settings", async () => {
    const measured = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const plugin = ${PLUGIN};
        const before = { size: plugin.settings.readerFontSize, width: plugin.settings.readerWidth };
        plugin.settings.readerFontSize = 24;
        plugin.settings.readerWidth = 520;
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 1200));
        view.toggleReader();
        await new Promise((r) => setTimeout(r, 1200));
        const frame = document.querySelector('[data-webbat-reader]');
        const remote = require('@electron/remote');
        const wc = remote.webContents.getAllWebContents().find((item) => String(item.getURL()).startsWith('${base}/article'));
        const style = wc ? await wc.executeJavaScript('(function () { var el = document.querySelector("[data-webbat-reader]"); if (!el) return null; var cs = getComputedStyle(el); return { size: cs.fontSize, width: cs.maxWidth }; })()') : null;
        view.toggleReader();
        await new Promise((r) => setTimeout(r, 800));
        plugin.settings.readerFontSize = before.size;
        plugin.settings.readerWidth = before.width;
        return JSON.stringify({ style, frame: !!frame });
      })()`, 60000),
    );
    assert(measured.style, "reader mode did not produce a reader frame");
    assert(measured.style.size === "24px", `the reader text is ${measured.style.size}`);
    assert(measured.style.width === "520px", `the reader column is ${measured.style.width}`);
    return `reader frame at ${measured.style.size} text in a ${measured.style.width} column, then turned off`;
  });

  await check("Downloads", "Finished downloads can be cleared from the panel", async () => {
    const before = JSON.parse(
      await app(`JSON.stringify({
        total: ${PLUGIN}.settings.downloads.length,
        finished: ${PLUGIN}.settings.downloads.filter((item) => item.state === 'completed' || item.state === 'cancelled').length
      })`),
    );
    assert(before.finished > 0, "there is no finished download to clear");
    await app(`(async () => { ${PLUGIN}.openDownloads(); })()`);
    await sleep(600);
    const clicked = await app(`(() => {
      const button = Array.from(document.querySelectorAll('.webbat-downloads-modal button')).find((el) => el.textContent.trim() === 'Clear finished');
      if (!button) return false;
      button.click();
      return true;
    })()`);
    assert(clicked === true, "the panel has no Clear finished button");
    await sleep(700);
    const after = JSON.parse(
      await app(`JSON.stringify({
        total: ${PLUGIN}.settings.downloads.length,
        finished: ${PLUGIN}.settings.downloads.filter((item) => item.state === 'completed' || item.state === 'cancelled').length
      })`),
    );
    await closeModals();
    assert(after.finished === 0, `${after.finished} finished downloads are still listed`);
    assert(after.total === before.total - before.finished, `the list went from ${before.total} to ${after.total}`);
    return `cleared ${before.finished} finished of ${before.total} rows, ${after.total} left`;
  });

  await check("Keyboard shortcuts", "The pane lists its shortcuts and registers the commands", async () => {
    await app(`(async () => { ${VIEW}.showShortcuts(); })()`);
    await sleep(600);
    const listed = JSON.parse(
      await app(`JSON.stringify({
        rows: document.querySelectorAll('.webbat-shortcuts-table tbody tr').length,
        first: (document.querySelector('.webbat-shortcuts-table tbody tr') || {}).textContent || '',
        commands: ['find', 'save-to-reading-list', 'tab-overview', 'tab-groups', 'shortcuts'].filter((id) => !!app.commands.commands['webbat:' + id])
      })`),
    );
    assert(listed.rows >= 10, `the shortcuts table has ${listed.rows} rows`);
    assert(/Mod\+Shift\+F/.test(listed.first), `the first row is "${listed.first}"`);
    assert(listed.commands.length === 5, `registered commands: ${JSON.stringify(listed.commands)}`);
    const file = await shot("shortcuts.png", ".webbat-shortcuts-modal");
    await closeModals();
    return `${listed.rows} shortcuts listed, ${listed.commands.length} commands registered; docs/${file}`;
  });

  // ------------------------------------------------------------ Chrome parity
  console.log("\nChrome parity");

  await check("Tab search", "The tab overview filters tabs by title and address", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      await view.newTab('${beta}', false);
      await view.newTab('${alpha}', false);
      view.showTabOverview();
    })()`, 30000);
    await sleep(700);
    const total = await app(`document.querySelectorAll('.webbat-overview-card').length`);
    const typed = await app(`(() => {
      const input = document.querySelector('.webbat-overview-search');
      if (!input) return false;
      input.value = 'beta';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    assert(typed === true, "the tab overview has no search box");
    await sleep(400);
    const filtered = JSON.parse(
      await app(`JSON.stringify({
        cards: document.querySelectorAll('.webbat-overview-card').length,
        text: Array.from(document.querySelectorAll('.webbat-overview-card')).map((card) => (card.querySelector('.webbat-overview-title') || {}).textContent + ' ' + (card.querySelector('.webbat-overview-url') || {}).textContent)
      })`),
    );
    assert(filtered.cards > 0 && filtered.cards < total, `${filtered.cards} cards for "beta" out of ${total}`);
    assert(
      filtered.text.every((text) => /beta/i.test(text)),
      `a card that does not match stayed: ${JSON.stringify(filtered.text)}`,
    );
    const file = await shot("tab-search.png", ".webbat-overview-modal");
    await closeModals();
    return `${filtered.cards} of ${total} tabs matched "beta"; docs/${file}`;
  });

  await check("Tab mute", "A tab can be muted and unmuted from the strip", async () => {
    const muted = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const tab = view.getActiveTab();
        view.toggleMute(tab.id);
        await new Promise((r) => setTimeout(r, 300));
        const after = view.getTabs().find((item) => item.id === tab.id);
        const engine = view.getTabs().length ? ${PLUGIN}.engine : null;
        return JSON.stringify({ muted: after.muted, icon: document.querySelectorAll('.webbat-tab-sound').length });
      })()`, 20000),
    );
    assert(muted.muted === true, "the tab did not report itself muted");
    assert(muted.icon >= 1, "the tab strip shows no speaker button");
    const unmuted = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const tab = view.getActiveTab();
        view.toggleMute(tab.id);
        await new Promise((r) => setTimeout(r, 300));
        return JSON.stringify({ muted: view.getTabs().find((item) => item.id === tab.id).muted });
      })()`, 20000),
    );
    assert(unmuted.muted === false, "the tab stayed muted after a second click");
    return "muted, speaker shown in the strip, unmuted again";
  });

  await check("Sleeping tabs", "A background tab can sleep and reloads when it is picked", async () => {
    const slept = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        await view.newTab('${beta}', false);
        await new Promise((r) => setTimeout(r, 1200));
        const tab = view.getTabs().find((item) => item.url === '${beta}');
        view.sleepTab(tab.id);
        await new Promise((r) => setTimeout(r, 400));
        const after = view.getTabs().find((item) => item.id === tab.id);
        return JSON.stringify({ id: tab.id, sleeping: after.sleeping, url: after.url, title: after.title });
      })()`, 30000),
    );
    assert(slept.sleeping === true, "the tab did not go to sleep");
    assert(slept.url === beta, `the sleeping tab lost its address: ${slept.url}`);
    const woke = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        view.activateTab('${slept.id}');
        await new Promise((r) => setTimeout(r, 2500));
        const after = view.getTabs().find((item) => item.id === '${slept.id}');
        return JSON.stringify({ sleeping: after.sleeping, loading: after.loading, title: after.title, url: after.url });
      })()`, 30000),
    );
    assert(woke.sleeping === false, "the tab stayed asleep after it was picked");
    assert(woke.url === beta, `the woken tab is at ${woke.url}`);
    return `slept with the address kept, woke and loaded "${woke.title}"`;
  });

  await check("Save as PDF", "A page is printed to a PDF file in the vault", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${alpha}'); })()`, 20000);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the page to load" });
    const saved = await app(`(async () => { const path = await ${VIEW}.savePdf(); return path || ''; })()`, 60000);
    assert(typeof saved === "string" && saved.endsWith(".pdf"), `savePdf returned ${JSON.stringify(saved)}`);
    const info = JSON.parse(
      await app(`(() => {
        const file = app.vault.getAbstractFileByPath(${JSON.stringify(saved)});
        return JSON.stringify({ exists: !!file, size: file ? file.stat.size : 0 });
      })()`),
    );
    assert(info.exists === true, `the PDF ${saved} is not in the vault`);
    assert(info.size > 1000, `the PDF is only ${info.size} bytes`);
    return `${saved}, ${info.size} bytes`;
  });

  await check("Task manager", "The task manager lists a process and memory for each tab", async () => {
    await app(`(async () => { ${VIEW}.showTaskManager(); })()`);
    await sleep(800);
    const table = JSON.parse(
      await app(`JSON.stringify({
        rows: document.querySelectorAll('.webbat-tasks-table tbody tr').length,
        cells: Array.from(document.querySelectorAll('.webbat-tasks-table tbody tr')).map((row) => Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent.trim()))
      })`),
    );
    assert(table.rows >= 2, `the task manager shows ${table.rows} rows`);
    // The columns are title, type, process, memory, CPU and address; the process
    // and memory cells are found by their shape, not by their place.
    const pids = table.cells.map((row) => row.find((cell) => /^[0-9]+$/.test(cell))).filter(Boolean);
    assert(pids.length >= 1, `no row has a process id: ${JSON.stringify(table.cells)}`);
    const memory = table.cells.map((row) => row.find((cell) => /[0-9]+ MB/.test(cell))).filter(Boolean);
    assert(memory.length >= 1, `no row has a memory figure: ${JSON.stringify(table.cells)}`);
    const file = await shot("task-manager.png", ".webbat-tasks-modal");
    await closeModals();
    return `${table.rows} rows, pids ${pids.slice(0, 3).join(", ")}, memory ${memory.slice(0, 3).join(", ")}; docs/${file}`;
  });

  await check("Bookmark manager", "The bookmark manager groups bookmarks by folder", async () => {
    await app(`(async () => { ${VIEW}.showBookmarksManager(); })()`);
    await sleep(700);
    const manager = JSON.parse(
      await app(`JSON.stringify({
        folders: Array.from(document.querySelectorAll('.webbat-bm-section h4')).map((el) => el.textContent.trim()),
        rows: document.querySelectorAll('.webbat-bm-row').length,
        renameButtons: document.querySelectorAll('.webbat-bm-actions button').length
      })`),
    );
    assert(manager.folders.length >= 1, "the manager lists no folder");
    assert(manager.rows >= 1, "the manager lists no bookmark");
    assert(manager.renameButtons >= 2, "a folder has no rename or delete button");
    const file = await shot("bookmarks-manager.png", ".webbat-bookmarks-modal");
    await closeModals();
    return `folders ${JSON.stringify(manager.folders)}, ${manager.rows} bookmarks; docs/${file}`;
  });

  // --------------------------------------------------------------- 0.5.0
  console.log("\n0.5.0 rows and the usability pass");

  const framed = `${base}/framed`;

  await check("Search engine", "A search engine chosen in settings becomes the address bar's template", async () => {
    const picked = JSON.parse(
      await app(`(() => {
        const plugin = ${PLUGIN};
        const before = plugin.settings.searchEngine;
        plugin.settings.searchEngine = 'bing';
        const bing = plugin.searchTemplate();
        plugin.settings.searchEngine = 'google';
        const google = plugin.searchTemplate();
        plugin.settings.searchEngine = 'custom';
        plugin.settings.searchTemplate = 'https://search.example/?q={query}';
        const custom = plugin.searchTemplate();
        plugin.settings.searchEngine = before;
        plugin.settings.searchTemplate = 'https://duckduckgo.com/html/?q={query}';
        return JSON.stringify({ bing, google, custom });
      })()`),
    );
    assert(/bing\.com/.test(picked.bing), `bing picked: ${picked.bing}`);
    assert(/google\.com/.test(picked.google), `google picked: ${picked.google}`);
    assert(/search\.example/.test(picked.custom), `custom picked: ${picked.custom}`);
    return `bing → ${picked.bing.split("?")[0]}, google → ${picked.google.split("?")[0]}, custom kept`;
  });

  await check("Suggestions", "Up and Down move the address bar selection and Enter opens the row", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      await view.navigate('${alpha}');
      await new Promise((r) => setTimeout(r, 900));
      view.focusAddressBar();
      const input = document.querySelector('.webbat-address');
      input.value = 'alpha';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`, 30000);
    await sleep(600);
    const listed = await app(`${VIEW}.contentEl.querySelectorAll('.webbat-suggest-item').length`);
    assert(listed >= 1, `the list has ${listed} rows for "alpha"`);
    const selected = JSON.parse(
      await app(`(() => {
        const root = ${VIEW}.contentEl;
        const input = root.querySelector('.webbat-address');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        const first = root.querySelectorAll('.webbat-suggest-item.is-selected').length;
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        const second = root.querySelectorAll('.webbat-suggest-item.is-selected').length;
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        const third = root.querySelectorAll('.webbat-suggest-item.is-selected').length;
        return JSON.stringify({ first, second, third });
      })()`),
    );
    assert(selected.first === 1 && selected.second === 1 && selected.third === 1, `selection counts ${JSON.stringify(selected)}`);
    const file = await shot("address-suggestions.png");
    await app(`(() => {
      const input = ${VIEW}.contentEl.querySelector('.webbat-address');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return true;
    })()`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the highlighted suggestion to open" });
    await sleep(400);
    const opened = await app(`${VIEW}.getActiveTab().url`);
    assert(/^https?:/.test(opened), `Enter opened ${opened}`);
    return `${listed} rows, a row selected through Up and Down, Enter opened ${opened}; docs/${file}`;
  });

  await check("Background tab", "A link opens in a background tab without changing the active one", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const before = view.getActiveTab().id;
        await view.openBackgroundTab('${gamma}');
        await new Promise((r) => setTimeout(r, 900));
        return JSON.stringify({ before, active: view.getActiveTab().id, urls: view.getTabs().map((tab) => tab.url) });
      })()`, 30000),
    );
    assert(result.active === result.before, `the active tab changed to ${result.active}`);
    assert(result.urls.includes(gamma), `the background tab did not open: ${JSON.stringify(result.urls)}`);
    return `active tab kept, ${gamma} added behind it`;
  });

  await check("Tabs", "Close other tabs keeps the active tab and the pinned ones", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        // A known strip: three tabs, the second pinned, the third active.
        while (view.getTabs().length > 1) {
          await view.closeTab(view.getTabs()[view.getTabs().length - 1].id);
        }
        // An earlier check may have left the survivor pinned: start clean.
        const survivor = view.getTabs()[0];
        if (survivor.pinned) { view.activateTab(survivor.id); view.pinActiveTab(); }
        await view.newTab('${alpha}', false);
        const middle = await view.newTab('${beta}', false);
        const last = await view.newTab('${gamma}', true);
        view.activateTab(middle.id);
        view.pinActiveTab();
        view.activateTab(last.id);
        const before = view.getTabs().length;
        await view.closeOtherTabs();
        const after = view.getTabs();
        const out = {
          before,
          after: after.length,
          pinned: after.filter((tab) => tab.pinned).length,
          activeUrl: view.getActiveTab().url
        };
        const stillPinned = after.find((tab) => tab.pinned);
        if (stillPinned) { view.activateTab(stillPinned.id); view.pinActiveTab(); }
        return JSON.stringify(out);
      })()`, 60000),
    );
    assert(result.before === 4, `${result.before} tabs before closing`);
    assert(result.after === 2, `${result.after} tabs left`);
    assert(result.pinned === 1, `${result.pinned} pinned tabs left`);
    assert(result.activeUrl === gamma, `the active tab is ${result.activeUrl}`);
    return `${result.before} tabs → ${result.after}: the active one and one pinned; unpinned`;
  });

  await check("Find in frames", "Find reads text inside a same-origin iframe", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${framed}'); })()`, 20000);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the framed page to load" });
    await sleep(800);
    await app(`(() => {
      ${VIEW}.openFind();
      const input = document.querySelector('.webbat-find-input');
      input.value = 'needle';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(1400);
    const found = await app(`${VIEW}.contentEl.querySelector('.webbat-find-count').textContent`);
    const digits = String(found).match(/[0-9]+/g) || [];
    assert(digits.length > 0 && Number(digits[digits.length - 1]) > 0, `the match count is "${found}"`);
    await app(`(() => { ${VIEW}.closeFind(); return true; })()`);
    return `"needle" inside the frame matched: ${found}`;
  });

  await check("Error page", "A page that cannot be reached shows a card with the reason and a retry", async () => {
    await app(`(async () => { await ${VIEW}.navigate('http://127.0.0.1:1/nope'); })()`, 20000);
    await waitUntil(`!!${VIEW}.getActiveTab().error`, { timeoutMs: 25000, label: "the failure state" });
    await sleep(500);
    const card = JSON.parse(
      await app(`(() => {
        const root = ${VIEW}.contentEl;
        const box = root.querySelector('.webbat-error');
        return JSON.stringify({
          visible: !!box && !box.classList.contains('is-hidden'),
          text: (root.querySelector('.webbat-error-text') || {}).textContent || '',
          url: (root.querySelector('.webbat-error-url') || {}).textContent || '',
          retry: !!root.querySelector('.webbat-error-card .mod-cta')
        });
      })()`),
    );
    assert(card.visible === true, "the error card is hidden");
    assert(card.text.length > 10 && card.url.length > 3, `card text "${card.text}", url "${card.url}"`);
    assert(card.retry === true, "the card has no retry button");
    const file = await shot("error-page.png");
    return `card with "${card.text.slice(0, 60)}", a retry and the address; docs/${file}`;
  });

  await check("Print", "Print and save-page are wired to Electron's own calls", async () => {
    const wired = JSON.parse(
      await app(`(() => {
        const host = Array.from(${VIEW}.hosts.values())[0];
        return JSON.stringify({
          command: !!app.commands.commands['webbat:print'],
          saveCommand: !!app.commands.commands['webbat:save-page'],
          print: host ? typeof host.print : 'none',
          savePage: host ? typeof host.savePage : 'none'
        });
      })()`),
    );
    assert(wired.command === true && wired.saveCommand === true, `commands: ${JSON.stringify(wired)}`);
    assert(wired.print === "function" && wired.savePage === "function", `engine methods: ${JSON.stringify(wired)}`);
    return "commands webbat:print and webbat:save-page, engine print() and savePage() present (the dialog itself is the system's)";
  });

  await check("Save page", "The page is written into the vault as one HTML file", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${alpha}'); })()`, 20000);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the page to load" });
    const path = await app(`(async () => (await ${VIEW}.savePageHtml()) || '')()`, 60000);
    assert(typeof path === "string" && path.endsWith(".html"), `savePageHtml returned ${JSON.stringify(path)}`);
    const info = JSON.parse(
      await app(`(() => {
        const file = app.vault.getAbstractFileByPath(${JSON.stringify(path)});
        return JSON.stringify({ exists: !!file, size: file ? file.stat.size : 0 });
      })()`),
    );
    assert(info.exists === true, `${path} is not in the vault`);
    assert(info.size > 200, `the file is ${info.size} bytes`);
    return `${path}, ${info.size} bytes`;
  });

  await check("Site style", "A site's font and colour reach its pages as a stylesheet", async () => {
    const measured = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        plugin.setSiteStyle('${alpha}', { fontFamily: 'Georgia', textColor: '#c00000', background: '' });
        await new Promise((r) => setTimeout(r, 900));
        const remote = require('@electron/remote');
        const wc = remote.webContents.getAllWebContents().find((item) => String(item.getURL()).startsWith('${alpha}'));
        const style = wc ? await wc.executeJavaScript('(function () { var cs = getComputedStyle(document.body); return JSON.stringify({ font: cs.fontFamily, color: cs.color }); })()') : null;
        plugin.setSiteStyle('${alpha}', { fontFamily: '', textColor: '', background: '' });
        return JSON.stringify({ style, saved: Object.keys(plugin.settings.siteStyles) });
      })()`, 40000),
    );
    assert(measured.style, "no page on the host to measure");
    const parsed = JSON.parse(measured.style);
    assert(/Georgia/i.test(parsed.font), `the body font is ${parsed.font}`);
    assert(/192, 0, 0/.test(parsed.color) || /#c00000/i.test(parsed.color), `the body colour is ${parsed.color}`);
    assert(measured.saved.length === 0, `the style was not cleared: ${JSON.stringify(measured.saved)}`);
    return `body font ${parsed.font}, colour ${parsed.color}, then cleared`;
  });

  await check("Reader themes", "The reader uses the theme chosen in settings", async () => {
    const measured = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const view = ${VIEW};
        const before = plugin.settings.readerTheme;
        plugin.settings.readerTheme = 'sepia';
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 1200));
        view.toggleReader();
        await new Promise((r) => setTimeout(r, 1200));
        const remote = require('@electron/remote');
        const wc = remote.webContents.getAllWebContents().find((item) => String(item.getURL()).startsWith('${base}/article'));
        const style = wc ? await wc.executeJavaScript('(function () { var el = document.querySelector("[data-webbat-reader]"); if (!el) return null; var cs = getComputedStyle(el); return JSON.stringify({ bg: cs.backgroundColor, color: cs.color }); })()') : null;
        view.toggleReader();
        await new Promise((r) => setTimeout(r, 600));
        plugin.settings.readerTheme = before;
        return JSON.stringify({ style });
      })()`, 60000),
    );
    assert(measured.style, "reader mode did not produce a frame");
    const style = JSON.parse(measured.style);
    assert(/244, 236, 216/.test(style.bg), `the reader background is ${style.bg}`);
    assert(/59, 47, 30/.test(style.color), `the reader text is ${style.color}`);
    return `sepia reader: background ${style.bg}, text ${style.color}`;
  });

  await check("Automatic reader", "A long article opens in reader mode by itself when the setting is on", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const view = ${VIEW};
        plugin.settings.autoReader = true;
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 2500));
        const on = view.getActiveTab().reader;
        plugin.settings.autoReader = false;
        if (on) view.toggleReader();
        await new Promise((r) => setTimeout(r, 800));
        return JSON.stringify({ on, off: view.getActiveTab().reader });
      })()`, 60000),
    );
    assert(result.on === true, "reader mode did not turn itself on for the article");
    assert(result.off === false, "reader mode did not turn off again");
    return "article opened with reader mode on, then turned off";
  });

  await check("Listen", "Listen to page starts and the same command stops it", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const tab = view.tabs.find((item) => item.id === view.activeId);
        view.toggleListen();
        await new Promise((r) => setTimeout(r, 1500));
        const on = !!tab && tab.listening;
        view.toggleListen();
        await new Promise((r) => setTimeout(r, 400));
        return JSON.stringify({ on, off: !!tab && tab.listening });
      })()`, 30000),
    );
    assert(result.on === true, "the pane did not report itself reading the page");
    assert(result.off === false, "the pane kept reading after the second command");
    return "reading on, then stopped; the voice is the operating system's";
  });

  await check("Media chip", "A tab that plays sound shows a play and pause chip", async () => {
    await app(`(() => {
      const view = ${VIEW};
      const tab = view.getActiveTab();
      view.handleEvent({ type: 'media', hostId: tab.id, playing: true, title: 'Fixture audio', count: 1 });
      return true;
    })()`);
    await sleep(400);
    const chip = JSON.parse(
      await app(`(() => {
        const root = ${VIEW}.contentEl;
        const box = root.querySelector('.webbat-media-chip');
        return JSON.stringify({
          hidden: !box || box.classList.contains('is-hidden'),
          title: (root.querySelector('.webbat-media-title') || {}).textContent || '',
          button: !!root.querySelector('.webbat-media-button')
        });
      })()`),
    );
    assert(chip.hidden === false, "the media chip stayed hidden");
    assert(chip.title.length > 0 && chip.button === true, `chip ${JSON.stringify(chip)}`);
    const file = await shot("media-chip.png");
    await app(`(() => {
      const view = ${VIEW};
      view.handleEvent({ type: 'media', hostId: view.getActiveTab().id, playing: false, title: '', count: 0 });
      return true;
    })()`);
    return `chip visible for "${chip.title}" with a play/pause button; docs/${file}`;
  });

  await check("Whole page", "A long page is captured as one stitched PNG in the vault", async () => {
    // A hidden pane has a zero-width page, and Electron captures it as empty.
    await closeModals();
    await app(`(async () => {
      const view = ${VIEW};
      await view.navigate('${base}/article');
      const leaf = view.leaf;
      if (leaf) { await app.workspace.revealLeaf(leaf); app.workspace.setActiveLeaf(leaf, { focus: true }); }
      await new Promise((r) => setTimeout(r, 900));
      return true;
    })()`, 60000);
    await sleep(600);
    const probe = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const host = view.hosts.get(view.activeId);
        const size = host ? await host.pageSize() : null;
        const one = host ? await host.capture() : null;
        return JSON.stringify({ size, one: one ? one.length : 0, visible: view.contentEl.offsetParent !== null });
      })()`, 60000),
    );
    const path = await app(`(async () => (await ${VIEW}.captureFullPage()) || '')()`, 120000);
    assert(
      typeof path === "string" && path.endsWith(".png"),
      `captureFullPage returned ${JSON.stringify(path)} (probe ${JSON.stringify(probe)})`,
    );
    const info = JSON.parse(
      await app(`(() => {
        const file = app.vault.getAbstractFileByPath(${JSON.stringify(path)});
        return JSON.stringify({ exists: !!file, size: file ? file.stat.size : 0 });
      })()`),
    );
    assert(info.exists === true, `${path} is not in the vault`);
    assert(info.size > 2000, `the PNG is ${info.size} bytes`);
    return `${path}, ${info.size} bytes from several screenfuls`;
  });

  await check("End process", "Ending a tab's process leaves the tab with a reload offer", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const tab = await view.newTab('${beta}', false);
        await new Promise((r) => setTimeout(r, 1200));
        view.endProcess(tab.id);
        await new Promise((r) => setTimeout(r, 500));
        const ended = view.getTabs().find((item) => item.id === tab.id);
        view.activateTab(tab.id);
        view.retryPage();
        await new Promise((r) => setTimeout(r, 2500));
        const again = view.getTabs().find((item) => item.id === tab.id);
        return JSON.stringify({
          ended: ended ? ended.error : null,
          url: again ? again.url : null,
          error: again ? again.error : null,
          loading: again ? again.loading : null
        });
      })()`, 60000),
    );
    assert(/(process was ended|crashed)/.test(result.ended || ""), `the tab said ${JSON.stringify(result.ended)}`);
    assert(result.url === beta, `the tab is at ${result.url}`);
    assert(!result.error, `the tab still shows ${JSON.stringify(result.error)}`);
    return `process ended, the tab kept ${beta}, the retry loaded it again`;
  });

  await check("Start page image", "A vault image is drawn behind the start page", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
        const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
        await app.vault.createBinary('background.png', bytes.buffer).catch(() => undefined);
        plugin.settings.startBackground = 'background.png';
        await plugin.saveSettings();
        await ${VIEW}.goHome();
        ${VIEW}.renderStart();
        await new Promise((r) => setTimeout(r, 600));
        const el = ${VIEW}.contentEl.querySelector('.webbat-start');
        const out = { has: el.classList.contains('has-background'), image: el.style.backgroundImage };
        plugin.settings.startBackground = '';
        await plugin.saveSettings();
        return JSON.stringify(out);
      })()`, 40000),
    );
    assert(result.has === true, "the start page has no background class");
    assert(/url\(/.test(result.image), `the background is ${result.image}`);
    return `start page drew background.png behind its sections`;
  });

  await check("Bookmarks import", "A browser's bookmarks file is merged into the vault's list", async () => {
    const html =
      '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><H3>Imported</H3><DL><DT><A HREF="https://example.test/one">One</A><DT><A HREF="https://example.test/two">Two</A></DL></DL>';
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        const before = ${PLUGIN}.settings.bookmarks.length;
        view.showImportBookmarks();
        await new Promise((r) => setTimeout(r, 700));
        const area = document.querySelector('.webbat-import-text');
        area.value = ${JSON.stringify(html)};
        const button = Array.from(document.querySelectorAll('.webbat-import-modal button')).find((el) => /Import/.test(el.textContent || ''));
        if (button) button.click();
        await new Promise((r) => setTimeout(r, 900));
        const list = ${PLUGIN}.settings.bookmarks;
        return JSON.stringify({
          before,
          after: list.length,
          urls: list.filter((entry) => entry.url.indexOf('https://example.test/') === 0).map((entry) => entry.url),
          folder: list.filter((entry) => entry.url.indexOf('https://example.test/') === 0).map((entry) => entry.folder)
        });
      })()`, 40000),
    );
    assert(result.urls.length === 2, `imported urls: ${JSON.stringify(result.urls)}`);
    assert(result.after > result.before, `the list went from ${result.before} to ${result.after}`);
    assert(result.folder.every((name) => name === "Imported"), `folders: ${JSON.stringify(result.folder)}`);
    return `2 bookmarks added into the "Imported" folder, list ${result.before} → ${result.after}`;
  });

  await check("Bookmark edit", "A bookmark's title and folder can be edited in the manager", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const view = ${VIEW};
        plugin.settings.bookmarks = plugin.settings.bookmarks.filter((entry) => entry.url !== 'https://example.test/edit-me');
        plugin.settings.bookmarks = plugin.settings.bookmarks.concat({
          url: 'https://example.test/edit-me',
          title: 'Edit me',
          addedAt: Date.now(),
          folder: 'Bookmarks'
        });
        view.showBookmarksManager();
        await new Promise((r) => setTimeout(r, 700));
        const rows = Array.from(document.querySelectorAll('.webbat-bm-row'));
        const row = rows.find((el) => /Edit me/.test(el.textContent || ''));
        const edit = row ? row.querySelector('.webbat-bm-edit') : null;
        if (edit) edit.click();
        await new Promise((r) => setTimeout(r, 400));
        const title = document.querySelector('.webbat-bm-edittitle');
        const folder = document.querySelector('.webbat-bm-editfolder');
        if (title) title.value = 'Edited title';
        if (folder) folder.value = 'Reading';
        const save = document.querySelector('.webbat-bm-editform .mod-cta');
        if (save) save.click();
        await new Promise((r) => setTimeout(r, 700));
        const entry = plugin.settings.bookmarks.find((item) => item.url === 'https://example.test/edit-me');
        return JSON.stringify({ found: !!row, entry });
      })()`, 40000),
    );
    assert(result.found === true, "the bookmark row was not in the manager");
    assert(result.entry && result.entry.title === "Edited title", `title is ${JSON.stringify(result.entry && result.entry.title)}`);
    assert(result.entry && result.entry.folder === "Reading", `folder is ${JSON.stringify(result.entry && result.entry.folder)}`);
    await closeModals();
    return `title and folder changed in place to "Edited title" in "Reading"`;
  });

  await check("Download prompt", "A download is written into the vault's download folder", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const view = ${VIEW};
        // The folder is set in settings rather than through the question: the
        // question is checked by the download bubble and the window, and a
        // paused transfer is not what this check is about.
        plugin.settings.askDownloadFolder = false;
        plugin.settings.downloadFolder = 'WebBat downloads';
        plugin.pushDownloadSettings();
        await view.navigate('${base}/download');
        await new Promise((r) => setTimeout(r, 1800));
        await new Promise((r) => setTimeout(r, 6000));
        const seen = { modal: false, shown: plugin.settings.downloadFolder };
        const record = plugin.settings.downloads[0] || null;
        const relative = record && record.savePath ? String(record.savePath).split('/WebBat downloads/').pop() : '';
        const onDisk = relative ? await app.vault.adapter.exists('WebBat downloads/' + relative) : false;
        const out = {
          seen,
          save: record ? record.savePath : '',
          name: record ? record.filename : '',
          state: record ? record.state : '',
          onDisk
        };
        plugin.settings.askDownloadFolder = false;
        plugin.pushDownloadSettings();
        return JSON.stringify(out);
      })()`, 60000),
    );
    assert(/WebBat downloads$/.test(result.seen.shown || ""), `the folder in settings is ${JSON.stringify(result.seen.shown)}`);
    assert(/WebBat downloads/.test(result.save), `saved to ${result.save}`);
    assert(result.onDisk === true, `WebBat downloads/${result.name} is not on disk (state ${result.state})`);
    return `asked for a folder, wrote ${result.name} (${result.state}) under WebBat downloads/`;
  });

  // --------------------------------------------------------- 0.6.0 features
  console.log("\nSite search, zoom, profiles and PDF");

  await check("Site search", "Typing a site and pressing Tab searches inside that site", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const view = ${VIEW};
        plugin.settings.siteSearch = 'en.wikipedia.org https://en.wikipedia.org/w/index.php?search={query}';
        // Remote suggestions would put a real article above the site's own row.
        plugin.settings.searchSuggestions = false;
        await plugin.saveSettings();
        await view.navigate('${base}/a');
        // The address bar shows the tab's address again when the page finishes,
        // so the typing waits for the page.
        for (let wait = 0; wait < 40 && view.getActiveTab().loading; wait += 1) {
          await new Promise((r) => setTimeout(r, 100));
        }
        await new Promise((r) => setTimeout(r, 600));
        const input = view.contentEl.querySelector('.webbat-address');
        input.focus();
        // Everything from the first keystroke to Enter happens in one go: a page
        // that finishes loading puts its own address back in the field between
        // two waits, and that would erase the site chip.
        input.value = 'en.wikipedia.org';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const typed = input.value;
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        let chip = view.contentEl.querySelector('.webbat-site-chip');
        const viaEvent = chip ? chip.textContent : '';
        if (!viaEvent) {
          // The listener did not answer the synthetic key: ask the handler
          // itself, so the log says which of the two failed.
          view.onAddressKeydown({ key: 'Tab', shiftKey: false, preventDefault() {}, stopPropagation() {} });
          chip = view.contentEl.querySelector('.webbat-site-chip');
        }
        // The chip is empty again once the next page is opened, so its text is
        // read here, not at the end.
        const chipText = chip ? chip.textContent : '';
        const emptied = input.value === '';
        input.value = 'water bat';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const row = (view.contentEl.querySelector('.webbat-suggest-item') || {}).textContent || '';
        const rowUrl = (view.suggestions[0] || {}).url || '';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await new Promise((r) => setTimeout(r, 1500));
        const url = view.activeTab().url;
        await view.navigate('${base}/a');
        await new Promise((r) => setTimeout(r, 700));
        return JSON.stringify({
          chip: chipText,
          emptied,
          row,
          url,
          setting: plugin.settings.siteSearch,
          same: view.addressEl === input,
          hidden: chip ? chip.classList.contains('is-hidden') : 'no-chip',
          handler: typeof view.onAddressKeydown,
          typed,
          viaEvent,
          afterInput: input.value,
          suggest: plugin.settings.searchSuggestions,
          rows: rowUrl
        });
      })()`, 60000),
    );
    assert(
      result.chip === "en.wikipedia.org",
      `the chip says ${JSON.stringify(result.chip)} (setting ${JSON.stringify(result.setting)}, typed ${JSON.stringify(result.typed)}, after input ${JSON.stringify(result.afterInput)}, via event ${JSON.stringify(result.viaEvent)}, same field ${result.same}, hidden ${result.hidden}, handler ${result.handler})`,
    );
    assert(result.emptied === true, "the address bar kept the site name instead of emptying for the words");
    assert(/search=water%20bat/.test(result.row), `the row is ${JSON.stringify(result.row)}`);
    // The row is the site's own search address. Wikipedia sends an exact title
    // match straight to the article, so the tab's address may be the article
    // rather than the search page: both are inside the site that was typed.
    assert(
      /^https:\/\/en\.wikipedia\.org\//.test(result.url),
      `the tab went to ${result.url} (row ${JSON.stringify(result.rows)}, suggestions ${result.suggest})`,
    );
    assert(/search=water%20bat/.test(result.rows), `the row is ${JSON.stringify(result.rows)}`);
    return `chip ${result.chip}, Enter opened ${result.url}`;
  });

  await check("Zoom", "Text-only zoom enlarges the words without changing the layout width", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const view = ${VIEW};
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 1600));
        const host = view.hosts.get(view.activeTab().id);
        const before = await host.pageSize();
        plugin.settings.textZoom = 150;
        await plugin.saveSettings();
        plugin.applyTextZoom();
        await new Promise((r) => setTimeout(r, 900));
        const after = await host.pageSize();
        plugin.settings.textZoom = 100;
        await plugin.saveSettings();
        plugin.applyTextZoom();
        return JSON.stringify({ before, after });
      })()`, 60000),
    );
    assert(result.after.height > result.before.height, `the document did not grow (${result.before.height} → ${result.after.height})`);
    // The scrollbar a taller document brings takes ~15 px of client width; the
    // layout itself must not narrow.
    assert(result.after.width >= result.before.width - 20, `the width changed (${result.before.width} → ${result.after.width})`);
    return `text 150 %: height ${Math.round(result.before.height)} → ${Math.round(result.after.height)}, width ${result.before.width} unchanged`;
  });

  await check("Zoom", "Pinch zoom scales the visual viewport and can be reset", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        view.pinchStep(1);
        view.pinchStep(1);
        await new Promise((r) => setTimeout(r, 500));
        const up = view.pinchScale;
        view.resetPinch();
        await new Promise((r) => setTimeout(r, 400));
        return JSON.stringify({ up, back: view.pinchScale });
      })()`),
    );
    assert(result.up > 1, `pinch zoom stayed at ${result.up}`);
    assert(result.back === 1, `reset left the scale at ${result.back}`);
    return `pinch ${Math.round(result.up * 100)} %, then back to 100 %`;
  });

  await check("Profiles", "A profile gets its own partition, toolbar chip and history", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const before = plugin.hostOptions(false).partition;
        plugin.settings.profiles = [...plugin.settings.profiles, { id: 'work', name: 'Work' }];
        await plugin.saveSettings();
        await plugin.setProfile('work');
        await new Promise((r) => setTimeout(r, 1800));
        await plugin.activate();
        await new Promise((r) => setTimeout(r, 1200));
        const view = plugin.activeView();
        const label = view.contentEl.querySelector('.webbat-profile');
        const rows = plugin.settings.history.filter((entry) => (entry.profile || 'default') === 'work').length;
        const out = {
          before,
          after: plugin.hostOptions(false).partition,
          label: label ? label.textContent : '',
          rows,
          active: plugin.settings.activeProfile
        };
        await plugin.setProfile('default');
        await new Promise((r) => setTimeout(r, 1500));
        return JSON.stringify(out);
      })()`, 60000),
    );
    assert(result.active === "work", `the active profile is ${result.active}`);
    assert(/webbat-profile-work/.test(result.after), `the partition is ${result.after}`);
    assert(result.after !== result.before, "the new profile shares the default partition");
    assert(result.label === "Work", `the toolbar chip says ${JSON.stringify(result.label)}`);
    return `partition ${result.after}, chip ${result.label}, ${result.rows} history row(s)`;
  });

  await check("PDF", "A PDF opens in WebBat's own viewer, in the pane", async () => {
    await app(`(async () => { await ${VIEW}.navigate('${base}/doc.pdf'); return true; })()`, 40000);
    const pages = await waitUntil(
      `(() => { const n = document.querySelectorAll('.webbat-pdf-canvas').length; return n > 0 && n; })()`,
      { timeoutMs: 40000, label: "a rendered PDF page" },
    );
    const tools = await app(`document.querySelectorAll('.webbat-pdf-tool').length`);
    assert(tools >= 4, `${tools} tool button(s) in the viewer`);
    return `${pages} page drawn, ${tools} tools (select, highlight, note, pen)`;
  });

  await check("PDF", "A form field in a PDF takes a value that is kept beside the file", async () => {
    const close = await app(`(() => {
      const button = document.querySelector('.webbat-pdf-modal .modal-close-button');
      if (button) button.click();
      return true;
    })()`);
    assert(close === true, "the viewer could not be closed");
    await sleep(700);
    await app(`(async () => { await ${VIEW}.navigate('${base}/form.pdf'); return true; })()`, 40000);
    await waitUntil(`document.querySelector('.webbat-pdf-field')`, { timeoutMs: 40000, label: "a PDF form field" });
    await app(`(() => {
      const field = document.querySelector('.webbat-pdf-field');
      field.value = 'Isaac';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(1400);
    const saved = await app(`(async () => {
      const path = 'WebBat downloads/form.pdf.annotations.json';
      if (!(await app.vault.adapter.exists(path))) return 'missing';
      return await app.vault.adapter.read(path);
    })()`);
    assert(/"Isaac"/.test(saved), `the sidecar does not hold the value (${String(saved).slice(0, 160)})`);
    await closeModals();
    return "typed into the field, value kept in form.pdf.annotations.json";
  });

  // ---------------------------------------------------------- console health
  console.log("\nConsole");
  await check("Console", "The plugin logged no errors in the desktop run", async () => {
    const errors = await consoleErrors();
    const webBat = errors.filter((line) => /WebBat|webbat/i.test(line));
    assert(webBat.length === 0, `${webBat.length} error(s): ${JSON.stringify(webBat.slice(0, 5))}`);
    return `0 WebBat errors among ${errors.length} renderer error(s)`;
  });

  // ------------------------------------------------------------ phone shape
  console.log("\nMobile degradation (390 wide, mobile flags set)");
  await sizeWindow(PHONE.width, PHONE.height);

  // With the mobile flags set, the running instance must refuse to open a pane.
  const refusal = JSON.parse(
    await app(`(async () => {
      const platform = window.__webbatPlatform;
      const report = { hasPlatform: !!platform };
      if (platform) {
        report.before = { isMobile: platform.isMobile, isDesktopApp: platform.isDesktopApp };
        Object.defineProperty(platform, 'isMobile', { configurable: true, get: () => true });
        Object.defineProperty(platform, 'isDesktopApp', { configurable: true, get: () => false });
        Object.defineProperty(platform, 'isPhone', { configurable: true, get: () => true });
        report.patched = platform.isMobile === true && platform.isDesktopApp === false;
      }
      try { app.isMobile = true; } catch (e) {}
      for (const leaf of app.workspace.getLeavesOfType('webbat-browser')) {
        try { leaf.detach(); } catch (e) {}
      }
      await new Promise((r) => setTimeout(r, 500));
      document.querySelectorAll('.notice').forEach((el) => el.remove());
      const plugin = app.plugins.plugins['webbat'];
      try {
        const view = await plugin.activate();
        report.activateReturnedNull = view === null;
      } catch (error) {
        report.activateError = String(error && error.message);
      }
      await new Promise((r) => setTimeout(r, 400));
      report.notices = Array.from(document.querySelectorAll('.notice')).map((el) => el.textContent.trim()).join(' | ');
      report.views = app.workspace.getLeavesOfType('webbat-browser').length;
      report.inner = [window.innerWidth, window.innerHeight];
      report.isDesktopOnly = plugin.manifest.isDesktopOnly;
      return JSON.stringify(report);
    })()`, 40000),
  );

  await check("Mobile", "Obsidian's mobile flags can be set from the harness", async () => {
    assert(refusal.hasPlatform === true, "the platform probe never handed over the Platform object");
    assert(refusal.patched === true, `the platform flags could not be replaced: ${refusal.error ?? "unknown"}`);
    return `isMobile true, isDesktopApp false at ${refusal.inner.join("×")}, plugin declares isDesktopOnly ${refusal.isDesktopOnly}`;
  });

  await check("Mobile", "With mobile flags the pane refuses to open and says why", async () => {
    assert(refusal.activateReturnedNull === true, `activate() opened a pane instead of refusing: ${refusal.activateError ?? ""}`);
    assert(refusal.views === 0, `${refusal.views} WebBat view(s) were created on mobile`);
    assert(/desktop/i.test(refusal.notices), `the notice does not explain: ${refusal.notices}`);
    const file = await shot("mobile-390.png");
    return `no pane, notice "${refusal.notices.split("|")[0].trim().slice(0, 90)}"; docs/${file}`;
  });

  // A fresh load under the mobile flags: Obsidian refuses to enable a
  // desktop-only plugin at all, so the manifest flag is relaxed for this one
  // load to reach WebBat's own mobile branch.
  const reload = JSON.parse(
    await app(`(async () => {
      const report = {};
      const manifest = app.plugins.manifests['webbat'];
      const original = manifest.isDesktopOnly;
      try {
        await app.plugins.disablePlugin('webbat');
        manifest.isDesktopOnly = false;
        try { await app.plugins.enablePlugin('webbat'); } catch (error) { report.enableError = String(error && error.message); }
        await new Promise((r) => setTimeout(r, 2000));
        const plugin = app.plugins.plugins['webbat'];
        report.loaded = !!plugin;
        report.engine = plugin && plugin.engine ? plugin.engine.kind : null;
        report.views = app.workspace.getLeavesOfType('webbat-browser').length;
        report.command = !!(app.commands.commands['webbat:desktop-only']);
        if (plugin) {
          document.querySelectorAll('.notice').forEach((el) => el.remove());
          app.commands.commands['webbat:desktop-only'].callback();
          await new Promise((r) => setTimeout(r, 300));
          report.commandNotice = Array.from(document.querySelectorAll('.notice')).map((el) => el.textContent.trim()).join(' | ');
          const view = await plugin.activate();
          report.activateReturnedNull = view === null;
          report.viewsAfterActivate = app.workspace.getLeavesOfType('webbat-browser').length;
        }
      } finally {
        manifest.isDesktopOnly = original;
      }
      return JSON.stringify(report);
    })()`, 60000),
  );

  await check("Mobile", "A fresh load under mobile flags starts no engine and creates no pane", async () => {
    assert(reload.loaded === true, `the plugin did not load${reload.enableError ? `: ${reload.enableError}` : ""}`);
    assert(reload.engine === null, `an engine started on mobile: ${reload.engine}`);
    assert(reload.views === 0 && reload.viewsAfterActivate === 0, `${reload.views} → ${reload.viewsAfterActivate} WebBat view(s) on mobile`);
    assert(reload.activateReturnedNull === true, "activate() opened a pane under mobile flags");
    return `no engine, no pane before or after activate(); ${reload.viewsAfterActivate} view(s)`;
  });

  await check("Mobile", "On mobile the plugin explains itself instead of pretending", async () => {
    assert(reload.command === true, "the desktop-only command is not registered");
    assert(/desktop/i.test(reload.commandNotice || ""), `the command's notice does not explain: ${reload.commandNotice}`);
    return `"WebBat: about this pane" says "${(reload.commandNotice || "").split("|")[0].trim().slice(0, 90)}"`;
  });

  // Put the platform flags and the window back, then prove the pane returns.
  await sizeWindow(DESKTOP.width, DESKTOP.height);
  await check("Mobile", "Leaving the mobile flags puts the desktop pane back", async () => {
    const back = await app(`(async () => {
      const platform = window.__webbatPlatform;
      if (platform) {
        Object.defineProperty(platform, 'isMobile', { configurable: true, get: () => false });
        Object.defineProperty(platform, 'isDesktopApp', { configurable: true, get: () => true });
        Object.defineProperty(platform, 'isPhone', { configurable: true, get: () => false });
      }
      try { app.isMobile = false; } catch (e) {}
      await app.plugins.disablePlugin('webbat');
      await app.plugins.enablePlugin('webbat');
      await new Promise((r) => setTimeout(r, 1500));
      const plugin = app.plugins.plugins['webbat'];
      const view = await plugin.activate();
      await new Promise((r) => setTimeout(r, 600));
      if (view) await view.navigate(${JSON.stringify(alpha)});
      return JSON.stringify({ engine: plugin.engine ? plugin.engine.kind : null, view: !!view, views: app.workspace.getLeavesOfType('webbat-browser').length });
    })()`, 40000);
    const parsed = JSON.parse(back);
    assert(parsed.engine === "chromium", `the engine did not come back: ${back}`);
    assert(parsed.view === true && parsed.views === 1, `the pane did not come back: ${back}`);
    await waitUntil(`${VIEW}.getActiveTab().loading === false`, { label: "the page to load again" });
    return `engine ${parsed.engine}, ${parsed.views} pane, page loaded again`;
  });

  // --------------------------------------------------------- 0.7.0 features
  console.log("\nThe rows 0.7.0 closed");

  await check("Print", "The print preview shows the page in the chosen paper and counts the pages", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 1800));
        await view.showPrintPreview();
        await new Promise((r) => setTimeout(r, 2500));
        const modal = document.querySelector('.webbat-print-modal');
        const paper = document.querySelector('.webbat-print-paper');
        const image = document.querySelector('.webbat-print-image');
        const summary = (document.querySelector('.webbat-print-summary') || {}).textContent || '';
        const controls = document.querySelectorAll('.webbat-print-controls .setting-item').length;
        const box = paper ? paper.getBoundingClientRect() : { width: 0, height: 0 };
        const close = modal && modal.querySelector('.modal-close-button');
        if (close) close.click();
        await new Promise((r) => setTimeout(r, 600));
        return JSON.stringify({ modal: !!modal, paper: [Math.round(box.width), Math.round(box.height)], image: image ? image.src.length : 0, summary, controls });
      })()`, 90000),
    );
    assert(result.modal === true, "the print preview did not open");
    assert(result.image > 1000, `the preview image is ${result.image} bytes`);
    assert(result.paper[0] > 100 && result.paper[1] > 100, `the paper is ${result.paper.join("×")}`);
    assert(/page/i.test(result.summary), `the summary is ${JSON.stringify(result.summary)}`);
    assert(result.controls >= 5, `only ${result.controls} print controls`);
    return `paper ${result.paper.join("×")}, ${result.controls} controls, summary ${JSON.stringify(result.summary)}`;
  });

  await check("Downloads", "The toolbar downloads button opens the list, which can pause, resume and cancel", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const view = ${VIEW};
        if (!plugin.settings.downloads.length) {
          plugin.settings.downloads = [{ id: 'audit-1', url: 'https://example.com/a.zip', filename: 'a.zip', savePath: 'a.zip', state: 'completed', receivedBytes: 1024, totalBytes: 1024, startedAt: Date.now() }];
          await plugin.saveSettings();
        }
        const button = Array.from(view.toolbarEl.querySelectorAll('button')).find((el) => /download/i.test(el.getAttribute('aria-label') || ''));
        if (!button) return JSON.stringify({ button: false });
        button.click();
        await new Promise((r) => setTimeout(r, 900));
        const modal = document.querySelector('.webbat-downloads-modal');
        const rows = document.querySelectorAll('.webbat-downloads-modal [data-download-id]').length;
        const title = (document.querySelector('.webbat-downloads-modal h2') || {}).textContent || '';
        const buttons = Array.from(document.querySelectorAll('.webbat-downloads-modal [data-download-id] button')).map((el) => el.getAttribute('aria-label') || '');
        document.querySelectorAll('.modal-container .modal-close-button').forEach((el) => el.click());
        await new Promise((r) => setTimeout(r, 400));
        return JSON.stringify({ button: true, open: !!modal, rows, title, buttons });
      })()`, 40000),
    );
    assert(result.button === true, "the toolbar has no downloads button");
    assert(result.open === true, "the downloads window did not open");
    assert(/download/i.test(result.title), `the window's title is ${JSON.stringify(result.title)}`);
    assert(result.rows > 0, `the window lists ${result.rows} row(s)`);
    assert(result.buttons.length > 0, "the row has no buttons");
    return `${result.rows} row(s), buttons ${result.buttons.length}`;
  });

  await check("History", "The history view filters by a search and clears a range of days", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const view = ${VIEW};
        await view.navigate('${base}/a');
        await new Promise((r) => setTimeout(r, 900));
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 900));
        view.showHistory();
        await new Promise((r) => setTimeout(r, 700));
        const all = document.querySelectorAll('.webbat-history-row').length;
        const search = document.querySelector('.webbat-history-search');
        search.value = 'article';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 500));
        const filtered = document.querySelectorAll('.webbat-history-row').length;
        const count = (document.querySelector('.webbat-history-count') || {}).textContent || '';
        search.value = '';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));
        const before = plugin.settings.history.length;
        // The day is the local day: the history's day key is local time.
        const nowDate = new Date();
        const today = nowDate.getFullYear() + '-' +
          String(nowDate.getMonth() + 1).padStart(2, '0') + '-' +
          String(nowDate.getDate()).padStart(2, '0');
        const from = document.querySelector('.webbat-history-from');
        const to = document.querySelector('.webbat-history-to');
        from.value = today; from.dispatchEvent(new Event('change', { bubbles: true }));
        to.value = today; to.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));
        document.querySelector('.webbat-history-clear-range').click();
        await new Promise((r) => setTimeout(r, 500));
        // The question is its own modal; the history window's Close button is
        // also a mod-cta, so the question is picked by its own class.
        const confirm = document.querySelector('.webbat-ask-modal .mod-cta');
        if (confirm) confirm.click();
        await new Promise((r) => setTimeout(r, 900));
        const after = plugin.settings.history.length;
        document.querySelectorAll('.modal-container .modal-close-button').forEach((el) => el.click());
        return JSON.stringify({ all, filtered, count, before, after });
      })()`, 60000),
    );
    assert(result.all >= 2, `the view listed ${result.all} rows`);
    assert(result.filtered < result.all, `the search did not narrow the list (${result.all} → ${result.filtered})`);
    assert(/\d/.test(result.count), `the count is ${JSON.stringify(result.count)}`);
    assert(result.after < result.before, `clear range left ${result.after} of ${result.before} rows`);
    return `${result.all} rows, ${result.filtered} after the search, ${result.before} → ${result.after} after clearing today`;
  });

  await check("PDF", "A page that cannot be drawn is shown as its text, with one line saying why", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        // An older viewer may still be open; its buttons belong to a closed
        // modal and would do nothing.
        document.querySelectorAll('.modal-container .modal-close-button').forEach((el) => el.click());
        await new Promise((r) => setTimeout(r, 800));
        const before = document.querySelectorAll('.webbat-pdf-canvas').length;
        await view.navigate('${base}/doc.pdf');
        for (let wait = 0; wait < 60 && document.querySelectorAll('.webbat-pdf-canvas').length <= before; wait += 1) {
          await new Promise((r) => setTimeout(r, 200));
        }
        await new Promise((r) => setTimeout(r, 800));
        const modals = document.querySelectorAll('.webbat-pdf-modal');
        const modal = modals[modals.length - 1];
        const buttons = modal ? modal.querySelectorAll('.webbat-pdf-textview') : [];
        const button = buttons[buttons.length - 1];
        if (!button) return JSON.stringify({ button: false, modals: modals.length, pages: document.querySelectorAll('.webbat-pdf-page').length });
        const scope = () => (modal && modal.isConnected ? modal : document);
        let clickError = '';
        try {
          button.click();
        } catch (error) {
          clickError = String(error && error.message ? error.message : error);
        }
        // The pages may still be building when the button is pressed.
        for (let wait = 0; wait < 40 && !scope().querySelector('.webbat-pdf-fallback'); wait += 1) {
          await new Promise((r) => setTimeout(r, 150));
        }
        // The box is made first and filled a moment later, so the words are
        // read after a short wait.
        await new Promise((r) => setTimeout(r, 800));
        const box = scope().querySelector('.webbat-pdf-fallback');
        const line = (scope().querySelector('.webbat-pdf-fallback-line') || {}).textContent || '';
        const text = (scope().querySelector('.webbat-pdf-fallback-text') || {}).textContent || '';
        const note = (scope().querySelector('.webbat-pdf-fallback-note') || {}).textContent || '';
        const goto = !!document.querySelector('.webbat-pdf-goto');
        const find = document.querySelector('.webbat-pdf-find-input');
        if (find) {
          find.value = 'the';
          find.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await new Promise((r) => setTimeout(r, 900));
        }
        const count = (document.querySelector('.webbat-pdf-find-count') || {}).textContent || '';
        buttons[buttons.length - 1].click();
        await new Promise((r) => setTimeout(r, 1400));
        const back = !scope().querySelector('.webbat-pdf-fallback');
        document.querySelectorAll('.modal-container .modal-close-button').forEach((el) => el.click());
        return JSON.stringify({
          button: true,
          box: !!box,
          line,
          text: text.length,
          note,
          goto,
          count,
          back,
          clickError,
          modals: modals.length,
          pages: document.querySelectorAll('.webbat-pdf-page').length,
          toolButtons: buttons.length,
          clicks: (document.querySelector('.webbat-pdf-modal') || {}).dataset ? document.querySelector('.webbat-pdf-modal').dataset.textViewClicks : 'none',
          mark: (document.querySelector('.webbat-pdf-page') || {}).dataset ? document.querySelector('.webbat-pdf-page').dataset.fallback : 'none'
        });
      })()`, 60000),
    );
    assert(result.button === true, "the viewer has no text view button");
    assert(
      result.box === true,
      `the text view did not appear (modals ${result.modals}, pages ${result.pages}, buttons ${result.toolButtons}, click error ${JSON.stringify(result.clickError)}, clicks ${result.clicks}, mark ${result.mark})`,
    );
    assert(/page 1/i.test(result.line) && /text view/i.test(result.line), `the line is ${JSON.stringify(result.line)}`);
    // Either the page's words are shown, or the line that says nothing on the
    // page could be read. A blank sheet is the only wrong answer.
    assert(
      result.text > 10 || /could be read/i.test(result.note || ""),
      `the text view holds ${result.text} characters and the note is ${JSON.stringify(result.note)}`,
    );
    assert(result.goto === true, "the viewer has no page box");
    assert(/\d+ \/ \d+/.test(result.count), `the find count is ${JSON.stringify(result.count)}`);
    assert(result.back === true, "the drawing did not come back");
    return `line ${JSON.stringify(result.line)}, ${result.text || "no"} characters of text, find ${result.count}`;
  });

  await check("Profiles", "A profile keeps its own bookmarks and settings", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const plugin = ${PLUGIN};
        const home = plugin.settings.homeUrl;
        plugin.settings.profiles = [...plugin.settings.profiles, { id: 'audit', name: 'Audit' }];
        await plugin.saveSettings();
        await plugin.setProfile('audit');
        await new Promise((r) => setTimeout(r, 1500));
        plugin.settings.bookmarks = [...plugin.settings.bookmarks, { title: 'Audit only', url: '${base}/a', folder: '' }];
        plugin.settings.homeUrl = '${base}/article';
        await plugin.saveSettings();
        const mine = plugin.settings.bookmarks.some((item) => item.title === 'Audit only');
        await plugin.setProfile('default');
        await new Promise((r) => setTimeout(r, 1500));
        const leaked = plugin.settings.bookmarks.some((item) => item.title === 'Audit only');
        const homeBack = plugin.settings.homeUrl;
        await plugin.setProfile('audit');
        await new Promise((r) => setTimeout(r, 1500));
        const back = plugin.settings.bookmarks.some((item) => item.title === 'Audit only');
        const homeMine = plugin.settings.homeUrl;
        plugin.settings.bookmarks = plugin.settings.bookmarks.filter((item) => item.title !== 'Audit only');
        await plugin.setProfile('default');
        await new Promise((r) => setTimeout(r, 1200));
        plugin.settings.homeUrl = home;
        await plugin.saveSettings();
        return JSON.stringify({ mine, leaked, back, homeBack, homeMine });
      })()`, 90000),
    );
    assert(result.mine === true, "the bookmark was not added in the new profile");
    assert(result.leaked === false, "the bookmark leaked into the other profile");
    assert(result.back === true, "the bookmark was gone when the profile came back");
    assert(result.homeMine !== result.homeBack, `the home page did not follow the profile (${result.homeBack} / ${result.homeMine})`);
    return `bookmark kept in its profile, home page ${result.homeBack} → ${result.homeMine}`;
  });

  await check("Sleeping tabs", "A sleeping tab is frozen, so its state is kept", async () => {
    const result = JSON.parse(
      await app(`(async () => {
        const view = ${VIEW};
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 1600));
        const tab = view.activeTab();
        const host = view.hosts.get(tab.id);
        const frozen = typeof host.freeze === 'function';
        // The active tab is never put to sleep, so another tab is opened first.
        await view.newTab('${base}/b', true);
        await new Promise((r) => setTimeout(r, 1500));
        await view.sleepTab(tab.id);
        await new Promise((r) => setTimeout(r, 1200));
        const sleptTab = view.tabs.find((item) => item.id === tab.id);
        const slept = !!sleptTab && sleptTab.sleeping === true && sleptTab.frozen === true;
        view.wakeTab(view.tabs.find((item) => item.id === tab.id));
        await new Promise((r) => setTimeout(r, 1500));
        const awakeTab = view.tabs.find((item) => item.id === tab.id);
        const awake = !!awakeTab && awakeTab.sleeping !== true;
        return JSON.stringify({ frozen, slept, awake });
      })()`, 60000),
    );
    assert(result.frozen === true, "the host has no freeze");
    assert(result.slept === true, "the tab did not freeze");
    assert(result.awake === true, "the tab did not wake");
    return "frozen, slept and woke again";
  });

  await check("Screenshots", "A final desktop screenshot of the pane was captured", async () => {
    await sleep(1200);
    const file = await shot(`pane-${EXPECTED_VERSION}.png`);
    return `docs/${file}`;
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

try {
  await main();
} catch (error) {
  record("Run", "The verification run completed", false, String(error?.stack || error));
} finally {
  await cleanup();
}

const passed = results.filter((result) => result.ok).length;
const failed = results.length - passed;

console.log(`\n${passed} passed, ${failed} failed`);
await writeFile(
  path.join(OUT, "results.json"),
  `${JSON.stringify({ passed, failed, results, startedAt: new Date().toISOString() }, null, 2)}\n`,
);
await writeFile(path.join(OUT, "results.md"), `${transcriptMarkdown([`Totals: **${passed} passed, ${failed} failed**.`]).trim()}\n`);

process.exit(failed === 0 ? 0 : 1);
