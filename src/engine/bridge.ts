/**
 * The main-process half of WebBat's browser engine.
 *
 * An Obsidian plugin runs in the renderer, and the renderer cannot open a
 * `WebContentsView` by itself. `@electron/remote` lets the plugin ask the main
 * process to build one. Rather than drive a long-lived proxy object across the
 * boundary (where callbacks fire asynchronously and some calls must be
 * synchronous), WebBat installs one small service into the main process with
 * `vm.runInThisContext` and then polls it for events. Every call and result is
 * plain data: numbers, strings, arrays of plain records.
 *
 * The bridge source is a string on purpose: it is evaluated inside the main
 * process, not bundled into the renderer.
 */

export const BRIDGE_GLOBAL = "__webbatService";

/** Executed inside the page to read text for a clip. Keep it dependency-free. */
export const PAGE_SNAPSHOT_SCRIPT = String.raw`(function () {
  var out = { url: String(location.href), title: String(document.title || ""), html: "", selection: "" };
  try { out.selection = String(window.getSelection ? window.getSelection() : ""); } catch (e) {}
  try {
    var root = document.querySelector("article") || document.querySelector("main") || document.querySelector("[role=main]") || document.body;
    if (!root) return out;
    var clone = root.cloneNode(true);
    var junk = clone.querySelectorAll("script,style,noscript,template,svg,canvas,iframe,object,embed,form,input,select,textarea,button,nav,footer,[role=navigation],[role=banner],[aria-hidden=true]");
    for (var i = 0; i < junk.length; i++) { if (junk[i].parentNode) junk[i].parentNode.removeChild(junk[i]); }
    out.html = String(clone.outerHTML || "");
  } catch (e) {}
  return out;
})`;

/**
 * Find-in-page, run inside the page.
 *
 * Electron's `webContents.findInPage()` only completes while that page holds
 * keyboard focus, and Obsidian's search box lives in the renderer, so using it
 * would mean the search box losing focus on every keystroke. This walks the
 * text nodes instead: it counts matches, wraps them in <mark>, scrolls the
 * active one into view and reports { matches, active } back.
 */
export const PAGE_FIND_SCRIPT = String.raw`(function (text, options) {
  var opts = options || {};
  var state = window.__webbatFind || (window.__webbatFind = { marks: [] });

  function clear() {
    var marks = state.marks || [];
    for (var i = 0; i < marks.length; i++) {
      var mark = marks[i];
      if (!mark || !mark.parentNode) { continue; }
      var plain = document.createTextNode(mark.textContent || "");
      mark.parentNode.replaceChild(plain, mark);
      if (plain.parentNode) { plain.parentNode.normalize(); }
    }
    state.marks = [];
    state.active = 0;
  }

  // Same-origin frames are searched too, so a match inside one is found. A
  // cross-origin frame cannot be read, and is skipped.
  function frameDocs() {
    var docs = [document];
    var frames = document.querySelectorAll("iframe,frame");
    for (var f = 0; f < frames.length; f++) {
      try {
        var inner = frames[f].contentDocument;
        if (inner && inner.body) { docs.push(inner); }
      } catch (e) {}
    }
    return docs;
  }

  if (!text) { clear(); return { matches: 0, active: 0 }; }
  if (opts.restart || (state.marks && state.marks.length > 0 && state.text !== text)) {
    clear();
  }
  state.text = String(text);

  if (!state.marks || state.marks.length === 0) {
    var needle = String(text);
    var lower = needle.toLowerCase();
    var roots = [];
    var docs = frameDocs();
    for (var d = 0; d < docs.length; d++) {
      var body = docs[d].body || docs[d].documentElement;
      if (body) { roots.push(body); }
    }
    if (roots.length === 0) { return { matches: 0, active: 0 }; }
    var targets = [];
    for (var r = 0; r < roots.length; r++) {
    var walker = document.createTreeWalker(roots[r], NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || node.nodeValue.toLowerCase().indexOf(lower) === -1) {
          return NodeFilter.FILTER_REJECT;
        }
        var parent = node.parentElement;
        if (!parent) { return NodeFilter.FILTER_REJECT; }
        var tag = parent.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEXTAREA") {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var node;
    while ((node = walker.nextNode())) { targets.push(node); }
    }

    for (var n = 0; n < targets.length; n++) {
      var target = targets[n];
      var value = target.nodeValue || "";
      var haystack = value.toLowerCase();
      var fragment = document.createDocumentFragment();
      var index = 0;
      var found;
      var any = false;
      while ((found = haystack.indexOf(lower, index)) !== -1) {
        any = true;
        if (found > index) { fragment.appendChild(document.createTextNode(value.slice(index, found))); }
        var owner = target.ownerDocument || document;
        var mark = owner.createElement("mark");
        mark.textContent = value.slice(found, found + needle.length);
        mark.style.backgroundColor = "#ffe082";
        mark.style.color = "#1a1a1a";
        mark.style.borderRadius = "2px";
        fragment.appendChild(mark);
        state.marks.push(mark);
        index = found + needle.length;
      }
      if (!any) { continue; }
      if (index < value.length) { fragment.appendChild(document.createTextNode(value.slice(index))); }
      if (target.parentNode) { target.parentNode.replaceChild(fragment, target); }
    }
  }

  var marks = state.marks || [];
  if (marks.length === 0) { return { matches: 0, active: 0 }; }

  var active = state.active || 0;
  if (opts.advance) { active = (active + (opts.backward ? -1 : 1) + marks.length) % marks.length; }
  state.active = active;

  for (var m = 0; m < marks.length; m++) {
    marks[m].style.backgroundColor = m === active ? "#ff9f43" : "#ffe082";
  }
  try { marks[active].scrollIntoView({ block: "center", behavior: "auto" }); } catch (e) {}
  return { matches: marks.length, active: active + 1 };
})`;

/**
 * Reader mode, run inside the page.
 *
 * Firefox's reader view runs Readability over a copy of the page; this is a
 * smaller version of the same idea: keep the article element (or main), drop
 * the furniture, and lay the text out in one column. The first call saves the
 * original body so the second call can put it back. A reload also ends reader
 * mode, because the saved copy lives only in the page's own memory.
 */
export const PAGE_READER_SCRIPT = String.raw`(function (options) {
  var opts = options || {};
  var fontSize = Number(opts.fontSize) > 0 ? Math.min(28, Math.max(14, Number(opts.fontSize))) : 19;
  var width = Number(opts.width) > 0 ? Math.min(1000, Math.max(420, Number(opts.width))) : 672;
  // The theme is three colours chosen by the plugin, so the reader matches the
  // setting rather than one hard-coded page.
  var background = typeof opts.background === "string" && opts.background ? opts.background : "#fbfbf8";
  var color = typeof opts.color === "string" && opts.color ? opts.color : "#1b1b1b";
  var link = typeof opts.link === "string" && opts.link ? opts.link : "#1d4ed8";
  // Safari's reader lets a reader pick a face and a line height; both are
  // plain CSS values chosen by the plugin, so the page needs no stylesheet.
  var fontFamily = typeof opts.fontFamily === "string" && opts.fontFamily ? opts.fontFamily : "Georgia,'Iowan Old Style','Times New Roman',serif";
  var lineHeight = Number(opts.lineHeight) > 0 ? Math.min(2.2, Math.max(1.2, Number(opts.lineHeight))) : 1.7;
  var state = window.__webbatReader;
  if (state && state.on) {
    try {
      if (typeof state.html === "string") { document.body.innerHTML = state.html; }
      if (typeof state.bg === "string") { document.body.style.backgroundColor = state.bg; }
      else { document.body.style.removeProperty("background-color"); }
      if (typeof state.color === "string") { document.body.style.color = state.color; }
      else { document.body.style.removeProperty("color"); }
      if (typeof state.title === "string") { document.title = state.title; }
      window.__webbatReader = { on: false };
    } catch (e) {}
    return false;
  }

  var source = document.querySelector("article") || document.querySelector("main") || document.querySelector("[role=main]") || document.body;
  if (!source) { return false; }

  var clone = source.cloneNode(true);
  var junk = clone.querySelectorAll("script,style,noscript,template,svg,canvas,iframe,object,embed,form,input,select,textarea,button,nav,footer,aside,[role=navigation],[role=banner],[aria-hidden=true],[role=complementary]");
  for (var i = junk.length - 1; i >= 0; i--) { if (junk[i].parentNode) { junk[i].parentNode.removeChild(junk[i]); } }

  try {
    var images = clone.querySelectorAll("img");
    for (var k = 0; k < images.length; k++) {
      var src = images[k].getAttribute("src") || "";
      if (src && !/^data:/i.test(src)) {
        try { images[k].setAttribute("src", new URL(src, location.href).toString()); } catch (e) {}
        images[k].removeAttribute("srcset");
        images[k].removeAttribute("sizes");
      }
    }
    var links = clone.querySelectorAll("a");
    for (var a = 0; a < links.length; a++) {
      var href = links[a].getAttribute("href") || "";
      if (href && !href.startsWith("#")) {
        try { links[a].setAttribute("href", new URL(href, location.href).toString()); } catch (e) {}
      }
    }
  } catch (e) {}

  var text = String(clone.textContent || "").replace(/\s+/g, " ").trim();
  if (text.length < 200) { return false; }

  var frame = document.createElement("div");
  frame.setAttribute("data-webbat-reader", "1");
  frame.style.cssText = "max-width:" + width + "px;margin:0 auto;padding:2.5rem 1.5rem 4rem;font-family:" + fontFamily + ";font-size:" + fontSize + "px;line-height:" + lineHeight + ";color:" + color + ";background:" + background + ";";
  var heading = document.createElement("h1");
  heading.textContent = String(document.title || "");
  heading.style.cssText = "font-size:1.9rem;line-height:1.25;margin:0 0 1.5rem;";
  frame.appendChild(heading);

  var body = document.createElement("div");
  body.innerHTML = String(clone.outerHTML || "");
  var inner = body.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,figure,img,table,a");
  for (var n = 0; n < inner.length; n++) {
    var tag = inner[n].tagName;
    if (tag === "IMG") {
      inner[n].style.cssText = "max-width:100%;height:auto;display:block;margin:1.5rem 0;";
    } else if (tag === "PRE") {
      inner[n].style.cssText = "white-space:pre-wrap;word-wrap:break-word;background:#f1f1ea;padding:1rem;border-radius:6px;font-size:0.85em;";
    } else if (tag === "BLOCKQUOTE") {
      inner[n].style.cssText = "margin:1.5rem 0;padding-left:1rem;border-left:3px solid #d8d8cf;color:#4a4a45;";
    } else if (tag === "A") {
      inner[n].style.cssText = "color:" + link + ";";
    }
  }
  frame.appendChild(body);

  try {
    window.__webbatReader = {
      on: true,
      html: String(document.body.innerHTML),
      bg: String(document.body.style.backgroundColor || ""),
      color: String(document.body.style.color || ""),
      title: String(document.title || "")
    };
    document.body.innerHTML = "";
    document.body.appendChild(frame);
    document.body.style.backgroundColor = background;
    document.body.style.color = color;
    document.title = String(document.title || "") + " (reader)";
  } catch (e) {
    window.__webbatReader = { on: false };
    return false;
  }
  return true;
})`;

/**
 * Remember-and-fill, run inside the page.
 *
 * Called with a saved { username, password } it fills the first password field
 * and the text field just before it. It also installs one capture-phase submit
 * listener that writes what was typed into sessionStorage, which survives the
 * navigation the submit causes; the bridge reads it back on the next load and
 * clears it. Nothing here talks to the network.
 */
export const PAGE_AUTOFILL_SCRIPT = String.raw`(function (creds) {
  var options = creds || {};
  var origin = "";
  try { origin = String(location.origin || ""); } catch (e) { origin = ""; }

  function isBefore(a, b) {
    try { return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); } catch (e) { return false; }
  }

  function textFields(scope) {
    return (scope || document).querySelectorAll("input[type=text],input[type=email],input:not([type])");
  }

  var password = document.querySelector("input[type=password]");
  if (password && (options.username || options.password) && !password.value) {
    try {
      password.value = String(options.password || "");
      password.dispatchEvent(new Event("input", { bubbles: true }));
      password.dispatchEvent(new Event("change", { bubbles: true }));
      var fields = textFields(password.form || document);
      for (var i = fields.length - 1; i >= 0; i--) {
        var field = fields[i];
        if (!isBefore(field, password)) { continue; }
        if (String(field.value || "").trim()) { continue; }
        field.value = String(options.username || "");
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
        break;
      }
    } catch (e) {}
  }

  function capture() {
    try {
      var secret = document.querySelector("input[type=password]");
      if (!secret || !secret.value) { return; }
      var username = "";
      var candidates = textFields(secret.form || document);
      for (var j = 0; j < candidates.length; j++) {
        if (!isBefore(candidates[j], secret)) { continue; }
        var value = String(candidates[j].value || "").trim();
        if (value) { username = value; }
      }
      sessionStorage.setItem("__webbatLoginCapture", JSON.stringify({
        origin: origin,
        username: username,
        password: String(secret.value)
      }));
    } catch (e) {}
  }

  if (!window.__webbatLoginHook) {
    window.__webbatLoginHook = true;
    document.addEventListener("submit", capture, true);
    document.addEventListener("click", function (event) {
      var target = event.target;
      if (target && target.closest && target.closest("button[type=submit],input[type=submit]")) { capture(); }
    }, true);
  }
  return true;
})`;

/** Block autoplay on a site: pause what is playing and refuse later play() calls. */
export const PAGE_AUTOPLAY_SCRIPT = String.raw`(function () {
  try {
    var media = document.querySelectorAll("video,audio");
    for (var i = 0; i < media.length; i++) { try { media[i].pause(); } catch (e) {} }
    if (!window.__webbatAutoplay) {
      window.__webbatAutoplay = true;
      // A page can still call play(); it just never starts. Resolving instead of
      // rejecting keeps a site's own error handlers quiet.
      HTMLMediaElement.prototype.play = function () {
        try { this.pause(); } catch (e) {}
        return Promise.resolve();
      };
    }
  } catch (e) {}
  return true;
})`;

/**
 * Bridge source. Evaluated in the Electron main process as
 * `(function (electron, config, snapshotScript, findScript, readerScript, autofillScript, autoplayScript) { ... })`
 * and then called once. No backticks or template literals inside: this lives in
 * a template string.
 */
export const BRIDGE_SOURCE = String.raw`(function (electron, config, snapshotScript, findScript, readerScript, autofillScript, autoplayScript) {
  "use strict";
  if (globalThis.__webbatService) { return true; }

  var BrowserWindow = electron.BrowserWindow;
  var session = electron.session;
  var shell = electron.shell;
  var app = electron.app;
  var ViewCtor = electron.WebContentsView || null;
  var events = [];
  var hosts = new Map();
  var downloads = new Map();
  var downloadStarted = new Map();
  var pendingPermissions = new Map();
  // The session each download came from, so a re-fetch can be asked of it.
  var downloadSessions = new Map();
  // The answer waiting for the next will-download: Chromium only accepts a
  // save path inside that callback, so an answered download is fetched again.
  var pendingAnswer = null;
  // A download waiting for the plugin's answer: its address and its session.
  // The transfer is cancelled at once and fetched again when the answer comes,
  // because Chromium takes a save path only inside will-download and pausing a
  // transfer until the answer is ready is not safe on every Electron build.
  var awaitingAnswer = new Map();
  // Items dropped on purpose, so their "done" cannot overwrite the new record.
  var supersededItems = new WeakSet();
  var permissionDecisions = config.permissionDecisions || {};
  var siteRules = {};
  var seq = 0;
  var downloadSeq = 0;
  var permissionSeq = 0;
  var MAX_EVENTS = 2000;
  var rememberLogins = config.rememberLogins === true;
  // Where downloads go. Empty means the system's Downloads folder.
  var downloadDir = String(config.downloadDir || "");
  // When true, a download is paused until the plugin answers with a path.
  var askDownloads = config.askDownloads === true;
  var PERMISSION_TIMEOUT = 30000;
  var takenDownloadNames = new Set();

  // A colour filter, not a site theme: it turns a light page dark and leaves
  // photographs the right way round. Say so in the UI, because text colours
  // that were designed for white paper can look odd.
  var DARK_CSS = "html{background:#111 !important;filter:invert(1) hue-rotate(180deg);}img,video,picture,canvas,svg,iframe,[style*='background-image']{filter:invert(1) hue-rotate(180deg);}";

  var fs = null;
  try {
    if (process.getBuiltinModule) { fs = process.getBuiltinModule("fs"); }
    else if (process.mainModule && process.mainModule.require) { fs = process.mainModule.require("fs"); }
  } catch (e) { fs = null; }

  function fsExists(path) {
    try { return !!(fs && fs.existsSync(path)); } catch (e) { return false; }
  }

  // The naming rules live in the plugin's tested module; this evaluates their
  // source inside the main process so a download can be named synchronously.
  var naming = null;
  try {
    naming = eval(
      "(function () {" + config.namingSource +
      "\nreturn { sanitize: " + config.sanitizeName + ", unique: " + config.uniqueName + " };})"
    )();
  } catch (e) { naming = null; }

  function chooseSavePath(filename) {
    var directory = downloadDir;
    if (!directory) {
      try { directory = String(app.getPath("downloads") || ""); } catch (e) { return ""; }
    }
    if (!directory || !naming || !naming.sanitize || !naming.unique) { return ""; }
    var base = naming.sanitize(String(filename || "download"));
    var prefix = directory.replace(/[\\/]+$/, "");
    for (var attempt = 0; attempt < 50; attempt++) {
      var name = naming.unique(base, takenDownloadNames);
      var candidate = prefix + "/" + name;
      if (fsExists(candidate)) { takenDownloadNames.add(name); continue; }
      takenDownloadNames.add(name);
      return candidate;
    }
    return "";
  }

  function push(event) {
    events.push(event);
    if (events.length > MAX_EVENTS) { events.splice(0, events.length - MAX_EVENTS); }
  }

  function safeUrl(url) {
    try {
      var parsed = new URL(String(url));
      if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "file:") { return parsed.toString(); }
      return null;
    } catch (e) { return null; }
  }

  function originOf(url) {
    try { return String(new URL(String(url)).origin || ""); } catch (e) { return ""; }
  }

  function hostOf(url) {
    try { return String(new URL(String(url)).hostname || "").replace(/^www\./i, "").toLowerCase(); } catch (e) { return ""; }
  }

  function isHttp(origin) {
    return /^https?:\/\//i.test(String(origin || ""));
  }

  // ------------------------------------------------------------- permissions

  function decisionFor(origin, permission) {
    var answers = permissionDecisions[origin];
    if (!answers) { return null; }
    var value = answers[permission];
    return typeof value === "boolean" ? value : null;
  }

  function settlePermission(requestId, granted) {
    var pending = pendingPermissions.get(requestId);
    if (!pending) { return false; }
    pendingPermissions.delete(requestId);
    clearTimeout(pending.timer);
    push({ type: "permission", permission: pending.permission, origin: pending.origin, granted: granted });
    try { pending.callback(granted); } catch (e) {}
    return true;
  }

  // --------------------------------------------------------------- downloads

  function downloadSnapshot(item, id, startedAt) {
    var state = "progressing";
    try { state = String(item.getState() || "progressing"); } catch (e) { state = "interrupted"; }
    // Chromium keeps reporting a paused download as progressing; the flag is
    // what tells the panel to offer Resume instead of Pause.
    var paused = false;
    try { paused = !!item.isPaused(); } catch (e) { paused = false; }
    var canResume = false;
    try { canResume = !!item.canResume(); } catch (e) { canResume = false; }
    return {
      id: id,
      filename: String(item.getFilename() || ""),
      savePath: String(item.getSavePath() || ""),
      url: String(item.getURL() || ""),
      mimeType: String(item.getMimeType() || ""),
      totalBytes: Number(item.getTotalBytes() || 0),
      receivedBytes: Number(item.getReceivedBytes() || 0),
      state: state,
      startedAt: startedAt,
      canResume: canResume,
      paused: paused
    };
  }

  // ----------------------------------------------------------------- session

  function wireRules(ses) {
    if (ses.__webbatRules) { return; }
    ses.__webbatRules = true;

    // webRequest sees every request of the shared session, so the rule set is
    // resolved through the webContents that made it: two tabs of the same
    // partition can have different site settings.
    ses.webRequest.onBeforeRequest(function (details, callback) {
      var rules = rulesForWc(details.webContentsId);
      if (!rules) { callback({}); return; }
      if (rules.blockImages && details.resourceType === "image") { callback({ cancel: true }); return; }
      if (rules.blockScripts && details.resourceType === "script") { callback({ cancel: true }); return; }
      callback({});
    });

    ses.webRequest.onBeforeSendHeaders(function (details, callback) {
      var rules = rulesForWc(details.webContentsId);
      if (rules && rules.blockCookies) {
        var headers = details.requestHeaders || {};
        var keys = Object.keys(headers);
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].toLowerCase() === "cookie") { delete headers[keys[i]]; }
        }
        callback({ requestHeaders: headers });
        return;
      }
      callback({ requestHeaders: details.requestHeaders });
    });

    ses.webRequest.onHeadersReceived(function (details, callback) {
      var rules = rulesForWc(details.webContentsId);
      if (rules && rules.blockCookies && details.responseHeaders) {
        var headers = details.responseHeaders;
        var keys = Object.keys(headers);
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].toLowerCase() === "set-cookie") { delete headers[keys[i]]; }
        }
        callback({ responseHeaders: headers });
        return;
      }
      callback({ responseHeaders: details.responseHeaders });
    });
  }

  function wireSession(partition) {
    var ses = session.fromPartition(partition);
    if (ses.__webbatWired) { wireRules(ses); return ses; }
    ses.__webbatWired = true;

    var allowed = config.permissions || [];
    ses.setPermissionRequestHandler(function (wc, permission, callback, details) {
      var name = String(permission);
      var origin = String((details && (details.requestingUrl || details.requestingOrigin)) || "");
      if (!isHttp(origin)) {
        push({ type: "permission", permission: name, origin: origin, granted: false });
        callback(false);
        return;
      }
      var decided = decisionFor(origin, name);
      if (decided !== null) {
        push({ type: "permission", permission: name, origin: origin, granted: decided });
        callback(decided);
        return;
      }
      if (allowed.indexOf(name) !== -1) {
        push({ type: "permission", permission: name, origin: origin, granted: true });
        callback(true);
        return;
      }
      // No remembered answer and no blanket allow: hold the callback and ask
      // the pane. A page that never gets an answer is denied, not hung.
      var requestId = ++permissionSeq;
      var owner = entryForWcId(wc && wc.id);
      var timer = setTimeout(function () {
        var pending = pendingPermissions.get(requestId);
        if (!pending) { return; }
        pendingPermissions.delete(requestId);
        push({ type: "permission", permission: name, origin: origin, granted: false });
        try { pending.callback(false); } catch (e) {}
      }, PERMISSION_TIMEOUT);
      pendingPermissions.set(requestId, {
        callback: callback,
        timer: timer,
        permission: name,
        origin: origin,
        hostId: owner ? owner.id : null
      });
      push({ type: "permission-ask", requestId: requestId, permission: name, origin: origin });
    });

    ses.setPermissionCheckHandler(function (wc, permission, requestingOrigin) {
      var name = String(permission);
      var origin = String(requestingOrigin || "");
      if (!isHttp(origin)) { return false; }
      var decided = decisionFor(origin, name);
      if (decided !== null) { return decided; }
      return allowed.indexOf(name) !== -1;
    });

    ses.on("will-download", function (event, item) {
      var reuse = pendingAnswer;
      pendingAnswer = null;
      var reuseThis = !!reuse && reuse.url === String(item.getURL() || "");
      if (!reuseThis) { reuse = null; }
      var id = reuse ? reuse.id : ++downloadSeq;
      var startedAt = Date.now();
      downloads.set(id, item);
      downloadStarted.set(id, startedAt);
      downloadSessions.set(id, ses);
      // Chromium needs a save path before the handler returns, otherwise it
      // opens a save dialog (which cannot run here) and cancels the download.
      if (reuse) {
        // The plugin answered the first request: it is the same file, now at
        // the path the user chose, and it keeps the record's id.
        try { item.setSavePath(reuse.path); } catch (e) {}
      } else if (askDownloads) {
        // No save path yet: cancel this item and keep its address for the
        // answer, which fetches the same file straight into the vault.
        awaitingAnswer.set(id, { url: String(item.getURL() || ""), ses: ses });
        push({ type: "download-ask", id: id, filename: String(item.getFilename() || "download") });
        try { supersededItems.add(item); } catch (e) {}
        try { item.cancel(); } catch (e) {}
      } else {
        try { item.setSavePath(chooseSavePath(item.getFilename())); } catch (e) {}
      }
      push({ type: "download", phase: "started", download: downloadSnapshot(item, id, startedAt) });
      item.on("updated", function (e, state) {
        if (supersededItems.has(item)) { return; }
        push({ type: "download", phase: state === "interrupted" ? "interrupted" : "progressing", download: downloadSnapshot(item, id, startedAt) });
      });
      item.once("done", function (e, state) {
        if (supersededItems.has(item)) { return; }
        downloads.delete(id);
        downloadStarted.delete(id);
        downloadSessions.delete(id);
        push({ type: "download", phase: String(state), download: downloadSnapshot(item, id, startedAt) });
      });
    });

    wireRules(ses);
    return ses;
  }

  // ------------------------------------------------------------------- rules

  function entryForWcId(webContentsId) {
    var found = null;
    if (typeof webContentsId !== "number") { return null; }
    hosts.forEach(function (entry) {
      if (!found && entry.wc && entry.wc.id === webContentsId) { found = entry; }
    });
    return found;
  }

  function rulesForWc(webContentsId) {
    var entry = entryForWcId(webContentsId);
    if (!entry) { return null; }
    if (entry.overrideRules) { return entry.overrideRules; }
    var host = hostOf(entry.url);
    if (!host) { return null; }
    return siteRules[host] || null;
  }

  function rulesForEntry(entry) {
    if (entry.overrideRules) { return entry.overrideRules; }
    var host = hostOf(entry.url);
    return host ? siteRules[host] || null : null;
  }

  function applyDark(entry) {
    try {
      if (entry.darkKey) { entry.wc.removeInsertedCSS(entry.darkKey).catch(function () {}); }
    } catch (e) {}
    entry.darkKey = null;
    try {
      entry.wc.insertCSS(DARK_CSS).then(function (key) { entry.darkKey = key; }).catch(function () {});
    } catch (e) {}
  }

  function clearDark(entry) {
    try {
      if (entry.darkKey) { entry.wc.removeInsertedCSS(entry.darkKey).catch(function () {}); }
    } catch (e) {}
    entry.darkKey = null;
  }

  function injectAutoplay(entry) {
    try {
      entry.wc.executeJavaScript("(" + autoplayScript + ")()", false).catch(function () {});
    } catch (e) {}
  }

  function injectAutofill(entry) {
    var creds = entry.creds;
    // The script is injected even with no saved login: it also installs the
    // capture hook, which is the only way a first login can be offered at all.
    var use = creds && originOf(entry.url) === creds.origin ? creds : null;
    try {
      entry.wc.executeJavaScript(
        "(" + autofillScript + ")(" + JSON.stringify({ username: String((use && use.username) || ""), password: String((use && use.password) || "") }) + ")",
        false
      ).catch(function () {});
    } catch (e) {}
  }

  function readLoginCapture(entry) {
    var readScript = "(function () { try { var value = sessionStorage.getItem('__webbatLoginCapture'); if (value) { sessionStorage.removeItem('__webbatLoginCapture'); } return value; } catch (e) { return null; } })()";
    return entry.wc.executeJavaScript(readScript, false).then(function (raw) {
      if (typeof raw !== "string" || !raw) { return; }
      var parsed = null;
      try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
      if (!parsed || !parsed.password) { return; }
      push({
        type: "login-captured",
        hostId: entry.id,
        origin: String(parsed.origin || originOf(entry.url)),
        username: String(parsed.username || ""),
        password: String(parsed.password)
      });
    }).catch(function () {});
  }

  function afterLoad(entry) {
    if (entry.dark) { applyDark(entry); }
    var rules = rulesForEntry(entry);
    if (rules && rules.blockAutoplay) { injectAutoplay(entry); }
    // Remembered logins are off unless the user turned them on. The flag is
    // mutable so the switch takes effect without rebuilding every tab.
    if (rememberLogins !== true) { return; }
    readLoginCapture(entry).then(function () { injectAutofill(entry); });
  }

  // -------------------------------------------------------------------- host

  function canGoBack(entry) {
    try {
      if (entry.wc.navigationHistory) { return !!entry.wc.navigationHistory.canGoBack(); }
      return !!entry.wc.canGoBack();
    } catch (e) { return false; }
  }

  function canGoForward(entry) {
    try {
      if (entry.wc.navigationHistory) { return !!entry.wc.navigationHistory.canGoForward(); }
      return !!entry.wc.canGoForward();
    } catch (e) { return false; }
  }

  function reportNavigation(id, entry, url) {
    entry.url = String(url);
    push({ type: "navigated", hostId: id, url: entry.url, canGoBack: canGoBack(entry), canGoForward: canGoForward(entry) });
  }

  function fetchFavicon(id, entry, urls) {
    var candidate = (urls || []).filter(function (url) { return /^https?:\/\//i.test(String(url)); })[0];
    if (!candidate) { push({ type: "favicon", hostId: id, dataUrl: null }); return; }
    entry.wc.session.fetch(candidate, { cache: "force-cache" }).then(function (response) {
      if (!response || !response.ok) { throw new Error("favicon status " + (response && response.status)); }
      var type = String(response.headers.get("content-type") || "");
      if (type.indexOf("image/") !== 0) { throw new Error("favicon is not an image"); }
      return response.arrayBuffer().then(function (buffer) { return { buffer: buffer, type: type.split(";")[0] }; });
    }).then(function (result) {
      if (!result.buffer || result.buffer.byteLength > 262144) { throw new Error("favicon too large"); }
      var base64 = Buffer.from(result.buffer).toString("base64");
      var dataUrl = "data:" + result.type + ";base64," + base64;
      entry.favicon = dataUrl;
      push({ type: "favicon", hostId: id, dataUrl: dataUrl });
    }).catch(function () {
      // No remote favicon service: if the page does not serve one, there is no icon.
      push({ type: "favicon", hostId: id, dataUrl: null });
    });
  }

  // Runs in the page. Sizes are read first, then written, so nesting adds no
  // compounding, and a reset returns every element to its own rule.
  var TEXT_ZOOM_SCRIPT = "(function (percent) {" +
    "var factor = percent / 100;" +
    "var all = document.querySelectorAll('body, body *');" +
    "var bases = [];" +
    "for (var i = 0; i < all.length; i++) {" +
    "var saved = all[i].getAttribute('data-webbat-font');" +
    "bases.push(saved === null ? window.getComputedStyle(all[i]).fontSize : saved);" +
    "}" +
    "for (var j = 0; j < all.length; j++) {" +
    "var el = all[j];" +
    "var text = bases[j];" +
    "var size = parseFloat(text) || 0;" +
    "if (!size) { continue; }" +
    "if (el.getAttribute('data-webbat-font') === null) { el.setAttribute('data-webbat-font', text); }" +
    "if (factor === 1) { el.style.removeProperty('font-size'); }" +
    "else { el.style.setProperty('font-size', (size * factor) + 'px', 'important'); }" +
    "}" +
    "return true;" +
    "})";

  function createHost(winId, options) {
    var win = BrowserWindow.fromId(winId);
    if (!win) { throw new Error("WebBat: Obsidian window " + winId + " was not found"); }
    if (!ViewCtor) { throw new Error("WebBat: this Electron build has no WebContentsView"); }

    var id = ++seq;
    var ses = wireSession(options.partition);
    var rules = options.rules || null;
    var view = new ViewCtor({
      webPreferences: {
        session: ses,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        safeDialogs: true,
        spellcheck: true,
        backgroundThrottling: false,
        navigateOnDragDrop: false,
        // Chromium's own PDF viewer and image documents live behind this flag;
        // without it a PDF link in a tab downloads instead of opening.
        plugins: true,
        autoplayPolicy: rules && rules.blockAutoplay ? "document-user-activation-required" : "no-user-gesture-required",
        zoomFactor: Number(options.zoom) || 1,
        devTools: options.devTools === true
      }
    });
    var wc = view.webContents;
    var entry = {
      id: id,
      view: view,
      wc: wc,
      win: win,
      attached: false,
      zoom: Number(options.zoom) || 1,
      favicon: null,
      title: "",
      url: "",
      dark: options.dark === true || !!(rules && rules.dark),
      darkKey: null,
      readerOn: false,
      styleKey: null,
      creds: null,
      overrideRules: null
    };
    hosts.set(id, entry);

    try { view.setBackgroundColor("#ffffff"); } catch (e) {}
    // Pinch-to-zoom is Chromium's own visual zoom: the page is not laid out
    // again, so the reading column keeps the width it had.
    try { wc.setVisualZoomLevelLimits(1, 5).catch(function () {}); } catch (e) {}

    wc.setWindowOpenHandler(function (details) {
      // A popup has no window of its own here; the pane opens the URL as a tab
      // instead, which is what "open in a new tab" means in this browser.
      var target = safeUrl(details.url);
      if (target) { push({ type: "popup", hostId: id, url: target }); }
      else { push({ type: "popup-blocked", hostId: id, url: null }); }
      return { action: "deny" };
    });
    wc.on("will-navigate", function (event, url) {
      if (String(url) !== "about:blank" && !safeUrl(url)) {
        event.preventDefault();
        push({ type: "blocked", hostId: id, url: String(url), reason: "WebBat only opens http, https and file URLs" });
      }
    });
    wc.on("did-start-loading", function () { push({ type: "loading-start", hostId: id }); });
    wc.on("did-stop-loading", function () { push({ type: "loading-stop", hostId: id }); });
    wc.on("did-finish-load", function () { afterLoad(entry); });
    wc.on("page-title-updated", function (event, title) {
      entry.title = String(title || "");
      push({ type: "title", hostId: id, title: entry.title });
    });
    wc.on("did-navigate", function (event, url) { reportNavigation(id, entry, url); });
    wc.on("did-navigate-in-page", function (event, url, isMainFrame) { if (isMainFrame) { reportNavigation(id, entry, url); } });
    wc.on("page-favicon-updated", function (event, favicons) { fetchFavicon(id, entry, favicons); });
    wc.on("did-fail-load", function (event, code, description, validatedURL, isMainFrame) {
      if (isMainFrame) {
        push({ type: "failed", hostId: id, url: String(validatedURL || ""), code: Number(code) || 0, description: String(description || "") });
      }
    });
    wc.on("render-process-gone", function (event, details) {
      push({ type: "crashed", hostId: id, reason: String((details && details.reason) || "crashed") });
    });
    wc.on("found-in-page", function (event, result) {
      push({
        type: "find",
        hostId: id,
        matches: Number((result && result.matches) || 0),
        active: Number((result && result.activeMatchOrdinal) || 0),
        final: !!(result && result.finalUpdate)
      });
    });
    wc.on("zoom-changed", function () {
      var zoom = 1;
      try { zoom = wc.getZoomFactor(); } catch (e) {}
      entry.zoom = zoom;
      push({ type: "zoom", hostId: id, zoom: zoom });
    });
    wc.on("audio-state-changed", function (event) {
      push({ type: "audible", hostId: id, audible: !!(event && event.audible) });
    });
    wc.on("enter-html-full-screen", function () { push({ type: "fullscreen", hostId: id, on: true }); });
    wc.on("leave-html-full-screen", function () { push({ type: "fullscreen", hostId: id, on: false }); });
    wc.on("context-menu", function (event, params) {
      push({
        type: "context-menu",
        hostId: id,
        target: {
          linkUrl: String((params && params.linkURL) || ""),
          mediaUrl: String((params && params.srcURL) || ""),
          selectionText: String((params && params.selectionText) || ""),
          pageUrl: String((params && params.pageURL) || entry.url || ""),
          isEditable: !!(params && params.isEditable),
          x: Number((params && params.x) || 0),
          y: Number((params && params.y) || 0)
        }
      });
    });

    return id;
  }

  function withHost(hostId) {
    var entry = hosts.get(hostId);
    if (!entry) { return null; }
    return entry;
  }

  var service = {
    capabilities: function () {
      return {
        webContentsView: !!ViewCtor,
        electron: String(process.versions.electron || ""),
        chromium: String(process.versions.chrome || ""),
        node: String(process.versions.node || "")
      };
    },

    create: createHost,

    load: function (hostId, url) {
      var entry = withHost(hostId);
      var safe = safeUrl(url);
      if (!entry || !safe) { return false; }
      // Record the target before the load starts: the sub-resource requests
      // arrive before did-navigate, and the site rules are resolved from here.
      entry.url = safe;
      entry.wc.loadURL(safe).catch(function () {});
      return true;
    },

    back: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      try {
        if (entry.wc.navigationHistory && entry.wc.navigationHistory.canGoBack()) { entry.wc.navigationHistory.goBack(); return true; }
        if (entry.wc.canGoBack()) { entry.wc.goBack(); return true; }
      } catch (e) {}
      return false;
    },

    forward: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      try {
        if (entry.wc.navigationHistory && entry.wc.navigationHistory.canGoForward()) { entry.wc.navigationHistory.goForward(); return true; }
        if (entry.wc.canGoForward()) { entry.wc.goForward(); return true; }
      } catch (e) {}
      return false;
    },

    reload: function (hostId, ignoreCache) {
      var entry = withHost(hostId);
      if (!entry) { return; }
      try { ignoreCache ? entry.wc.reloadIgnoringCache() : entry.wc.reload(); } catch (e) {}
    },

    hardReload: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return; }
      try { entry.wc.reloadIgnoringCache(); } catch (e) {}
    },

    stop: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return; }
      try { entry.wc.stop(); } catch (e) {}
    },

    setZoom: function (hostId, zoom) {
      var entry = withHost(hostId);
      if (!entry) { return 1; }
      var clamped = Math.min(3, Math.max(0.4, Number(zoom) || 1));
      try { entry.wc.setZoomFactor(clamped); } catch (e) {}
      entry.zoom = clamped;
      return clamped;
    },

    /**
     * Text-only zoom. The base size of each element is read in one pass before
     * any is written, otherwise a parent's new size would change a child's
     * computed size and the sizes would compound down the tree.
     */
    setTextZoom: function (hostId, percent) {
      var entry = withHost(hostId);
      if (!entry) { return 100; }
      var value = Math.min(250, Math.max(50, Math.round(Number(percent) || 100)));
      var script = entry.wc.executeJavaScript(TEXT_ZOOM_SCRIPT + "(" + value + ")", false);
      script.catch(function () {});
      return value;
    },

    /**
     * Pinch zoom, through DevTools' page scale: the visual viewport is
     * magnified and the page keeps the layout it was rendered with.
     */
    setPinch: function (hostId, scale) {
      var entry = withHost(hostId);
      if (!entry) { return 1; }
      var value = Math.min(5, Math.max(1, Number(scale) || 1));
      try {
        var dbg = entry.wc.debugger;
        if (!dbg.isAttached()) { dbg.attach("1.3"); }
        dbg.sendCommand("Emulation.setPageScaleFactor", { pageScaleFactor: value }).catch(function () {});
      } catch (e) {
        return entry.pinch || 1;
      }
      entry.pinch = value;
      return value;
    },

    /**
     * Freeze a background page with Chromium's own lifecycle state. A frozen
     * page keeps its document, scroll position and form values; only its
     * timers stop, which is what a browser does with a sleeping tab.
     */
    freeze: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return Promise.resolve(false); }
      var dbg = null;
      var attachedHere = false;
      try {
        dbg = entry.wc.debugger;
        if (!dbg.isAttached()) { dbg.attach("1.3"); attachedHere = true; }
      } catch (e) { return Promise.resolve(false); }
      try {
        return dbg.sendCommand("Page.setWebLifecycleState", { state: "frozen" }).then(function () {
          entry.frozen = true;
          return true;
        }).catch(function () {
          entry.frozen = false;
          // Leave the debugger as it was found: a failed freeze must not keep
          // the page's DevTools channel open.
          if (attachedHere) { try { dbg.detach(); } catch (e2) {} }
          return false;
        });
      } catch (e) {
        if (attachedHere) { try { dbg.detach(); } catch (e2) {} }
        return Promise.resolve(false);
      }
    },

    thaw: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return Promise.resolve(false); }
      var dbg = null;
      var attachedHere = false;
      try {
        dbg = entry.wc.debugger;
        if (!dbg.isAttached()) { dbg.attach("1.3"); attachedHere = true; }
      } catch (e) { return Promise.resolve(false); }
      try {
        return dbg.sendCommand("Page.setWebLifecycleState", { state: "active" }).then(function () {
          entry.frozen = false;
          return true;
        }).catch(function () {
          if (attachedHere) { try { dbg.detach(); } catch (e2) {} }
          return false;
        });
      } catch (e) {
        if (attachedHere) { try { dbg.detach(); } catch (e2) {} }
        return Promise.resolve(false);
      }
    },

    find: function (hostId, text, forward, findNext) {
      var entry = withHost(hostId);
      if (!entry) { return 0; }
      if (!text) {
        entry.wc.executeJavaScript("(" + findScript + ")(\"\")", false).catch(function () {});
        return 0;
      }
      var options = { restart: findNext !== true, advance: findNext === true, backward: forward === false };
      // Wrapped so a page-side exception comes back as data instead of a
      // generic "script failed to execute" with no reason.
      var code = "(function () { try { return (" + findScript + ")(" + JSON.stringify(String(text)) + ", " + JSON.stringify(options) + "); } catch (error) { return { matches: 0, active: 0, error: String((error && error.message) || error) }; } })()";
      entry.wc.executeJavaScript(code, false)
        .then(function (result) {
          push({
            type: "find",
            hostId: hostId,
            matches: Number((result && result.matches) || 0),
            active: Number((result && result.active) || 0),
            final: true
          });
        })
        .catch(function (error) {
          push({ type: "find", hostId: hostId, matches: 0, active: 0, final: true });
        });
      return 0;
    },

    stopFind: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return; }
      entry.wc.executeJavaScript("(" + findScript + ")(\"\")", false).catch(function () {});
    },

    snapshot: function (hostId, token) {
      var entry = withHost(hostId);
      if (!entry) {
        push({ type: "snapshot", hostId: hostId, token: token, snapshot: null, error: "this tab has no page" });
        return;
      }
      entry.wc.executeJavaScript("(" + snapshotScript + ")()", false).then(function (result) {
        push({ type: "snapshot", hostId: hostId, token: token, snapshot: result || null, error: null });
      }).catch(function (error) {
        push({ type: "snapshot", hostId: hostId, token: token, snapshot: null, error: String((error && error.message) || error) });
      });
    },

    source: function (hostId, token) {
      var entry = withHost(hostId);
      if (!entry) {
        push({ type: "source", hostId: hostId, token: token, html: null });
        return;
      }
      entry.wc.executeJavaScript("document.documentElement.outerHTML", false).then(function (html) {
        push({ type: "source", hostId: hostId, token: token, html: typeof html === "string" ? html : null });
      }).catch(function () {
        push({ type: "source", hostId: hostId, token: token, html: null });
      });
    },

    setMuted: function (hostId, on) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      try { entry.wc.setAudioMuted(!!on); } catch (e) { return false; }
      return !!on;
    },

    isMuted: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      try { return !!entry.wc.isAudioMuted(); } catch (e) { return false; }
    },

    /**
     * Chromium's own print-to-PDF, the same engine Chrome's "Save as PDF" uses.
     * The bytes go back as base64 so the plugin can write them into the vault.
     */
    pdf: function (hostId, token, options) {
      var entry = withHost(hostId);
      if (!entry) {
        push({ type: "pdf", hostId: hostId, token: token, data: null });
        return;
      }
      var print = { printBackground: true, preferCSSPageSize: true };
      if (options && typeof options === "object") {
        if (typeof options.pageRanges === "string" && options.pageRanges) { print.pageRanges = options.pageRanges; }
        if (typeof options.pageSize === "string" && options.pageSize) {
          print.pageSize = options.pageSize;
          // A named paper size must win over a CSS @page rule, or the choice
          // would silently do nothing on a page that sets its own size.
          print.preferCSSPageSize = false;
        }
        if (typeof options.landscape === "boolean") { print.landscape = options.landscape; }
        if (typeof options.printBackground === "boolean") { print.printBackground = options.printBackground; }
        if (typeof options.scale === "number" && isFinite(options.scale)) {
          print.scale = Math.min(2, Math.max(0.1, options.scale));
        }
        if (options.margins && typeof options.margins === "object") {
          print.margins = {
            top: Number(options.margins.top) || 0,
            right: Number(options.margins.right) || 0,
            bottom: Number(options.margins.bottom) || 0,
            left: Number(options.margins.left) || 0
          };
        }
      }
      entry.wc.printToPDF(print).then(function (buffer) {
        var data = null;
        try { data = buffer ? buffer.toString("base64") : null; } catch (e) { data = null; }
        push({ type: "pdf", hostId: hostId, token: token, data: data });
      }).catch(function () {
        push({ type: "pdf", hostId: hostId, token: token, data: null });
      });
    },

    /**
     * One row per page: the process id Chromium gave it, and the memory and CPU
     * Electron reports for that process. This is the pane's task manager.
     */
    metrics: function () {
      var byPid = {};
      try {
        var list = electron.app.getAppMetrics();
        for (var i = 0; i < list.length; i++) { byPid[list[i].pid] = list[i]; }
      } catch (e) {}
      var out = [];
      hosts.forEach(function (entry, id) {
        var pid = 0;
        try { pid = entry.wc.getOSProcessId(); } catch (e) { pid = 0; }
        var metric = byPid[pid];
        var memory = 0;
        var cpu = 0;
        if (metric) {
          memory = metric.memory && typeof metric.memory.workingSetSize === "number"
            ? Math.round(metric.memory.workingSetSize / 1024)
            : 0;
          cpu = metric.cpu && typeof metric.cpu.percentCPUUsage === "number"
            ? Math.round(metric.cpu.percentCPUUsage * 10) / 10
            : 0;
        }
        out.push({ hostId: id, pid: pid, memory: memory, cpu: cpu });
      });
      return out;
    },

    /**
     * Every process the app runs, from Electron's own metrics: the browser
     * process, the GPU process, utilities and each page's renderer.
     */
    appMetrics: function () {
      var out = [];
      try {
        var list = electron.app.getAppMetrics();
        for (var i = 0; i < list.length; i++) {
          var metric = list[i];
          var title = "";
          try { title = String(metric.name || metric.serviceName || ""); } catch (e) { title = ""; }
          out.push({
            pid: Number(metric.pid || 0),
            type: String(metric.type || "Unknown"),
            cpu: metric.cpu && typeof metric.cpu.percentCPUUsage === "number"
              ? Math.round(metric.cpu.percentCPUUsage * 10) / 10
              : 0,
            memory: metric.memory && typeof metric.memory.workingSetSize === "number"
              ? Math.round(metric.memory.workingSetSize / 1024)
              : 0,
            title: title
          });
        }
      } catch (e) {}
      return out;
    },

    /**
     * The operating system's keychain, through Electron's safeStorage. When no
     * keychain is available this answers null, and the plugin keeps the secret
     * out of the data file instead of writing it in the clear.
     */
    safeEncrypt: function (text) {
      try {
        var safe = electron.safeStorage;
        if (!safe || typeof safe.isEncryptionAvailable !== "function" || !safe.isEncryptionAvailable()) { return null; }
        if (typeof Buffer === "undefined") { return null; }
        var buffer = safe.encryptString(String(text || ""));
        return buffer && buffer.toString ? buffer.toString("base64") : null;
      } catch (e) { return null; }
    },

    safeDecrypt: function (data) {
      try {
        var safe = electron.safeStorage;
        if (!safe || typeof safe.isEncryptionAvailable !== "function" || !safe.isEncryptionAvailable()) { return null; }
        if (typeof Buffer === "undefined") { return null; }
        var buffer = Buffer.from(String(data || ""), "base64");
        if (!buffer || !buffer.length) { return null; }
        return String(safe.decryptString(buffer));
      } catch (e) { return null; }
    },

    setDownloadDir: function (dir) {
      downloadDir = String(dir || "");
      return downloadDir;
    },

    setAskDownloads: function (on) {
      askDownloads = !!on;
      return askDownloads;
    },

    /** The plugin chose a path for a paused download: write there and resume. */
    answerDownload: function (id, path) {
      var url = "";
      var ses = null;
      var waiting = awaitingAnswer.get(id);
      if (waiting) {
        awaitingAnswer.delete(id);
        url = waiting.url;
        ses = waiting.ses;
      } else {
        var item = downloads.get(id);
        ses = downloadSessions.get(id);
        if (!item || !ses) { return false; }
        try { url = String(item.getURL() || ""); } catch (e) { return false; }
        if (!url) { return false; }
        // Chromium only takes a save path inside will-download, so the item is
        // dropped and the same address is fetched again with the chosen path.
        try { supersededItems.add(item); } catch (e) {}
      }
      if (!url || !ses) { return false; }
      pendingAnswer = { id: id, url: url, path: String(path) };
      try {
        ses.downloadURL(url);
        return true;
      } catch (e) {
        pendingAnswer = null;
        return false;
      }
    },

    /** Electron's own print call: it opens the system print dialog. */
    print: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      try {
        entry.wc.print({ silent: false, printBackground: true });
        return true;
      } catch (e) { return false; }
    },

    /** Save the page as one HTML file, the way a browser's "Save page" does. */
    savePage: function (hostId, token, path) {
      var entry = withHost(hostId);
      if (!entry) {
        push({ type: "saved", hostId: hostId, token: token, ok: false });
        return;
      }
      entry.wc.savePage(String(path), "HTMLOnly").then(function () {
        push({ type: "saved", hostId: hostId, token: token, ok: true });
      }).catch(function () {
        push({ type: "saved", hostId: hostId, token: token, ok: false });
      });
    },

    /** Per-site font and colour overrides, as one injected stylesheet. */
    setStyle: function (hostId, css) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      try {
        if (entry.styleKey) { entry.wc.removeInsertedCSS(entry.styleKey).catch(function () {}); }
      } catch (e) {}
      entry.styleKey = null;
      if (!css) { return true; }
      try {
        entry.wc.insertCSS(String(css)).then(function (key) { entry.styleKey = key; }).catch(function () {});
      } catch (e) { return false; }
      return true;
    },

    /** Play, pause or report the page's own media elements. */
    media: function (hostId, action) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      var script = "(function (action) {" +
        "var items = Array.prototype.slice.call(document.querySelectorAll('video,audio'));" +
        "var playing = items.filter(function (el) { return !el.paused && !el.ended; });" +
        "var target = playing[0] || items[0] || null;" +
        "if (!target) { return JSON.stringify({ playing: false, title: '', count: 0 }); }" +
        "if (action === 'pause') { try { target.pause(); } catch (e) {} }" +
        "if (action === 'play') { try { var p = target.play(); if (p && p.catch) { p.catch(function () {}); } } catch (e) {} }" +
        "return JSON.stringify({ playing: !target.paused && !target.ended, title: String(document.title || ''), count: items.length });" +
        "})(" + JSON.stringify(String(action || "state")) + ")";
      entry.wc.executeJavaScript(script, false).then(function (raw) {
        var parsed = null;
        try { parsed = JSON.parse(String(raw)); } catch (e) { parsed = null; }
        push({
          type: "media",
          hostId: hostId,
          playing: !!(parsed && parsed.playing),
          title: String((parsed && parsed.title) || ""),
          count: Number((parsed && parsed.count) || 0)
        });
      }).catch(function () {});
      return true;
    },

    /** Speak the page's text with the page's own speech synthesis. */
    speak: function (hostId, text) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      var script = "(function (text) {" +
        "try {" +
        "if (!window.speechSynthesis) { return false; }" +
        "window.speechSynthesis.cancel();" +
        "var utter = new SpeechSynthesisUtterance(String(text || '').slice(0, 20000));" +
        "utter.rate = 1;" +
        "window.speechSynthesis.speak(utter);" +
        "return true;" +
        "} catch (e) { return false; }" +
        "})(" + JSON.stringify(String(text || "")) + ")";
      entry.wc.executeJavaScript(script, false).catch(function () {});
      return true;
    },

    stopSpeak: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      entry.wc.executeJavaScript("(function () { try { window.speechSynthesis.cancel(); return true; } catch (e) { return false; } })()", false).catch(function () {});
      return true;
    },

    /** Page size and viewport height, for a full-page screenshot. */
    pageSize: function (hostId, token) {
      var entry = withHost(hostId);
      if (!entry) {
        push({ type: "size", hostId: hostId, token: token, width: 0, height: 0, viewport: 0 });
        return;
      }
      var script = "(function () { var doc = document.documentElement; return JSON.stringify({ width: Math.max(doc.scrollWidth, document.body ? document.body.scrollWidth : 0), height: Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0), viewport: window.innerHeight }); })()";
      entry.wc.executeJavaScript(script, false).then(function (raw) {
        var parsed = null;
        try { parsed = JSON.parse(String(raw)); } catch (e) { parsed = null; }
        push({
          type: "size",
          hostId: hostId,
          token: token,
          width: Number((parsed && parsed.width) || 0),
          height: Number((parsed && parsed.height) || 0),
          viewport: Number((parsed && parsed.viewport) || 0)
        });
      }).catch(function () {
        push({ type: "size", hostId: hostId, token: token, width: 0, height: 0, viewport: 0 });
      });
    },

    /**
     * Whether the page looks like an article: an article element and enough
     * text. The automatic reader mode asks this before it turns itself on.
     */
    article: function (hostId, token) {
      var entry = withHost(hostId);
      if (!entry) {
        push({ type: "article", hostId: hostId, token: token, article: false, length: 0 });
        return;
      }
      var script = "(function () {" +
        "var has = !!document.querySelector('article, [role=article], main article');" +
        "var text = String(document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();" +
        "return JSON.stringify({ article: has, length: text.length });" +
        "})()";
      entry.wc.executeJavaScript(script, false).then(function (raw) {
        var parsed = null;
        try { parsed = JSON.parse(String(raw)); } catch (e) { parsed = null; }
        push({
          type: "article",
          hostId: hostId,
          token: token,
          article: !!(parsed && parsed.article),
          length: Number((parsed && parsed.length) || 0)
        });
      }).catch(function () {
        push({ type: "article", hostId: hostId, token: token, article: false, length: 0 });
      });
    },

    scrollTo: function (hostId, y) {
      var entry = withHost(hostId);
      if (!entry) { return 0; }
      entry.wc.executeJavaScript("(function (y) { window.scrollTo(0, y); return window.scrollY; })(" + Number(y || 0) + ")", false).catch(function () {});
      return Number(y || 0);
    },

    /** End one page's renderer, the way a task manager's End process does. */
    crash: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      try { entry.wc.forcefullyCrashRenderer(); return true; } catch (e) { return false; }
    },

    capture: function (hostId, token) {
      var entry = withHost(hostId);
      if (!entry) {
        push({ type: "capture", hostId: hostId, token: token, png: null });
        return;
      }
      // capturePage on a hidden view resolves with an empty image, which the
      // plugin reports as "could not capture" rather than saving a blank file.
      entry.wc.capturePage().then(function (image) {
        var png = null;
        try {
          if (image && !image.isEmpty()) { png = image.toPNG().toString("base64"); }
        } catch (e) { png = null; }
        push({ type: "capture", hostId: hostId, token: token, png: png });
      }).catch(function () {
        push({ type: "capture", hostId: hostId, token: token, png: null });
      });
    },

    reader: function (hostId, options) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      entry.wc.executeJavaScript("(" + readerScript + ")(" + JSON.stringify(options || {}) + ")", false).then(function (on) {
        entry.readerOn = !!on;
        push({ type: "reader", hostId: hostId, on: !!on });
      }).catch(function () {
        push({ type: "reader", hostId: hostId, on: false });
      });
      return true;
    },

    setDark: function (hostId, on) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      entry.dark = !!on;
      if (on) { applyDark(entry); } else { clearDark(entry); }
      push({ type: "dark", hostId: hostId, on: !!on });
      return true;
    },

    setRules: function (hostId, rules) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      entry.overrideRules = rules || null;
      if (rules && rules.dark && !entry.dark) {
        entry.dark = true;
        applyDark(entry);
        push({ type: "dark", hostId: hostId, on: true });
      }
      if (rules && rules.blockAutoplay) { injectAutoplay(entry); }
      return true;
    },

    fillLogin: function (hostId, username, password) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      entry.creds = {
        origin: originOf(entry.url),
        username: String(username || ""),
        password: String(password || "")
      };
      injectAutofill(entry);
      return true;
    },

    downloadUrl: function (hostId, url) {
      var entry = withHost(hostId);
      var safe = safeUrl(url);
      if (!entry || !safe) { return false; }
      try { entry.wc.downloadURL(safe); return true; } catch (e) { return false; }
    },

    exitFullscreen: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      entry.wc.executeJavaScript("(function () { try { if (document.fullscreenElement && document.exitFullscreen) { document.exitFullscreen(); } } catch (e) {} return true; })()", false).catch(function () {});
      return true;
    },

    setBounds: function (hostId, rect) {
      var entry = withHost(hostId);
      if (!entry) { return; }
      if (!rect || rect.width < 2 || rect.height < 2) {
        try { entry.view.setVisible(false); } catch (e) {
          try { entry.view.setBounds({ x: 0, y: 0, width: 0, height: 0 }); } catch (e2) {}
        }
        return;
      }
      var zoom = 1;
      try { zoom = entry.win.webContents.getZoomFactor() || 1; } catch (e) { zoom = 1; }
      if (!entry.attached) {
        try { entry.win.contentView.addChildView(entry.view); entry.attached = true; } catch (e) { return; }
      }
      try {
        entry.view.setBounds({
          x: Math.round(rect.x / zoom),
          y: Math.round(rect.y / zoom),
          width: Math.round(rect.width / zoom),
          height: Math.round(rect.height / zoom)
        });
        entry.view.setVisible(true);
      } catch (e) {}
    },

    focus: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return; }
      try { entry.wc.focus(); } catch (e) {}
    },

    openDevTools: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return false; }
      try { entry.wc.openDevTools({ mode: "detach" }); return true; } catch (e) { return false; }
    },

    destroy: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return; }
      hosts.delete(hostId);
      pendingPermissions.forEach(function (pending, requestId) {
        if (pending.hostId === hostId) {
          pendingPermissions.delete(requestId);
          clearTimeout(pending.timer);
          try { pending.callback(false); } catch (e) {}
        }
      });
      try { if (entry.attached) { entry.win.contentView.removeChildView(entry.view); } } catch (e) {}
      try { entry.wc.close(); } catch (e) {}
    },

    drain: function () {
      var out = events;
      events = [];
      return out;
    },

    downloadDir: function () {
      try { return String(app.getPath("downloads") || ""); } catch (e) { return ""; }
    },

    pauseDownload: function (id) {
      var item = downloads.get(id);
      if (!item) { return false; }
      try {
        if (item.getState() !== "progressing" || item.isPaused()) { return false; }
        item.pause();
        // A pause does not raise an "updated" event on every Electron build,
        // so the new state is reported here to keep the panel in step.
        push({ type: "download", phase: "progressing", download: downloadSnapshot(item, id, downloadStarted.get(id) || Date.now()) });
        return true;
      } catch (e) { return false; }
    },

    resumeDownload: function (id) {
      var item = downloads.get(id);
      if (!item) { return false; }
      try {
        if (!item.canResume()) { return false; }
        item.resume();
        push({ type: "download", phase: "progressing", download: downloadSnapshot(item, id, downloadStarted.get(id) || Date.now()) });
        return true;
      } catch (e) { return false; }
    },

    cancelDownload: function (id) {
      var item = downloads.get(id);
      if (!item) { return false; }
      try { item.cancel(); return true; } catch (e) { return false; }
    },

    answerPermission: function (requestId, granted) {
      return settlePermission(Number(requestId), granted === true);
    },

    setRememberLogins: function (on) {
      rememberLogins = on === true;
      return rememberLogins;
    },

    setPermissionDecisions: function (decisions) {
      permissionDecisions = decisions && typeof decisions === "object" ? decisions : {};
      return true;
    },

    setSiteRules: function (rules) {
      // The request handlers read this map at request time, so a session that
      // is already wired picks up the new rules without being rebuilt.
      siteRules = rules && typeof rules === "object" ? rules : {};
      return true;
    },

    showItemInFolder: function (path) {
      if (typeof path !== "string" || !path) { return; }
      try { shell.showItemInFolder(path); } catch (e) {}
    },

    openPath: function (path) {
      if (typeof path !== "string" || !path) { return false; }
      try {
        var result = shell.openPath(path);
        if (result && typeof result.then === "function") { result.catch(function () {}); }
        return true;
      } catch (e) { return false; }
    },

    openExternal: function (url) {
      var safe = safeUrl(url);
      if (safe && /^https?:/i.test(safe)) {
        try { shell.openExternal(safe); } catch (e) {}
      }
    }
  };

  globalThis.__webbatService = service;
  return true;
})`;
