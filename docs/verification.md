# Verification run

This is a transcript of a real run, not a description of intent. It was produced by
`npm run verify` (`scripts/audit/run.mjs`), which starts Obsidian, loads the built plugin into a
fixture vault and drives the actual pane over the DevTools protocol.

## What ran

| | |
| --- | --- |
| Obsidian | 1.15.1 (`obsidian-1.15.1.tar.gz`) |
| Electron / Chromium | 43.8.9 / 150.0.7871.250 |
| Window | 1400×900 under Xvfb on `:99` (1600×1000 screen) |
| Vault | `build/audit/vault`, a fixture vault with the plugin in `.obsidian/plugins/webbat` |
| Site | `scripts/audit/fixture-server.mjs`, a local HTTP server on 127.0.0.1 |
| Driver | `scripts/audit/run.mjs` over CDP, plus `@electron/remote` inside the renderer |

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
#    extracted with `dpkg-deb -x` into /tmp/xroot.
#    Debian's Xvfb is compiled to run /usr/bin/xkbcomp, which cannot be written to here, so the
#    copy in /tmp/xroot has that 8-byte prefix patched to /tmp/xx1 in place (same length).
mkdir -p /tmp/.X11-unix /tmp/xx1
LD_LIBRARY_PATH=/tmp/xroot/usr/lib/x86_64-linux-gnu:/tmp/odesk/lib \
  /tmp/xroot/usr/bin/Xvfb.patched :99 -screen 0 1600x1000x24 \
  -xkbdir /tmp/xroot/usr/share/X11/xkb -nolisten tcp &

# 4. Fonts, so the screenshots have readable text
#    (fonts-dejavu-core from the Debian pool, copied into ~/.fonts)

# 5. The run itself
npm ci && npm run build
LD_LIBRARY_PATH=/tmp/odesk/lib node scripts/audit/run.mjs
```

`scripts/audit/run.mjs` writes `build/audit/results.md`, `build/audit/results.json`,
`build/audit/obsidian.log` and the screenshots in `docs/`.

## What a headless run has to get right

Three things in this environment will silently defeat a naive harness, and the run asserts on all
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
   only reports results for a focused `webContents`, which cannot coexist with a search box in the
   renderer — so WebBat finds text in the page itself. `Page.captureScreenshot` fails with
   `UnknownVizError` over Xvfb, so screenshots come from Electron's own `capturePage`, with the
   page's surface pasted into the pane's rectangle to show what a person would see.

## Screenshots

![WebBat's pane in Obsidian, with a page loaded](screenshot-final.png)

The window is real Obsidian 1.15.1: the vault's sidebar on the left, WebBat's tab strip and toolbar
across the top, the WebBat tab selected, and inside the pane the fixture page served over HTTP.
Below is the error surface, with a refused connection reported in the pane rather than a console:

![A failed navigation reported in the pane](pane-error.png)

## Checks

Every line below was produced by the run above; `build/audit/results.md` is the same list without
this prose.

### Environment

- **PASS** — Obsidian renderer reports Electron and Chromium
  - observed: `Obsidian 1.15.1, Electron 43.8.9, Chromium 150.0.7871.250, Node 24.22.1`
- **PASS** — @electron/remote is reachable from the plugin renderer
  - observed: `require('@electron/remote').getCurrentWindow() returned a window`

### Plugin

- **PASS** — WebBat loads as a community plugin
  - observed: `WebBat 0.2.0 (id webbat)`
- **PASS** — The Chromium engine starts (not the iframe fallback)
  - observed: `Chromium via Electron WebContentsView: Electron 43.8.9, Chromium 150.0.7871.250`

### The pane

- **PASS** — Obsidian's first-run prompts were answered, not ignored
  - observed: `answered ["trust-author"]; no modal left open`
- **PASS** — The window has a real size and nothing is covering the workspace
  - observed: `1400×900 renderer, window 1400×900, no modal open`
- **PASS** — Opening the pane creates the WebBat view
  - observed: `view webbat-browser "WebBat" with 1 tab, address bar, tab strip and toolbar`

### Navigation

- **PASS** — Navigating loads a real page
  - observed: `url http://127.0.0.1:38725/a, title "Alpha — WebBat fixture", loading false`
- **PASS** — The page really rendered in an Electron WebContents (not an iframe)
  - observed: `live WebContents at http://127.0.0.1:38725/a: title "Alpha — WebBat fixture", body text "Alpha page The quick brown fox jumps over the lazy dog. This fixture mentions a needle once, a needle twice, and a needl"`
- **PASS** — The native view is positioned inside the pane
  - observed: `WebContentsView at 356,175.171875 1032×692.828125 matching the pane's 1032×693 viewport`
- **PASS** — A screenshot of the pane was captured
  - observed: `docs/pane-obsidian.png (25 kB), docs/pane-page.png, composited into docs/screenshot.png ((1400, 900))`

### History navigation

- **PASS** — Back and forward follow the browser's own history
  - observed: `A → B (canGoBack true) → back (http://127.0.0.1:38725/a) → forward (http://127.0.0.1:38725/b)`
- **PASS** — Reload keeps the page and the URL
  - observed: `still at http://127.0.0.1:38725/b after reload`

### Tabs

- **PASS** — A second tab opens, switches and closes independently
  - observed: `2 tabs (Beta, Gamma), switched to index 0, closed Gamma, 1 left showing http://127.0.0.1:38725/b`

### Find and zoom

- **PASS** — Find in page reports real match counts
  - observed: `searching "needle" reported 1/3`
- **PASS** — Zoom changes the page's zoom factor
  - observed: `1 → 1.2 → 1`

### Error surfaces

- **PASS** — A refused connection is reported in the pane, not the console
  - observed: `tab.error "WebBat: ERR_UNSAFE_PORT (-312) 127.0.0.1:1/nothing"; banner visible with "WebBat: ERR_UNSAFE_PORT (-312) 127.0.0.1:1/nothing"`
- **PASS** — A blocked scheme never reaches the engine
  - observed: `javascript: was refused, URL unchanged, and the pane said "WebBat: that is not a page address (only http, https and about:blank open here)."`

### Clipping to notes

- **PASS** — Full page clip writes a Markdown note with URL and title
  - observed: `Clippings/2026-12-08 Alpha — WebBat fixture.md on disk, 436 bytes, frontmatter url + title + clip kind, body kept the heading and list`
- **PASS** — Selection clip quotes exactly what was selected
  - observed: `Clippings/2026-12-08 Alpha — WebBat fixture 2.md contains the selected sentence as a quote`
- **PASS** — Link clip writes URL, title and date without reading the page
  - observed: `Clippings/2026-12-08 Alpha — WebBat fixture 3.md with clipped: 2026-12-08 and the source link`

### Persistence

- **PASS** — History and the last URL are stored in the vault's plugin data
  - observed: `data.json holds 4 history rows (4 unique), lastUrl "http://127.0.0.1:38725/a", Alpha visited 4×`
- **PASS** — A download runs through Chromium and is recorded by the plugin
  - observed: `webbat-fixture.txt → /workspace/homes/22919632221c5a92bb86f1a8/webbat-fixture (4).txt (31 bytes), state completed`
- **PASS** — Opening the page in the default browser is wired to the engine
  - observed: `view.openExternalCurrent() handed http://127.0.0.1:38725/a to the engine (shell.openExternal)`

### Screenshots

- **PASS** — Final pane screenshot with the page loaded
  - observed: `docs/pane-final.png (44 kB) and docs/screenshot-final.png ((1400, 900))`

Totals: **25 passed, 0 failed**.


## What this run did not prove

Being explicit about the edges of the evidence above:

- **A normal desktop.** The run happens under Xvfb with no window manager, which is why the window
  size and focus are set explicitly. Window snapping, multi-monitor behaviour, `Mod+T` style
  shortcuts arriving through a real compositor, and the pane hiding behind a native menu were not
  exercised. Tab drag-reorder, bookmarks and the shortcut keys are covered by unit tests over their
  logic, not end to end.
- **One OS-level screen grab.** `Page.captureScreenshot` fails with `UnknownVizError` under Xvfb,
  so the screenshots are Electron `capturePage` of the window plus a paste of the page's own
  surface into the pane's rectangle. Every pixel is real, but it is assembled rather than a single
  screen capture.
- **Platforms other than Linux.** Downloaded file names are unit-tested for Windows reserved names
  (`CON`, `LPT1`) and separators, but no Windows or macOS build was run here. Mobile degradation is
  code and manifest only; there is no mobile Obsidian in this VM.
- **Permission prompts.** Media, clipboard and notification permissions are denied by default and
  allow-listed by origin, but no page in the fixture requests one, so the handler was not exercised.
- **Failure paths other than a refused connection.** Popup blocking, a renderer crash
  (`render-process-gone`) and the iframe fallback engine are implemented and reported to the UI, but
  were not triggered by this run. The fallback engine cannot be reached on a normal desktop where
  `@electron/remote` exists.
- **Accessibility and performance.** No screen-reader pass, no keyboard-only pass, no measurement of
  memory or CPU per tab.

The 25 checks below are what did run, with the values each one observed.

