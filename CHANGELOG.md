# Changelog

## 0.4.0

The features Chrome has that WebBat did not, and the last gaps against Firefox and Safari. The full
comparison is in [docs/chrome-parity.md](docs/chrome-parity.md); the Firefox and Safari pages were
updated where a row moved.

### Added

- Tab search: a filter over the tab overview, matching titles and addresses.
- Tab mute: a speaker button on the tab and a Mute item in the tab menu, driven by Chromium's own
  audio state.
- Sleeping tabs: a background tab can be unloaded and reloads when you pick it, by hand or after a
  set number of idle minutes (off by default). Pinned, private and playing tabs never sleep.
- Save the page as a PDF into the vault, through Chromium's own print-to-PDF.
- Task manager: a process id, memory and CPU for each tab, from Electron's process metrics, with a
  sleep button per row.
- Bookmark manager: every bookmark grouped by folder, with folder rename and delete and bookmark
  delete.

### Changed

- The tab overview has a search box, so it is also Chrome's tab search.
- The site settings dialog shows a saved zoom and can reset it.

## 0.3.1

The features Safari has that WebBat did not. The full comparison is in
[docs/safari-parity.md](docs/safari-parity.md).

### Added

- Reading list: keep a page for later, mark it read or unread, and see the unread count. An entry is
  a URL and a title in the vault, not an offline copy.
- Tab overview: every open tab as a card, with a click to switch and a close button.
- Tab groups: save the open tabs under a name and open the group again later. Opening a group closes
  the unpinned tabs and opens its pages in their place; pinned tabs stay.
- Start page with favourites (bookmarks in the bar root), frequently visited pages from local
  history, and the reading list.
- Per-site zoom that outlives the tab: a zoom set on a host is saved and applied to the next tab on
  that host. Reset to 100 % removes the rule.
- Reader mode text size and column width, from settings.
- Downloads: **Clear finished** removes completed and cancelled rows and leaves the files alone.
- Keyboard shortcuts: default hotkeys for find, reading list, tab overview, tab groups, bookmark,
  history, downloads, reader, night mode, copy as Markdown, private tab and the address bar, plus a
  list of them in the pane.

### Changed

- The start page is rebuilt when it comes back into view, so a new bookmark or reading list entry
  shows up without reopening the pane.
- The site settings dialog shows a saved zoom and can reset it.

## 0.3.0

The features Firefox has that WebBat did not. The full comparison is in
[docs/firefox-parity.md](docs/firefox-parity.md).

### Added

- Tabs: pin to the front of the strip, duplicate, restore closed (the last 10) and
  **reopen last session**.
- Home button, hard reload without the cache, searchable history panel, bookmark folders and a
  bookmarks bar.
- Search-engine suggestions in the address bar, off by default and DuckDuckGo only, because it
  sends the half-typed query to the engine.
- Page full screen (the page fills the Obsidian window) and reader mode, an article extraction over
  the page's own DOM.
- Find next and find previous commands, wrapping at either end.
- Downloads: pause, resume, cancel, open, and show in folder. Resume is offered only when Chromium
  says the transfer can resume.
- `window.open` and `target="_blank"` now open a new tab instead of being reported as blocked.
- Private tabs on a throwaway partition: no history row, and no cookies left after the tab closes.
- Permission prompts for camera, microphone, location, notifications and the clipboard, with the
  answer remembered per site and listed in settings.
- Per-site settings: block images, scripts, cookies and autoplay, and forced dark. Reachable from
  the page menu and from a command.
- Right-click menu for the page and for links: open in a new tab or a private tab, copy or save the
  link, copy an image address, save the image, search the selection, view source, inspect, and the
  site's settings.
- Night mode for one page or for every page. It is a colour filter, not a site theme.
- Remembered logins with fill-in, off by default and stored as plain text in the vault's plugin
  data file. No address or credit-card autofill.
- Capture the page as a PNG into the vault, and copy the page text as Markdown to the clipboard.
- PDFs and images open inside the tab, through Chromium's own viewers.
- Unit tests for bookmarks, find, downloads and site settings, alongside the existing history
  tests.

### Changed

- The release now carries four files: `main.js`, `manifest.json`, `styles.css` and `SHA256SUMS`.
- The verification run covers a 1280-wide window and a 390-wide window with Obsidian's mobile flags
  set, so the mobile case is shown rather than described.

### Limits

- Night mode inverts colours; it is not a dark theme written by the site.
- Reader mode is an extraction, not Firefox's Readability.
- Logins are plain text in the vault. Turn the feature on only for a vault you would keep a
  password note in.
- Still missing: tab groups, tab search, separate popup and private windows, add-ons, Firefox Sync,
  proxy and DNS-over-HTTPS settings, and mobile.

## 0.2.1

Fixes from the Obsidian plugin scan. No new features; the version number changes so the plugin is
scanned and released again.

### Fixed

- Removed the `any` types and the rule-disabling comment in the Chromium engine; the bridge, the
  remote module and its events now have real types.
- Replaced `workspace.revealLeaf` (Obsidian 1.7.2) with `workspace.setActiveLeaf`, so `minAppVersion`
  stays at 1.7.0.
- Replaced the deprecated `workspace.activeLeaf` with `getActiveViewOfType` and `getMostRecentLeaf`.
- Settings use `Setting.setHeading()` instead of hand-made heading elements.
- Removed the deprecated `setDynamicTooltip`; the slider shows its value on its own.
- Control characters are stripped with a loop instead of a regular expression range.
- Elements are created with `createEl` instead of `document.createElement`.
- The engine uses `window.require` instead of `globalThis`.

### Changed

- Command ids no longer repeat the plugin id (`open-pane`, not `webbat-open-pane`). Hotkeys bound to
  the old ids are not carried over; bind them again if you had them.
- Releases carry only `main.js`, `manifest.json` and `styles.css`, and the two built files get a
  GitHub build-provenance attestation.

## 0.2.0

First working release: a real Chromium browser in an Obsidian pane.

### Added

- A browser pane backed by an Electron `WebContentsView` — a top-level Chromium page, not an
  iframe — positioned over the Obsidian view and hidden whenever the leaf is inactive or a modal is
  open.
- Tabs: new, close, middle-click close, drag to reorder, per-tab title, favicon, loading state and
  its own page.
- Toolbar: back, forward and reload (which becomes stop while loading), each reflecting the active
  tab.
- Address bar with URL normalisation, search fallback, history autocomplete and bookmark
  suggestions.
- Real session history for back and forward.
- Persistent history (max 5 000 pages), bookmarks, and the last page per vault.
- Find in page with match counts and highlighting.
- Per-tab zoom from 40 % to 300 %, remembered per tab.
- Clipping into notes: selection, full page as Markdown, or link only, each with title, URL, date
  and clip kind in the frontmatter, and collision-free file names.
- Downloads through Chromium's own pipeline, saved to the system Downloads folder with sanitized,
  unique names, listed in a modal with progress.
- Open the current page in the system browser.
- Settings: search engine, clip folder, `file://` pages, DevTools, default zoom, session partition,
  and four permissions (all denied by default).
- An iframe fallback engine with a visible banner when `@electron/remote` is unavailable.
- 131 unit tests covering URL handling, history and ranking, HTML to Markdown, download naming and
  tab logic, plus a 25-check CDP verification run against real Obsidian.

### Fixed

- List items lost their `-` / `1.` markers when clipping, and nested lists lost their indentation.
- `localhost:3000` was parsed as a URI scheme instead of a host.
- An empty selection clip produced a bare `>` instead of saying nothing was selected.
- Whitespace inside text nodes was not collapsed the way HTML renders it, so clipped paragraphs
  kept source line breaks.
- Find in page never reported matches: Chromium only completes a find request for a focused page,
  and the search box lives in the renderer. Find now walks the page's text itself.
- Downloads were cancelled because Chromium needs a save path before the download handler returns.

## 0.1.0

Initial scaffold: build tooling, types, engine contracts. Never released.
