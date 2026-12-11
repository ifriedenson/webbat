import { App, Modal, setIcon } from "obsidian";
import { prettyUrl } from "../core/url";
import { PLUGIN_NAME } from "../constants";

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
}

/**
 * Chrome's task manager, as far as a pane can see it.
 *
 * Electron reports one process per page, with its working set and CPU, so the
 * list is real: a process id, memory and CPU for each tab. It is not Chrome's
 * full task list, which also shows the browser process, extensions and GPU.
 */
export class TaskManagerModal extends Modal {
  private readonly rows: TaskRow[];
  private readonly onSleep: (id: string) => void;

  constructor(app: App, rows: TaskRow[], onSleep: (id: string) => void) {
    super(app);
    this.rows = rows;
    this.onSleep = onSleep;
  }

  override onOpen(): void {
    this.modalEl.addClass("webbat-tasks-modal");
    this.render();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `${PLUGIN_NAME} task manager` });
    const total = this.rows.reduce((sum, row) => sum + row.memory, 0);
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: `${this.rows.length} page process${this.rows.length === 1 ? "" : "es"}, ${total} MB in total. Memory and CPU come from Electron's own process metrics.`,
    });

    const table = contentEl.createEl("table", { cls: "webbat-tasks-table" });
    const head = table.createEl("thead").createEl("tr");
    for (const label of ["Page", "Process", "Memory", "CPU", ""]) head.createEl("th", { text: label });
    const body = table.createEl("tbody");
    for (const row of this.rows) {
      const tr = body.createEl("tr");
      if (row.active) tr.addClass("is-active");
      const page = tr.createEl("td", { cls: "webbat-tasks-page" });
      page.createSpan({ cls: "webbat-tasks-title", text: row.title || prettyUrl(row.url) });
      page.createSpan({ cls: "webbat-tasks-url", text: prettyUrl(row.url) });
      tr.createEl("td", { text: row.pid ? String(row.pid) : "—" });
      tr.createEl("td", { text: row.sleeping ? "asleep" : `${row.memory} MB` });
      tr.createEl("td", { text: row.sleeping ? "—" : `${row.cpu}%` });
      const action = tr.createEl("td");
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
    }
  }
}
