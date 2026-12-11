import { App, Modal, setIcon } from "obsidian";
import { prettyUrl } from "../core/url";
import { PLUGIN_NAME } from "../constants";
import { AskModal } from "./askModal";
import { buildTaskRows, sortTasks, summaryLine, type ProcessMetric, type TaskListRow } from "../core/taskList";

/** A tab row as the pane hands it over. `type` is filled in from the metrics. */
export interface TaskRow {
  id: string;
  title: string;
  url: string;
  pid: number;
  /** Working set in megabytes, as Electron reports it. */
  memory: number;
  cpu: number;
  sleeping: boolean;
  active: boolean;
  /** Chromium's process type, when the caller already knows it. */
  type?: string;
}

/**
 * Where a fresh list comes from, so the table can follow the browser while it
 * is open. Both are optional: without them the table shows the rows it was
 * given and stays still.
 */
export interface TaskManagerSources {
  /** The pane's tabs, read again on every refresh. */
  rows?: () => TaskRow[];
  /** Every process of the app, from `engine.appMetrics()`. */
  metrics?: () => Promise<ProcessMetric[]> | ProcessMetric[];
}

const REFRESH_MS = 2000;

/**
 * Chrome's task manager, as far as a pane can see it.
 *
 * Chromium reports one process per page, and Electron's `app.getAppMetrics()`
 * reports the whole process tree: the browser process, the GPU, utilities and
 * every renderer. The list shows all of them, which is what Chrome's own task
 * manager shows, with the pane's tabs named by their page.
 */
export class TaskManagerModal extends Modal {
  private readonly rows: TaskRow[];
  private readonly onSleep: (id: string) => void;
  private readonly onEndProcess: (id: string) => void;
  private readonly sources: TaskManagerSources;
  private timer: number | null = null;
  private tableBody: HTMLElement | null = null;
  private summaryEl: HTMLElement | null = null;
  private lastRows: TaskListRow[] = [];

  constructor(
    app: App,
    rows: TaskRow[],
    onSleep: (id: string) => void,
    onEndProcess: (id: string) => void = () => undefined,
    sources: TaskManagerSources = {},
  ) {
    super(app);
    this.rows = rows;
    this.onSleep = onSleep;
    this.onEndProcess = onEndProcess;
    this.sources = sources;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-tasks-modal");
    this.render();
    this.refresh();
    this.timer = window.setInterval(() => this.refresh(), REFRESH_MS);
  }

  override onClose(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} task manager` });
    this.summaryEl = contentEl.createEl("p", {
      cls: "setting-item-description webbat-tasks-total",
      text: "Reading Electron's own process metrics…",
    });

    const table = contentEl.createEl("table", { cls: "webbat-tasks-table" });
    const head = table.createEl("thead").createEl("tr");
    for (const label of ["Page", "Type", "Process", "Memory", "CPU", ""]) {
      head.createEl("th", { text: label });
    }
    this.tableBody = table.createEl("tbody");
    this.paint();
  }

  /** Read the tabs and the process tree, then redraw the rows. */
  private refresh(): void {
    if (!this.tableBody) return;
    const rows = this.sources.rows ? this.sources.rows() : this.rows;
    const metrics = this.sources.metrics ? this.sources.metrics() : [];
    const paint = (list: ProcessMetric[]): void => {
      this.lastRows = sortTasks(buildTaskRows(rows, list));
      if (this.summaryEl) {
        this.summaryEl.setText(
          `${summaryLine(this.lastRows)}. Memory and CPU come from Electron's own process metrics.`,
        );
      }
      this.paint();
    };
    if (metrics instanceof Promise) {
      metrics.then(paint).catch(() => paint([]));
    } else {
      paint(metrics);
    }
  }

  /** Redraw only the rows, so the table does not jump under the pointer. */
  private paint(): void {
    const body = this.tableBody;
    if (!body) return;
    body.empty();
    const rows = this.lastRows.length > 0 ? this.lastRows : sortTasks(buildTaskRows(this.rows, []));
    this.lastRows = rows;
    for (const row of rows) {
      const tr = body.createEl("tr");
      if (row.active) tr.addClass("is-active");
      if (!row.tab) tr.addClass("webbat-tasks-process");
      const page = tr.createEl("td", { cls: "webbat-tasks-page" });
      page.createSpan({ cls: "webbat-tasks-title", text: row.title || (row.url ? prettyUrl(row.url) : row.type) });
      if (row.url) page.createSpan({ cls: "webbat-tasks-url", text: prettyUrl(row.url) });
      tr.createEl("td", { cls: "webbat-tasks-type", text: row.type });
      tr.createEl("td", { text: row.pid ? String(row.pid) : "—" });
      tr.createEl("td", { text: row.sleeping ? "asleep" : `${row.memory} MB` });
      tr.createEl("td", { text: row.sleeping ? "—" : `${row.cpu}%` });
      const action = tr.createEl("td");
      if (!row.tab) continue;
      if (!row.sleeping && !row.active) {
        const sleep = action.createEl("button", {
          cls: "webbat-icon-button",
          attr: { type: "button", "aria-label": "Put this tab to sleep", title: "Put this tab to sleep" },
        });
        setIcon(sleep, "moon");
        sleep.addEventListener("click", () => {
          this.onSleep(row.id);
          this.close();
        });
      }
      if (!row.sleeping) {
        const end = action.createEl("button", {
          cls: "webbat-tasks-end webbat-icon-button",
          attr: { type: "button", "aria-label": "End this process", title: "End this tab's process" },
        });
        setIcon(end, "power");
        end.addEventListener("click", () => this.confirmEnd(row));
      }
    }
  }

  /** Ending a renderer loses the page's state, so it asks first. */
  private confirmEnd(row: TaskListRow): void {
    new AskModal(this.app, {
      title: `${PLUGIN_NAME}: end this tab's process?`,
      body: `The page for ${row.title || prettyUrl(row.url)} stops, and anything unsaved in it is lost. The tab stays and offers a reload. Obsidian's own window is not touched.`,
      detail: row.pid ? `process ${row.pid}` : row.url,
      confirmText: "End process",
      cancelText: "Keep it",
      onConfirm: () => {
        this.onEndProcess(row.id);
        this.close();
      },
    }).open();
  }
}
