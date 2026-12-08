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
})()`;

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

  if (!text) { clear(); return { matches: 0, active: 0 }; }
  if (opts.restart || (state.marks && state.marks.length > 0 && state.text !== text)) {
    clear();
  }
  state.text = String(text);

  if (!state.marks || state.marks.length === 0) {
    var needle = String(text);
    var lower = needle.toLowerCase();
    var root = document.body || document.documentElement;
    if (!root) { return { matches: 0, active: 0 }; }
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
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
    var targets = [];
    var node;
    while ((node = walker.nextNode())) { targets.push(node); }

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
        var mark = document.createElement("mark");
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
 * Bridge source. Evaluated in the Electron main process as
 * `(function (electron, config, snapshotScript) { ... })` and then called once.
 * No backticks or template literals inside: this lives in a template string.
 */
export const BRIDGE_SOURCE = String.raw`(function (electron, config, snapshotScript, findScript) {
  "use strict";
  if (globalThis.__webbatService) { return true; }

  var BrowserWindow = electron.BrowserWindow;
  var session = electron.session;
  var shell = electron.shell;
  var app = electron.app;
  var ViewCtor = electron.WebContentsView || null;
  var events = [];
  var hosts = new Map();
  var seq = 0;
  var downloadSeq = 0;
  var MAX_EVENTS = 1000;
  var takenDownloadNames = new Set();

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
    var directory = "";
    try { directory = String(app.getPath("downloads") || ""); } catch (e) { return ""; }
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

  function wireSession(partition) {
    var ses = session.fromPartition(partition);
    if (ses.__webbatWired) { return ses; }
    ses.__webbatWired = true;

    var allowed = config.permissions || [];
    ses.setPermissionRequestHandler(function (wc, permission, callback, details) {
      var origin = (details && (details.requestingUrl || details.requestingOrigin)) || "";
      var granted = allowed.indexOf(String(permission)) !== -1 && /^https?:\/\//i.test(origin);
      push({ type: "permission", permission: String(permission), origin: origin, granted: granted });
      callback(granted);
    });
    ses.setPermissionCheckHandler(function () { return false; });

    ses.on("will-download", function (event, item) {
      var id = ++downloadSeq;
      var startedAt = Date.now();
      function snapshot() {
        return {
          id: id,
          filename: String(item.getFilename() || ""),
          savePath: String(item.getSavePath() || ""),
          url: String(item.getURL() || ""),
          mimeType: String(item.getMimeType() || ""),
          totalBytes: Number(item.getTotalBytes() || 0),
          receivedBytes: Number(item.getReceivedBytes() || 0),
          state: String(item.getState() || "progressing"),
          startedAt: startedAt
        };
      }
      // Chromium needs a save path before the handler returns, otherwise it
      // opens a save dialog (which cannot run here) and cancels the download.
      try { item.setSavePath(chooseSavePath(item.getFilename())); } catch (e) {}
      push({ type: "download", phase: "started", download: snapshot() });
      item.on("updated", function (e, state) {
        push({ type: "download", phase: state === "interrupted" ? "interrupted" : "progressing", download: snapshot() });
      });
      item.once("done", function (e, state) {
        push({ type: "download", phase: String(state), download: snapshot() });
      });
    });

    return ses;
  }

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

  function createHost(winId, options) {
    var win = BrowserWindow.fromId(winId);
    if (!win) { throw new Error("WebBat: Obsidian window " + winId + " was not found"); }
    if (!ViewCtor) { throw new Error("WebBat: this Electron build has no WebContentsView"); }

    var id = ++seq;
    var ses = wireSession(options.partition);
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
        zoomFactor: Number(options.zoom) || 1,
        devTools: options.devTools === true
      }
    });
    var wc = view.webContents;
    var entry = { id: id, view: view, wc: wc, win: win, attached: false, zoom: Number(options.zoom) || 1, favicon: null, title: "", url: "" };
    hosts.set(id, entry);

    try { view.setBackgroundColor("#ffffff"); } catch (e) {}

    wc.setWindowOpenHandler(function (details) {
      // No popup surface in slice 1: deny the window and let the UI decide.
      push({ type: "popup-blocked", hostId: id, url: safeUrl(details.url) });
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
    wc.on("context-menu", function () {
      // Right-click menu is handled by the page; nothing to do here yet.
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

    find: function (hostId, text, forward, findNext) {
      var entry = withHost(hostId);
      if (!entry) { return 0; }
      if (!text) {
        entry.wc.executeJavaScript("(" + findScript + ")(\"\")", false).catch(function () {});
        return 0;
      }
      var options = { restart: findNext !== true, advance: findNext === true, backward: forward === false };
      entry.wc.executeJavaScript("(" + findScript + ")(" + JSON.stringify(String(text)) + ", " + JSON.stringify(options) + ")", false)
        .then(function (result) {
          push({
            type: "find",
            hostId: hostId,
            matches: Number((result && result.matches) || 0),
            active: Number((result && result.active) || 0),
            final: true
          });
        })
        .catch(function () {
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
      entry.wc.executeJavaScript(snapshotScript, false).then(function (result) {
        push({ type: "snapshot", hostId: hostId, token: token, snapshot: result || null, error: null });
      }).catch(function (error) {
        push({ type: "snapshot", hostId: hostId, token: token, snapshot: null, error: String((error && error.message) || error) });
      });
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

    destroy: function (hostId) {
      var entry = withHost(hostId);
      if (!entry) { return; }
      hosts.delete(hostId);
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


    showItemInFolder: function (path) {
      if (typeof path !== "string" || !path) { return; }
      try { shell.showItemInFolder(path); } catch (e) {}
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
