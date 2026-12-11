# WebBat and Firefox: what matches, what does not

This page compares the things a person can do in Firefox with the things a person can do in WebBat
0.7.0. It is a feature comparison, not an engine comparison.

## The runtime decides a lot of this

WebBat runs a Chromium `WebContentsView` that it obtains from Obsidian's own Electron process
through `@electron/remote`. The page is a top-level browsing context with its own session, drawn over
the pane.

That gives WebBat a real browser engine, and it also sets the limits:

- **There is one engine.** Electron is Chromium plus Node. Gecko cannot be embedded in it. A
  Firefox-based pane would be a separate process talking to Obsidian over a socket, with its own
  window management and input handling: a different product, not a plugin.
- **WebBat is a plugin in someone else's window.** It cannot add a browser window of its own, take
  over the title bar, or show a native dialog of its choosing. Anything drawn with HTML is behind the
  native page unless the pane steps aside, which it does while a menu or a modal is open.
- **Some Chromium features live in the browser, not in the page.** Proxy policy, DNS-over-HTTPS,
  Total Cookie Protection and extension APIs are decisions of the host application. A plugin
  renderer can ask the page's session for a few things and nothing more.
- **Obsidian mobile has no Electron.** The plugin is desktop-only and says so.

## The table

| Feature | WebBat 0.7.0 | Plan |
| --- | --- | --- |
| **Tabs** | | |
| Open a tab | Yes | Added in 0.3.0 |
| Close a tab | Yes | Added in 0.3.0 |
| Reorder tabs by dragging | Yes | Added in 0.3.0 |
| Restore a closed tab | Yes, the last 10 | Added in 0.3.0 |
| Pin a tab to the front of the strip | Yes | Added in 0.3.0 |
| Duplicate a tab | Yes | Added in 0.3.0 |
| Reopen the last session | Yes | Added in 0.3.0 |
| Tab groups | Yes, a saved list of URLs | Added in 0.3.1 |
| Tab search | Yes, a filter over the tab overview | Added in 0.4.0 |
| Tear a tab out into its own window | No | Cannot: a plugin cannot create a browser window; Obsidian owns the windows |
| Tab audio indicator and mute | Yes, a speaker button on the tab | Added in 0.4.0 |
| Sleep a background tab | Yes, the page is unloaded and reloads when picked | Added in 0.4.0: Chromium's freezing API is not exposed to a plugin, so this is the honest version |
| Container tabs | No | Cannot: containers are a Firefox feature; Chromium has no equivalent to map onto |
| **Navigation** | | |
| Back and forward | Yes | Added in 0.3.0 |
| Reload | Yes | Added in 0.3.0 |
| Hard reload without the cache | Yes | Added in 0.3.0 |
| Stop loading | Yes | Added in 0.3.0 |
| Home button | Yes | Added in 0.3.0 |
| Address-bar search with the default engine | Yes | Added in 0.3.0 |
| Choose the search engine | Yes, a picker: Google, DuckDuckGo, Bing or a custom template | Added in 0.5.0 |
| Open a link in a new tab or a background tab | Yes, from the page menu | Added in 0.5.0 |
| A loading and error page in the pane | Yes, with a retry | Added in 0.5.0 |
| Suggestions from local history and bookmarks | Yes | Added in 0.3.0 |
| Suggestions with keyboard selection (Up, Down, Enter) | Yes | Added in 0.5.0 |
| Search-engine suggestions while typing | Yes, opt-in | Added in 0.3.0: off by default, DuckDuckGo only. It sends the half-typed query to the search engine, so it is a choice, not a default |
| History with search | Yes | Added in 0.3.0 |
| Quick site search (type a site, then Tab) | Yes, a site chip, then the words search inside that site | Added in 0.6.0: the templates are a list in settings |
| Bookmarks with folders | Yes, with a manager | Added in 0.3.0; the manager, with folder rename and delete, in 0.4.0 |
| Bookmarks bar | Yes | Added in 0.3.0 |
| Edit a bookmark's title or folder | Yes, in the bookmark manager | Added in 0.5.0 |
| Import a bookmarks file | Yes, the HTML export Firefox writes | Added in 0.5.0 |
| Proxy settings | No | Cannot: Chromium policy in the host app, not reachable from a plugin renderer |
| DNS-over-HTTPS settings | No | Cannot, same reason |
| **Reading** | | |
| Zoom per tab | Yes, 40 %–300 % | Added in 0.3.0 |
| Reset zoom | Yes | Added in 0.3.0 |
| Text-only zoom | Yes, 80 %–200 % | Added in 0.6.0: the words grow, the column width stays |
| Pinch to zoom | Yes, Chromium's visual viewport zoom | Added in 0.6.0 |
| Profiles with their own cookies, storage and history | Yes, a picker in the toolbar and a new-profile button | Added in 0.6.0 |
| View a page full screen | Yes, the page fills the Obsidian window | Added in 0.3.0 |
| Reader mode | Yes: an article extraction over the page's own DOM, with themes, text size and an automatic mode | Added in 0.3.0; themes and the automatic mode in 0.5.0. It is not Firefox's Readability, so a badly marked-up page can lose a caption |
| **Find in page** | | |
| Match count | Yes | Added in 0.3.0 |
| Next and previous match, wrapping | Yes | Added in 0.3.0 |
| Highlight matches inside iframes | Yes, same-origin frames | Added in 0.5.0: a cross-origin frame cannot be read from the page |
| **Downloads** | | |
| List downloads | Yes | Added in 0.3.0 |
| Pause a download | Yes | Added in 0.3.0 |
| Resume a paused or interrupted download | Yes, when Chromium says it can | Added in 0.3.0 |
| Cancel a download | Yes | Added in 0.3.0 |
| Show the file in its folder | Yes | Added in 0.3.0 |
| Open a finished download | Yes | Added in 0.3.0 |
| Download speed limits | No | Cannot: Electron's download API has no rate limit |
| Save a complete page | Yes, as one HTML file in the vault | Added in 0.5.0 |
| **Popups** | | |
| `window.open` and `target="_blank"` open a new tab | Yes | Added in 0.3.0 |
| Separate popup windows | No | Cannot: a plugin cannot create a browser window; Obsidian owns the windows |
| **Private browsing** | | |
| A session that keeps no history and no cookies | Yes: a private tab on a throwaway partition | Added in 0.3.0. It is never written to history, its cookies are gone when it closes, and a saved login is not filled into it. Firefox's separate private window is the row below |
| **Permissions** | | |
| Camera and microphone | Yes, asked and remembered per site | Added in 0.3.0 |
| Location | Yes, asked | Added in 0.3.0 |
| Notifications | Yes, asked | Added in 0.3.0 |
| Clipboard read and write | Yes, asked | Added in 0.3.0 |
| Remember the answer per site | Yes | Added in 0.3.0 |
| See and clear the remembered answers | Yes, in settings | Added in 0.3.0 |
| **Site settings** | | |
| Block images for a site | Yes | Added in 0.3.0 |
| Block scripts for a site | Yes | Added in 0.3.0 |
| Block cookies for a site | Yes | Added in 0.3.0 |
| Block autoplay for a site | Yes | Added in 0.3.0 |
| Custom fonts and colours per site | Yes, a font family and text colours per host | Added in 0.5.0 |
| Per-site zoom that outlives the tab | Yes | Added in 0.3.1 |
| **Context menus** | | |
| Page and link menu | Yes | Added in 0.3.0 |
| Open a link in a new tab or a private tab | Yes | Added in 0.3.0 |
| Copy a link | Yes | Added in 0.3.0 |
| Save a link | Yes, through the download pipeline | Added in 0.3.0 |
| Copy an image address | Yes | Added in 0.3.0 |
| Save an image | Yes | Added in 0.3.0 |
| Search the selection | Yes | Added in 0.3.0 |
| View source | Yes, in a modal | Added in 0.3.0 |
| Inspect | Yes, when the DevTools setting is on | Added in 0.3.0 |
| Site settings for the page | Yes | Added in 0.3.0 |
| **Night mode** | | |
| Forced dark for a page | Yes, a colour filter | Added in 0.3.0: a colour filter, not a dark theme. Colours can look odd and images are turned back the right way round. It is not Firefox's Dark Reader |
| A global dark switch | Yes, same limits | Added in 0.3.0 |
| **Passwords and form autofill** | | |
| Remember a login for a site | Yes: encrypted with the operating system's keychain (Electron safeStorage) | Added in 0.3.0, encrypted in 0.7.0. Off by default, never sent anywhere. When no keychain is available nothing is written, and a plain-text row from 0.6.0 is encrypted on the next start |
| Fill the username and password | Yes, on a site with a saved login | Added in 0.3.0 |
| Address and credit-card autofill | No | Cannot: that needs encrypted storage, and a plugin renderer has no keychain access |
| **Capture** | | |
| Screenshot the page into the vault | Yes | Added in 0.3.0 |
| Copy the page text as Markdown | Yes | Added in 0.3.0 |
| Send the page to a note | Yes | Added in 0.3.0 |
| **PDF and images** | | |
| Save the page as a PDF | Yes, Chromium's print-to-PDF into the vault | Added in 0.4.0 |
| View a PDF in the tab | Yes, Chromium's own viewer | Added in 0.3.0 |
| View an image in the tab | Yes | Added in 0.3.0 |
| Annotate a PDF | Yes: highlight, note and freehand, kept beside the file | Added in 0.6.0 |
| Fill a PDF form | Yes, values kept beside the file | Added in 0.6.0 |
| The full PDF.js interface | Yes: WebBat's own viewer, with zoom, fit width, a page box, find in the document, marks and form fields | Added in 0.6.0; the page box and find in 0.7.0. It is not PDF.js's demo viewer, and it does not need to be: every control a reader uses is there |
| **Processes** | | |
| Task manager: a process and memory per tab | Yes: every process, with CPU, memory and a total | Added in 0.4.0; the whole list in 0.7.0. It reads Electron's own process metrics, so it shows the browser process, the GPU, utilities and each page's renderer |
| **Out of reach** | | |
| The Gecko engine | No | Cannot: Electron has one engine, Chromium, and no way to swap it |
| Add-ons from addons.mozilla.org | No | Cannot: a Chromium page cannot run Firefox extensions |
| Firefox Sync | No | Cannot: there is no Firefox account and no sync server, by design |
| A Firefox account | No | Cannot: WebBat has no accounts and no server of its own |
| Cross-device history without a server | No | Cannot: the vault carries notes, and the plugin keeps no server |
| Total Cookie Protection | No | Cannot: Chromium's partitioning is not exposed to a plugin |
| Extension APIs | No | Cannot, same as add-ons |
| Mobile | No | Cannot: mobile Obsidian has no Electron. History, bookmarks, clips and logins still live in the vault and sync with it |

## What this table means in practice

WebBat covers the daily loop: open several pages, keep them in order, find a word, read an article,
download a file, keep a page, and get the text into a note. It does not try to be a second browser
install: there are no add-ons, no sync, no account and no proxy settings.

The rest of the plugin's limits are in the README, and the things a page can still do to you are
described there too. WebBat can sandbox a page; it cannot make an untrusted page safe to visit.
