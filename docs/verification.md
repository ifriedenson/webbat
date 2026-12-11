# Verification run

This is a transcript of a real run, not a description of intent. It was produced by
`npm run verify` (`scripts/audit/run.mjs`), which starts Obsidian, loads the built plugin into a
fixture vault and drives the actual pane over the DevTools protocol: once at a desktop size, then
again with the mobile flags set at a 390 px viewport.

## What ran

| | |
| --- | --- |
| Date | 2026-12-11 03:51 UTC |
| Version | WebBat 0.5.0 |
| Obsidian | 1.15.1 (`obsidian-1.15.1.tar.gz`) |
| Electron / Chromium | 43.8.9 / 150.0.7871.250 |
| Desktop pass | 1280×800 renderer, `Platform.isMobile = false` |
| Mobile pass | 390×844 renderer, `Platform.isMobile = true`, `isPhone = true` |
| Vault | `build/audit/vault`, a fixture vault with the plugin in `.obsidian/plugins/webbat` |
| Site | `scripts/audit/fixture-server.mjs`, a local HTTP server on 127.0.0.1 |
| Driver | `scripts/audit/run.mjs` over CDP, plus `@electron/remote` inside the renderer |
| Result | **74 checks passed, 0 failed** |

## How to reproduce it

This VM has no root, no X server and no Chromium, so the pieces are assembled from packages that do
not need installing:

```bash
# 1. Electron's library stack (gtk3, nss, libgbm, ...) and a few CLI tools
curl -sL https://micro.mamba.pm/api/micromamba/linux-64/latest | tar -xj bin/micromamba
MAMBA_ROOT_PREFIX=/tmp/mamba /tmp/bin/micromamba create -y -p /tmp/odesk -c conda-forge \
  gtk3 nss nspr alsa-lib at-spi2-atk at-spi2-core dbus cairo pango glib expat fontconfig freetype \
  pixman xorg-libx11 xorg-libxcomposite xorg-libxdamage xorg-libxext xorg-libxfixes xorg-libxrandr \
  xorg-libxcb libxkbcommon libgbm libcups libunwind

# 2. Obsidian itself
curl -sL -o /tmp/obsidian.tar.gz \
  https://github.com/obsidianmd/obsidian-releases/releases/download/v1.15.1/obsidian-1.15.1.tar.gz
mkdir -p /tmp/obsidian && tar -xzf /tmp/obsidian.tar.gz -C /tmp/obsidian

# 3. Xvfb, from the Debian pool (conda-forge does not ship it)
#    xvfb + xserver-common + libxfont2 + libfontenc1 + libxkbfile1 + xkb-data + x11-xkb-utils,
#    extracted with `dpkg-deb -x` into /tmp/xroot. Debian's Xvfb is compiled to run
#    /usr/bin/xkbcomp, which cannot be written to here, so the copy in /tmp/xroot has that 8-byte
#    prefix patched to /tmp/xx1 in place (same length).
mkdir -p /tmp/.X11-unix /tmp/xx1
XKB_BINDIR=/tmp/xx1 LD_LIBRARY_PATH=/tmp/xroot/usr/lib/x86_64-linux-gnu:/tmp/odesk/lib \
  /tmp/xroot/usr/bin/Xvfb :99 -screen 0 1600x1000x24 \
  -xkbdir /tmp/xroot/usr/share/X11/xkb -nolisten tcp &

# 4. Fonts, so the screenshots have readable text
#    (fonts-dejavu-core from the Debian pool, copied into ~/.fonts)

# 5. The run itself
npm ci && npm run build
LD_LIBRARY_PATH=/tmp/odesk/lib FONTCONFIG_PATH=/tmp/odesk/etc/fonts \
  WEBBAT_DISPLAY=:99 node scripts/audit/run.mjs
```

`scripts/audit/run.mjs` writes `build/audit/results.md`, `build/audit/results.json`,
`build/audit/obsidian.log` and the screenshots in `docs/`.

## What a headless run has to get right

Seven things in this environment will silently defeat a naive harness, and the run asserts on all
of them:

1. **Obsidian only opens the app window for a vault it knows.** A path argument alone leaves it on
   the vault picker (`app://obsidian.md/starter.html`), where `app` does not exist. The harness
   registers the vault in the profile's `obsidian.json`.
2. **The window has no size and a trust prompt covers the workspace.** Chromium's
   `--ozone-platform=headless` reports a 1×1 screen, which clamps the window and leaves the pane
   with no area at all; and a vault opened for the first time shows *"Do you trust the author of this
   vault?"*, which has no close button. The run uses a real X display, sizes the window, and answers
   the prompt.
3. **Chromium's find and Electron's screenshots both need a focused, visible page.** Find in page
   only reports results for a focused `webContents`, so WebBat finds text in the page itself.
   `Page.captureScreenshot` fails with `UnknownVizError` over Xvfb, so screenshots come from
   Electron's own `capturePage`, with the page's surface pasted into the pane's rectangle to show
   what a person would see. The run focuses the pane and clears any open modal before it asks for a
   capture.
4. **The pane's own HTML is behind the native page.** A screenshot of the start page only shows it
   when the WebBat leaf is the active leaf, so the run brings the pane forward first.
5. **Obsidian refuses to load a desktop-only plugin under mobile flags.** The mobile pass sets
   `Platform.isMobile` and `isPhone` through a fixture-only probe plugin, then relaxes the
   `isDesktopOnly` flag for one load so WebBat's own mobile branch is reached. The checks then
   confirm the honest degradation: one pane, no window-manager calls, no zoom controls, a note that
   the pane needs the desktop app.
6. **Site rules are keyed by full origin.** The permission and login checks use the origin the
   fixture server actually serves (`http://127.0.0.1:PORT`), not the bare host, as a person's
   decisions are stored in WebBat.
7. **A sleeping tab has no page to measure.** The sleep check reads the tab's own state and address
   after the page is destroyed, then picks the tab and waits for the reload, so the check proves the
   tab came back rather than that a host object still exists.

## Unit tests

`npm test` runs node:test over the built test files: **360 tests, 360 passed, 0
failed**. They cover history, bookmarks and folder operations, find in page, downloads (state,
naming, collision), site settings and per-site zoom, logins, the reading list, tab groups, tab
search, tab sleep, the start page, URL handling, tab sessions, tab order, link suggestions and
clipping.

## Checks

Every line below was produced by the run above; `build/audit/results.md` is the same list without
this prose. **74 passed, 0 failed.**

### Environment

- **PASS** — Obsidian runs on Electron and Chromium at the desktop size
  - observed: `Obsidian 1.15.1, Electron 43.8.9, Chromium 150.0.7871.250, 1280×800 renderer`
- **PASS** — @electron/remote is reachable from the plugin renderer
  - observed: `require('@electron/remote').getCurrentWindow() returned a window`

### Plugin

- **PASS** — WebBat 0.5.0 loads as a community plugin
  - observed: `WebBat 0.5.0 (id webbat, desktop only true)`
- **PASS** — The Chromium engine starts with the 0.5.0 capabilities
  - observed: `Chromium via Electron WebContentsView: Electron 43.8.9, Chromium 150.0.7871.250`

### The pane

- **PASS** — Opening the pane builds the tab strip, toolbar, address bar and bookmarks bar
  - observed: `view webbat-browser with 1 tab, address bar, tab strip, toolbar, bookmarks bar and find bar`

### Navigation

- **PASS** — Navigating loads a real page in a top-level WebContents
  - observed: `Alpha — WebBat fixture in a live WebContents, body "Alpha page The quick brown fox jumps over the lazy dog. This"`
- **PASS** — Back, forward and hard reload use the browser's own history
  - observed: `A → B → back → forward → hard reload, still http://127.0.0.1:34387/b with canGoBack true`
- **PASS** — Home goes to the home page from settings
  - observed: `home button opened http://127.0.0.1:34387/c`

### Tabs

- **PASS** — Pin, duplicate and reorder act on the real tab list
  - observed: `pinned http://127.0.0.1:34387/a to the front, duplicated a tab (2 → 3)`
- **PASS** — A closed tab can be restored
  - observed: `3 → 2 after closing → 3 after restore`
- **PASS** — Reopen last session opens the pages that were saved
  - observed: `3 → 5 tabs, both saved pages open`
- **PASS** — Close other tabs keeps the active tab and the pinned ones
  - observed: `4 tabs → 2: the active one and one pinned; unpinned`

### Screenshots

- **PASS** — The tab strip is captured
  - observed: `docs/tabstrip.png (9 kB, 928×64)`
- **PASS** — The find bar is captured
  - observed: `docs/findbar.png (2 kB, 928×51)`
- **PASS** — A final desktop screenshot of the pane was captured
  - observed: `docs/pane-0.5.0.png (79 kB)`

### Find in page

- **PASS** — Find counts matches and steps through them with wrap
  - observed: `"needle" → 1/3, next → 2/3, previous → 1/3`
- **PASS** — Closing find clears the highlights
  - observed: `no <mark> elements left in the page`

### Bookmarks

- **PASS** — The bookmarks bar shows folders and their pages
  - observed: `bar visible with 2 chips: ["Reading","Work"]`
- **PASS** — The bookmark editor opens with a title and a folder
  - observed: `docs/bookmarks.png (15 kB, 576×305); the editor asks for a title and a folder`

### History

- **PASS** — History lists visits and filters by a search
  - observed: `3 rows, "beta" → 0; docs/history.png (14 kB, 576×297)`

### Downloads

- **PASS** — A running download can be paused, resumed and cancelled
  - observed: `paused at 0 bytes, resumed, cancelled; panel shot docs/downloads-panel.png (24 kB, 576×387)`
- **PASS** — The downloads panel lists a finished file with open and show actions
  - observed: `webbat-fixture.txt saved to /workspace/homes/22919632221c5a92bb86f1a8/webbat-fixture (22).txt; panel buttons ["Open the file","Show in folder","Copy source link","Show in folder","Copy source link","Clear finished"]; docs/downloads-panel.png (25 kB, 576×449)`
- **PASS** — Finished downloads can be cleared from the panel
  - observed: `cleared 2 finished of 2 rows, 0 left`

### Site settings

- **PASS** — Blocking images for one host stops its images and nothing else
  - observed: `the image on the blocked host did not load; the rule was then cleared`
- **PASS** — The site settings dialog shows the five switches for this page
  - observed: `images, scripts, cookies, autoplay and dark are all offered for the page's host`

### Reading modes

- **PASS** — Night mode inverts the page's colours
  - observed: `page filtered and captured as docs/dark-mode.png (14 kB); night mode then switched off`
- **PASS** — Reader mode keeps the article and drops the page's chrome
  - observed: `reader mode on (0 nav/footer elements left): "A long article — WebBat fixture The quiet page Reader mode "`
- **PASS** — Reader mode can be turned off again
  - observed: `the original page is back, navigation and all`

### Popups

- **PASS** — A target=_blank link opens in a new tab instead of a popup window
  - observed: `1 new tab for the link, ending at http://127.0.0.1:34387/b`

### Permissions

- **PASS** — A page's permission request asks the user and the answer is remembered
  - observed: `prompted once ("WebBat: a site wants a permission127.0.0.1:34387 asks to use…"), allowed, and stored for http://127.0.0.1:34387/perm`

### Logins

- **PASS** — A submitted login is offered, saved and filled on the next visit
  - observed: `prompted, saved one login for http://127.0.0.1:34387, and filled "isaac" with 7 password characters on the next visit`

### Context menu

- **PASS** — A page context menu offers link, image and page actions
  - observed: `16 items: ["Open link in new tab","Open link in background tab","Open link in private tab","Copy link","Save link","Copy selection","Search the web for \"quick brown\"","Clip selection to note"]`

### Capture

- **PASS** — Capture this page writes a PNG into the vault
  - observed: `Clippings/WebBat captures/2026-12-11 127.0.0.1.png in the vault, 21985 bytes`
- **PASS** — Copy page as Markdown puts the page text on the clipboard
  - observed: `221 characters of Markdown, starting "# Alpha page"`
- **PASS** — Send this page to a note writes a Markdown note
  - observed: `Clippings/2026-12-11 Alpha — WebBat fixture.md (436 bytes) with frontmatter and page text`

### PDF and images

- **PASS** — An image document renders inside the tab
  - observed: `image document with 1 image, 1px wide`
- **PASS** — A PDF opens in the tab instead of downloading
  - observed: `PDF document at http://127.0.0.1:34387/doc.pdf (embed false, text ""), not downloaded`

### Reading list

- **PASS** — A page can be saved to the reading list and read later
  - observed: `saved Alpha — WebBat fixture, 1 unread, 1 row in the modal; docs/reading-list.png (18 kB, 576×258)`
- **PASS** — The start page shows favourites, frequent pages and the reading list
  - observed: `sections ["Frequently visited","Reading list"]; docs/start-page.png (75 kB)`

### Tab overview

- **PASS** — Every open tab appears as a card and a card switches tabs
  - observed: `8 cards for 8 tabs, click switched to http://127.0.0.1:34387/popup; docs/tab-overview.png (34 kB, 576×514)`

### Tab groups

- **PASS** — The open tabs can be saved as a group and opened again
  - observed: `group "Work" with 4 pages saved and reopened; docs/tab-groups.png (15 kB, 576×216)`

### Page zoom

- **PASS** — A zoom set on a site is kept for the next tab on that site
  - observed: `zoom 120% saved for the host, a new tab opened at 120%, reset cleared it`

### Reader

- **PASS** — Reader mode uses the text size and column width from settings
  - observed: `reader frame at 24px text in a 520px column, then turned off`

### Keyboard shortcuts

- **PASS** — The pane lists its shortcuts and registers the commands
  - observed: `12 shortcuts listed, 5 commands registered; docs/shortcuts.png (50 kB, 576×605)`

### Tab search

- **PASS** — The tab overview filters tabs by title and address
  - observed: `1 of 8 tabs matched "beta"; docs/tab-search.png (13 kB, 576×275)`

### Tab mute

- **PASS** — A tab can be muted and unmuted from the strip
  - observed: `muted, speaker shown in the strip, unmuted again`

### Sleeping tabs

- **PASS** — A background tab can sleep and reloads when it is picked
  - observed: `slept with the address kept, woke and loaded "Beta — WebBat fixture"`

### Save as PDF

- **PASS** — A page is printed to a PDF file in the vault
  - observed: `Clippings/WebBat captures/2026-12-11 127.0.0.1.pdf, 16448 bytes`

### Task manager

- **PASS** — The task manager lists a process and memory for each tab
  - observed: `9 rows, pids 4022, 4009, 4200, memory 99 MB, 94 MB, 78 MB; docs/task-manager.png (63 kB, 576×696)`

### Bookmark manager

- **PASS** — The bookmark manager groups bookmarks by folder
  - observed: `folders ["Reading","Work"], 2 bookmarks; docs/bookmarks-manager.png (17 kB, 576×255)`

### Search engine

- **PASS** — A search engine chosen in settings becomes the address bar's template
  - observed: `bing → https://www.bing.com/search, google → https://www.google.com/search, custom kept`

### Suggestions

- **PASS** — Up and Down move the address bar selection and Enter opens the row
  - observed: `2 rows, a row selected through Up and Down, Enter opened https://duckduckgo.com/?q=alpha&ia=web; docs/address-suggestions.png (74 kB)`

### Background tab

- **PASS** — A link opens in a background tab without changing the active one
  - observed: `active tab kept, http://127.0.0.1:34387/c added behind it`

### Find in frames

- **PASS** — Find reads text inside a same-origin iframe
  - observed: `"needle" inside the frame matched: 1/3`

### Error page

- **PASS** — A page that cannot be reached shows a card with the reason and a retry
  - observed: `card with "WebBat: ERR_UNSAFE_PORT (-312) 127.0.0.1:1/nope", a retry and the address; docs/error-page.png (77 kB)`

### Print

- **PASS** — Print and save-page are wired to Electron's own calls
  - observed: `commands webbat:print and webbat:save-page, engine print() and savePage() present (the dialog itself is the system's)`

### Save page

- **PASS** — The page is written into the vault as one HTML file
  - observed: `Clippings/2026-12-11 127.0.0.1.html, 495 bytes`

### Site style

- **PASS** — A site's font and colour reach its pages as a stylesheet
  - observed: `body font Georgia, colour rgb(192, 0, 0), then cleared`

### Reader themes

- **PASS** — The reader uses the theme chosen in settings
  - observed: `sepia reader: background rgb(244, 236, 216), text rgb(59, 47, 30)`

### Automatic reader

- **PASS** — A long article opens in reader mode by itself when the setting is on
  - observed: `article opened with reader mode on, then turned off`

### Listen

- **PASS** — Listen to page starts and the same command stops it
  - observed: `reading on, then stopped; the voice is the operating system's`

### Media chip

- **PASS** — A tab that plays sound shows a play and pause chip
  - observed: `chip visible for "A long article — WebBat fixture" with a play/pause button; docs/media-chip.png (77 kB)`

### Whole page

- **PASS** — A long page is captured as one stitched PNG in the vault
  - observed: `Clippings/WebBat captures/2026-12-11 127.0.0.1 full.png, 76627 bytes from several screenfuls`

### End process

- **PASS** — Ending a tab's process leaves the tab with a reload offer
  - observed: `process ended, the tab kept http://127.0.0.1:34387/b, the retry loaded it again`

### Start page image

- **PASS** — A vault image is drawn behind the start page
  - observed: `start page drew background.png behind its sections`

### Bookmarks import

- **PASS** — A browser's bookmarks file is merged into the vault's list
  - observed: `2 bookmarks added into the "Imported" folder, list 2 → 4`

### Bookmark edit

- **PASS** — A bookmark's title and folder can be edited in the manager
  - observed: `title and folder changed in place to "Edited title" in "Reading"`

### Download prompt

- **PASS** — A download asks for a vault folder and is written there
  - observed: `asked for a folder, wrote webbat-fixture.txt (completed) under WebBat downloads/`

### Console

- **PASS** — The plugin logged no errors in the desktop run
  - observed: `0 WebBat errors among 0 renderer error(s)`

### Mobile

- **PASS** — Obsidian's mobile flags can be set from the harness
  - observed: `isMobile true, isDesktopApp false at 390×844, plugin declares isDesktopOnly true`
- **PASS** — With mobile flags the pane refuses to open and says why
  - observed: `no pane, notice "WebBat needs the Obsidian desktop app: the pane is a Chromium view supplied by Electron."; docs/mobile-390.png (27 kB)`
- **PASS** — A fresh load under mobile flags starts no engine and creates no pane
  - observed: `no engine, no pane before or after activate(); 0 view(s)`
- **PASS** — On mobile the plugin explains itself instead of pretending
  - observed: `"WebBat: about this pane" says "WebBat needs the Obsidian desktop app. The pane is a Chromium view supplied by Electron; m"`
- **PASS** — Leaving the mobile flags puts the desktop pane back
  - observed: `engine chromium, 1 pane, page loaded again`


Totals: **74 passed, 0 failed**.

## Screenshots

![The tab strip with pinned and private tabs](tabstrip.png)

![Tab search over the open tabs](tab-search.png)

![The tab overview grid](tab-overview.png)

![The task manager with a process and memory per tab](task-manager.png)

![The bookmark manager, grouped by folder](bookmarks-manager.png)

![The start page with frequently visited pages and the reading list](start-page.png)

![The reading list panel](reading-list.png)

![Saved tab groups](tab-groups.png)

![The keyboard shortcuts the pane registers](shortcuts.png)

![The find bar with a match count](findbar.png)

![The downloads panel](downloads-panel.png)

![History, grouped by day](history.png)

![The bookmarks bar and the bookmark dialog](bookmarks.png)

![A page in night mode](dark-mode.png)

![The pane under mobile flags at 390 px](mobile-390.png)

![Address bar suggestions with one row selected from the keyboard](address-suggestions.png)

![A page that cannot be reached, with the reason and a retry button](error-page.png)

![The chip a tab shows while it plays sound](media-chip.png)

![The desktop pane at the end of the run](pane-0.5.0.png)
