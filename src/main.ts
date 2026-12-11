import { Notice, Platform, Plugin, type Hotkey, type WorkspaceLeaf, debounce } from "obsidian";
import { PERMISSION_LABELS, PLUGIN_NAME, START_URL, VIEW_TYPE_WEBBAT } from "./constants";
import { ChromiumEngine } from "./engine/chromium";
import { createFrameEngine } from "./engine/iframe";
import type { BrowserEngine, HostOptions } from "./engine/engine";
import { recordVisit as recordVisitPure, sanitizeHistory } from "./core/history";
import { sanitizeBookmarks } from "./core/bookmarks";
import { sanitizeDownloads } from "./core/downloads";
import { sanitizeSiteRules, rulesFor, writeRules, hostKey } from "./core/siteSettings";
import { sanitizeReadingList } from "./core/readingList";
import { sanitizeTabGroups } from "./core/tabGroups";
import { sanitizeLogins, saveLogin, originLabel, originKey } from "./core/logins";
import { engineById, resolveSearchTemplate } from "./core/searchEngines";
import { isReaderFont, isReaderTheme } from "./core/readerTheme";
import { normalizePrintOptions } from "./core/printOptions";
import { hasSiteStyle, sanitizeSiteStyle, type SiteStyle } from "./core/siteStyle";
import { joinDownloadPath, isInsideVault } from "./core/downloadTarget";
import { profilePartition } from "./core/profiles";
import { clampTextZoom } from "./core/textZoom";
import { DEFAULT_DOWNLOAD_FOLDER, DEFAULT_SETTINGS, WebBatSettingTab, type WebBatSettings } from "./settings";
import type { SiteRules } from "./types";
import { WebBatView } from "./ui/webBatView";
import { DownloadsModal } from "./ui/downloadsModal";
import { AskModal } from "./ui/askModal";
import { DownloadAskModal } from "./ui/downloadAskModal";
import type { ClipKind, DownloadRecord, EngineEvent, StoredLogin } from "./types";

export default class WebBatPlugin extends Plugin {
  override settings: WebBatSettings = { ...DEFAULT_SETTINGS };
  engine: BrowserEngine | null = null;

  private readonly downloadListeners = new Set<() => void>();
  /** Downloads held while the folder question is open, by record id. */
  private readonly downloadAsks = new Set<number>();
  private saveDebounced = debounce(() => void this.saveSettings(), 800, true);
  /** Permission questions the engine is waiting on, by request id. */
  private readonly pendingPermissions = new Map<number, { permission: string; origin: string }>();

  override async onload(): Promise<void> {
    await this.loadSettings();

    this.registerView(VIEW_TYPE_WEBBAT, (leaf: WorkspaceLeaf) => new WebBatView(leaf, this));
    this.addRibbonIcon("globe", `${PLUGIN_NAME}: open browser pane`, () => void this.activate());
    this.addSettingTab(new WebBatSettingTab(this.app, this));

    if (Platform.isDesktopApp) {
      this.startEngine();
    } else {
      this.addCommand({
        id: "desktop-only",
        name: `${PLUGIN_NAME}: about this pane`,
        callback: () => {
          new Notice(
            `${PLUGIN_NAME} needs the Obsidian desktop app. The pane is a Chromium view supplied by Electron; mobile Obsidian has no Electron, so there is nothing honest to show there. History, bookmarks and clips still live in the vault and sync with it.`,
            12000,
          );
        },
      });
    }

    this.registerCommands();
  }

  override onunload(): void {
    this.captureSession();
    this.engine?.dispose();
    this.engine = null;
    this.downloadListeners.clear();
  }

  // ----------------------------------------------------------------- engine

  hostOptions(privateTab = false): HostOptions {
    // A private tab keeps nothing, and a named profile gets its own persistent
    // jar, so two profiles never share a cookie or a cache entry.
    const partition = privateTab
      ? `webbat-private-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
      : profilePartition(this.settings.activeProfile, this.settings.partition);
    return {
      partition,
      permissions: [...this.settings.permissions],
      zoom: this.settings.defaultZoom,
      devTools: this.settings.devTools,
      private: privateTab,
      dark: this.settings.darkPages,
      rules: rulesFor(this.settings.siteRules, this.settings.lastUrl),
    };
  }

  private startEngine(): void {
    if (this.engine) return;
    const options = this.hostOptions();
    this.engine = ChromiumEngine.create(options) ?? createFrameEngine(options);
    this.engine.on((event) => this.handleEngineEvent(event));
    this.pushSiteRules();
    this.pushDownloadSettings();
    // Chromium's own permission *checks* (navigator.permissions.query) read this
    // map, so a remembered answer must reach it or a page sees a different truth
    // than the one the prompt gave it.
    this.engine.setRememberLogins(this.settings.rememberLogins);
    if (this.engine instanceof ChromiumEngine) {
      this.engine.setPermissionDecisions(this.settings.permissionDecisions);
    }
    // A 0.6.0 data file holds plain passwords; the keychain can take them now.
    void this.migrateLogins();
    if (this.engine.kind === "iframe") {
      new Notice(
        `${PLUGIN_NAME}: Electron's remote module is unavailable, so pages open in a frame. Sites that refuse framing will not load.`,
        12000,
      );
    }
  }

  restartEngine(): void {
    this.engine?.dispose();
    this.engine = null;
    if (!Platform.isDesktopApp) return;
    this.startEngine();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WEBBAT)) {
      const view = leaf.view;
      if (view instanceof WebBatView) view.recreateHosts();
    }
  }

  /** Send the current per-site rules to the shared session. */
  pushSiteRules(): void {
    this.engine?.setSiteRules(this.settings.siteRules);
  }

  /**
   * Tell the engine where downloads go.
   *
   * With the question off, an empty directory means Chromium's own download
   * folder, which is what a browser without a save dialog does. With it on,
   * the engine pauses each item and asks the plugin instead.
   */
  pushDownloadSettings(): void {
    const engine = this.engine;
    if (!engine) return;
    engine.setAskDownloads(this.settings.askDownloadFolder === true);
    // A download belongs in the vault, so it is there when the download ends and
    // the pane can open it. Chromium needs an absolute path; the vault's own
    // folder is turned into one here.
    const folder = (this.settings.downloadFolder || "").replace(/^\/+|\/+$/g, "");
    const adapter = this.app.vault.adapter as { getBasePath?: () => string; mkdir?: (path: string) => Promise<unknown> };
    const base = typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
    if (base && folder) {
      void adapter.mkdir?.(folder).catch(() => undefined);
      engine.setDownloadDir(`${base}/${folder}`);
      return;
    }
    engine.setDownloadDir("");
  }

  /** The template the address bar uses, from the picker and the custom field. */
  searchTemplate(): string {
    return resolveSearchTemplate({
      searchEngine: this.settings.searchEngine,
      searchTemplate: this.settings.searchTemplate,
    });
  }

  /** The vault's own theme, which is not the system's. */
  vaultIsDark(): boolean {
    return !!document.body.classList.contains("theme-dark");
  }

  siteStyleFor(urlOrHost: string): SiteStyle {
    const host = hostKey(urlOrHost) || urlOrHost;
    return sanitizeSiteStyle(this.settings.siteStyles?.[host]);
  }

  setSiteStyle(urlOrHost: string, style: SiteStyle): void {
    const host = hostKey(urlOrHost) || urlOrHost;
    if (!host) return;
    const clean = sanitizeSiteStyle(style);
    const next = { ...(this.settings.siteStyles ?? {}) };
    if (hasSiteStyle(clean)) next[host] = clean;
    else delete next[host];
    this.settings.siteStyles = next;
    void this.saveSettings();
    for (const view of this.getViews()) view.applySiteStyles();
  }

  /** An absolute path for a vault-relative path, or "" when there is no folder. */
  vaultAbsolutePath(relative: string): string {
    const base = this.vaultBasePath().replace(/[\\/]+$/, "");
    if (!base) return "";
    const parts = (relative ?? "")
      .replace(/\\/g, "/")
      .split("/")
      .filter((part) => part && part !== "." && part !== "..");
    return [base, ...parts].join("/");
  }

  /** The absolute path of the vault folder, or "" when the adapter has none. */
  private vaultBasePath(): string {
    const adapter = this.app.vault.adapter as unknown as { getBasePath?: () => string };
    try {
      const base = typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
      return typeof base === "string" ? base : "";
    } catch {
      return "";
    }
  }

  /**
   * A download is paused and waiting for a place to go.
   *
   * The question is a modal, so the page steps aside and the prompt is never
   * hidden under the native view. A private tab is never asked: the file is
   * written outside the vault, which would leave a trace of a private session.
   */
  private askDownload(id: number, filename: string): void {
    const engine = this.engine;
    if (!engine) return;
    // The download is held, not lost: the record that follows has no path yet,
    // so it must not be reported as a failure while the question is open.
    this.downloadAsks.add(id);
    const base = this.vaultBasePath();
    if (!base) {
      engine.cancelDownload(id);
      new Notice(`${PLUGIN_NAME}: this vault has no folder on disk, so ${filename} was not saved.`);
      return;
    }
    new DownloadAskModal(this.app, {
      filename,
      folder: this.settings.downloadFolder || DEFAULT_DOWNLOAD_FOLDER,
      onSave: (folder) => {
        this.downloadAsks.delete(id);
        const path = joinDownloadPath(base, folder, filename);
        if (!isInsideVault(base, path)) {
          engine.cancelDownload(id);
          new Notice(`${PLUGIN_NAME}: that folder is outside the vault, so ${filename} was not saved.`);
          return;
        }
        this.settings.downloadFolder = folder.trim();
        void this.saveSettings();
        void this.writeDownload(id, path);
      },
      onCancel: () => {
        this.downloadAsks.delete(id);
        engine.cancelDownload(id);
        new Notice(`${PLUGIN_NAME}: ${filename} was not downloaded.`);
      },
    }).open();
  }

  /** Make the folder, then let Chromium write the paused file there. */
  private async writeDownload(id: number, path: string): Promise<void> {
    const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const relative = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    try {
      const base = this.vaultBasePath();
      const rel = relative.startsWith(base) ? relative.slice(base.length).replace(/^\/+/, "") : "";
      if (rel && !this.app.vault.getAbstractFileByPath(rel)) {
        await this.app.vault.createFolder(rel).catch(() => undefined);
      }
    } catch {
      /* the folder may already exist outside the vault index */
    }
    void folder;
    const ok = this.engine?.answerDownload(id, path) === true;
    if (!ok) new Notice(`${PLUGIN_NAME}: the download could not be resumed at ${path}.`);
  }

  /** Called after a site rule or the global dark switch changes. */
  refreshSiteRules(): void {
    this.pushSiteRules();
    for (const view of this.getViews()) view.applyRulesToTabs();
  }

  setSiteRules(hostOrUrl: string, rules: SiteRules): void {
    this.settings.siteRules = writeRules(this.settings.siteRules, hostOrUrl, rules);
    void this.saveSettings();
    this.refreshSiteRules();
  }

  rulesForUrl(url: string): SiteRules {
    return rulesFor(this.settings.siteRules, url);
  }

  /** The zoom saved for this page's host, or 0 when the site has none. */
  siteZoom(url: string): number {
    return rulesFor(this.settings.siteRules, url).zoom;
  }

  /**
   * Save the zoom for a host so it outlives the tab.
   *
   * 100 % is stored as "no zoom" so a site that was zoomed and then reset
   * leaves no rule behind.
   */
  setSiteZoom(url: string, zoom: number): void {
    const host = hostKey(url);
    if (!host) return;
    const current = rulesFor(this.settings.siteRules, url);
    const saved = Math.abs(zoom - 1) < 0.001 ? 0 : Math.round(zoom * 100) / 100;
    if (current.zoom === saved) return;
    this.settings.siteRules = writeRules(this.settings.siteRules, host, { ...current, zoom: saved });
    this.saveDebounced();
  }

  private handleEngineEvent(event: EngineEvent): void {
    switch (event.type) {
      case "download":
        this.onDownload(event.phase, event.download);
        return;
      case "permission-ask":
        this.askPermission(event.requestId, event.permission, event.origin);
        return;
      case "login-captured":
        this.offerLogin(event.origin, event.username, event.password);
        return;
      case "download-ask":
        this.askDownload(event.id, event.filename);
        return;
      default:
        return;
    }
  }

  private onDownload(_phase: string, incoming: DownloadRecord): void {
    const record: DownloadRecord = { ...incoming };
    const index = this.settings.downloads.findIndex((item) => item.id === record.id);
    const previous = index >= 0 ? this.settings.downloads[index] : null;
    if (index >= 0) this.settings.downloads[index] = record;
    else this.settings.downloads.unshift(record);
    this.settings.downloads = this.settings.downloads.slice(0, 100);
    if (record.state === "completed" && previous?.state !== "completed") {
      new Notice(`${PLUGIN_NAME}: saved ${record.filename}`);
    } else if (record.state === "interrupted" && previous?.state !== "interrupted") {
      new Notice(`${PLUGIN_NAME}: ${record.filename} was interrupted; the downloads panel can resume it.`);
    } else if (
      record.state === "cancelled" &&
      (previous?.state === "progressing" || previous?.state === "paused")
    ) {
      // A transfer dropped on purpose, before it had any bytes (the question was
      // asked and answered), says nothing: it is not an error.
      new Notice(`${PLUGIN_NAME}: ${record.filename} was cancelled.`);
    } else if (!previous && !this.downloadAsks.has(record.id)) {
      new Notice(
        record.savePath
          ? `${PLUGIN_NAME}: downloading ${record.filename} to ${record.savePath}`
          : `${PLUGIN_NAME}: could not choose a save location for ${record.filename}; the download was not kept.`,
      );
    }
    for (const listener of this.downloadListeners) listener();
    this.saveDebounced();
  }

  onDownloadsChanged(listener: () => void): () => void {
    this.downloadListeners.add(listener);
    return () => this.downloadListeners.delete(listener);
  }

  /** Where finished downloads land: the vault's own folder, as an absolute path. */
  downloadsDirectory(): string {
    const folder = (this.settings.downloadFolder || DEFAULT_DOWNLOAD_FOLDER).replace(/^\/+|\/+$/g, "");
    const adapter = this.app.vault.adapter as { getBasePath?: () => string };
    const base = typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
    return base && folder ? `${base}/${folder}` : folder;
  }

  openDownloads(): void {
    new DownloadsModal(this.app, this).open();
  }

  // ------------------------------------------------------------ permissions

  /** A remembered answer for this origin, or null when the user must be asked. */
  rememberedPermission(origin: string, permission: string): boolean | null {
    const answers = this.settings.permissionDecisions[origin];
    if (!answers) return null;
    const value = answers[permission];
    return typeof value === "boolean" ? value : null;
  }

  rememberPermission(origin: string, permission: string, granted: boolean): void {
    if (!origin) return;
    const answers = { ...(this.settings.permissionDecisions[origin] ?? {}) };
    answers[permission] = granted;
    this.settings.permissionDecisions = { ...this.settings.permissionDecisions, [origin]: answers };
    if (this.engine instanceof ChromiumEngine) {
      this.engine.setPermissionDecisions(this.settings.permissionDecisions);
    }
    void this.saveSettings();
  }

  /** Open DevTools for one tab when the devTools setting allows it. */
  openDevTools(tabId: string): boolean {
    if (this.engine instanceof ChromiumEngine) return this.engine.openDevTools(tabId);
    return false;
  }

  private askPermission(requestId: number, permission: string, origin: string): void {
    const engine = this.engine;
    if (!engine) return;
    const remembered = this.rememberedPermission(origin, permission);
    if (remembered !== null) {
      engine.answerPermission(requestId, remembered);
      return;
    }
    if (this.settings.permissions.includes(permission)) {
      engine.answerPermission(requestId, true);
      return;
    }
    const allowed = !/^https?:\/\//i.test(origin) ? false : true;
    if (!allowed) {
      engine.answerPermission(requestId, false);
      return;
    }

    this.pendingPermissions.set(requestId, { permission, origin });
    let host = origin;
    try {
      host = new URL(origin).host;
    } catch {
      /* keep the raw origin */
    }
    const label = PERMISSION_LABELS[permission] ?? permission;
    new AskModal(this.app, {
      title: `${PLUGIN_NAME}: a site wants a permission`,
      body: `${host} asks to use ${label}. The answer is remembered for this site only, and can be changed in settings.`,
      detail: `${permission} — ${origin}`,
      confirmText: "Allow",
      cancelText: "Block",
      onConfirm: () => {
        this.pendingPermissions.delete(requestId);
        this.rememberPermission(origin, permission, true);
        this.engine?.answerPermission(requestId, true);
      },
      onCancel: () => {
        this.pendingPermissions.delete(requestId);
        this.rememberPermission(origin, permission, false);
        this.engine?.answerPermission(requestId, false);
      },
    }).open();
  }

  // ----------------------------------------------------------------- logins

  loginFor(url: string): StoredLogin | null {
    const origin = originKey(url);
    if (!origin || !this.settings.rememberLogins) return null;
    return this.settings.logins.find((entry) => entry.origin === origin) ?? null;
  }

  /**
   * The password of a stored login, decrypted with the OS keychain.
   *
   * A row from 0.6.0 still carries plain text; it is read once and replaced by
   * an encrypted value the next time the logins are migrated.
   */
  async loginPassword(login: StoredLogin): Promise<string> {
    if (login.secret) {
      const value = await this.engine?.safeDecrypt(login.secret);
      return value ?? "";
    }
    return login.password ?? "";
  }

  /**
   * Encrypt every plain-text login that 0.6.0 left in the data file.
   *
   * Without a keychain the rows are left alone rather than deleted: the user
   * can still see them in settings and remove them.
   */
  async migrateLogins(): Promise<void> {
    const engine = this.engine;
    if (!engine) return;
    let changed = false;
    for (const login of this.settings.logins) {
      if (login.secret || !login.password) continue;
      const secret = await engine.safeEncrypt(login.password);
      if (!secret) continue;
      login.secret = secret;
      login.password = "";
      changed = true;
    }
    if (changed) await this.saveSettings();
  }

  private offerLogin(origin: string, username: string, password: string): void {
    if (!this.settings.rememberLogins) return;
    if (!originKey(origin) || !username || !password) return;
    const existing = this.settings.logins.find((entry) => entry.origin === origin);
    if (existing && existing.username === username && existing.password === password) return;
    new AskModal(this.app, {
      title: `${PLUGIN_NAME}: save this login?`,
      body: `Save the login for ${originLabel(origin)}? The password is encrypted with this computer's keychain and never sent anywhere.`,
      detail: `${username} at ${originLabel(origin)}`,
      confirmText: "Save",
      cancelText: "Not now",
      onConfirm: () => {
        void this.saveLoginEncrypted(origin, username, password);
      },
    }).open();
  }

  /** Encrypt, then store. Without a keychain nothing is written. */
  private async saveLoginEncrypted(origin: string, username: string, password: string): Promise<void> {
    const secret = await this.engine?.safeEncrypt(password);
    if (!secret) {
      new Notice(
        `${PLUGIN_NAME}: this computer has no keychain available, so the login was not saved.`,
      );
      return;
    }
    this.settings.logins = saveLogin(this.settings.logins, { origin, username, secret });
    await this.saveSettings();
    new Notice(`${PLUGIN_NAME}: login saved for ${originLabel(origin)}, encrypted.`);
  }

  forgetLogin(origin: string): void {
    this.settings.logins = this.settings.logins.filter((entry) => entry.origin !== origin);
    void this.saveSettings();
  }

  // --------------------------------------------------------------- history

  recordVisit(url: string, title: string): void {
    this.settings.history = recordVisitPure(
      this.settings.history,
      url,
      title,
      Date.now(),
      this.settings.activeProfile,
    );
    this.settings.lastUrl = url;
    this.saveDebounced();
  }

  // -------------------------------------------------------------- profiles

  /** Switch profile: the engine starts again on the new jar, and the pane's
   * tabs close because a tab carries the session it was opened in. */
  /** The browser settings a profile owns, in the order they are swapped. */
  private static readonly PROFILE_KEYS = [
    "bookmarks",
    "homeUrl",
    "searchEngine",
    "siteSearch",
    "readerTheme",
    "readerFont",
    "readerFontSize",
    "readerWidth",
    "readerLineHeight",
    "darkPages",
    "askDownloadFolder",
    "downloadFolder",
    "startBackground",
    "siteStyles",
    "textZoom",
  ] as const;

  /** Copy the live values into the profile that is about to be left. */
  private snapshotProfile(id: string): void {
    const profile = this.settings.profiles.find((item) => item.id === id);
    if (!profile) return;
    const data: Record<string, unknown> = {};
    for (const key of WebBatPlugin.PROFILE_KEYS) {
      data[key] = JSON.parse(JSON.stringify(this.settings[key] ?? null));
    }
    profile.data = data;
  }

  /** Put a profile's own values back, or the defaults for a new profile. */
  private applyProfile(id: string): void {
    const profile = this.settings.profiles.find((item) => item.id === id);
    const data = profile?.data;
    const flat = this.settings as unknown as Record<string, unknown>;
    const defaults = DEFAULT_SETTINGS as unknown as Record<string, unknown>;
    for (const key of WebBatPlugin.PROFILE_KEYS) {
      const value = data && key in data ? data[key] : defaults[key];
      flat[key] = JSON.parse(JSON.stringify(value ?? null));
    }
  }

  async setProfile(id: string): Promise<void> {
    if (!id || id === this.settings.activeProfile) return;
    // The profile that is being left keeps its own bookmarks and browser
    // settings; the one that is entered brings its own back.
    this.snapshotProfile(this.settings.activeProfile);
    this.settings.activeProfile = id;
    this.applyProfile(id);
    await this.saveSettings();
    this.restartEngine();
    for (const view of this.getViews()) view.resetForProfile();
    const name = this.settings.profiles.find((item) => item.id === id)?.name ?? id;
    new Notice(`${PLUGIN_NAME}: switched to the ${name} profile.`);
  }

  /** Text-only zoom on every open page, after the setting changed. */
  applyTextZoom(): void {
    const percent = clampTextZoom(this.settings.textZoom);
    for (const view of this.getViews()) view.applyTextZoom(percent);
  }

  // ------------------------------------------------------------------ views

  getViews(): WebBatView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_WEBBAT)
      .map((leaf) => leaf.view)
      .filter((view): view is WebBatView => view instanceof WebBatView);
  }

  activeView(): WebBatView | null {
    const active = this.app.workspace.getActiveViewOfType(WebBatView);
    return active ?? this.getViews()[0] ?? null;
  }

  async activate(): Promise<WebBatView | null> {
    if (!Platform.isDesktopApp) {
      new Notice(
        `${PLUGIN_NAME} needs the Obsidian desktop app: the pane is a Chromium view supplied by Electron.`,
      );
      return null;
    }
    this.startEngine();
    const existing = this.getViews()[0];
    if (existing) {
      // setActiveLeaf exists on every supported version; revealLeaf needs
      // 1.7.2 and the plugin declares 1.7.0.
      this.app.workspace.setActiveLeaf(existing.leaf, { focus: true });
      return existing;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: VIEW_TYPE_WEBBAT, active: true });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    return leaf.view instanceof WebBatView ? leaf.view : null;
  }

  async openUrl(url: string, options: { newTab?: boolean } = {}): Promise<WebBatView | null> {
    const view = await this.activate();
    if (!view) return null;
    await view.navigate(url, { newTab: options.newTab ?? false });
    return view;
  }

  async openStartPage(): Promise<WebBatView | null> {
    const view = await this.activate();
    if (!view) return null;
    await view.newTab(START_URL, true);
    return view;
  }

  async clip(kind: ClipKind): Promise<{ path: string; content: string } | null> {
    const view = await this.activate();
    if (!view) return null;
    return view.clip(kind);
  }

  /** Remember the open tabs so "reopen last session" has something to open. */
  captureSession(): void {
    const view = this.getViews()[0];
    if (!view) return;
    const urls = view
      .getTabs()
      .map((tab) => tab.url)
      .filter((url) => url && url !== START_URL);
    if (urls.length === 0) return;
    this.settings.session = urls;
    this.saveDebounced();
  }

  // -------------------------------------------------------------- commands

  private registerCommands(): void {
    const viewCommand = (
      id: string,
      name: string,
      action: (view: WebBatView) => void,
      hotkeys?: Hotkey[],
    ): void => {
      this.addCommand({
        id,
        name,
        hotkeys,
        checkCallback: (checking) => {
          if (!Platform.isDesktopApp) return false;
          if (checking) return true;
          void this.activate().then((view) => {
            if (view) action(view);
          });
          return true;
        },
      });
    };

    viewCommand("open-pane", `${PLUGIN_NAME}: open browser pane`, () => {});
    viewCommand("profiles", `${PLUGIN_NAME}: switch profile or add one`, (view) =>
      view.showProfilePicker(),
    );
    viewCommand(
      "text-bigger",
      `${PLUGIN_NAME}: bigger text only`,
      (view) => view.textZoomStep(1),
      [{ modifiers: ["Mod"], key: "=" }],
    );
    viewCommand(
      "text-smaller",
      `${PLUGIN_NAME}: smaller text only`,
      (view) => view.textZoomStep(-1),
      [{ modifiers: ["Mod"], key: "-" }],
    );
    viewCommand("text-normal", `${PLUGIN_NAME}: text size back to 100%`, (view) =>
      view.resetTextZoom(),
    );
    viewCommand(
      "pinch-in",
      `${PLUGIN_NAME}: pinch zoom in`,
      (view) => view.pinchStep(1),
      [{ modifiers: ["Mod", "Shift"], key: "=" }],
    );
    viewCommand(
      "pinch-out",
      `${PLUGIN_NAME}: pinch zoom out`,
      (view) => view.pinchStep(-1),
      [{ modifiers: ["Mod", "Shift"], key: "-" }],
    );
    viewCommand("pinch-reset", `${PLUGIN_NAME}: pinch zoom back to fit`, (view) =>
      view.resetPinch(),
    );
    viewCommand("new-tab", `${PLUGIN_NAME}: new tab`, (view) => void view.newTab());
    viewCommand(
      "new-private-tab",
      `${PLUGIN_NAME}: new private tab`,
      (view) => void view.newPrivateTab(),
      [{ modifiers: ["Mod", "Shift"], key: "p" }],
    );
    viewCommand("close-tab", `${PLUGIN_NAME}: close tab`, (view) => void view.closeActiveTab());
    viewCommand("duplicate-tab", `${PLUGIN_NAME}: duplicate tab`, (view) => void view.duplicateActiveTab());
    viewCommand("pin-tab", `${PLUGIN_NAME}: pin or unpin tab`, (view) => view.pinActiveTab());
    viewCommand("restore-closed-tab", `${PLUGIN_NAME}: restore closed tab`, (view) =>
      void view.restoreClosedTab(),
    );
    viewCommand("reopen-session", `${PLUGIN_NAME}: reopen last session`, (view) => void view.reopenSession());
    viewCommand("next-tab", `${PLUGIN_NAME}: next tab`, (view) => view.nextTab());
    viewCommand("previous-tab", `${PLUGIN_NAME}: previous tab`, (view) => view.previousTab());
    viewCommand("back", `${PLUGIN_NAME}: back`, (view) => view.back());
    viewCommand("forward", `${PLUGIN_NAME}: forward`, (view) => view.forward());
    viewCommand("reload", `${PLUGIN_NAME}: reload or stop`, (view) => view.reload());
    viewCommand("hard-reload", `${PLUGIN_NAME}: reload without cache`, (view) => view.hardReload());
    viewCommand("stop", `${PLUGIN_NAME}: stop loading`, (view) => view.stop());
    viewCommand("home", `${PLUGIN_NAME}: go home`, (view) => void view.goHome());
    viewCommand(
      "focus-address",
      `${PLUGIN_NAME}: focus address bar`,
      (view) => view.focusAddressBar(),
      [{ modifiers: ["Mod", "Shift"], key: "u" }],
    );
    viewCommand(
      "find",
      `${PLUGIN_NAME}: find in page`,
      (view) => view.openFind(),
      [{ modifiers: ["Mod", "Shift"], key: "f" }],
    );
    viewCommand("find-next", `${PLUGIN_NAME}: find next match`, (view) => view.findNext());
    viewCommand("find-previous", `${PLUGIN_NAME}: find previous match`, (view) => view.findPrevious());
    viewCommand("zoom-in", `${PLUGIN_NAME}: zoom in`, (view) => view.zoomIn());
    viewCommand("zoom-out", `${PLUGIN_NAME}: zoom out`, (view) => view.zoomOut());
    viewCommand("zoom-reset", `${PLUGIN_NAME}: reset zoom`, (view) => view.resetZoom());
    viewCommand(
      "bookmark",
      `${PLUGIN_NAME}: bookmark this page`,
      (view) => view.toggleBookmark(),
      [{ modifiers: ["Mod", "Shift"], key: "b" }],
    );
    viewCommand(
      "reading-list",
      `${PLUGIN_NAME}: show the reading list`,
      (view) => view.showReadingList(),
    );
    viewCommand(
      "save-to-reading-list",
      `${PLUGIN_NAME}: save this page to the reading list`,
      (view) => view.toggleReadingList(),
      [{ modifiers: ["Mod", "Shift"], key: "l" }],
    );
    viewCommand(
      "tab-overview",
      `${PLUGIN_NAME}: tab overview`,
      (view) => view.showTabOverview(),
      [{ modifiers: ["Mod", "Shift"], key: "o" }],
    );
    viewCommand(
      "tab-groups",
      `${PLUGIN_NAME}: tab groups`,
      (view) => view.showTabGroups(),
      [{ modifiers: ["Mod", "Shift"], key: "g" }],
    );
    viewCommand("shortcuts", `${PLUGIN_NAME}: keyboard shortcuts`, (view) => view.showShortcuts());
    viewCommand("tab-search", `${PLUGIN_NAME}: search tabs`, (view) => view.showTabSearch());
    viewCommand("save-pdf", `${PLUGIN_NAME}: save this page as PDF`, (view) => void view.savePdf());
    viewCommand("task-manager", `${PLUGIN_NAME}: task manager`, (view) => view.showTaskManager());
    viewCommand("bookmark-manager", `${PLUGIN_NAME}: bookmark manager`, (view) =>
      view.showBookmarksManager(),
    );
    viewCommand("mute-tab", `${PLUGIN_NAME}: mute or unmute this tab`, (view) => {
      const tab = view.getActiveTab();
      if (tab) view.toggleMute(tab.id);
    });
    viewCommand("sleep-tab", `${PLUGIN_NAME}: put this tab to sleep`, (view) => {
      const tab = view.getActiveTab();
      if (tab) view.sleepTab(tab.id);
    });
    viewCommand("bookmarks", `${PLUGIN_NAME}: show bookmarks`, (view) => view.showBookmarks());
    viewCommand("bookmarks-bar", `${PLUGIN_NAME}: show or hide the bookmarks bar`, (view) =>
      view.toggleBookmarksBar(),
    );
    viewCommand(
      "history",
      `${PLUGIN_NAME}: show history`,
      (view) => view.showHistory(),
      [{ modifiers: ["Mod", "Shift"], key: "h" }],
    );
    viewCommand(
      "downloads",
      `${PLUGIN_NAME}: show downloads`,
      (view) => view.showDownloads(),
      [{ modifiers: ["Mod", "Shift"], key: "j" }],
    );
    viewCommand("site-settings", `${PLUGIN_NAME}: site settings for this page`, (view) =>
      view.showSiteSettings(),
    );
    viewCommand(
      "toggle-dark",
      `${PLUGIN_NAME}: night mode for this page`,
      (view) => view.toggleDark(),
      [{ modifiers: ["Mod", "Shift"], key: "d" }],
    );
    viewCommand(
      "reader",
      `${PLUGIN_NAME}: reader mode`,
      (view) => view.toggleReader(),
      [{ modifiers: ["Mod", "Shift"], key: "r" }],
    );
    viewCommand("screenshot", `${PLUGIN_NAME}: capture this page`, (view) => void view.capturePage());
    viewCommand("send-to-note", `${PLUGIN_NAME}: send this page to a note`, (view) =>
      void view.clip("page"),
    );
    viewCommand(
      "copy-markdown",
      `${PLUGIN_NAME}: copy page text as Markdown`,
      (view) => void view.copyPageMarkdown(),
      [{ modifiers: ["Mod", "Shift"], key: "m" }],
    );
    viewCommand("open-external", `${PLUGIN_NAME}: open page in default browser`, (view) =>
      view.openExternalCurrent(),
    );
    viewCommand("close-other-tabs", `${PLUGIN_NAME}: close all other tabs`, (view) =>
      void view.closeOtherTabs(),
    );
    viewCommand("print", `${PLUGIN_NAME}: print this page`, (view) => view.printPage());
    viewCommand("print-preview", `${PLUGIN_NAME}: print preview`, (view) =>
      void view.showPrintPreview(),
    );
    viewCommand("save-page", `${PLUGIN_NAME}: save this page as an HTML file`, (view) =>
      void view.savePageHtml(),
    );
    viewCommand("listen", `${PLUGIN_NAME}: listen to this page`, (view) => view.toggleListen());
    viewCommand("full-page-screenshot", `${PLUGIN_NAME}: capture the whole page`, (view) =>
      void view.captureFullPage(),
    );
    viewCommand("import-bookmarks", `${PLUGIN_NAME}: import a bookmarks file`, (view) =>
      view.showImportBookmarks(),
    );

    const clipCommand = (id: string, name: string, kind: ClipKind): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          if (!Platform.isDesktopApp) return false;
          if (checking) return true;
          void this.clip(kind);
          return true;
        },
      });
    };
    clipCommand("clip-selection", `${PLUGIN_NAME}: clip selection to note`, "selection");
    clipCommand("clip-page", `${PLUGIN_NAME}: clip full page as Markdown`, "page");
    clipCommand("clip-link", `${PLUGIN_NAME}: clip link only`, "link");

    this.addCommand({
      id: "clear-history",
      name: `${PLUGIN_NAME}: clear history`,
      callback: async () => {
        this.settings.history = [];
        await this.saveSettings();
        new Notice(`${PLUGIN_NAME}: history cleared (bookmarks and clips untouched).`);
      },
    });
  }

  // ------------------------------------------------------------------ data

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<WebBatSettings> | null;
    const merged: WebBatSettings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
    merged.history = sanitizeHistory(merged.history);
    merged.bookmarks = sanitizeBookmarks(merged.bookmarks);
    merged.downloads = sanitizeDownloads(merged.downloads);
    merged.logins = sanitizeLogins(merged.logins);
    merged.siteRules = sanitizeSiteRules(merged.siteRules);
    merged.readingList = sanitizeReadingList(merged.readingList);
    merged.tabGroups = sanitizeTabGroups(merged.tabGroups);
    merged.readerFontSize =
      typeof merged.readerFontSize === "number" && Number.isFinite(merged.readerFontSize)
        ? Math.min(28, Math.max(14, Math.round(merged.readerFontSize)))
        : DEFAULT_SETTINGS.readerFontSize;
    merged.sleepMinutes =
      typeof merged.sleepMinutes === "number" && Number.isFinite(merged.sleepMinutes)
        ? Math.min(240, Math.max(0, Math.round(merged.sleepMinutes)))
        : 0;
    merged.readerWidth =
      typeof merged.readerWidth === "number" && Number.isFinite(merged.readerWidth)
        ? Math.min(1000, Math.max(420, Math.round(merged.readerWidth)))
        : DEFAULT_SETTINGS.readerWidth;
    merged.session = Array.isArray(merged.session)
      ? merged.session.filter((url): url is string => typeof url === "string")
      : [];
    if (!Array.isArray(merged.permissions)) merged.permissions = [];
    if (!merged.permissionDecisions || typeof merged.permissionDecisions !== "object") {
      merged.permissionDecisions = {};
    }
    merged.lastUrl = typeof merged.lastUrl === "string" ? merged.lastUrl : "";
    merged.homeUrl = typeof merged.homeUrl === "string" ? merged.homeUrl : "";
    merged.captureFolder =
      typeof merged.captureFolder === "string" && merged.captureFolder.trim()
        ? merged.captureFolder
        : DEFAULT_SETTINGS.captureFolder;
    merged.searchSuggestions = merged.searchSuggestions === true;
    merged.searchEngine = engineById(merged.searchEngine)?.id ?? "duckduckgo";
    merged.askPopups = merged.askPopups === true;
    merged.askDownloadFolder = merged.askDownloadFolder !== false;
    merged.autoReader = merged.autoReader === true;
    merged.followObsidianTheme = merged.followObsidianTheme === true;
    merged.readerTheme = isReaderTheme(merged.readerTheme) ? merged.readerTheme : "light";
    merged.readerFont = isReaderFont(merged.readerFont) ? merged.readerFont : "serif";
    merged.readerLineHeight =
      typeof merged.readerLineHeight === "number" && Number.isFinite(merged.readerLineHeight)
        ? Math.min(2.2, Math.max(1.2, Math.round(merged.readerLineHeight * 10) / 10))
        : DEFAULT_SETTINGS.readerLineHeight;
    merged.printOptions = normalizePrintOptions(merged.printOptions);
    merged.downloadFolder =
      typeof merged.downloadFolder === "string" ? merged.downloadFolder.trim() : DEFAULT_DOWNLOAD_FOLDER;
    merged.startBackground =
      typeof merged.startBackground === "string" ? merged.startBackground.trim() : "";
    const styles: Record<string, SiteStyle> = {};
    if (merged.siteStyles && typeof merged.siteStyles === "object") {
      for (const [host, raw] of Object.entries(merged.siteStyles)) {
        const clean = sanitizeSiteStyle(raw);
        if (host && hasSiteStyle(clean)) styles[host] = clean;
      }
    }
    merged.siteStyles = styles;
    merged.darkPages = merged.darkPages === true;
    merged.rememberLogins = merged.rememberLogins === true;
    if (typeof merged.defaultZoom !== "number" || !Number.isFinite(merged.defaultZoom)) {
      merged.defaultZoom = 1;
    }
    merged.defaultZoom = Math.min(3, Math.max(0.4, merged.defaultZoom));
    this.settings = merged;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}

