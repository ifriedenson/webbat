/**
 * Chrome's task manager lists every process of the browser. Electron exposes
 * the same thing through `app.getAppMetrics()`, so the pane's list can be the
 * whole browser process tree, not only its tabs.
 *
 * The merge below is pure so it can be tested without Electron: the pane gives
 * its tabs, the engine gives one metric per process, and the rows come out of
 * both, with a tab's renderer counted once.
 */

/** One process, as `app.getAppMetrics()` reports it. */
export interface ProcessMetric {
  pid: number;
  /** Chromium's process type: Browser, GPU, Utility, Tab, ... */
  type: string;
  /** Percent of one core. */
  cpu: number;
  /** Working set in megabytes. */
  memory: number;
  /** The document title or service name, when Electron gives one. */
  title: string;
}

/** A tab as the pane knows it, before it meets a process metric. */
export interface TaskTab {
  id: string;
  title: string;
  url: string;
  pid?: number;
  memory?: number;
  cpu?: number;
  sleeping?: boolean;
  active?: boolean;
}

/** A row of the table: a tab, or a process that has no tab. */
export interface TaskListRow {
  /** `tab-1` for a tab, `proc-1234` for a process with no tab. */
  id: string;
  title: string;
  url: string;
  /** Chromium's process type, or "Tab" for a tab. */
  type: string;
  pid: number;
  memory: number;
  cpu: number;
  sleeping: boolean;
  active: boolean;
  /** True when this row is one of the pane's tabs. */
  tab: boolean;
}

const TAB = "Tab";
const GPU = "GPU";

function normaliseType(value: string): string {
  const text = String(value || "").trim();
  if (!text) return "Process";
  // Electron says "Tab" for a renderer; a few builds say "Renderer".
  return /^renderer$/i.test(text) ? TAB : text;
}

/**
 * One row per tab, then one row per process that no tab claimed.
 *
 * Two tabs can share one renderer, so a metric is matched to the first tab
 * with that pid and never counted twice. A sleeping tab keeps its address and
 * title but has no process, so its memory and CPU read as zero.
 */
export function buildTaskRows(tabs: TaskTab[], metrics: ProcessMetric[]): TaskListRow[] {
  const byPid = new Map<number, ProcessMetric>();
  for (const metric of metrics) {
    if (metric.pid > 0) byPid.set(metric.pid, metric);
  }
  const seen = new Set<number>();
  const rows: TaskListRow[] = [];

  for (const tab of tabs) {
    const pid = tab.pid ?? 0;
    const metric = pid > 0 ? byPid.get(pid) : undefined;
    if (pid > 0) seen.add(pid);
    rows.push({
      id: tab.id,
      title: tab.title || "",
      url: tab.url || "",
      type: metric ? normaliseType(metric.type) : TAB,
      pid,
      memory: metric ? metric.memory : tab.memory ?? 0,
      cpu: metric ? metric.cpu : tab.cpu ?? 0,
      sleeping: tab.sleeping === true,
      active: tab.active === true,
      tab: true,
    });
  }

  for (const metric of metrics) {
    if (metric.pid <= 0 || seen.has(metric.pid)) continue;
    seen.add(metric.pid);
    const type = normaliseType(metric.type);
    rows.push({
      id: `proc-${metric.pid}`,
      title: metric.title || type,
      url: "",
      type,
      pid: metric.pid,
      memory: metric.memory,
      cpu: metric.cpu,
      sleeping: false,
      active: false,
      tab: false,
    });
  }
  return rows;
}

function groupOf(row: TaskListRow): number {
  if (row.tab) return 0;
  if (new RegExp(`^${GPU}$`, "i").test(row.type)) return 1;
  if (/^browser$/i.test(row.type)) return 2;
  return 3;
}

/** Tabs first, then the GPU, then the browser process, then the rest. */
export function sortTasks(rows: TaskListRow[]): TaskListRow[] {
  return [...rows].sort((left, right) => {
    const byGroup = groupOf(left) - groupOf(right);
    if (byGroup !== 0) return byGroup;
    if (left.memory !== right.memory) return right.memory - left.memory;
    return left.pid - right.pid;
  });
}

/** The footer line: every process together. */
export function totalOf(rows: TaskListRow[]): { cpu: number; memory: number } {
  let cpu = 0;
  let memory = 0;
  for (const row of rows) {
    cpu += row.cpu;
    memory += row.memory;
  }
  return { cpu: Math.round(cpu * 10) / 10, memory: Math.round(memory) };
}

/** "9 processes, 812 MB, 14 % CPU", with correct singulars. */
export function summaryLine(rows: TaskListRow[]): string {
  const total = totalOf(rows);
  const count = rows.length;
  return `${count} process${count === 1 ? "" : "es"}, ${total.memory} MB, ${total.cpu} % CPU`;
}
