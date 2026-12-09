# WebBat

**A real browser in an Obsidian pane.** Open a page next to your notes, read it, and clip what you
need into Markdown — without switching apps.

WebBat is the sibling of [PDFBat](https://github.com/): PDFBat puts a PDF viewer in a pane, WebBat
puts a live Chromium page there.

![WebBat's pane beside the vault](docs/screenshot.png)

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
toolbar with back / forward / reload (which turns into stop while a page loads), an address bar, find,
clip and a menu.

Type an address or a search. Anything that is not a URL is sent to your search engine. Only `http`,
`https`, `about:blank` and — if you enable it — `file:` are ever loaded: `javascript:`, `data:`,
`vbscript:`, `obsidian:` and `chrome:` are refused in the address bar with a notice, and the engine
refuses them again before navigating.

Back and forward are the browser's own session history, not a list the plugin keeps. Errors are shown
in the pane itself: a refused connection, a blocked host or a crashed page puts a banner above the
page with the reason and the code, not a line in a console you have to open.

The last page you visited is remembered per vault, so reopening the pane puts you back where you were.

### Commands

| Command | What it does |
| --- | --- |
| WebBat: open browser pane | Show the pane, creating it if needed |
| WebBat: new tab | New tab at the start screen |
| WebBat: close tab | Close the active tab |
| WebBat: next tab / previous tab | Cycle through tabs |
| WebBat: back / forward | Real history navigation |
| WebBat: reload or stop | Reload, or stop the current load |
| WebBat: stop loading | Stop without reloading |
| WebBat: focus address bar | Select the current URL for typing |
| WebBat: find in page | Search the page, with match counts and highlighting |
| WebBat: zoom in / zoom out / reset zoom | Per-tab zoom, 40 %–300 % |
| WebBat: bookmark this page | Add or remove a bookmark |
| WebBat: show bookmarks | Bookmark menu |
| WebBat: show downloads | Downloads list, live from Chromium's download events |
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

## Safety and privacy

- **No telemetry, ever.** No analytics, no crash reporting, no update pings, no third-party favicon
  service. If a page serves no icon, the tab has no icon.
- **Nothing leaves the vault** except the requests the pages you open make themselves.
- **No scripts are injected into pages** for browsing. Three operations run a script in the page,
  and only when you ask for them: clipping (reading the text), find-in-page (counting and
  highlighting matches), and nothing else. The script source is plain, readable and in
  `src/engine/bridge.ts`.
- **Separate session.** Pages run in their own Chromium partition (`persist:webbat` by default),
  isolated from Obsidian's own session. Cookies and site storage live in Electron's profile
  directory, **not in the vault** — WebBat writes no cookie, password or token into your notes.
  History, bookmarks and the download list are plain JSON in `.obsidian/plugins/webbat/data.json`.
- **Locked-down page privileges.** `nodeIntegration: false`, `contextIsolation: true`,
  `sandbox: true`, `webSecurity: true`, `webviewTag: false`, popups denied. Permissions (media,
  clipboard, notifications) are denied unless you allow them in settings, and only for `http(s)`
  origins.
- **No password manager.** Chromium's built-in password saving is not enabled; do not type
  credentials into a pane you would not type into a browser profile.
- **Why it needs the filesystem and the clipboard.** WebBat writes only the notes it clips in your
  vault and the files you download to your Downloads folder, and it reads the clipboard only to
  paste into the address bar and writes it only when you copy a link. Those two are the point of a
  browser pane that clips into notes; the plugin touches nothing else.

### What WebBat can and cannot sandbox

WebBat can keep a page inside Electron's sandbox, deny it Node, deny popups and permissions, and keep
its cookies out of Obsidian's session and out of your vault.

WebBat **cannot** make an untrusted page safe to visit: the page is a real browser page and can do
anything a browser page does — fingerprint you, store data, talk to its own servers. It cannot
prevent a page from phoning home, cannot hide your IP from it, and cannot protect you from a
malicious page exploiting a Chromium bug; that is Chromium's job and Chromium's patching cadence,
not the plugin's. WebBat does not add a tracker blocker or an ad blocker.

## Settings

Search engine URL (keep `{query}`), clip folder, whether to open a clip when it is created, allow
`file://` pages, developer tools, default zoom, session partition, the four permissions, and buttons
to clear history and bookmarks.

## What it cannot do (and why)

- **Run on mobile.** Obsidian mobile has no Electron, so there is no Chromium view to embed. The
  plugin says so rather than showing a broken pane.
- **Open popups.** `window.open` is denied and reported as a notice; slice 1 has no second window.
- **Save passwords or fill in logins.** Not implemented; the pane keeps cookies for sites you log
  into, in its own partition.
- **Block ads or trackers.** No filtering layer.
- **Show a page's icon if it has none.** No third-party favicon lookup, by design.
- **Keep downloads in a dialog.** Chromium's save dialog cannot be used from a pane, so downloads
  are written to your system Downloads folder with a sanitized, collision-free name.

## Verification

`docs/verification.md` records a real run: Obsidian 1.15.1 under Xvfb, driven over the DevTools
protocol, with the plugin loading, a page rendering in a `WebContentsView`, real back/forward,
tabs, find, zoom, error banners, all three clips written to disk, history persisted and a download
completing. The screenshots in `docs/` come from that run.

```bash
npm test          # unit tests
npm run typecheck # tsc --noEmit
npm run build     # typecheck + bundle
npm run verify    # the CDP run (needs Obsidian and a display; see docs/verification.md)
```

## Licence

MIT. See [LICENSE](LICENSE).
