# WebBat and Chrome: what matches, what does not

This page compares the things a person can do in Chrome on the desktop with the things a person can
do in WebBat 0.5.0. It is a feature comparison, not an engine comparison.

Chrome is WebBat's reference. Electron runs Chromium, so the page in the pane is the same engine
Chrome uses, and where Chrome and another browser disagree about how a feature should work, WebBat
follows Chrome. The Firefox comparison is in [firefox-parity.md](firefox-parity.md) and the Safari
comparison is in [safari-parity.md](safari-parity.md). All three pages were updated for the rows that
moved in 0.5.0, so they agree.

## The runtime decides a lot of this

WebBat runs a Chromium `WebContentsView` that it obtains from Obsidian's own Electron process
through `@electron/remote`. The page is a top-level browsing context with its own session, drawn over
the pane.

That gives WebBat a real browser engine, and it also sets the limits:

- **There is one engine, and it is Chromium.** Electron is Chromium plus Node. The engine is the same
  one Chrome ships, so a page that works in Chrome works here.
- **WebBat is a plugin in someone else's window.** It cannot add a browser window of its own, take
  over the title bar, show a native print dialog, or present a system share sheet. Anything drawn
  with HTML is behind the native page unless the pane steps aside, which it does while a menu or a
  modal is open.
- **Some Chrome features belong to the browser application, not to the engine.** Profiles, sync,
  the Web Store, Cast, Translate and the full task manager are Chrome's own services and windows. A
  plugin renderer reaches none of them.
- **Obsidian mobile has no Electron.** The plugin is desktop-only and says so.

## The table

| Feature | WebBat 0.5.0 | Plan |
| --- | --- | --- |
| **Tabs** | | |
| Open a tab | Yes | Added in 0.3.0 |
| Close a tab | Yes | Added in 0.3.0 |
| Reorder tabs by dragging | Yes | Added in 0.3.0 |
| Pin a tab to the front of the strip | Yes | Added in 0.3.0 |
| Duplicate a tab | Yes | Added in 0.3.0 |
| Restore a closed tab | Yes, the last 10 | Added in 0.3.0 |
| Reopen the last session | Yes | Added in 0.3.0 |
| Tab search: find an open tab by typing | Yes, a filter over the tab overview | Added in 0.4.0 |
| Tab overview: every open tab as a card | Yes | Added in 0.3.1 |
| Tab groups | Yes, a saved list of URLs | Added in 0.3.1. Chrome's groups are live coloured groups in one strip; a pane has one strip, so a group here is a named list you open |
| Tab mute | Yes, from the tab menu or the speaker on the tab | Added in 0.4.0 |
| Tab audio indicator | Yes, a speaker on the tab while it plays sound | Added in 0.4.0 |
| Tab freezing and sleeping of background tabs | Partial: a tab can be unloaded and reloads when you return | Added in 0.4.0. This is not Chromium's freezing API: the page is destroyed and loaded again, so page state is lost |
| Sleep background tabs automatically | Yes, after a set number of minutes, off by default | Added in 0.4.0 |
| Close all other tabs | Yes, from the tab menu | Added in 0.5.0 |
| Tear a tab out into its own window | No | Cannot: a plugin cannot create a browser window; Obsidian owns the windows |
| A compact tab strip | No | Cannot: the pane draws its own strip, and Obsidian owns the window chrome |
| **Address bar and search** | | |
| One box for addresses and searches | Yes | Added in 0.3.0 |
| Suggestions from local history and bookmarks | Yes | Added in 0.3.0 |
| Suggestions with keyboard selection (Up, Down, Enter) | Yes | Added in 0.5.0 |
| Search-engine suggestions while typing | Yes, opt-in | Added in 0.3.0: off by default, DuckDuckGo only, because it sends the half-typed query |
| Choose the search engine | Yes, a picker: Google, DuckDuckGo, Bing or a custom template | Added in 0.5.0 |
| Home button | Yes | Added in 0.3.0 |
| Back, forward, reload, hard reload, stop | Yes | Added in 0.3.0 |
| Open a link in a new tab or a background tab | Yes, from the page menu | Added in 0.5.0 |
| A loading and error page in the pane | Yes, with a retry | Added in 0.5.0 |
| Quick site search (type a site, then Tab) | Yes: a site chip, then the words search inside that site | Added in 0.6.0: the templates are a list in settings, `site url-with-{query}` per line |
| Search tabs from the address bar | Yes, through the tab overview filter | Added in 0.4.0 |
| **History** | | |
| Record visits | Yes | Added in 0.3.0 |
| A history manager with search | Yes | Added in 0.3.0 |
| Delete one entry | Yes | Added in 0.3.0 |
| Clear all history | Yes | Added in 0.3.0 |
| History grouped by day | Yes | Added in 0.3.0 |
| **Bookmarks** | | |
| Add and remove a bookmark | Yes | Added in 0.3.0 |
| Folders | Yes | Added in 0.3.0 |
| A bookmarks bar | Yes | Added in 0.3.0 |
| A bookmark manager that lists every folder | Yes | Added in 0.4.0 |
| Rename a folder | Yes | Added in 0.4.0 |
| Delete a folder, keeping its bookmarks | Yes, they move to the bar root | Added in 0.4.0 |
| Edit a bookmark's title or folder | Yes, in the bookmark manager | Added in 0.5.0 |
| Import Chrome's bookmarks file | Yes, the HTML export Chrome, Firefox and Safari write | Added in 0.5.0 |
| **Downloads** | | |
| List downloads | Yes | Added in 0.3.0 |
| Pause and resume | Yes, when Chromium says it can resume | Added in 0.3.0 |
| Cancel | Yes | Added in 0.3.0 |
| Open a finished file, or show it in its folder | Yes | Added in 0.3.0 |
| Clear finished downloads from the list | Yes | Added in 0.3.1 |
| Ask where to save, into a vault folder | Yes, a setting | Added in 0.5.0 |
| A downloads bubble on the toolbar | Partial: a panel opened from the toolbar | Added in 0.3.0 |
| Download speed limits | No | Cannot: Electron's download API has no rate limit |
| **Find on page** | | |
| Find with a match count | Yes | Added in 0.3.0 |
| Next and previous match, wrapping | Yes | Added in 0.3.0 |
| Highlight matches inside iframes | Yes, same-origin frames | Added in 0.5.0: a cross-origin frame cannot be read from the page |
| **Print and PDF** | | |
| Save the page as a PDF into the vault | Yes, Chromium's print-to-PDF into the vault | Added in 0.4.0 |
| A print preview dialog | No | Cannot: a plugin cannot show a native print dialog. The PDF is written straight into the vault |
| Print to a printer | Yes, Electron's print call opens the system dialog | Added in 0.5.0 |
| **Translate** | | |
| Translate a page | No | Cannot: translation needs a service, and WebBat has no server and no AI |
| **Zoom** | | |
| Zoom in, zoom out, reset | Yes, 40 %–300 % | Added in 0.3.0 |
| Zoom remembered per site | Yes | Added in 0.3.1 |
| Text-only zoom | Yes, 80 %–200 %, words grow and the column keeps its width | Added in 0.6.0 |
| Pinch to zoom on a trackpad | Yes, Chromium's visual viewport zoom, 100 %–500 % | Added in 0.6.0: the page is not laid out again, so its width stays |
| **Reader mode** | | |
| Reader mode | Yes: an article extraction over the page's own DOM, with themes, text size and an automatic mode | Added in 0.3.0; themes and the automatic mode in 0.5.0. Chrome has no reader mode at all; this follows Firefox and Safari |
| Reader text size and column width | Yes | Added in 0.3.1 |
| Reader themes | Yes: light, sepia, grey and dark | Added in 0.5.0 |
| **Dark mode** | | |
| Force dark pages | Yes, a colour filter | Added in 0.3.0. Chrome has no built-in dark mode for pages; this is WebBat's own switch |
| A global dark switch | Yes, same limits | Added in 0.3.0 |
| Follow Obsidian's theme for night mode | Yes, a setting | Added in 0.5.0: the pane reads Obsidian's theme, not the system's |
| **Pop-ups and permissions** | | |
| `window.open` and `target="_blank"` open a tab | Yes | Added in 0.3.0 |
| A popup blocker that asks first | Yes, a setting | Added in 0.5.0: off by default, because opening a tab is the safe default |
| Camera and microphone permission | Yes, asked and remembered per site | Added in 0.3.0 |
| Location permission | Yes, asked and remembered per site | Added in 0.3.0 |
| Notification permission | Yes, asked and remembered per site | Added in 0.3.0 |
| Clipboard permission | Yes, asked and remembered per site | Added in 0.3.0 |
| See and clear the remembered answers | Yes, in settings | Added in 0.3.0 |
| **Developer tools** | | |
| Open DevTools for a tab | Yes, when the setting is on | Added in 0.3.0 |
| Inspect an element from the page menu | Yes | Added in 0.3.0 |
| **Task manager** | | |
| Per-tab process id and memory | Yes | Added in 0.4.0. It reads Electron's own process metrics, so it lists the pane's tabs, not Chrome's full task list |
| End a tab's process from the list | Yes, with a confirmation | Added in 0.5.0: it crashes only that page's renderer, and the tab offers a reload |
| **Extensions** | | |
| Install an extension from the Web Store | No | Cannot: Chromium's extension APIs are not exposed to a plugin renderer |
| **Profiles** | | |
| Separate cookie and storage jars | Yes, one partition per profile | Added in 0.6.0 |
| Several profiles with their own data | Yes, with a picker in the toolbar and a new-profile button | Added in 0.6.0: cookies, site storage and history are per profile; the vault's bookmarks and settings stay shared |
| **Incognito** | | |
| A session that keeps no history and no cookies | Partial: a private tab | Added in 0.3.0. The tab runs on a throwaway partition and is never written to history |
| A separate incognito window | No | Cannot: a plugin cannot open a browser window of its own |
| **Sync** | | |
| Sync history, bookmarks and tabs through an account | No | Cannot: there is no account and no sync server, by design. The vault is the only carrier |
| **Autofill and passwords** | | |
| Remember a login for a site | Partial: plain text in the vault's plugin data | Added in 0.3.0. Off by default, never sent anywhere, no master password |
| Fill the username and password | Yes, on a site with a saved login | Added in 0.3.0 |
| A password manager with a list and delete | Yes, in settings | Added in 0.3.0 |
| Credit-card autofill | No | Cannot: that needs encrypted storage, and a plugin renderer has no keychain access |
| Address autofill | No | Cannot, same reason |
| Passkeys | No | Cannot: Electron does not expose the platform authenticator to a plugin's session |
| **Cast** | | |
| Cast a tab to a TV or a speaker | No | Cannot: Electron does not expose the Cast API |
| **PDF viewing** | | |
| View a PDF in the tab | Yes, Chromium's own viewer | Added in 0.3.0 |
| The viewer's zoom, page and rotate controls | Yes, Chromium's | Added in 0.3.0 |
| Annotate a PDF | Yes: highlight, note and freehand, kept in a sidecar file beside the PDF | Added in 0.6.0 |
| Fill a PDF form | Yes: text fields, checkboxes and lists; the values are kept beside the file | Added in 0.6.0, in WebBat's own viewer (pdf.js). The PDF itself is not rewritten |
| **Screenshots and capture** | | |
| Capture the visible page into the vault | Yes | Added in 0.3.0 |
| A full-page screenshot of a long page | Yes, by scrolling and stitching | Added in 0.5.0 |
| Copy the page text as Markdown | Yes | Added in 0.3.0 |
| Send the page to a note | Yes | Added in 0.3.0 |
| **Out of reach** | | |
| The Chrome Web Store | No | Cannot: no extension APIs in a plugin renderer |
| Chrome sync and a Google account | No | Cannot: no account, no server, by design |
| Chrome profiles | Partial: named profiles in the pane, sharing the vault's bookmarks | Added in 0.6.0 |
| Cast | No | Cannot: no Cast API in Electron |
| Translate | No | Cannot: needs a service |
| Safe Browsing updates | Partial: whatever Chromium in Electron ships with | Cannot: the plugin cannot update the engine's lists |
| Chrome's own update channel | No | Cannot: Obsidian ships Electron, and the plugin cannot replace it |
| Installed web apps (PWA) | No | Cannot: a plugin cannot install an app or a dock icon |
| Picture in Picture | No | Cannot: Chromium's PiP needs a window the plugin cannot create |
| Media controls in the pane | Yes, a play/pause chip while a tab plays sound | Added in 0.5.0 |
| "Send to your devices" | No | Cannot: no account and no sync |
| **Mobile** | | |
| The browser pane on a phone | No | Cannot: mobile Obsidian has no Electron, so there is no Chromium view to put in a pane |
| History, bookmarks, reading list and tab groups on a phone | Partial: they live in the vault's plugin data and travel with the vault | Cannot: there is no pane on the phone to open them in. The data is there; the browser is not |

## The three browsers, side by side

The three parity pages use the same rows where the feature exists in all three. These are the rows
where they differ, and what WebBat does about it.

| Feature | Chrome | Firefox | Safari | WebBat 0.5.0 |
| --- | --- | --- | --- | --- |
| Tab search | Yes | Yes | Yes | Yes, a filter in the tab overview |
| Tab mute and audio indicator | Yes | Yes | Yes | Yes |
| Sleeping or unloading background tabs | Yes, automatic | Yes, automatic | Yes, automatic | Partial: manual, or automatic after a set time, off by default |
| Tab groups | Live coloured groups | Containers and groups | Named groups you switch to | A saved list of URLs, opened in place of the unpinned tabs |
| Reading list | No | No | Yes | Yes, a list of URLs |
| Reader mode | No | Yes | Yes | Yes: an article extraction, with themes, text size and an automatic mode |
| Save the page as a PDF | Yes | Yes | Yes | Yes, into the vault |
| Translate | Yes | Yes | Yes | Cannot: needs a service |
| Task manager | Yes | `about:processes` | No | Yes, per-tab process id, memory and CPU, with end-process |
| Bookmark manager with folders | Yes | Yes | Yes | Yes |
| Extensions | Yes | Yes | Yes | Cannot: no extension APIs |
| Profiles | Yes | Yes | No | Cannot: the vault is the profile |
| Incognito or private window | Yes | Yes | Yes | Partial: a private tab |
| Sync through an account | Yes | Yes | Yes | Cannot: no account, no server |
| Cast | Yes | No | No | Cannot: no Cast API |

Where the three disagree, WebBat follows Chrome, because Electron is Chromium and the pane lives in
a Chromium view. The exceptions are the reading list, the reader and the tab overview, which Chrome
does not have in a form a pane can copy; those follow Firefox and Safari. The private tab follows
Chrome's incognito model as far as a plugin can: a throwaway partition, no history, no window.

## What this table means in practice

WebBat covers the daily loop: open several pages, find the one you want, keep them in order, mute the
one that is playing, put the rest to sleep, find a word, read an article, save a page as a PDF,
download a file, and get the text into a note.

It does not try to be a second Chrome install. There are no extensions, no sync, no account, no
profiles, no Cast and no Translate. The rest of the plugin's limits are in the README, and the things
a page can still do to you are described there too. WebBat can sandbox a page; it cannot make an
untrusted page safe to visit.
