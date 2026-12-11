import { App, Modal, Notice, setIcon } from "obsidian";
import { PLUGIN_NAME } from "../constants";
import { countByDay, dayKey, filterHistory, removeHistoryEntry } from "../core/history";
import { hostOf, prettyUrl } from "../core/url";
import { belongsToProfile } from "../core/profiles";
import { AskModal } from "./askModal";
import type WebBatPlugin from "../main";

/**
 * The history page: a search box, a day range, day groups, a per-row delete and
 * a clear that can take one range or everything.
 *
 * Only the active profile's visits are listed: another profile's pages are its
 * own. A clear follows the same rule, so it never wipes someone else's rows.
 */
export class HistoryModal extends Modal {
  private readonly plugin: WebBatPlugin;
  private text = "";
  private from = "";
  private to = "";
  private listEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;

  constructor(app: App, plugin: WebBatPlugin) {
    super(app);
    this.plugin = plugin;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-history-modal");
    this.titleEl.setText(`${PLUGIN_NAME} history`);
    this.render();
  }

  override onClose(): void {
    this.listEl = null;
    this.countEl = null;
    this.contentEl.empty();
  }

  /** The active profile's rows, newest first. */
  private mine() {
    return this.plugin.settings.history
      .filter((entry) => belongsToProfile(entry, this.plugin.settings.activeProfile))
      .slice()
      .sort((a, b) => b.lastVisit - a.lastVisit);
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "Stored in this vault's plugin data file, one list per profile.",
    });

    const search = contentEl.createEl("input", {
      type: "search",
      cls: "webbat-history-search",
      attr: { placeholder: "Search history", "aria-label": "Search history" },
    });
    search.value = this.text;
    search.addEventListener("input", () => {
      this.text = search.value;
      this.renderRows();
    });

    const range = contentEl.createDiv({ cls: "webbat-history-range" });
    const fromLabel = range.createEl("label", { cls: "webbat-history-date" });
    fromLabel.createSpan({ text: "From" });
    const fromInput = fromLabel.createEl("input", {
      type: "date",
      cls: "webbat-history-from",
      attr: { "aria-label": "First day" },
    });
    fromInput.value = this.from;
    fromInput.addEventListener("change", () => {
      this.from = fromInput.value;
      this.renderRows();
    });

    const toLabel = range.createEl("label", { cls: "webbat-history-date" });
    toLabel.createSpan({ text: "To" });
    const toInput = toLabel.createEl("input", {
      type: "date",
      cls: "webbat-history-to",
      attr: { "aria-label": "Last day" },
    });
    toInput.value = this.to;
    toInput.addEventListener("change", () => {
      this.to = toInput.value;
      this.renderRows();
    });

    const clearRange = range.createEl("button", {
      cls: "webbat-history-clear-range",
      text: "Clear range",
      attr: { type: "button" },
    });
    clearRange.addEventListener("click", () => this.confirmClearRange());

    const clearAll = range.createEl("button", {
      cls: "webbat-history-clear-all",
      text: "Clear all history",
      attr: { type: "button" },
    });
    clearAll.addEventListener("click", () => this.confirmClearAll());

    this.countEl = contentEl.createEl("p", { cls: "webbat-history-count", text: "" });
    this.listEl = contentEl.createDiv({ cls: "webbat-history-list" });
    this.renderRows();

    const footer = contentEl.createDiv({ cls: "webbat-modal-buttons" });
    const close = footer.createEl("button", { cls: "mod-cta", text: "Close", attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
  }

  private renderRows(): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();

    const mine = this.mine();
    const entries = filterHistory(mine, { text: this.text, from: this.from, to: this.to });

    if (this.countEl) {
      this.countEl.setText(
        entries.length === mine.length
          ? `${mine.length} visit${mine.length === 1 ? "" : "s"}`
          : `${entries.length} of ${mine.length} visits`,
      );
    }

    if (entries.length === 0) {
      const filtered = this.text.trim() !== "" || this.from !== "" || this.to !== "";
      list.createEl("p", {
        cls: "webbat-history-empty",
        text: filtered
          ? "No page matches that search."
          : "No pages visited yet.",
      });
      return;
    }

    // Day groups, like Chrome's history page: one heading per calendar day.
    const counts = countByDay(entries);
    let currentDay = "";
    for (const entry of entries) {
      const day = dayKey(entry.lastVisit);
      if (day !== currentDay) {
        currentDay = day;
        const heading = list.createDiv({ cls: "webbat-history-day" });
        heading.createSpan({ cls: "webbat-history-day-label", text: dayLabel(day) });
        heading.createSpan({
          cls: "webbat-history-day-count",
          text: `${counts[day]} visit${counts[day] === 1 ? "" : "s"}`,
        });
      }

      const row = list.createDiv({ cls: "webbat-history-row" });
      const main = row.createDiv({ cls: "webbat-history-main" });
      main.createSpan({ cls: "webbat-history-title", text: entry.title || prettyUrl(entry.url) });
      main.createSpan({
        cls: "webbat-history-url",
        text: `${hostOf(entry.url)} — ${new Date(entry.lastVisit).toLocaleTimeString()} — ${entry.visits} visit${entry.visits === 1 ? "" : "s"}`,
      });

      const remove = row.createEl("button", {
        cls: "webbat-history-remove",
        attr: { "aria-label": "Forget this page", title: "Forget this page", type: "button" },
      });
      setIcon(remove, "trash");
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        this.plugin.settings.history = removeHistoryEntry(this.plugin.settings.history, entry.url);
        void this.plugin.saveSettings();
        this.renderRows();
      });

      row.addEventListener("click", () => {
        void this.plugin.openUrl(entry.url);
        this.close();
      });
    }
  }

  /** Remove only the rows inside the chosen days, and only this profile's. */
  private confirmClearRange(): void {
    if (this.from === "" && this.to === "") {
      new Notice(`${PLUGIN_NAME}: choose a first or a last day first.`);
      return;
    }
    const mine = this.mine();
    const doomed = filterHistory(mine, { text: "", from: this.from, to: this.to });
    if (doomed.length === 0) {
      new Notice(`${PLUGIN_NAME}: no visit is inside that range.`);
      return;
    }
    const label = this.from && this.to ? `${this.from} to ${this.to}` : this.from ? `from ${this.from}` : `up to ${this.to}`;
    new AskModal(this.app, {
      title: "Clear a range of history?",
      body: `This removes ${doomed.length} visit${doomed.length === 1 ? "" : "s"} ${label} for this profile. Bookmarks and clips are untouched.`,
      confirmText: "Clear range",
      onConfirm: () => {
        // The rows to remove are known by identity, so another profile's visit
        // to the same address is never touched.
        const doomedRows = new Set(doomed);
        this.plugin.settings.history = this.plugin.settings.history.filter(
          (entry) => !doomedRows.has(entry),
        );
        void this.plugin.saveSettings();
        this.renderRows();
        new Notice(`${PLUGIN_NAME}: removed ${doomed.length} visit${doomed.length === 1 ? "" : "s"}.`);
      },
    }).open();
  }

  private confirmClearAll(): void {
    const mine = this.mine();
    if (mine.length === 0) {
      new Notice(`${PLUGIN_NAME}: there is no history to clear.`);
      return;
    }
    new AskModal(this.app, {
      title: "Clear all history?",
      body: `This removes all ${mine.length} visit${mine.length === 1 ? "" : "s"} for this profile. Other profiles, bookmarks and clips are untouched.`,
      confirmText: "Clear all",
      onConfirm: () => {
        const mineUrls = new Set(mine.map((entry) => entry.url));
        this.plugin.settings.history = this.plugin.settings.history.filter(
          (entry) => !mineUrls.has(entry.url),
        );
        void this.plugin.saveSettings();
        this.text = "";
        this.from = "";
        this.to = "";
        this.render();
        new Notice(`${PLUGIN_NAME}: history cleared (bookmarks and clips untouched).`);
      },
    }).open();
  }
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** `Friday, 11 December 2026`, or `Today` and `Yesterday`. */
function dayLabel(day: string): string {
  const now = new Date();
  if (day === dayKey(now.getTime())) return "Today";
  if (day === dayKey(now.getTime() - 86_400_000)) return "Yesterday";
  const [year, month, date] = day.split("-").map(Number);
  const value = new Date(year, month - 1, date);
  return `${WEEKDAYS[value.getDay()]}, ${date} ${MONTHS[month - 1]} ${year}`;
}
