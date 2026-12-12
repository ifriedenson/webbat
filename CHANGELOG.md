# Changelog

## 0.8.0

A small round with no new features. The pane's own messages now appear in the pane, in a strip under
the tab strip; the profiles screenshot is the picker itself; and a narrow toolbar wraps instead of
pushing its last buttons off the edge. Six real sites were opened in the panel at 1280×800 and at
390×844 and checked one by one. The 72 rows that say Cannot were read again: one became Yes with
proof, the other 70 keep their reasons. The notes are in
[docs/release-notes/0.8.0.md](docs/release-notes/0.8.0.md).

### Changed

- WebBat's own messages show in a strip inside the pane, under the tab strip, and the page moves down
  while they are there.
- The toolbar wraps to a second row in a narrow pane, so every button stays reachable at 390 pixels.
- The profiles screenshot opens the picker, so it shows the profiles instead of the start page.

### Parity

- Picture in Picture: No -> Yes. A video on a real page floated and left Picture in Picture again.
- Nothing was dropped, and no row went back to Partial.

## 0.7.0

Every row the parity pages still marked "partial" now works fully, and the Firefox and Safari rows
WebBat did not have are on the Chrome page as a cross-browser section. The comparisons are in
[docs/chrome-parity.md](docs/chrome-parity.md), [docs/firefox-parity.md](docs/firefox-parity.md) and
[docs/safari-parity.md](docs/safari-parity.md); they agree again. The release notes are
[docs/release-notes/0.7.0.md](docs/release-notes/0.7.0.md).

### Added

- A print preview in the pane: the visible page fitted into the chosen paper, with page range, paper
  size, orientation, margins, scale and background graphics. The page count comes from one print, and
  the PDF is written into the vault.
- A downloads window from the toolbar button: the live list with pause, resume, cancel and open. The
  list survives a restart.
- A full history view: a search box, a from and a to date, a live count, a per-row delete, clear a
  range of days, and clear all.
- Profiles now own their bookmarks and their browser settings, not only their cookies and history.
- Remembered logins are encrypted with the operating system's keychain (Electron safeStorage).
  Nothing is written when no keychain is available, and a plain-text row from 0.6.0 is encrypted on
  the next start.
- Reader typeface (serif, sans or monospace) and a line-height slider.
- A PDF page that pdf.js cannot draw falls back to the page's own text, with one line above it that
  says why. A page is never left blank.
- A page box and find in the document in the PDF viewer, with a match count.
- The task manager lists every process: the browser process, the GPU, utilities and each page's
  renderer, with CPU, memory and a total.

### Changed

- Sleeping a tab now freezes it with Chromium's own lifecycle state, so its document, scroll position
  and form values are kept. When the engine cannot freeze, the page is unloaded as before.
- The parity pages say Yes, Partial or Cannot, and every Cannot row carries its reason on the same
  line.

## 0.6.0

Four rows the parity pages still marked "cannot", and the visual standard they are proved against.
The comparisons are in [docs/chrome-parity.md](docs/chrome-parity.md),
[docs/firefox-parity.md](docs/firefox-parity.md) and [docs/safari-parity.md](docs/safari-parity.md);
they agree again. The release notes are [docs/release-notes/0.6.0.md](docs/release-notes/0.6.0.md).

### Added

- Quick site search with per-site templates: a `site url-with-{query}` list in settings, and Tab in
  the address bar to search inside the site you typed.
- Text-only zoom, 80 %–200 %: the words grow and the layout width stays.
- Pinch zoom through Chromium's visual viewport, so the page is magnified without being laid out
  again.
- Profiles: separate cookie, storage and history partitions, a picker in the toolbar, a new-profile
  button, and history rows that carry their profile.
- An internal PDF viewer (pdf.js) with form filling, highlight, note and freehand marks kept in a
  sidecar JSON file beside the PDF.
- `docs/visual-rig.md` and `scripts/visual/run.mjs`: the Obsidian-under-Xvfb walk every release is
  proved with, and its screenshots.

### Fixed

- The release workflow published a commit list instead of the notes in `docs/release-notes/`; it now
  uses `--notes-file` for `$VERSION.md`.
- An aborted navigation (-3) could wipe the error of the load that replaced it, leaving a failed
  page without its card.
- A whole-page capture taken while the pane was still coming back from a dialog could come back
  empty; it now waits for the view's box and retries a screenful once.
- The bookmark manager put every folder on one clipped line, because its sections shared the
  bookmarks-bar chip's class; each folder is now a section of its own in a wider dialog.
- A download waiting for its folder question also reported "could not choose a save location"; the
  notice is now quiet until the question is answered.
- A failed page showed the reason twice, once in a banner that could be red on red; the card alone
  says it now.
- A long address in a start-page tile could widen the tile and run out of its box; it now ends in an
  ellipsis.

## 0.5.0

Every row the three parity pages still marked "later", and then a pass on the things that cost time
in daily use. The comparisons are in [docs/chrome-parity.md](docs/chrome-parity.md),
[docs/firefox-parity.md](docs/firefox-parity.md) and [docs/safari-parity.md](docs/safari-parity.md);
they agree again. The rows that moved out of "later" without a build are now "cannot", with the
reason written on the page.

### Added

- Close all other tabs, from the tab menu and as a command. Pinned tabs stay, as in Chrome.
- Edit a bookmark's title or folder in the bookmark manager, with the folder list as a suggestion.
- Import a bookmarks file: the HTML export Chrome, Firefox and Safari write. Only http and https
  addresses are kept, and a page already bookmarked is not moved.
- Find inside same-origin iframes. A cross-origin frame cannot be read from the page, and the parity
  pages say so.
- Print to a printer through Electron's own print call, which opens the system dialog.
- Save the page as one HTML file into the vault, through Chromium's own page save.
- Reader themes: light, sepia, grey and dark, with background, text and link colours.
- Reader mode for every article automatically: a setting that asks the page whether it has an
  article element and enough text before turning itself on.
- Listen to the page with the page's own speech synthesis, and stop it with the same command.
- Follow Obsidian's theme for night mode: the pane reads the vault's theme, not the system's.
- A popup blocker that asks first, off by default.
- A media chip above the page while a tab plays sound, with play and pause.
- A background image on the start page, from a vault image path.
- Custom font family and text or background colours per site, applied as a stylesheet to that host.
- A whole-page screenshot: the pane scrolls, captures each screenful and stitches one PNG into the
  vault.
- End a tab's process from the task manager, after a confirmation. Only that page's renderer stops.
- A loading line while a page loads, and an error card with the address, the reason and a retry when
  it fails, instead of an empty rectangle.
- A download prompt that asks for a vault folder before the file is written, and writes it there.

### Changed

- Address bar suggestions have keyboard selection: Up and Down move, Enter opens the highlighted
  row, Escape closes the list.
- A search engine picker: Google, DuckDuckGo, Bing, or a custom template that keeps `{query}`.
- A page's link menu has "Open link in background tab", which adds the tab without leaving the page
  being read.
- The download question and the bookmarks import are modals, so the page steps aside and the prompt
  is never hidden under the native view.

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

## 0.3.0

The features Firefox has that WebBat did not. The full comparison is in
[docs/firefox-parity.md](docs/firefox-parity.md).

### Added

- Reader mode: an article extraction over the page's own DOM, with a text size and a column width.
- Night mode for a page, a site or every page, as a colour filter.
- Private tabs on a throwaway session partition.
- Site settings per host: block images, scripts, cookies and autoplay, force dark, and a saved zoom.
- Remembered logins, off by default and stored as plain text in the vault.
- Downloads panel with pause, resume, cancel, open and show in folder.
- History with search, deletion and a clear-all.
- Bookmarks with folders and a bookmarks bar.
- A page menu for links, images and selections, and a clip into a Markdown note.
