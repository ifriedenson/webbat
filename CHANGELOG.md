# Changelog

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
