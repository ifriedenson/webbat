# WebBat and Safari: what matches, what does not

This page compares the things a person can do in Safari on macOS and in Safari on iOS with the
things a person can do in WebBat 0.7.0. It is a feature comparison, not an engine comparison.

Chrome is WebBat's reference, because Electron is Chromium. Safari is the other browser a reader is
likely to come from, so this page also says where Safari adds something Chrome does not have, and
where the two disagree about how a browser should work.

## The runtime decides a lot of this

WebBat runs a Chromium `WebContentsView` that it obtains from Obsidian's own Electron process
through `@electron/remote`. The page is a top-level browsing context with its own session, drawn over
the pane.

That gives WebBat a real browser engine, and it also sets the limits:

- **There is one engine.** Electron is Chromium plus Node. WebKit cannot be embedded in it. A
  Safari-based pane would be a separate process talking to Obsidian over a socket, with its own
  window management and input handling: a different product, not a plugin.
- **WebBat is a plugin in someone else's window.** It cannot add a browser window of its own, take
  over the title bar, present the system share sheet, or show a native dialog of its choosing.
  Anything drawn with HTML is behind the native page unless the pane steps aside, which it does while
  a menu or a modal is open.
- **Some Safari features are operating-system features.** iCloud tabs, Keychain, Apple Pay, Private
  Relay, Handoff and the share sheet belong to macOS and iOS, not to a browser engine. A plugin
  renderer reaches none of them.
- **Obsidian mobile has no Electron.** The plugin is desktop-only and says so. On iOS there is no
  Chromium view to put in a pane.

## The table

| Feature | WebBat 0.3.1 | Plan |
| --- | --- | --- |
| **Tabs** | | |
| Open a tab | Yes | Added in 0.3.0 |
| Close a tab | Yes | Added in 0.3.0 |
| Reorder tabs by dragging | Yes | Added in 0.3.0 |
| Pin a tab to the front of the strip | Yes | Added in 0.3.0 |
| Duplicate a tab | Yes | Added in 0.3.0 |
| Restore a closed tab | Yes, the last 10 | Added in 0.3.0 |
| Reopen the last session | Yes | Added in 0.3.0 |
| Tab overview: a grid of the open tabs | Yes | Added in 0.3.1 |
| Tab groups: save the open tabs under a name and reopen them | Yes, a saved list of URLs | Added in 0.3.1 |
| Tab search | Yes, a filter over the tab overview | Added in 0.4.0 |
| Close all other tabs | Yes, from the tab menu | Added in 0.5.0 |
| Tear a tab out into its own window | No | Cannot: a plugin cannot create a browser window; Obsidian owns the windows |
| Tab audio indicator and mute | Yes, a speaker button on the tab | Added in 0.4.0 |
| Sleep a background tab | Yes, the page is unloaded and reloads when picked | Added in 0.4.0: Chromium's freezing API is not exposed to a plugin, so this is the honest version |
| Compact tab bar | No | Cannot: the pane draws its own strip, and Obsidian owns the window chrome |
| **Reading list** | | |
| Save a page to the reading list | Yes | Added in 0.3.1 |
| See the list, with an unread count | Yes | Added in 0.3.1 |
| Mark an entry read or unread | Yes | Added in 0.3.1 |
| Remove an entry | Yes | Added in 0.3.1 |
| Read an entry later, in the pane | Yes | Added in 0.3.1 |
| An offline copy of the page | No | Cannot: an entry is a URL in the vault's plugin data, not a saved page. An offline copy needs a page archive format and a writer of its own |
| Reading list in iCloud | No | Cannot: there is no account and no sync server, by design |
| **Start page** | | |
| Favourites | Yes, the bookmarks in the bar root | Added in 0.3.1 |
| Frequently visited | Yes, from local history by visit count | Added in 0.3.1 |
| The reading list on the start page | Yes, the unread entries | Added in 0.3.1 |
| Recent pages | Yes | Added in 0.3.0 |
| A background image | Yes, from a vault image | Added in 0.5.0 |
| Siri suggestions | No | Cannot: the pane has no access to the operating system's suggestions |
| iCloud tabs on the start page | No | Cannot: no sync |
| **Address and search** | | |
| Address bar that also searches | Yes | Added in 0.3.0 |
| Open a link in a new tab or a background tab | Yes, from the page menu | Added in 0.5.0 |
| A loading and error page in the pane | Yes, with a retry | Added in 0.5.0 |
| Suggestions from local history and bookmarks | Yes | Added in 0.3.0 |
| Suggestions with keyboard selection (Up, Down, Enter) | Yes | Added in 0.5.0 |
| Search-engine suggestions while typing | Yes, opt-in | Added in 0.3.0: off by default, DuckDuckGo only |
| Choose the search engine | Yes, a picker: Google, DuckDuckGo, Bing or a custom template | Added in 0.5.0 |
| Quick website search | Yes: type the site, press Tab, type the words | Added in 0.6.0: the templates are a list in settings |
| **Find on page** | | |
| Find with a match count | Yes | Added in 0.3.0 |
| Next and previous match, wrapping | Yes | Added in 0.3.0 |
| Highlight matches inside iframes | Yes, same-origin frames | Added in 0.5.0: a cross-origin frame cannot be read from the page |
| **Reader** | | |
| Reader mode | Yes: an article extraction over the page's own DOM, with themes, text size and an automatic mode | Added in 0.3.0; themes and the automatic mode in 0.5.0. It is not Safari Reader, so a badly marked-up page can lose a caption |
| Reader text size | Yes | Added in 0.3.1 |
| Reader column width | Yes | Added in 0.3.1 |
| Reader themes (sepia, grey, dark) | Yes: light, sepia, grey and dark | Added in 0.5.0 |
| Reader for every article automatically | Yes, a setting | Added in 0.5.0: it uses the page's own article element and a length test |
| Listen to page | Yes, with a stop button | Added in 0.5.0 |
| Share a reader article | No | Cannot: there is no system share sheet to hand it to |
| **Page zoom** | | |
| Zoom in, zoom out, reset | Yes, 40 %–300 % | Added in 0.3.0 |
| Per-site zoom that outlives the tab | Yes | Added in 0.3.1 |
| Text-only zoom | Yes, 80 %–200 %, the words grow and the column keeps its width | Added in 0.6.0 |
| Pinch to zoom on a trackpad | Yes, Chromium's visual viewport zoom | Added in 0.6.0 |
| Profiles with their own cookies, storage and history | Yes, a picker in the toolbar | Added in 0.6.0 |
| **Per-site settings** | | |
| Block images for a site | Yes | Added in 0.3.0 |
| Block scripts for a site | Yes | Added in 0.3.0 |
| Block cookies for a site | Yes | Added in 0.3.0 |
| Block autoplay for a site | Yes | Added in 0.3.0 |
| Force dark for a site | Yes | Added in 0.3.0 |
| Zoom for a site | Yes | Added in 0.3.1 |
| Camera and microphone permission | Yes, asked and remembered per site | Added in 0.3.0 |
| Location permission | Yes, asked and remembered per site | Added in 0.3.0 |
| Notification permission | Yes, asked and remembered per site | Added in 0.3.0 |
| Clipboard permission | Yes, asked and remembered per site | Added in 0.3.0 |
| Remember the answer per site, and clear it | Yes | Added in 0.3.0 |
| Content blockers | No | Cannot: a content blocker is a Safari extension, and Chromium's extension APIs are not exposed to a plugin renderer |
| **Downloads** | | |
| List downloads | Yes | Added in 0.3.0 |
| Pause, resume, cancel | Yes, when Chromium says it can resume | Added in 0.3.0 |
| Open a finished file, or show it in its folder | Yes | Added in 0.3.0 |
| Clear finished downloads from the list | Yes | Added in 0.3.1 |
| A separate downloads window | No | Cannot: the pane cannot open a window of its own |
| Download speed limits | No | Cannot: Electron's download API has no rate limit |
| Save a complete page | Yes, as one HTML file in the vault | Added in 0.5.0 |
| **History** | | |
| Record visits | Yes | Added in 0.3.0 |
| Search history | Yes | Added in 0.3.0 |
| Clear history | Yes | Added in 0.3.0 |
| History in iCloud | No | Cannot: no sync |
| **Bookmarks** | | |
| Add and remove a bookmark | Yes | Added in 0.3.0 |
| Folders | Yes | Added in 0.3.0 |
| A bookmarks bar | Yes | Added in 0.3.0 |
| Favourites on the start page | Yes | Added in 0.3.1 |
| Edit a bookmark's title | Yes, in the bookmark manager | Added in 0.5.0 |
| Import Safari's bookmarks file | Yes, the HTML export Safari writes | Added in 0.5.0 |
| iCloud bookmarks | No | Cannot: no sync |
| **Private browsing** | | |
| A session that keeps no history and no cookies | Yes: a private tab on a throwaway partition | Added in 0.3.0. It is never written to history, its cookies are gone when it closes, and a saved login is not filled into it |
| A separate private window | No | Cannot: a plugin cannot open a browser window of its own |
| Lock private tabs with Touch ID | No | Cannot: the pane has no access to the platform authenticator |
| **Autofill and passwords** | | |
| Remember a login for a site | Yes: encrypted with the operating system's keychain (Electron safeStorage) | Added in 0.3.0, encrypted in 0.7.0. Off by default, never sent anywhere. When no keychain is available nothing is written, and a plain-text row from 0.6.0 is encrypted on the next start |
| Fill the username and password | Yes, on a site with a saved login | Added in 0.3.0 |
| Passkeys | No | Cannot: Electron does not expose the platform authenticator to a plugin's session |
| Credit-card autofill | No | Cannot: that needs encrypted storage, and a plugin renderer has no keychain access |
| Address autofill | No | Cannot, same reason |
| iCloud Keychain | No | Cannot: no keychain access |
| Strong password suggestions | No | Cannot: the suggestion comes from the keychain |
| Verification codes from Messages | No | Cannot: no access to the operating system's messages |
| **PDF viewing** | | |
| Save the page as a PDF | Yes, Chromium's print-to-PDF into the vault | Added in 0.4.0 |
| View a PDF in the tab | Yes, Chromium's own viewer | Added in 0.3.0 |
| The viewer's own zoom, page and rotate controls | Yes, Chromium's | Added in 0.3.0 |
| Annotate a PDF | Yes: highlight, note and freehand, kept beside the file | Added in 0.6.0 |
| Fill a PDF form | Yes, values kept beside the file | Added in 0.6.0 |
| Open a PDF in Preview or Books | No | Cannot: the pane can hand a URL to the default browser, not to a chosen app |
| **Share and copy** | | |
| The macOS share sheet | No | Cannot: a plugin renderer cannot present the system share sheet |
| Copy the page text as Markdown | Yes | Added in 0.3.0 |
| Copy the page URL | Yes | Added in 0.3.0 |
| Send the page to a note in the vault | Yes | Added in 0.3.0 |
| Mail, Messages and AirDrop from the pane | No | Cannot: the same missing share sheet |
| **Keyboard shortcuts** | | |
| Default hotkeys for the main commands | Yes | Added in 0.3.1 |
| A shortcuts list inside the pane | Yes | Added in 0.3.1 |
| Safari's exact ⌘ bindings | No: ⇧⌘ combinations instead | Cannot: Obsidian owns the keymap, so ⌘F and ⌘T stay Obsidian's. WebBat uses ⇧⌘ combinations and lists them in the shortcuts window |
| Change a shortcut | Yes, through Obsidian's hotkey settings | Added in 0.3.1 |
| **Night mode** | | |
| Forced dark for a page | Yes, a colour filter | Added in 0.3.0. Safari has no night mode at all, so there is nothing to match here |
| A global dark switch | Yes, same limits | Added in 0.3.0 |
| **Popups** | | |
| `window.open` and `target="_blank"` | Yes, they open a new tab | Added in 0.3.0 |
| A popup blocker that asks first | Yes, a setting | Added in 0.5.0: off by default, because opening a tab is the safe default |
| **Media** | | |
| Picture in Picture | Yes: the page's own player floats its video | Proved in 0.8.0: a video on a real page went into Picture in Picture and left it again. The click on the player's own button is the user gesture Chromium wants |
| Media controls in the pane | Yes, a play/pause chip while a tab plays sound | Added in 0.5.0 |
| Autoplay blocking | Yes, per site | Added in 0.3.0 |
| **Processes** | | |
| A process and memory per tab | Yes: every process, with CPU, memory and a total | Added in 0.4.0; the whole list in 0.7.0. It reads Electron's own process metrics, so it shows the browser process, the GPU, utilities and each page's renderer |
| **Out of reach** | | |
| The WebKit engine | No | Cannot: Electron has one engine, Chromium, and no way to swap it |
| Safari extensions | No | Cannot: Chromium's extension APIs are not exposed to a plugin renderer |
| iCloud tabs and iCloud sync | No | Cannot: there is no account and no sync server, by design |
| Apple Pay | No | Cannot: it needs Safari's payment sheet and a merchant session |
| Translate | No | Cannot: translation needs a service, and WebBat has no server and no AI |
| Hide IP address and Private Relay | No | Cannot: network policy in the host app, not reachable from a plugin renderer |
| Web apps and Add to Dock | No | Cannot: a plugin cannot install an app or a dock icon |
| Handoff and Continuity | No | Cannot: operating-system features with no plugin API |
| **Mobile (iOS)** | | |
| The browser pane on iOS | No | Cannot: mobile Obsidian has no Electron, so there is no Chromium view to put in a pane |
| Reading list, bookmarks, history and tab groups on iOS | No | Cannot: there is no pane on iOS to open them in. The data travels with the vault; the browser is not there |
| Share a page from Safari into WebBat | No | Cannot: that is Obsidian mobile's own share extension, not this plugin's |

## Where Safari adds something Chrome does not

These are Safari features with no Chrome equivalent. WebBat follows Safari where a pane can, and says
so where it cannot.

| Safari feature | Chrome | WebBat 0.3.1 |
| --- | --- | --- |
| Reading list | No built-in equivalent | Added in 0.3.1, as a saved list of URLs |
| Tab groups | Chrome has tab groups, but they are live coloured groups in the strip | Added in 0.3.1 as saved lists of URLs, which is closer to Safari's named groups |
| Tab overview | No grid view | Added in 0.3.1 |
| Share sheet | No system share sheet | Cannot: no share sheet from a plugin renderer. Copy as Markdown and send to a note cover the vault side |
| iCloud tabs | Chrome syncs tabs through an account | Cannot: no account, no sync |
| Reader typography | Chrome has no reader mode at all | Yes: text size, column width, typeface (serif, sans or monospace) and line height, added in 0.3.1 and 0.7.0 |
| Hide IP address and Private Relay | No equivalent | Cannot: network policy in the host app |
| Web apps and Add to Dock | Chrome has installed web apps | Cannot: a plugin cannot install an app |
| Picture in Picture | Chrome has it | Yes: the page's own player floats its video, as on the Chrome page |
| Apple Pay | Chrome has its own payment sheet | Cannot: no payment sheet here |

## Where Safari and Chrome clash

Where the two disagree, WebBat follows Chrome, because Electron is Chromium and the pane lives in a
Chromium view. The exceptions are the reading list, tab groups and the tab overview, which Chrome
does not have in a form a pane can copy.

| Question | Safari | Chrome | WebBat follows |
| --- | --- | --- | --- |
| What is a tab group? | A named set of tabs you switch between | Coloured groups inside one window | Safari's model, as a saved list of URLs. A pane has one strip, so a live group would be a second strip |
| Reading list or reader? | Both: a list to read later, and a reader view | Reader is not built in | Both, as separate things: the list holds URLs, reader reformats the page |
| Private browsing | A separate private window | A separate incognito window | Neither: a private tab on a throwaway partition. A plugin cannot open a window |
| Downloads | A toolbar button and a popover | A downloads page and a bubble | Chrome's model: a list window with pause, resume and clear |
| PDF viewer | PDFKit, with annotation | Chromium's viewer | WebBat's own pdf.js viewer, with forms and marks kept beside the file |
| Where passwords come from | iCloud Keychain | Google Password Manager | Neither: an opt-in plain-text entry in the vault's plugin data |
| Extensions | Safari extensions and content blockers | Chrome Web Store | Neither: no extension APIs in a plugin renderer |
| Sync | iCloud | A Google account | Neither: the vault is the only carrier, and it has no server |
| Night mode | None | None built in | WebBat adds a colour filter, and says it is a filter |

## What this table means in practice

WebBat covers the daily loop: open several pages, keep them in order, keep a page for later, find a
word, read an article at a size you like, download a file, and get the text into a note. The reading
list, tab groups, the tab overview and the start page are the Safari ideas that fit a pane.

It does not try to be a second browser install. There are no extensions, no sync, no account, no
share sheet and no payment sheet. The rest of the plugin's limits are in the README, and the things a
page can still do to you are described there too. WebBat can sandbox a page; it cannot make an
untrusted page safe to visit.
