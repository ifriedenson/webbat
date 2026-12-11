# WebBat

**A real browser in an Obsidian pane.** Open a page next to your notes, read it, and clip what you
need into Markdown — without switching apps.

WebBat is the sibling of [PDFBat](https://github.com/): PDFBat puts a PDF viewer in a pane, WebBat
puts a live Chromium page there.

![WebBat's pane beside the vault](docs/pane-0.3.1.png)

## What it actually is

The page is **not an iframe**. WebBat asks Electron's main process for a `WebContentsView` and draws
it over the pane. That is a top-level browsing context with its own session, which is why sites that
send `X-Frame-Options: DENY` or a restrictive `frame-ancestors` CSP still load here, and why the
plugin can read the page for a clip.

**Engine: Chromium**, bundled with Obsidian's own Electron (`Electron 43.8.9`, `Chromium 150` in
Obsidian 1.15.1). The plugin reports the exact versions in its settings and in the console.

**Why not Firefox / Gecko?** Gecko is not embeddable in Electron. Electron is Chromium plus Node; it
has exactly one browser engine and no way to swap it for Servo or Gecko. A Firefox-based pane would
have to be a separate process talking to Obsidian over a socket, with its own window management,
input handling and clipping — a different product, not a plugin. So WebBat uses the engine that is
already there.

If `@electron/remote` is unavailable (a build of Obsidian that disables it), WebBat falls back to an
iframe engine, says so in a banner, and disables what a frame cannot do: history navigation, find,
and reading the page for clips.

## Install

Desktop only. Obsidian has no Electron on mobile, so `isDesktopOnly` is set and the plugin explains
that instead of pretending.

**With BRAT** (recommended while unreleased): add the repository `webbat` in BRAT and let it install
the latest release.

**Manually:** copy `main.js`, `manifest.json` and `styles.css` from a release into
`<vault>/.obsidian/plugins/webbat/`, then enable **WebBat** in Settings → Community plugins.

**From source:**

```bash
npm ci
npm run build
```

`npm run build` type-checks and writes `main.js` and nothing else; `styles.css` is checked in.

## Using it

Click the globe in the ribbon, or run **WebBat: open browser pane**. The pane has a tab strip, a
bookmarks bar, a toolbar with back / forward / reload (which turns into stop while a page loads) /
home, an address bar, find, clip and a menu.

Type an address or a search. Anything that is not a URL is sent to your search engine. Only `http`,
`https`, `about:blank` and — if you enable it — `file:` are ever loaded: `javascript:`, `data:`,
`vbscript:`, `obsidian:` and `chrome:` are refused in the address bar with a notice, and the engine
refuses them again before navigating.

Back and forward are the browser's own session history, not a list the plugin keeps. Errors are shown
in the pane itself: a refused connection, a blocked host or a crashed page puts a banner above the
page with the reason and the code, not a line in a console you have to open.

The last page you visited is remembered per vault, so reopening the pane puts you back where you
were. **Restore closed tab** brings back the last ten, and **reopen last session** opens the tabs
that were there when the pane closed.

Type in the address bar and you get bookmarks and pages you have visited before, ranked on your own
device. **Search suggestions** are a setting, off by default: turning them on sends the half-typed
words to DuckDuckGo, and only DuckDuckGo is supported.

### Tabs

New, close, middle-click close, drag to reorder, pin to the front, duplicate. A pinned tab stays at
the left of the strip. A **private tab** (menu or command) runs on a throwaway session: no history
row is written, and its cookies are gone when it closes. It is a tab, not a separate private window.

### Bookmarks, history and downloads

Bookmarks have folders and a bookmarks bar; **WebBat: bookmark this page** asks which folder to use.
History has a searchable panel. The downloads panel lists every transfer with progress, and can
pause, resume, cancel, open the file or show it in its folder. Resume is offered only when Chromium
says the transfer can continue.

### Reading a page

- **Zoom** is per tab, 40 %–300 %, with a reset.
- **Full screen** makes the page fill the Obsidian window; `Esc` or the page's own control leaves it.
- **Reader mode** extracts the article from the page and shows it as one clean column. It is an
  extraction over the page's own HTML, not Firefox's Readability, so a badly marked-up page can lose
  a caption or a subheading.
- **Find in page** counts matches and steps through them with next and previous, wrapping at either
  end.
- **Night mode** forces dark colours, for one page or for every page. It is a colour filter, not a
  dark theme written by the site: colours can look odd, and images are turned back the right way
  round.

### Page menu, permissions and site settings

Right-click a page or a link for open in a new tab, open in a private tab, copy the link, save the
link, copy an image address, save the image, search the selected text, view source, inspect, and the
site's settings. Inspect needs the plugin's DevTools setting, because DevTools are off by default.

A page that asks for the camera, the microphone, your location, notifications or the clipboard gets
a question in the pane. The answer is remembered for that site only; the remembered answers are
listed in settings and can be cleared.

**Site settings** are per host: block images, block scripts, block cookies, block autoplay, and
forced dark. Nothing here is a filter list; it is a switch per site that you set.

### Logins

WebBat can remember one login per site and fill it in. This is off by default, and what it saves is a
**plain text** username and password in the vault's plugin data file. There is no master password: a
plugin renderer cannot reach the operating system's keychain. Nothing is sent anywhere, and there is
no address or credit-card autofill. Turn it on only for a vault you would keep a password note in.

### Capture

**Capture this page** writes a PNG of the page into the vault. **Copy page text as Markdown** puts
the converted page on the clipboard, and **send this page to a note** writes a clip note. PDFs and
images open inside the tab.

### Commands

| Command | What it does |
| --- | --- |
| WebBat: open browser pane | Show the pane, creating it if needed |
| WebBat: new tab | New tab at the start screen |
| WebBat: new private tab | New tab on a throwaway session |
| WebBat: close tab | Close the active tab |
| WebBat: duplicate tab | A new tab at the same address |
| WebBat: pin or unpin tab | Keep the tab at the front of the strip |
| WebBat: restore closed tab | Reopen the last closed tab (ten are kept) |
| WebBat: reopen last session | Open the tabs the pane had when it closed |
| WebBat: next tab / previous tab | Cycle through tabs |
| WebBat: back / forward | Real history navigation |
| WebBat: reload or stop | Reload, or stop the current load |
| WebBat: reload without cache | Hard reload |
| WebBat: stop loading | Stop without reloading |
| WebBat: go home | The page from settings, or the start screen |
| WebBat: focus address bar | Select the current URL for typing |
| WebBat: find in page | Search the page, with match counts and highlighting |
| WebBat: find next / find previous match | Step through the matches |
| WebBat: zoom in / zoom out / reset zoom | Per-tab zoom, 40 %–300 % |
| WebBat: bookmark this page | Add a bookmark, or remove it |
| WebBat: show bookmarks | Bookmark menu by folder |
| WebBat: show or hide the bookmarks bar | Toggle the bar under the toolbar |
| WebBat: show history | Searchable history panel |
| WebBat: show downloads | Downloads panel with pause, resume and cancel |
| WebBat: site settings for this page | Block images, scripts, cookies, autoplay; force dark |
| WebBat: night mode for this page | Force dark, or stop forcing it |
| WebBat: reader mode | Extract the article and show it cleanly |
| WebBat: capture this page | Save a PNG of the page into the vault |
| WebBat: send this page to a note | Clip the page as a note |
| WebBat: copy page text as Markdown | Put the converted page on the clipboard |
| WebBat: open page in default browser | Hand the URL to the system browser |
| WebBat: clip selection to note | Quote the selection into a new note |
| WebBat: clip full page as Markdown | Convert the page into a note |
| WebBat: clip link only | A note with just the URL, title and date |
| WebBat: clear history | Forget visited pages (bookmarks and clips stay) |

Inside the pane: `Mod+T` new tab, `Mod+W` close tab, `Mod+L` address bar, `Mod+F` find.

### Clipping

Clips go to the folder in settings (default `Clippings/`) as
`YYYY-MM-DD <page title>.md`, with frontmatter:

```yaml
---
title: "The page title"
url: "https://example.com/article"
clipped: 2026-12-08
clipped_at: "2026-12-08T10:35:12.000Z"
clip: page
---
```

`clip` is `page`, `selection` or `link`. Existing notes are never overwritten: the name gets a
counter. The HTML → Markdown conversion is hand-written and unit-tested (headings, lists including
nesting, tables, quotes, code blocks, links, images, entities) rather than pulling in a large
dependency; it is deliberately conservative and drops scripts, styles, forms and navigation.

## Like Firefox? What matches and what does not

[`docs/firefox-parity.md`](docs/firefox-parity.md) compares WebBat with Firefox feature by feature
and says, for each one, whether it is here, planned, or out of reach. The short version:

- **Here:** tabs with pin, duplicate and restore, bookmarks with folders, history with search,
  zoom, find, downloads with pause and resume, popups routed to tabs, private tabs, permission
  prompts with remembered answers, per-site blocking, right-click menus, night mode, reader mode,
  logins, screenshots and clips.
- **Later:** tab groups, tab search, separate popup and private windows, download speed limits,
  custom fonts per site, PDF annotations.
- **Never:** add-ons from addons.mozilla.org, Firefox Sync, a Firefox account, Total Cookie
  Protection, proxy and DNS-over-HTTPS settings, container tabs — each for a reason the parity page
  gives in one line. Mobile is out of reach too: mobile Obsidian has no Electron.

## Safety and privacy

- **No telemetry, ever.** No analytics, no crash reporting, no update pings, no third-party favicon
  service. If a page serves no icon, the tab has no icon.
- **No accounts and no server.** There is nothing to sign into and nothing of the plugin's runs
  anywhere.
- **Nothing leaves the vault** except the requests the pages you open make themselves, and — only if
  you turn it on — the half-typed words sent to DuckDuckGo for search suggestions.
- **No scripts are injected into pages** for browsing. WebBat runs a script in the page only for
  work you asked for: clipping, find in page, reader mode, forcing dark colours, filling a saved
  login and watching a login form to offer to save it. The scripts are plain, readable, and live in
  `src/engine/bridge.ts`.
- **Separate session.** Pages run in their own Chromium partition (`persist:webbat` by default),
  isolated from Obsidian's own session. Cookies and site storage live in Electron's profile
  directory, **not in the vault**. A private tab uses a partition that is discarded when the tab
  closes. History, bookmarks, downloads and logins are plain JSON in
  `.obsidian/plugins/webbat/data.json`.
- **Remembered logins are plain text.** Opt-in, one per site, never sent anywhere, removable in
  settings. There is no master password and no keychain access from a plugin.
- **Locked-down page privileges.** `nodeIntegration: false`, `contextIsolation: true`,
  `sandbox: true`, `webSecurity: true`, `webviewTag: false`. Popups open as tabs instead of windows.
  Permissions (camera, microphone, location, notifications, clipboard) are asked and remembered per
  site, and denied unless you allow them.
- **Why it needs the filesystem and the clipboard.** WebBat writes only the notes and screenshots it
  makes in your vault and the files you download to your Downloads folder, and it reads the
  clipboard only to paste into the address bar and writes it only when you copy a link or the
  page's Markdown. Those two are the point of a browser pane that clips into notes; the plugin
  touches nothing else.

### What WebBat can and cannot sandbox

WebBat can keep a page inside Electron's sandbox, deny it Node, keep its cookies out of Obsidian's
session and out of your vault, and ask you before it gets a permission.

WebBat **cannot** make an untrusted page safe to visit: the page is a real browser page and can do
anything a browser page does — fingerprint you, store data, talk to its own servers. It cannot
prevent a page from phoning home, cannot hide your IP from it, and cannot protect you from a
malicious page exploiting a Chromium bug; that is Chromium's job and Chromium's patching cadence,
not the plugin's. WebBat does not add a tracker blocker or an ad blocker.

## Settings

Search engine URL and whether to ask it for suggestions, home page, clip folder, screenshot folder,
whether to open a clip when it is created, allow `file://` pages, developer tools, night mode, default
zoom, session partition, the permissions that are always allowed, the remembered permission answers,
remembered logins, the sites with overrides, and buttons to clear history and bookmarks.

## What it cannot do (and why)

- **Run on mobile.** Obsidian mobile has no Electron, so there is no Chromium view to embed. The
  plugin says so rather than showing a broken pane. History, bookmarks, clips and logins live in the
  vault, so they still sync with it.
- **Be Firefox.** No Gecko, no add-ons, no Firefox Sync, no Firefox account.
- **Open a separate window.** Popups become tabs; a popup window or a separate private window is
  not implemented.
- **Save passwords the way Firefox does.** Logins are plain text in the vault, with no master
  password, and there is no address or credit-card autofill.
- **Give a site a real dark theme.** Night mode is a colour filter.
- **Block ads or trackers.** No filtering layer.
- **Set a proxy or DNS-over-HTTPS.** Those are Chromium policy in the host app.
- **Show a page's icon if it has none.** No third-party favicon lookup, by design.
- **Keep downloads in a dialog.** Chromium's save dialog cannot be used from a pane, so downloads
  are written to your system Downloads folder with a sanitized, collision-free name.

## Verification

`docs/verification.md` records a real run: Obsidian under Xvfb, driven over the DevTools protocol,
with the plugin loading, a page rendering in a `WebContentsView`, real back/forward, tabs, find,
zoom, error banners, all three clips written to disk, history persisted and a download completing,
in a 1280-wide window and in a 390-wide window with Obsidian's mobile flags set. The screenshots in
`docs/` come from that run.

```bash
npm test          # unit tests
npm run typecheck # tsc --noEmit
npm run build     # typecheck + bundle
npm run verify    # the CDP run (needs Obsidian and a display; see docs/verification.md)
```

## Licence

MIT. See [LICENSE](LICENSE).
