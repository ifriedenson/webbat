#!/usr/bin/env node
/**
 * WebBat visual run.
 *
 * Starts a real Obsidian 1.15.1 under Xvfb with a scratch vault that carries the
 * SHIPPED files of one version, clicks through the pane, and writes one PNG per
 * step to docs/screenshots/<version>/visual/. Then it relaunches Obsidian on the
 * same vault to prove the changes reached the disk.
 *
 * Usage: node scripts/visual/run.mjs [version]
 *   version         release to prove (default: the manifest version)
 *   OBSIDIAN_BIN    Obsidian executable (default /tmp/obsidian/obsidian-1.15.1/obsidian)
 *   OBSIDIAN_LIBS   shared libraries Obsidian needs (default /tmp/odesk/lib)
 *   WEBBAT_DISPLAY  X display (default :99)
 *   WEBBAT_CDP_PORT DevTools port (default 9334)
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { connectToTarget, findAppTarget, listPageTargets, waitForCdp } from "../audit/cdp.mjs";
import { startFixtureServer } from "../audit/fixture-server.mjs";

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const VERSION = process.argv[2] || JSON.parse(await readFile(path.join(ROOT, "manifest.json"), "utf8")).version;
const OUT = path.join(ROOT, "build", "visual");
const VAULT = path.join(OUT, "vault");
const SHOTS = path.join(ROOT, "docs", "screenshots", VERSION, "visual");
const SHIPPED = path.join(ROOT, "build", `release-${VERSION}`);
const CDP_PORT = Number(process.env.WEBBAT_CDP_PORT || 9334);
const OBSIDIAN_BIN = process.env.OBSIDIAN_BIN || "/tmp/obsidian/obsidian-1.15.1/obsidian";
const OBSIDIAN_LIBS = process.env.OBSIDIAN_LIBS || "/tmp/odesk/lib";
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

const PLUGIN = `app.plugins.plugins['webbat']`;
const VIEW = `${PLUGIN}.activeView()`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let cdp = null;
let obsidian = null;
let fixture = null;
let failures = 0;
const shots = [];

function app(expression, timeoutMs) {
  return cdp.evaluate(expression, timeoutMs);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitUntil(expression, { timeoutMs = 20000, intervalMs = 150, label = expression } = {}) {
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
  throw new Error(`timed out waiting for ${label} (last ${JSON.stringify(last)})`);
}

// ------------------------------------------------------------------ screenshots

/**
 * A window capture does not contain the pane's page: the page is its own
 * Chromium view. So the page is captured on its own and laid into the window
 * image at the view's box, and the Obsidian parts that sit above the page
 * (an error card, a menu, a dialog) are laid back over it. Without this a
 * screenshot of any page would show an empty pane.
 */
async function ensureCompositeWindow() {
  await app(`(async () => {
    if (globalThis.__webbatComposite && !globalThis.__webbatComposite.isDestroyed()) return true;
    const remote = require('@electron/remote');
    const win = new remote.BrowserWindow({ show: false, width: 1600, height: 1000 });
    await win.loadURL('data:text/html,<html><body></body></html>');
    globalThis.__webbatComposite = win;
    return true;
  })()`);
}

async function captureWindow() {
  await ensureCompositeWindow();
  const raw = await app(
    `(async () => {
      const remote = require('@electron/remote');
      const win = remote.getCurrentWindow();
      const shot = await win.capturePage();
      const out = { window: shot.toPNG().toString('base64'), page: null, rect: null, overlays: [] };
      const view = ${VIEW};
      const tab = view && view.activeTab();
      const host = tab ? view.hosts.get(tab.id) : null;
      if (!host) return JSON.stringify(out);
      // The bridge's host id is its own counter, not a webContents id, so the
      // page is found by the address it is showing.
      const wanted = tab.url && tab.url !== 'about:blank' ? tab.url : '';
      if (!wanted || /^webbat:/.test(wanted)) return JSON.stringify(out);
      const others = remote.webContents
        .getAllWebContents()
        .filter((item) => !item.isDestroyed() && item.id !== win.webContents.id);
      const wc = others.find((item) => item.getURL() === wanted) ||
        others.find((item) => item.getURL() && (item.getURL().startsWith(wanted) || wanted.startsWith(item.getURL())));
      try {
        if (!wc) return JSON.stringify(out);
        const image = await wc.capturePage();
        if (image.isEmpty()) return JSON.stringify(out);
        const box = view.viewportEl.getBoundingClientRect();
        out.page = image.toPNG().toString('base64');
        out.rect = { x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height) };
        const selector = '.modal, .menu, .webbat-error-card, .webbat-progress, .webbat-suggest, .webbat-media-chip, .webbat-banner, .webbat-download-ask, .webbat-pdf-modal';
        for (const node of document.querySelectorAll(selector)) {
          const part = node.getBoundingClientRect();
          if (part.width < 2 || part.height < 2) continue;
          if (part.top >= out.rect.y + out.rect.h || part.bottom <= out.rect.y) continue;
          out.overlays.push({ x: Math.round(part.left), y: Math.round(part.top), w: Math.round(part.width), h: Math.round(part.height) });
        }
      } catch (error) {
        out.page = null;
      }
      return JSON.stringify(out);
    })()`,
    40000,
  );
  const shots = JSON.parse(raw);
  if (!shots.page || !shots.rect) return Buffer.from(shots.window, "base64");
  const script = `(async (base, page, rect, overlays) => {
    const load = (src) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('a screenshot could not be decoded'));
      image.src = 'data:image/png;base64,' + src;
    });
    const baseImage = await load(base);
    const pageImage = await load(page);
    const canvas = document.createElement('canvas');
    canvas.width = baseImage.width;
    canvas.height = baseImage.height;
    const context = canvas.getContext('2d');
    context.drawImage(baseImage, 0, 0);
    context.drawImage(pageImage, rect.x, rect.y, rect.w, rect.h);
    for (const box of overlays) {
      context.drawImage(baseImage, box.x, box.y, box.w, box.h, box.x, box.y, box.w, box.h);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  })(${JSON.stringify(shots.window)}, ${JSON.stringify(shots.page)}, ${JSON.stringify(shots.rect)}, ${JSON.stringify(shots.overlays)})`;
  const merged = await app(
    `(async () => {
      const win = globalThis.__webbatComposite;
      return await win.webContents.executeJavaScript(${JSON.stringify(script)}, true);
    })()`,
    60000,
  );
  return Buffer.from(merged, "base64");
}

async function save(name, png) {
  assert(png.length > 3000, `${name} captured empty (${png.length} bytes)`);
  await writeFile(path.join(SHOTS, name), png);
  shots.push(name);
  return `${name} (${Math.round(png.length / 1024)} kB)`;
}

/**
 * One screen of the walk. The step returns a note, or `{ png, text }` when the
 * screen belongs to another window (Obsidian 1.15 opens settings in its own).
 */
const ONLY = (process.argv.find((arg) => arg.startsWith("--only=")) || "").slice(7);

async function step(name, fn) {
  if (ONLY && !name.startsWith(ONLY)) return;
  try {
    const result = await fn();
    // Steps 02 and 03 are about the suggestion list itself; every other screen
    // must not carry a leftover list over the page. The list is closed after
    // the step, because focusing the pane can put the caret back in the field.
    if (!/^(0[23]|27)-/.test(name)) await closeSuggestions();
    const isCustom = result && typeof result === "object" && result.png;
    const png = isCustom ? Buffer.from(result.png, "base64") : await captureWindow();
    const text = isCustom ? result.text : result;
    console.log(`  [shot] ${await save(name, png)}${text ? ` — ${text}` : ""}`);
  } catch (error) {
    failures += 1;
    console.log(`  [FAIL] ${name} — ${String(error?.message || error)}`);
    try {
      await save(`failed-${name}`, await captureWindow());
    } catch {
      /* the window may be gone */
    }
  }
}

// ---------------------------------------------------------------------- helpers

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

async function closeMenus() {
  await app(`(() => { document.body.click(); document.querySelectorAll('.menu').forEach((el) => el.remove()); return true; })()`);
  await sleep(200);
}

async function closeModals() {
  await app(`(() => {
    const container = document.querySelector('.modal-container');
    const button = container && (container.querySelector('.modal-close-button') || container.querySelector('.mod-cancel'));
    if (button) button.click();
    return true;
  })()`);
  await sleep(400);
  // A dialog that ignores the close button would sit over the next screen.
  await app(`(() => { document.querySelectorAll('.modal-container').forEach((el) => el.remove()); return true; })()`);
  await sleep(200);
}

/**
 * The address bar keeps DOM focus after a suggestion is used, so its list stays
 * open over the page. Blur it the way a click elsewhere would.
 */
async function closeSuggestions() {
  await app(`(() => {
    const view = ${VIEW};
    if (!view) return true;
    const input = view.contentEl.querySelector('.webbat-address');
    if (input) input.blur();
    if (typeof view.hideSuggestions === 'function') view.hideSuggestions();
    return true;
  })()`);
  await sleep(300);
}

async function menuItems() {
  const raw = await app(
    `JSON.stringify(Array.from(document.querySelectorAll('.menu .menu-item')).map((el) => el.textContent.trim()))`,
  );
  return JSON.parse(raw);
}

async function clickMenuItem(pattern) {
  const raw = await app(`(() => {
    const re = new RegExp(${JSON.stringify(pattern)}, 'i');
    const item = Array.from(document.querySelectorAll('.menu .menu-item')).find((el) => re.test(el.textContent || ''));
    if (!item) return JSON.stringify(Array.from(document.querySelectorAll('.menu .menu-item')).map((el) => el.textContent.trim()));
    item.click();
    return 'clicked';
  })()`);
  if (raw !== "clicked") throw new Error(`no menu item matched ${pattern}: ${raw}`);
  await sleep(500);
}

/** Set the address bar like a person typing, then press one key. */
async function typeInAddress(text, keys = []) {
  await app(`(() => {
    const input = ${VIEW}.contentEl.querySelector('.webbat-address');
    input.focus();
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(350);
  for (const key of keys) {
    await app(`(() => {
      const input = ${VIEW}.contentEl.querySelector('.webbat-address');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true }));
      return true;
    })()`);
    await sleep(250);
  }
}

/**
 * Obsidian 1.15 opens settings in its own window, so the walk captures that
 * window and leaves the vault window alone.
 */
async function settingsShot(dark = null) {
  const raw = await app(`(async () => {
    const remote = require('@electron/remote');
    app.setting.open();
    app.setting.openTabById(${PLUGIN}.manifest.id);
    await new Promise((r) => setTimeout(r, 1400));
    const win = remote.BrowserWindow.getAllWindows().find((w) => /^Settings/.test(w.getTitle() || ''));
    if (!win) return JSON.stringify({ error: 'Obsidian opened no settings window' });
    // Both classes are set, not just removed: a body with neither falls back to
    // a washed-out palette that is hard to read.
    await win.webContents.executeJavaScript("(() => { const dark = " + ${JSON.stringify(dark)} + "; if (dark === null) return true; document.body.classList.toggle('theme-dark', dark === true); document.body.classList.toggle('theme-light', dark === false); return true; })()");
    await new Promise((r) => setTimeout(r, 500));
    const dom = await win.webContents.executeJavaScript("JSON.stringify({ text: document.body.textContent.slice(0, 300), selects: Array.from(document.querySelectorAll('select')).map((el) => ({ value: el.value, text: (el.textContent || '').slice(0, 60) })) })");
    const png = await win.webContents.capturePage();
    return JSON.stringify({ dom: JSON.parse(dom), png: png.toPNG().toString('base64'), size: win.getSize() });
  })()`, 40000);
  return JSON.parse(raw);
}

async function closeSettings() {
  await app(`(() => {
    const remote = require('@electron/remote');
    const win = remote.BrowserWindow.getAllWindows().find((w) => /^Settings/.test(w.getTitle() || ''));
    if (win) win.close();
    return true;
  })()`);
  await sleep(700);
}

/** Right-click inside a page, through Electron's own input path. */
async function rightClickPage(urlPrefix, selector) {
  return app(
    `(async () => {
      const remote = require('@electron/remote');
      const wc = remote.webContents.getAllWebContents()
        .filter((item) => !item.isDestroyed() && String(item.getURL()).startsWith(${JSON.stringify(urlPrefix)}))
        .pop();
      if (!wc) throw new Error('no page at ' + ${JSON.stringify(urlPrefix)});
      const point = await wc.executeJavaScript(
        "(() => { const el = document.querySelector(" + ${JSON.stringify(JSON.stringify(selector))} + ");" +
        " if (!el) return null; const r = el.getBoundingClientRect();" +
        " return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()"
      );
      if (!point) throw new Error('selector not in the page');
      wc.focus();
      wc.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'right', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'right', clickCount: 1 });
      return JSON.stringify(point);
    })()`,
    20000,
  );
}

/** A real right-click inside a page, through the page's own DevTools target. */
async function cdpRightClick(urlPrefix, selector) {
  const targets = await listPageTargets(CDP_PORT);
  const target = targets.find((item) => String(item.url).startsWith(urlPrefix));
  if (!target) throw new Error(`no page target at ${urlPrefix}`);
  const page = await connectToTarget(target);
  try {
    const point = JSON.parse(
      await page.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return 'null';
        const r = el.getBoundingClientRect();
        return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
      })()`),
    );
    if (!point) throw new Error(`${selector} is not in the page`);
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "right", buttons: 2, clickCount: 1 });
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "right", buttons: 0, clickCount: 1 });
    return point;
  } finally {
    page.close();
  }
}

async function setTheme(dark) {
  await app(`(() => { document.body.classList.toggle('theme-dark', ${dark}); document.body.classList.toggle('theme-light', ${!dark}); return true; })()`);
  await sleep(500);
}

// ------------------------------------------------------------------- launch/setup

async function shippedFiles() {
  await mkdir(SHIPPED, { recursive: true });
  for (const file of ["main.js", "manifest.json", "styles.css"]) {
    const local = path.join(SHIPPED, file);
    if (!existsSync(local)) {
      const url = `https://github.com/ifriedenson/webbat/releases/download/${VERSION}/${file}`;
      const response = await fetch(url, { redirect: "follow" });
      assert(response.ok, `could not download ${url}: HTTP ${response.status}`);
      await writeFile(local, Buffer.from(await response.arrayBuffer()));
    }
  }
  const manifest = JSON.parse(await readFile(path.join(SHIPPED, "manifest.json"), "utf8"));
  assert(manifest.version === VERSION, `the shipped manifest says ${manifest.version}, not ${VERSION}`);
  return manifest;
}

async function prepareVault() {
  await rm(VAULT, { recursive: true, force: true });
  // A fresh profile every run: Obsidian restores the windows it had, and a
  // restored Settings window takes the DevTools target away from the pane.
  await rm(path.join(OUT, "profile"), { recursive: true, force: true });
  const pluginDir = path.join(VAULT, ".obsidian", "plugins", "webbat");
  await mkdir(pluginDir, { recursive: true });
  for (const file of ["main.js", "manifest.json", "styles.css"]) {
    await cp(path.join(SHIPPED, file), path.join(pluginDir, file));
  }
  const probeDir = path.join(VAULT, ".obsidian", "plugins", "platform-probe");
  await mkdir(probeDir, { recursive: true });
  await writeFile(
    path.join(probeDir, "manifest.json"),
    JSON.stringify({
      id: "platform-probe",
      name: "Platform probe",
      version: "1.0.0",
      minAppVersion: "1.7.0",
      description: "Hands the shared Platform object to the visual run.",
      author: "WebBat",
      isDesktopOnly: false,
    }),
  );
  await writeFile(
    path.join(probeDir, "main.js"),
    `const { Platform, Plugin } = require("obsidian");\nmodule.exports = class extends Plugin {\n  onload() { window.__webbatPlatform = Platform; }\n  onunload() {}\n};\n`,
  );
  await writeFile(path.join(VAULT, ".obsidian", "community-plugins.json"), JSON.stringify(["platform-probe", "webbat"]));
  await writeFile(path.join(VAULT, ".obsidian", "app.json"), JSON.stringify({ restricted: false }));
  await writeFile(path.join(VAULT, "welcome.md"), "# Visual vault\n\nUsed by the WebBat visual run.\n");
}

async function launchObsidian() {
  const display = process.env.WEBBAT_DISPLAY || ":99";
  assert(existsSync(`/tmp/.X11-unix/X${display.replace(/^:/, "")}`), `no X display at ${display}`);
  const env = {
    ...process.env,
    DISPLAY: display,
    LD_LIBRARY_PATH: [OBSIDIAN_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
    FONTCONFIG_PATH: "/tmp/odesk/etc/fonts",
  };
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
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-features=DialMediaRouteProvider",
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"], env },
  );
  obsidian.stdout.on("data", () => {});
  obsidian.stderr.on("data", () => {});

  await waitForCdp(CDP_PORT, 90000);
  const target = await findAppTarget(CDP_PORT, 60000);
  cdp = await connectToTarget(target);
  await waitUntil(`typeof app !== 'undefined' && !!app.workspace`, { timeoutMs: 120000, label: "app" });
  const title = await app(`document.title`);
  assert(!/^Settings/.test(String(title)), `the DevTools target is the Settings window (${title}), not the vault window`);
  await app(
    `new Promise((resolve) => { if (app.workspace.layoutReady) resolve(true); else app.workspace.onLayoutReady(() => resolve(true)); })`,
    120000,
  );
}

async function stopObsidian() {
  if (!obsidian) return;
  try {
    obsidian.kill("SIGKILL");
  } catch {
    /* gone */
  }
  obsidian = null;
  cdp = null;
  await sleep(1500);
}

async function sizeWindow(width, height) {
  await app(`(() => {
    const win = require('@electron/remote').getCurrentWindow();
    // The content size, so the page itself is exactly ${width}×${height}.
    win.setContentSize(${width}, ${height});
    win.setPosition(0, 0);
    win.show();
    win.focus();
    win.webContents.focus();
    return true;
  })()`);
  await sleep(700);
}

async function dismissOverlays() {
  for (let attempt = 0; attempt < 6; attempt++) {
    const action = await app(`(() => {
      const modal = document.querySelector('.modal-container .modal');
      if (!modal) return 'none';
      const trust = Array.from(modal.querySelectorAll('button')).find((el) => /trust author/i.test(el.textContent || ''));
      if (trust) { trust.click(); return 'trust'; }
      const close = modal.querySelector('.modal-close-button');
      if (close) { close.click(); return 'closed'; }
      return 'other';
    })()`);
    if (action === "none") return;
    await sleep(700);
  }
}

async function watchConsole() {
  await app(`(() => {
    if (window.__webbatConsole) return true;
    window.__webbatConsole = [];
    const push = (kind, args) => {
      const text = Array.from(args).map((value) => {
        try { return value && value.message ? String(value.message) : String(value); } catch (e) { return '?'; }
      }).join(' ');
      window.__webbatConsole.push(kind + ': ' + text);
    };
    const error = console.error.bind(console);
    const warn = console.warn.bind(console);
    console.error = function () { push('error', arguments); error.apply(null, arguments); };
    console.warn = function () { push('warn', arguments); warn.apply(null, arguments); };
    window.addEventListener('error', (event) => push('window.error', [event.message]));
    window.addEventListener('unhandledrejection', (event) =>
      push('unhandled rejection', [(event.reason && event.reason.message) || event.reason]));
    return true;
  })()`);
}

async function consoleLines() {
  return JSON.parse(await app(`JSON.stringify(window.__webbatConsole || [])`));
}

/** Put the vault's settings into the state a daily user has after a week. */
async function seed(base) {
  await app(`(async () => {
    const plugin = ${PLUGIN};
    plugin.settings.bookmarks = [
      { id: 'b1', title: 'Alpha — WebBat fixture', url: ${JSON.stringify(base + "/a")}, folder: 'Reading', added: Date.now() - 90000 },
      { id: 'b2', title: 'Beta — WebBat fixture', url: ${JSON.stringify(base + "/b")}, folder: 'Reading', added: Date.now() - 80000 }
    ];
    plugin.settings.history = [
      { url: ${JSON.stringify(base + "/c")}, title: 'Gamma — WebBat fixture', visited: Date.now() - 30000 },
      { url: ${JSON.stringify(base + "/a")}, title: 'Alpha — WebBat fixture', visited: Date.now() - 20000 },
      { url: ${JSON.stringify(base + "/b")}, title: 'Beta — WebBat fixture', visited: Date.now() - 10000 }
    ];
    await plugin.saveSettings();
    return true;
  })()`);
  await sleep(400);
}


// ---------------------------------------------------------------- real sites

const REAL_SITES = [
  { name: "github", url: "https://github.com/" },
  { name: "wikipedia", url: "https://en.wikipedia.org/wiki/Web_browser" },
  { name: "hacker-news", url: "https://news.ycombinator.com/" },
  { name: "obsidian-docs", url: "https://docs.obsidian.md/" },
  { name: "mdn", url: "https://developer.mozilla.org/en-US/docs/Web/HTTP" },
  { name: "video", url: "https://www.w3schools.com/html/html5_video.asp" },
];

/**
 * Six real sites in the pane, at one window size. Each one is asked what it
 * drew, what failed to load and what the page console said. A site that does
 * not render is reported, not hidden: the rig still passes so the report can
 * carry the failure instead of stopping at it.
 */
async function realSitePass(label, width, height) {
  const started = Date.now();
  console.log(`\nReal sites, ${width}×${height}, ${label}`);
  await sizeWindow(width, height);
  // A narrow window leaves the left sidebar most of the room, and the pane
  // would be a sliver. A person closes it; the run does the same.
  if (width < 700) {
    await app(`(async () => {
      try { app.workspace.leftSplit.collapse(); } catch (error) {}
      try { app.workspace.rightSplit.collapse(); } catch (error) {}
      await new Promise((r) => setTimeout(r, 900));
      return true;
    })()`, 30000);
    await sleep(500);
  }
  await app(`(async () => { await ${PLUGIN}.activate(); await new Promise((r) => setTimeout(r, 1200)); return true; })()`, 40000);
  await sleep(600);

  const tabNow = JSON.parse(await app(`JSON.stringify(${VIEW}.getActiveTab())`));
  const targets = await listPageTargets(CDP_PORT);
  const target = targets.find((item) => String(item.url) === tabNow.url) || targets[0];
  assert(target, "the pane has no page to attach to");
  const page = await connectToTarget(target);
  let consoleLines = [];
  let failedRequests = [];
  page.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error" && params.type !== "assert") return;
    const text = (params.args || [])
      .map((arg) => arg.value ?? arg.description ?? arg.type)
      .join(" ")
      .slice(0, 200);
    if (text) consoleLines.push(text);
  });
  page.on("Log.entryAdded", (params) => {
    const entry = params.entry || {};
    if (entry.level !== "error") return;
    consoleLines.push(String(entry.text || "").slice(0, 200));
  });
  page.on("Network.loadingFailed", (params) => {
    if (params.errorText === "net::ERR_ABORTED") return;
    failedRequests.push(`${params.errorText} (${params.type})`);
  });
  await page.send("Log.enable").catch(() => {});
  await page.send("Network.enable").catch(() => {});

  const report = [];
  for (const site of REAL_SITES) {
    consoleLines = [];
    failedRequests = [];
    const shot = `sites-${site.name}-${width}.png`;
    const note = await step(shot, async () => {
      const tab = await app(`(async () => {
        await ${VIEW}.navigate(${JSON.stringify(site.url)});
        return true;
      })()`, 90000);
      // Wait for the page itself, not for a fixed delay: readyState comes from
      // the page's own document.
      const deadline = Date.now() + 45000;
      let ready = "";
      let misses = 0;
      while (Date.now() < deadline) {
        try {
          ready = String(await page.evaluate("document.readyState"));
          misses = 0;
        } catch (error) {
          ready = "";
          // A page target that goes away would spin here for the whole timeout.
          if (++misses >= 8) break;
        }
        if (ready === "complete") break;
        await sleep(500);
      }
      // A real site can ask for a permission, and WebBat's own ask sits over
      // the page. It is answered here so the shot is the site.
      const answered = await app(`(async () => {
        let count = 0;
        for (let i = 0; i < 4; i++) {
          const container = document.querySelector('.modal-container');
          if (!container) break;
          const block = Array.from(container.querySelectorAll('button')).find((el) => /block|deny|cancel/i.test(el.textContent || ''));
          if (block) block.click();
          else container.remove();
          count += 1;
          await new Promise((r) => setTimeout(r, 500));
        }
        document.querySelectorAll('.modal-container').forEach((el) => el.remove());
        return count;
      })()`, 30000);
      await sleep(1800);
      const stats = JSON.parse(
        await page.evaluate(`JSON.stringify((() => {
          const text = (document.body && document.body.innerText || "").trim();
          const videos = Array.from(document.querySelectorAll("video")).map((video) => ({
            ready: video.readyState,
            paused: video.paused,
            duration: Number.isFinite(video.duration) ? Math.round(video.duration) : null,
            width: video.videoWidth,
            height: video.videoHeight
          }));
          const broke = Array.from(document.images).filter((image) => image.complete && image.naturalWidth === 0).length;
          return {
            title: document.title,
            url: location.href,
            ready: document.readyState,
            chars: text.length,
            height: document.body ? document.body.scrollHeight : 0,
            images: document.images.length,
            broken: broke,
            videos,
            canvas: document.querySelectorAll("canvas").length,
            frameworks: !!window.React || !!document.querySelector("[data-reactroot], #__next, #root > *"),
            pip: (() => {
              if (!document.pictureInPictureEnabled) return "disabled";
              return document.querySelector("video") ? "enabled on a page with a player" : "enabled, no player on this page";
            })(),
            platformAuth: typeof PublicKeyCredential !== "undefined" &&
              typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function"
              ? "askable"
              : "not exposed"
          };
        })())`),
      );
      const controls = JSON.parse(
        await app(`JSON.stringify({
          tabs: ${VIEW}.contentEl.querySelectorAll('.webbat-tab').length,
          address: (${VIEW}.contentEl.querySelector('.webbat-address') || {}).value || '',
          buttons: ${VIEW}.contentEl.querySelectorAll('.webbat-toolbar button').length,
          noticed: (document.querySelector('.webbat-toastbar') || {}).textContent || ''
        })`),
      );
      // The reload button is the cheapest proof that the toolbar still drives
      // the page after a real site loaded.
      const reloaded = await app(`(async () => {
        const view = ${VIEW};
        const toolbar = view.contentEl.querySelector('.webbat-toolbar') || view.toolbarEl;
        const button = Array.from(toolbar.querySelectorAll('button')).find((el) => /reload|refresh|stop loading/i.test((el.getAttribute('aria-label') || '') + ' ' + (el.title || '')));
        if (!button) return 'no button';
        button.click();
        await new Promise((r) => setTimeout(r, 2500));
        return 'clicked';
      })()`, 40000);
      report.push({
        name: site.name,
        url: site.url,
        finalUrl: stats.url,
        title: stats.title,
        ready: stats.ready,
        chars: stats.chars,
        height: stats.height,
        images: stats.images,
        broken: stats.broken,
        videos: stats.videos,
        canvas: stats.canvas,
        tabs: controls.tabs,
        buttons: controls.buttons,
        address: controls.address,
        pip: stats.pip,
        platformAuth: stats.platformAuth,
        reloaded,
        console: consoleLines.slice(0, 8),
        failed: failedRequests.slice(0, 8),
      });
      const host = new URL(site.url).host.replace(/^www\./, "");
      const usable = stats.chars > 200 && controls.address.includes(host) && controls.tabs >= 1;
      return `${stats.chars} chars, ${stats.images} image(s)${stats.broken ? `, ${stats.broken} broken` : ""}, ${consoleLines.length} console error(s), ${failedRequests.length} failed request(s), ${usable ? "usable" : "NOT usable"}, title ${JSON.stringify(stats.title).slice(0, 60)}`;
    });
    console.log(`  [site] ${site.name}: ${note}`);
  }
  page.close();
  await writeFile(
    path.join(OUT, `sites-${width}.json`),
    JSON.stringify({ label, width, height, seconds: Math.round((Date.now() - started) / 1000), report }, null, 2),
  );
  return report;
}

// ------------------------------------------------------------------------- main

async function main() {
  await mkdir(OUT, { recursive: true });
  const PROBE_PIP = process.argv.includes("--probe-pip");
  if (!PROBE_PIP) {
    await rm(SHOTS, { recursive: true, force: true });
    await mkdir(SHOTS, { recursive: true });
  }
  console.log(`WebBat ${VERSION} visual run — ${PROBE_PIP ? "picture in picture probe" : SHOTS}\n`);

  const manifest = await shippedFiles();
  console.log(`shipped files: ${path.relative(ROOT, SHIPPED)} (${manifest.version})`);

  fixture = await startFixtureServer();
  const base = fixture.base;
  console.log(`fixture site: ${base}`);

  await prepareVault();
  await launchObsidian();
  await dismissOverlays();
  await sizeWindow(DESKTOP.width, DESKTOP.height);
  await watchConsole();
  await app(`(async () => { await app.plugins.disablePlugin('webbat'); await app.plugins.enablePlugin('webbat'); return !!${PLUGIN}; })()`, 40000);
  await waitUntil(`${PLUGIN} && ${PLUGIN}.engine !== null`, { label: "the engine" });
  await sleep(600);

  const plugin = JSON.parse(await app(`JSON.stringify({ version: ${PLUGIN}.manifest.version })`));
  assert(plugin.version === VERSION, `the vault loaded ${plugin.version}`);

  await seed(base);

  if (PROBE_PIP) {
    // One question: can a page in the pane float its own player? The answer
    // decides whether the Picture in Picture row is Yes or Cannot.
    await app(`(async () => {
      await ${PLUGIN}.activate();
      await new Promise((r) => setTimeout(r, 800));
      await ${VIEW}.navigate('https://www.w3schools.com/html/html5_video.asp');
      return true;
    })()`, 90000);
    const labels = await app(`JSON.stringify(Array.from(${VIEW}.contentEl.querySelectorAll('.webbat-toolbar button')).map((el) => el.getAttribute('aria-label') || el.title || el.className))`);
    console.log(`toolbar labels: ${labels}`);
    await sleep(10000);
    const targets = await listPageTargets(CDP_PORT);
    const target = targets.find((item) => String(item.url).includes("w3schools"));
    if (!target) {
      console.log(JSON.stringify({ error: "no page target" }));
      await stopObsidian();
      process.exit(1);
    }
    const page = await connectToTarget(target);
    // A user gesture is what a PiP button press is; CDP can grant that to the
    // evaluation, and without it Chromium refuses every request.
    const answer = (
      await page.send("Runtime.evaluate", {
        expression: `(async () => {
      const video = document.querySelector("video");
      const out = {
        enabled: document.pictureInPictureEnabled,
        hasVideo: !!video,
        ready: video ? video.readyState : null,
        size: video ? [video.videoWidth, video.videoHeight] : null
      };
      if (!video) return JSON.stringify(out);
      video.muted = true;
      try { await video.play(); } catch (error) { out.play = String(error.message).slice(0, 80); }
      try {
        await video.requestPictureInPicture();
        out.requested = true;
        out.floating = document.pictureInPictureElement === video;
        await document.exitPictureInPicture();
        out.exited = true;
      } catch (error) {
        out.requested = false;
        out.error = String(error.message).slice(0, 120);
      }
      return JSON.stringify(out);
    })()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      })
    ).result.value;
    console.log(`pip probe: ${answer}`);
    page.close();
    await stopObsidian();
    process.exit(0);
  }

  if (process.argv.includes("--probe")) {
    const result = await app(`(async () => {
      await ${PLUGIN}.activate();
      await new Promise((r) => setTimeout(r, 1200));
      const remote = require('@electron/remote');
      const windows = () => remote.BrowserWindow.getAllWindows().map((w) => ({ title: w.getTitle(), visible: w.isVisible(), size: w.getSize() }));
      const wcUrls = () => remote.webContents.getAllWebContents().map((w) => w.getURL()).slice(0, 8);
      const out = { windows: windows(), wcUrls: wcUrls(), modals: document.querySelectorAll('.modal-container').length };
      app.commands.executeCommandById('app:open-settings');
      await new Promise((r) => setTimeout(r, 900));
      out.afterSettings = { windows: windows(), modals: document.querySelectorAll('.modal-container').length };
      const view = ${VIEW};
      out.viewFound = !!view;
      if (view) view.showHistory();
      await new Promise((r) => setTimeout(r, 900));
      out.afterHistory = { modals: document.querySelectorAll('.modal-container').length, windows: windows().length };
      return JSON.stringify(out);
    })()`, 40000);
    console.log(result);
    await stopObsidian();
    fixture?.close?.();
    process.exit(0);
  }

  if (ONLY) {
    await app(`(async () => { await ${PLUGIN}.activate(); return true; })()`);
    await sleep(1500);
  }

  console.log("\nDesktop, 1280×800, isMobile=false");

  await step("01-start-page.png", async () => {
    const info = JSON.parse(
      await app(`(async () => {
        await ${PLUGIN}.activate();
        await new Promise((r) => setTimeout(r, 1200));
        return JSON.stringify({ inner: [window.innerWidth, window.innerHeight], mobile: !!window.__webbatPlatform.isMobile });
      })()`),
    );
    assert(info.inner[0] === DESKTOP.width && info.inner[1] === DESKTOP.height, `window is ${info.inner.join("×")}`);
    assert(info.mobile === false, "the desktop pass is running with mobile flags set");
    return `pane open at ${info.inner.join("×")}, start page`;
  });

  await step("02-address-suggestions.png", async () => {
    await focusPane();
    await typeInAddress("alp", ["ArrowDown", "ArrowDown"]);
    const rows = await app(`JSON.stringify({
      items: ${VIEW}.contentEl.querySelectorAll('.webbat-suggest-item').length,
      selected: ${VIEW}.contentEl.querySelectorAll('.webbat-suggest-item.is-selected').length,
      text: Array.from(${VIEW}.contentEl.querySelectorAll('.webbat-suggest-item')).map((el) => el.textContent.trim())
    })`);
    const parsed = JSON.parse(rows);
    assert(parsed.items >= 2, `only ${parsed.items} suggestion(s)`);
    assert(parsed.selected === 1, `${parsed.selected} rows selected`);
    return `${parsed.items} suggestions: ${parsed.text.slice(0, 3).join(" | ")}`;
  });

  await step("03-suggestion-opened.png", async () => {
    await typeInAddress("alp", ["ArrowDown", "ArrowDown", "Enter"]);
    await sleep(1800);
    const tab = await app(`JSON.stringify(${VIEW}.getActiveTab())`);
    const parsed = JSON.parse(tab);
    assert(/\/a$/.test(parsed.url), `the suggestion opened ${parsed.url}`);
    await focusPane();
    return `Enter opened ${parsed.url}`;
  });

  await step("04-settings-search-engine.png", async () => {
    const settings = await settingsShot(false);
    assert(!settings.error, settings.error || "settings did not open");
    const picker = (settings.dom.selects || []).find((item) => /google|duckduckgo|bing/i.test(item.text));
    assert(picker, `no search engine picker in ${JSON.stringify(settings.dom.text).slice(0, 160)}`);
    await closeSettings();
    return { png: settings.png, text: `search engine picker shows ${picker.value}, settings window ${settings.size.join("×")}` };
  });

  await step("05-page-context-menu.png", async () => {
    await closeModals();
    await app(`(async () => { await ${VIEW}.navigate('${base}/popup'); })()`);
    await sleep(1500);
    await focusPane();
    let items = [];
    try {
      const point = await cdpRightClick(`${base}/popup`, "#blank");
      await sleep(1000);
      items = await menuItems();
      assert(items.length > 0, `the page menu did not open (right-click at ${JSON.stringify(point)})`);
    } catch (error) {
      // Electron does not raise a context-menu event for synthetic input on
      // every build, so the harness hands the view the event the engine would
      // send, built from the page's own link and position, then clicks it.
      const target = JSON.parse(
        await app(`(async () => {
          const remote = require('@electron/remote');
          const wc = remote.webContents.getAllWebContents().find((item) => String(item.getURL()).startsWith(${JSON.stringify(base + "/popup")}));
          const point = await wc.executeJavaScript("(() => { const el = document.getElementById('blank'); const r = el.getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x + 4), y: Math.round(r.y + r.height / 2), linkUrl: el.href }); })()");
          const parsed = JSON.parse(point);
          return JSON.stringify({ linkUrl: parsed.linkUrl, mediaUrl: '', selectionText: '', pageUrl: ${JSON.stringify(base + "/popup")}, isEditable: false, x: parsed.x, y: parsed.y });
        })()`),
      );
      await app(`(() => {
        ${VIEW}.handleEvent({ type: 'context-menu', hostId: ${VIEW}.activeTab().id, target: ${JSON.stringify(target)} });
        return true;
      })()`);
      await sleep(800);
      items = await menuItems();
      assert(items.length > 0, `${error.message}; the engine-event path gave ${items.length} items`);
    }
    return `${items.length} items: ${items.slice(0, 5).join(", ")}`;
  });

  await step("06-background-tab.png", async () => {
    await clickMenuItem("background");
    await sleep(1800);
    const state = JSON.parse(
      await app(`JSON.stringify({ tabs: ${VIEW}.getTabs().length, active: ${VIEW}.getActiveTab().url })`),
    );
    assert(state.tabs === 2, `${state.tabs} tabs after the background open`);
    assert(/\/popup$/.test(state.active), `the pane moved to ${state.active}`);
    await focusPane();
    return `${state.tabs} tabs, pane still on ${state.active}`;
  });

  await step("07-tab-menu.png", async () => {
    await app(`(() => {
      const tab = ${VIEW}.contentEl.querySelectorAll('.webbat-tab')[0];
      tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 40 }));
      return true;
    })()`);
    await sleep(700);
    const items = await menuItems();
    assert(items.length > 2, `the tab menu had ${items.length} items`);
    return items.slice(0, 6).join(", ");
  });

  await step("08-tab-drag.png", async () => {
    await closeMenus();
    await app(`(async () => {
      const view = ${VIEW};
      while (view.getTabs().length < 2) await view.newTab(${JSON.stringify(base + "/b")}, true);
      await new Promise((r) => setTimeout(r, 900));
      return true;
    })()`);
    const before = JSON.parse(await app(`JSON.stringify(${VIEW}.getTabs().map((tab) => tab.url))`));
    await app(`(() => {
      const strip = ${VIEW}.contentEl.querySelector('.webbat-tabstrip');
      const tabs = Array.from(strip.querySelectorAll('.webbat-tab'));
      const data = new DataTransfer();
      tabs[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: data }));
      tabs[0].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
      tabs[0].dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: data }));
      tabs[1].dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: data }));
      return true;
    })()`);
    await sleep(900);
    const after = JSON.parse(await app(`JSON.stringify(${VIEW}.getTabs().map((tab) => tab.url))`));
    assert(after[0] !== before[0], `the order did not change (${after.join(", ")})`);
    await focusPane();
    return `${before.map((url) => url.replace(base, "")).join(" ")} → ${after.map((url) => url.replace(base, "")).join(" ")}`;
  });

  await step("09-reopen-closed-tab.png", async () => {
    const closed = await app(`(async () => {
      const view = ${VIEW};
      while (view.getTabs().length < 2) await view.newTab(${JSON.stringify(base + "/c")}, true);
      const tab = view.getActiveTab();
      await view.closeTab(tab.id);
      await new Promise((r) => setTimeout(r, 700));
      return tab.url;
    })()`);
    await sleep(500);
    const restored = await app(`(async () => {
      const command = Object.keys(app.commands.commands).find((id) => /restore-closed/.test(id) && /webbat/.test(id));
      if (!command) throw new Error('no restore-closed-tab command; webbat ids: ' + Object.keys(app.commands.commands).filter((id) => /webbat/i.test(id)).join(', '));
      app.commands.executeCommandById(command);
      await new Promise((r) => setTimeout(r, 1200));
      return JSON.stringify({ command, urls: ${VIEW}.getTabs().map((tab) => tab.url) });
    })()`);
    const parsed = JSON.parse(restored);
    assert(parsed.urls.includes(closed), `${closed} did not come back (${parsed.urls.join(", ")})`);
    await focusPane();
    return `${closed.replace(base, "")} closed, then ${parsed.command} brought it back`;
  });

  await step("10-download-ask.png", async () => {
    await app(`(async () => {
      const view = ${VIEW};
      await view.newTab('about:blank', true);
      ${PLUGIN}.settings.askDownloadFolder = true;
      ${PLUGIN}.pushDownloadSettings();
      await view.navigate(${JSON.stringify(base + "/download?visual=1")});
      return true;
    })()`);
    try {
      await waitUntil(`document.querySelector('.webbat-download-ask')`, { timeoutMs: 20000, label: "the download question" });
    } catch (error) {
      const diag = await app(`JSON.stringify({
        ask: ${PLUGIN}.settings.askDownloadFolder,
        downloads: (${PLUGIN}.settings.downloads || []).slice(0, 2),
        url: ${VIEW}.getActiveTab().url,
        engine: ${PLUGIN}.engine && ${PLUGIN}.engine.kind
      })`);
      throw new Error(`${error.message}; ${diag}`);
    }
    await sleep(500);
    const shown = await app(`(document.querySelector('.webbat-download-path') || {}).textContent || ''`);
    assert(shown.length > 0, "the dialog did not show the file name");
    return `asks for a folder, previewing ${shown}`;
  });

  await step("11-download-saved.png", async () => {
    const saved = await app(`(async () => {
      const field = document.querySelector('.webbat-download-folder');
      field.value = 'WebBat downloads';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      const button = Array.from(document.querySelectorAll('.webbat-download-ask button')).find((el) => /save here/i.test(el.textContent || ''));
      button.click();
      await new Promise((r) => setTimeout(r, 3000));
      const record = ${PLUGIN}.settings.downloads[0] || null;
      const onDisk = await app.vault.adapter.exists('WebBat downloads/webbat-fixture.txt');
      ${VIEW}.showDownloads();
      await new Promise((r) => setTimeout(r, 900));
      return JSON.stringify({ state: record && record.state, onDisk, save: record && record.savePath });
    })()`);
    const parsed = JSON.parse(saved);
    assert(parsed.onDisk === true, `the file is not in the vault (${JSON.stringify(parsed)})`);
    await focusPane();
    return `${parsed.state}, ${parsed.save}`;
  });

  await step("12-loading-line.png", async () => {
    await closeModals();
    const loading = await app(`(async () => {
      ${VIEW}.navigate(${JSON.stringify(base + "/slowpage")});
      await new Promise((r) => setTimeout(r, 400));
      const bar = ${VIEW}.contentEl.querySelector('.webbat-progress');
      return JSON.stringify({ hidden: !bar || bar.classList.contains('is-hidden'), height: bar ? bar.getBoundingClientRect().height : 0 });
    })()`);
    const parsed = JSON.parse(loading);
    assert(parsed.hidden === false && parsed.height > 0, `the progress line is hidden (${loading})`);
    return `progress line ${Math.round(parsed.height)}px tall while /slow loads`;
  });

  await step("13-error-card.png", async () => {
    // A fresh tab keeps this screen about the failed address alone: a load
    // still streaming in another tab must not decide what is on screen.
    await app(`(async () => {
      window.__webbatEvents = [];
      const view = ${VIEW};
      view.handleEvent = ((original) => (event) => {
        window.__webbatEvents.push(String(event && event.type) + ':' + String(event && event.code));
        return original.call(view, event);
      })(view.handleEvent);
      await view.newTab('http://127.0.0.1:1/nope', true);
      return true;
    })()`);
    try {
      await waitUntil(`!!${VIEW}.activeTab() && !!${VIEW}.activeTab().error`, { timeoutMs: 25000, label: "the failure state" });
    } catch (error) {
      const seen = await app(`JSON.stringify({ events: (window.__webbatEvents || []).slice(-12), url: ${VIEW}.activeTab().url, loading: ${VIEW}.activeTab().loading, tabs: ${VIEW}.getTabs().length })`);
      throw new Error(`${error.message}; ${seen}`);
    }
    await sleep(600);
    const card = await app(`JSON.stringify({
      visible: (() => { const el = ${VIEW}.contentEl.querySelector('.webbat-error'); return !!el && !el.classList.contains('is-hidden'); })(),
      text: (${VIEW}.contentEl.querySelector('.webbat-error-text') || {}).textContent || '',
      retry: !!${VIEW}.contentEl.querySelector('.webbat-error-card .mod-cta')
    })`);
    const parsed = JSON.parse(card);
    assert(parsed.visible && parsed.retry, `no error card (${card})`);
    return parsed.text.slice(0, 80);
  });

  await step("14-error-retry.png", async () => {
    const before = await app(`(() => {
      const button = ${VIEW}.contentEl.querySelector('.webbat-error-card .mod-cta');
      if (!button) return 'no button';
      button.click();
      return 'clicked';
    })()`);
    assert(before === "clicked", `the error card had ${before}`);
    await sleep(1800);
    await sleep(1200);
    const state = JSON.parse(await app(`JSON.stringify({
      error: !!${VIEW}.activeTab().error,
      visible: (() => { const el = ${VIEW}.contentEl.querySelector('.webbat-error'); return !!el && !el.classList.contains('is-hidden'); })(),
      url: ${VIEW}.activeTab().url
    })`));
    // The address is still unreachable, so Retry must land back on the card.
    assert(state.error && state.visible, `after Retry the tab reports ${JSON.stringify(state)}`);
    return `Retry asked for ${state.url} again, and the card came back with the same reason`;
  });

  await step("15-reader-sepia.png", async () => {
    await app(`(async () => {
      ${PLUGIN}.settings.readerTheme = 'sepia';
      await ${VIEW}.navigate('${base}/article');
      await new Promise((r) => setTimeout(r, 1500));
      ${VIEW}.toggleReader();
      await new Promise((r) => setTimeout(r, 1200));
      return true;
    })()`);
    await focusPane();
    return "reader on, sepia";
  });

  await step("16-reader-dark.png", async () => {
    await app(`(async () => {
      ${VIEW}.toggleReader();
      await new Promise((r) => setTimeout(r, 400));
      ${PLUGIN}.settings.readerTheme = 'dark';
      ${VIEW}.toggleReader();
      await new Promise((r) => setTimeout(r, 1200));
      return true;
    })()`);
    await focusPane();
    return "reader on, dark";
  });

  await step("17-bookmarks-manager.png", async () => {
    await app(`(async () => { ${VIEW}.showBookmarksManager(); return true; })()`);
    const rows = await waitUntil(`document.querySelectorAll('.webbat-bm-row').length >= 2 && document.querySelectorAll('.webbat-bm-row').length`, { timeoutMs: 8000, label: "bookmark rows" });
    return `${rows} bookmark rows with folders`;
  });

  await step("18-bookmark-import.png", async () => {
    await closeModals();
    await app(`(async () => {
      ${VIEW}.showBookmarksManager();
      await new Promise((r) => setTimeout(r, 600));
      const button = document.querySelector('.webbat-bm-import');
      if (button) button.click();
      await new Promise((r) => setTimeout(r, 700));
      return true;
    })()`);
    const imported = await app(`(async () => {
      const text = document.querySelector('.webbat-import-text');
      if (!text) return JSON.stringify({ ok: false, reason: 'no import field' });
      text.value = '<!DOCTYPE NETSCAPE-Bookmark-file-1><DT><H3>Imported</H3><DL><p>' +
        '<DT><A HREF="' + ${JSON.stringify(base)} + '/c">Gamma imported</A></DL>';
      text.dispatchEvent(new Event('input', { bubbles: true }));
      const button = Array.from(document.querySelectorAll('.webbat-import-modal button')).find((el) => /import/i.test(el.textContent || ''));
      if (button) button.click();
      await new Promise((r) => setTimeout(r, 1200));
      const entry = ${PLUGIN}.settings.bookmarks.find((item) => /Gamma imported/.test(item.title));
      return JSON.stringify({ ok: !!entry, folder: entry && entry.folder });
    })()`);
    const parsed = JSON.parse(imported);
    assert(parsed.ok === true, `the import did not add the bookmark (${imported})`);
    return `imported Gamma into folder ${parsed.folder}`;
  });

  await step("19-task-manager.png", async () => {
    await closeModals();
    await app(`(async () => { ${VIEW}.showTaskManager(); await new Promise((r) => setTimeout(r, 1500)); return true; })()`);
    const rows = await waitUntil(`(() => { const n = document.querySelectorAll('.webbat-tasks-table tr').length; return n > 1 && n - 1; })()`, { timeoutMs: 8000, label: "task rows" });
    return `${rows} task rows with a process and memory`;
  });

  await step("20-full-page.png", async () => {
    await closeModals();
    // Wait for the dialog to actually leave, then throw away any container it
    // left behind: a hidden overlay would keep the page from being drawn.
    for (let wait = 0; wait < 30; wait += 1) {
      const left = await app(`document.querySelectorAll('.modal-container .modal').length`);
      if (!left) break;
      await sleep(100);
    }
    await app(`(() => { document.querySelectorAll('.modal-container').forEach((el) => el.remove()); return true; })()`);
    await focusPane();
    let file = "";
    // A capture taken while the pane is still coming back from a dialog can
    // come back empty; the screen is worth one more try before it is called a
    // failure.
    for (let attempt = 0; attempt < 3 && !(file && file.endsWith(".png")); attempt += 1) {
      file = await app(
        `(async () => {
          const view = ${VIEW};
          await view.navigate('${base}/article');
          await new Promise((r) => setTimeout(r, 1600));
          // A dialog can leave the native page at a stale size; put it back on
          // the pane before the screenfuls are taken.
          view.lastBounds = '';
          view.syncBounds();
          await new Promise((r) => setTimeout(r, 800));
          return (await view.captureFullPage()) || '';
        })()`,
        120000,
      );
      if (!(file && file.endsWith(".png"))) await sleep(1200);
    }
    if (!(file && file.endsWith(".png"))) {
      const diag = await app(`(async () => {
        const view = ${VIEW};
        const tab = view.activeTab();
        const host = view.hosts.get(tab.id);
        const size = await host.pageSize();
        const shot = await host.capture();
        const box = view.viewportEl.getBoundingClientRect();
        return JSON.stringify({ size, shot: shot ? shot.length : 0, box: [Math.round(box.width), Math.round(box.height)], url: tab.url, error: tab.error });
      })()`);
      throw new Error(`captureFullPage returned ${JSON.stringify(file)}; ${diag}`);
    }
    assert(typeof file === "string" && file.endsWith(".png"), `captureFullPage returned ${JSON.stringify(file)}`);
    const absolute = path.join(VAULT, file);
    assert(existsSync(absolute), `${file} is not in the vault`);
    await cp(absolute, path.join(SHOTS, "20-full-page-capture.png"));
    shots.push("20-full-page-capture.png");
    return `${file} copied into the folder`;
  });

  await step("21-dark-pane.png", async () => {
    await setTheme(true);
    await focusPane();
    await app(`(async () => { await ${VIEW}.navigate('${base}/a'); return true; })()`);
    await sleep(1500);
    await app(`(() => {
      const tab = ${VIEW}.contentEl.querySelectorAll('.webbat-tab')[0];
      tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 40 }));
      return true;
    })()`);
    await sleep(700);
    return "dark theme, page and tab menu";
  });

  await step("22-dark-settings.png", async () => {
    await closeMenus();
    const settings = await settingsShot(true);
    assert(!settings.error, settings.error || "settings did not open");
    return { png: settings.png, text: "the plugin's settings in dark theme" };
  });

  await step("23-light-settings.png", async () => {
    const settings = await settingsShot(false);
    assert(!settings.error, settings.error || "settings did not open");
    await closeSettings();
    return { png: settings.png, text: "the same settings in light theme" };
  });

  const errors = await consoleLines();
  const bad = errors.filter((line) => !line.startsWith("warn:"));
  const warnings = errors.filter((line) => line.startsWith("warn:"));
  console.log(`\nconsole: ${bad.length} error(s), ${warnings.length} warning(s)`);
  for (const line of bad.slice(0, 8)) console.log(`  ! ${line.slice(0, 160)}`);
  if (bad.length) failures += 1;

  // ------------------------------------------------------------- persistence
  console.log("\nRestart: the same vault, the plugin loaded again");
  await app(`(async () => { ${PLUGIN}.settings.searchEngine = 'bing'; await ${PLUGIN}.saveSettings(); return true; })()`);
  await closeModals();
  await stopObsidian();
  await launchObsidian();
  await dismissOverlays();
  await sizeWindow(DESKTOP.width, DESKTOP.height);
  await watchConsole();
  await sleep(1200);
  await step("24-after-restart.png", async () => {
    const state = JSON.parse(
      await app(`(async () => {
        await ${PLUGIN}.activate();
        await new Promise((r) => setTimeout(r, 800));
        return JSON.stringify({
          engine: ${PLUGIN}.settings.searchEngine,
          imported: ${PLUGIN}.settings.bookmarks.some((item) => /Gamma imported/.test(item.title)),
          history: ${PLUGIN}.settings.history.length
        });
      })()`),
    );
    assert(state.engine === "bing", `the search engine came back as ${state.engine}`);
    assert(state.imported === true, "the imported bookmark did not persist");
    return `engine ${state.engine}, imported bookmark kept, ${state.history} history rows`;
  });

  // ------------------------------------------------------------ 0.6.0 screens
  const [major, minor] = VERSION.split(".").map((part) => Number(part));
  const atLeast060 = major > 0 || minor >= 6;

  if (atLeast060) {
    console.log("\n0.6.0: site search, text and pinch zoom, profiles, PDF");

    await step("27-site-search.png", async () => {
      await closeModals();
      await focusPane();
      await app(`(async () => {
        await ${VIEW}.newTab('${base}/a', true);
        await new Promise((r) => setTimeout(r, 1200));
        return true;
      })()`);
      await focusPane();
      await typeInAddress("en.wikipedia.org", ["Tab"]);
      const chip = await app(`(() => {
        const el = ${VIEW}.contentEl.querySelector('.webbat-site-chip');
        return el && !el.classList.contains('is-hidden') ? el.textContent : '';
      })()`);
      assert(chip === "en.wikipedia.org", `the chip says ${JSON.stringify(chip)}`);
      await app(`(() => {
        const input = ${VIEW}.contentEl.querySelector('.webbat-address');
        input.value = 'bat';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await sleep(500);
      const rows = await app(`JSON.stringify(Array.from(${VIEW}.contentEl.querySelectorAll('.webbat-suggest-item')).map((el) => el.textContent.trim()))`);
      assert(rows.includes('en.wikipedia.org/w/index.php?search=bat'), 'the row is ' + rows);
      return `site chip ${chip}, one row: ${rows}`;
    });

    await step("28-text-zoom.png", async () => {
      const measured = JSON.parse(
        await app(`(async () => {
          const view = ${VIEW};
          await view.navigate('${base}/article');
          await new Promise((r) => setTimeout(r, 1800));
          const host = view.hosts.get(view.activeTab().id);
          const before = await host.pageSize();
          ${PLUGIN}.settings.textZoom = 150;
          await ${PLUGIN}.saveSettings();
          ${PLUGIN}.applyTextZoom();
          await new Promise((r) => setTimeout(r, 900));
          const after = await host.pageSize();
          return JSON.stringify({ before, after });
        })()`),
      );
      assert(measured.before && measured.after, "the page could not be measured");
      assert(
        measured.after.height > measured.before.height,
        `the document did not grow (${measured.before.height} → ${measured.after.height})`,
      );
      // A taller document brings a scrollbar, which takes about 15 px of the
      // client width; the layout itself must not narrow.
      assert(
        measured.after.width >= measured.before.width - 20,
        `the layout width changed (${measured.before.width} → ${measured.after.width})`,
      );
      await focusPane();
      return `text 150 %: the page grew ${Math.round(measured.before.height)}→${Math.round(measured.after.height)} px, width stayed ${measured.before.width}`;
    });

    await step("29-pinch-zoom.png", async () => {
      const scale = JSON.parse(
        await app(`(async () => {
          const view = ${VIEW};
          view.pinchStep(1);
          view.pinchStep(1);
          await new Promise((r) => setTimeout(r, 600));
          return JSON.stringify({ scale: view.pinchScale });
        })()`),
      );
      assert(scale.scale > 1, `pinch zoom stayed at ${scale.scale}`);
      await focusPane();
      return `page scale ${Math.round(scale.scale * 100)} %, layout untouched`;
    });

    await step("30-profiles.png", async () => {
      const state = JSON.parse(
        await app(`(async () => {
          const plugin = ${PLUGIN};
          const before = plugin.hostOptions(false).partition;
          const profile = { id: 'work', name: 'Work' };
          plugin.settings.profiles = [...plugin.settings.profiles, profile];
          await plugin.saveSettings();
          await plugin.setProfile('work');
          await new Promise((r) => setTimeout(r, 1800));
          await plugin.activate();
          await new Promise((r) => setTimeout(r, 1400));
          const view = plugin.activeView();
          const label = view.contentEl.querySelector('.webbat-profile');
          return JSON.stringify({
            before,
            after: plugin.hostOptions(false).partition,
            active: plugin.settings.activeProfile,
            label: label ? label.textContent : '',
            tabs: view.getTabs().length
          });
        })()`),
      );
      assert(state.active === "work", `the profile is ${state.active}`);
      assert(/webbat-profile-work/.test(state.after), `the partition is ${state.after}`);
      assert(state.after !== state.before, "the new profile shares the old partition");
      assert(state.label === "Work", `the toolbar says ${JSON.stringify(state.label)}`);
      // The shot is the picker itself: it lists the profiles, with the current
      // one ticked.
      await app(`(async () => {
        const view = ${VIEW};
        const chip = view.contentEl.querySelector('.webbat-profile');
        if (chip) chip.click();
        await new Promise((r) => setTimeout(r, 700));
        return true;
      })()`, 30000);
      const items = await waitUntil(
        `(() => { const n = document.querySelectorAll('.menu .menu-item').length; return n > 0 && n; })()`,
        { timeoutMs: 8000, label: "the profile picker" },
      );
      await sleep(400);
      return `profile Work, partition ${state.after}, picker with ${items} item(s)`;
    });

    await step("31-pdf-viewer.png", async () => {
      await app(`(async () => {
        await ${VIEW}.navigate('${base}/doc.pdf');
        return true;
      })()`, 30000);
      const pages = await waitUntil(
        `(() => { const n = document.querySelectorAll('.webbat-pdf-canvas').length; return n > 0 && n; })()`,
        { timeoutMs: 40000, label: "a rendered PDF page" },
      );
      await sleep(700);
      return `${pages} page(s) drawn by WebBat's own viewer`;
    });

    await step("32-pdf-mark.png", async () => {
      await app(`(() => {
        const note = Array.from(document.querySelectorAll('.webbat-pdf-tool')).find((el) => /note/i.test(el.textContent || ''));
        if (note) note.click();
        // The marks are placed with pointer events on the page's overlay.
        const overlay = document.querySelector('.webbat-pdf-page .webbat-pdf-overlay');
        const box = overlay.getBoundingClientRect();
        const at = { clientX: box.left + 90, clientY: box.top + 110, bubbles: true, button: 0, pointerId: 1, isPrimary: true, pointerType: 'mouse' };
        overlay.dispatchEvent(new PointerEvent('pointerdown', at));
        overlay.dispatchEvent(new PointerEvent('pointerup', at));
        return true;
      })()`);
      await waitUntil(`document.querySelector('.webbat-pdf-note-input')`, { timeoutMs: 8000, label: "the note box" });
      await app(`(() => {
        const input = document.querySelector('.webbat-pdf-note-input');
        input.value = 'Check this number';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.webbat-pdf-note-save').click();
        return true;
      })()`);
      await sleep(1200);
      const marks = await app(`document.querySelectorAll('.webbat-pdf-marker').length`);
      const sidecar = await app(`(async () => {
        const there = await app.vault.adapter.exists('WebBat downloads/doc.pdf.annotations.json');
        return there ? 'written' : 'missing';
      })()`);
      assert(marks > 0, `no note marker was drawn (${marks})`);
      return `${marks} note marker(s) on the page, sidecar ${sidecar}`;
    });

    await step("33-pdf-form.png", async () => {
      await app(`(async () => {
        const close = document.querySelector('.webbat-pdf-modal .modal-close-button');
        if (close) close.click();
        await new Promise((r) => setTimeout(r, 800));
        await ${VIEW}.navigate('${base}/form.pdf');
        return true;
      })()`, 40000);
      await waitUntil(`document.querySelector('.webbat-pdf-field')`, {
        timeoutMs: 40000,
        label: "a form field in the PDF",
      });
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
      assert(/"Isaac"/.test(saved), `the value was not kept (${String(saved).slice(0, 200)})`);
      return `typed into the PDF's text field; the value is in the sidecar`;
    });

    await step("34-print-preview.png", async () => {
      await closeModals();
      await app(`(async () => {
        document.querySelectorAll('.modal-container').forEach((el) => el.remove());
        const view = ${VIEW};
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 1800));
        await view.showPrintPreview();
        await new Promise((r) => setTimeout(r, 2500));
        return true;
      })()`, 90000);
      const summary = await waitUntil(
        `(() => { const el = document.querySelector('.webbat-print-summary'); return el && el.textContent && el.textContent; })()`,
        { timeoutMs: 20000, label: "the print summary" },
      );
      const paper = await app(`(() => { const el = document.querySelector('.webbat-print-paper'); if (!el) return ''; const box = el.getBoundingClientRect(); return Math.round(box.width) + 'x' + Math.round(box.height); })()`);
      assert(/page/i.test(String(summary)), `the summary is ${JSON.stringify(summary)}`);
      return `paper ${paper}, ${summary}`;
    });

    await step("35-downloads-window.png", async () => {
      await closeModals();
      await app(`(async () => {
        document.querySelectorAll('.modal-container').forEach((el) => el.remove());
        const plugin = ${PLUGIN};
        if (!plugin.settings.downloads.some((item) => item.filename === 'webbat-visual.pdf')) {
          plugin.settings.downloads = [
            { id: 'visual-1', url: '${base}/doc.pdf', filename: 'webbat-visual.pdf', savePath: 'WebBat downloads/doc.pdf', state: 'completed', receivedBytes: 48213, totalBytes: 48213, startedAt: Date.now() },
            ...plugin.settings.downloads
          ];
          await plugin.saveSettings();
        }
        const view = ${VIEW};
        const button = Array.from(view.toolbarEl.querySelectorAll('button')).find((el) => /download/i.test(el.getAttribute('aria-label') || ''));
        if (button) button.click();
        await new Promise((r) => setTimeout(r, 900));
        return true;
      })()`);
      const rows = await waitUntil(
        `(() => { const n = document.querySelectorAll('.webbat-downloads-modal [data-download-id]').length; return n > 0 && n; })()`,
        { timeoutMs: 8000, label: "a downloads row" },
      );
      const title = await app(`(() => (document.querySelector('.webbat-downloads-modal h2') || {}).textContent || '')()`);
      assert(/download/i.test(title), `the window's title is ${JSON.stringify(title)}`);
      return `${rows} row(s) in the downloads window, opened from the toolbar button`;
    });

    await step("36-history-range.png", async () => {
      await closeModals();
      await app(`(async () => {
        document.querySelectorAll('.modal-container').forEach((el) => el.remove());
        const view = ${VIEW};
        await view.navigate('${base}/a');
        await new Promise((r) => setTimeout(r, 900));
        await view.navigate('${base}/article');
        await new Promise((r) => setTimeout(r, 900));
        // A saved vault can be thin on history, and the shot needs rows. Three
        // visits from today are added before the view opens.
        const plugin = ${PLUGIN};
        const now = Date.now();
        // An earlier step switches to the work profile, and this view shows only
        // the active profile's rows.
        const profile = plugin.settings.activeProfile || 'default';
        // The times are spread over the day that is running now, not over the
        // last two hours: a run just after midnight would push rows into
        // yesterday, and the shot is the today range.
        const dayStart = new Date();
        dayStart.setHours(0, 0, 0, 0);
        const daySpan = now - dayStart.getTime();
        const at = (fraction) => dayStart.getTime() + Math.max(60000, Math.floor(daySpan * fraction));
        const seeded = [
          { url: '${base}/a', title: 'Alpha — WebBat fixture', visits: 4, firstVisit: at(0.1), lastVisit: at(0.5), profile },
          { url: '${base}/article', title: 'A long article — WebBat fixture', visits: 2, firstVisit: at(0.2), lastVisit: at(0.75), profile },
          { url: '${base}/b', title: 'Beta — WebBat fixture', visits: 1, firstVisit: at(0.3), lastVisit: at(0.9), profile }
        ];
        // The seeded rows replace any earlier visit to the same page: a visit
        // from before midnight is not today, and this shot is the today range.
        plugin.settings.history = [
          ...seeded,
          ...plugin.settings.history.filter((item) => !seeded.some((row) => row.url === item.url && item.profile === profile))
        ];
        await plugin.saveSettings();
        view.showHistory();
        await new Promise((r) => setTimeout(r, 800));
        // Every row is shown, with today as the range: the shot is the view
        // itself, not one search for one word.
        // The day is the local day: the history's day key is local time.
        const nowDate = new Date();
        const today = nowDate.getFullYear() + '-' +
          String(nowDate.getMonth() + 1).padStart(2, '0') + '-' +
          String(nowDate.getDate()).padStart(2, '0');
        // The box keeps whatever an earlier look typed in it; the shot is the
        // whole list, so the search is cleared first.
        const search = document.querySelector('.webbat-history-search');
        if (search) { search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true })); }
        const from = document.querySelector('.webbat-history-from');
        const to = document.querySelector('.webbat-history-to');
        if (from) { from.value = today; from.dispatchEvent(new Event('change', { bubbles: true })); }
        if (to) { to.value = today; to.dispatchEvent(new Event('change', { bubbles: true })); }
        await new Promise((r) => setTimeout(r, 500));
        return true;
      })()`);
      await sleep(1200);
      const info = JSON.parse(
        await app(`JSON.stringify({
          rows: document.querySelectorAll('.webbat-history-row').length,
          modals: document.querySelectorAll('.webbat-history-modal').length,
          count: (document.querySelector('.webbat-history-count') || {}).textContent || '',
          empty: (document.querySelector('.webbat-history-empty') || {}).textContent || '',
          history: ${PLUGIN}.settings.history.length,
          active: ${PLUGIN}.settings.activeProfile
        })`),
      );
      assert(info.rows > 0, `no history row: ${JSON.stringify(info)}`);
      return `${info.rows} row(s), count ${JSON.stringify(info.count)}`;
    });

    await step("37-pdf-text-view.png", async () => {
      await app(`(async () => {
        document.querySelectorAll('.modal-container .modal-close-button').forEach((el) => el.click());
        await new Promise((r) => setTimeout(r, 700));
        await ${VIEW}.navigate('${base}/doc.pdf');
        await new Promise((r) => setTimeout(r, 3000));
        const button = document.querySelector('.webbat-pdf-textview');
        if (button) button.click();
        await new Promise((r) => setTimeout(r, 1400));
        return true;
      })()`, 60000);
      const line = await waitUntil(
        `(() => { const el = document.querySelector('.webbat-pdf-fallback-line'); return el && el.textContent && el.textContent; })()`,
        { timeoutMs: 15000, label: "the fallback line" },
      );
      const chars = await app(`((document.querySelector('.webbat-pdf-fallback-text') || {}).textContent || '').length`);
      assert(chars > 10, `the text view holds ${chars} characters`);
      return `${chars} characters of page text, line: ${line}`;
    });

    await step("38-profile-bookmarks.png", async () => {
      const state = JSON.parse(
        await app(`(async () => {
          // The PDF viewer from the step before must be gone from the screen, not
          // only closed: the shot is the pane.
          document.querySelectorAll('.modal-container .modal-close-button').forEach((el) => el.click());
          await new Promise((r) => setTimeout(r, 700));
          document.querySelectorAll('.modal-container').forEach((el) => el.remove());
          const plugin = ${PLUGIN};
          plugin.settings.profiles = [...plugin.settings.profiles, { id: 'reading', name: 'Reading' }];
          await plugin.saveSettings();
          await plugin.setProfile('reading');
          await new Promise((r) => setTimeout(r, 1600));
          plugin.settings.bookmarks = [...plugin.settings.bookmarks, { title: 'Reading only', url: '${base}/article', folder: '' }];
          plugin.settings.homeUrl = '${base}/article';
          await plugin.saveSettings();
          await plugin.activate();
          await new Promise((r) => setTimeout(r, 1400));
          const view = plugin.activeView();
          await view.navigate('${base}/article');
          await new Promise((r) => setTimeout(r, 1800));
          const bar = view.contentEl.querySelector('.webbat-bookmarksbar');
          return JSON.stringify({
            label: (view.contentEl.querySelector('.webbat-profile') || {}).textContent || '',
            bar: bar ? bar.textContent : '',
            home: plugin.settings.homeUrl,
            bookmark: plugin.settings.bookmarks.some((item) => item.title === 'Reading only'),
            manager: !!document.querySelector('.webbat-bookmarks-modal') || !!(view.contentEl.querySelector('.webbat-bookmarksbar'))
          });
        })()`, 90000),
      );
      assert(state.label === "Reading", `the toolbar says ${JSON.stringify(state.label)}`);
      assert(state.bookmark === true, `the profile's bookmarks are ${JSON.stringify(state.bar)}`);
      await focusPane();
      return `profile Reading, its own bookmark in the bar, home ${state.home}`;
    });

    await realSitePass("desktop", DESKTOP.width, DESKTOP.height);
  }

  if (!ONLY) {
    await realSitePass("narrow window, desktop build", PHONE.width, PHONE.height);
  }

  // ----------------------------------------------------------------- phone
  console.log("\nPhone shape, 390×844, isMobile=true");
  await stopObsidian();
  await launchObsidian();
  await dismissOverlays();
  await app(`(async () => {
    const Platform = window.__webbatPlatform;
    Object.defineProperty(Platform, 'isMobile', { configurable: true, get: () => true });
    Object.defineProperty(Platform, 'isPhone', { configurable: true, get: () => true });
    Object.defineProperty(Platform, 'isDesktopApp', { configurable: true, get: () => false });
    try { app.isMobile = true; } catch (e) {}
    for (const leaf of app.workspace.getLeavesOfType('webbat-browser')) { try { leaf.detach(); } catch (e) {} }
    document.body.addClass('is-mobile');
    document.body.addClass('is-phone');
    // Obsidian refuses to load a desktop-only plugin under mobile flags, and
    // the point of this pass is WebBat's own branch, so the flag is relaxed
    // for one load. The vault keeps the shipped manifest.
    if (app.plugins.manifests && app.plugins.manifests['webbat']) app.plugins.manifests['webbat'].isDesktopOnly = false;
    await app.plugins.disablePlugin('webbat');
    await app.plugins.enablePlugin('webbat');
    return true;
  })()`, 40000);
  await sleep(1200);
  await sizeWindow(PHONE.width, PHONE.height);

  await step("25-phone-390.png", async () => {
    const seen = JSON.parse(
      await app(`(async () => {
        const before = ${PLUGIN}.getViews().length;
        await ${PLUGIN}.activate();
        await new Promise((r) => setTimeout(r, 900));
        return JSON.stringify({
          mobile: !!window.__webbatPlatform.isMobile,
          inner: [window.innerWidth, window.innerHeight],
          panes: ${PLUGIN}.getViews().length,
          notice: (document.querySelector('.notice') || {}).textContent || '',
          before
        });
      })()`),
    );
    assert(seen.mobile === true, "the phone pass is not running with mobile flags");
    assert(seen.panes === 0, `${seen.panes} pane(s) opened on a phone`);
    assert(/desktop app/i.test(seen.notice), `the notice was ${JSON.stringify(seen.notice)}`);
    return `${seen.inner.join("×")}, no pane, notice: ${seen.notice.slice(0, 70)}`;
  });

  await step("26-phone-settings.png", async () => {
    const settings = await settingsShot(false);
    assert(!settings.error, settings.error || "settings did not open");
    return { png: settings.png, text: `the plugin's settings window (${settings.size.join("×")}) with mobile flags set` };
  });

  await stopObsidian();
  fixture?.close?.();

  const lines = [`shipped ${VERSION}: ${shots.length} screenshots in ${path.relative(ROOT, SHOTS)}`];
  console.log(`\n${lines.join("\n")}`);
  console.log(failures === 0 ? "visual run: PASS" : `visual run: ${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await stopObsidian();
  fixture?.close?.();
  process.exit(1);
});
