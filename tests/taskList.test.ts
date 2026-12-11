import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildTaskRows, sortTasks, summaryLine, totalOf } from "../src/core/taskList";
import type { ProcessMetric, TaskTab } from "../src/core/taskList";

const tab = (over: Partial<TaskTab> & { id: string }): TaskTab => ({
  title: "",
  url: "",
  ...over,
});

const metric = (over: Partial<ProcessMetric> & { pid: number }): ProcessMetric => ({
  type: "Tab",
  cpu: 0,
  memory: 0,
  title: "",
  ...over,
});

describe("buildTaskRows", () => {
  it("names a tab row with the page and the process", () => {
    const rows = buildTaskRows(
      [tab({ id: "tab-1", title: "Alpha", url: "https://a.test/x", pid: 10 })],
      [metric({ pid: 10, memory: 120, cpu: 3 })],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, "tab-1");
    assert.equal(rows[0].title, "Alpha");
    assert.equal(rows[0].type, "Tab");
    assert.equal(rows[0].memory, 120);
    assert.equal(rows[0].cpu, 3);
    assert.equal(rows[0].tab, true);
  });

  it("adds one row per process that no tab claimed", () => {
    const rows = buildTaskRows(
      [tab({ id: "tab-1", pid: 10 })],
      [metric({ pid: 10, memory: 100 }), metric({ pid: 1, type: "Browser", memory: 200 }), metric({ pid: 2, type: "GPU", memory: 50 })],
    );
    assert.equal(rows.length, 3);
    const browser = rows.find((row) => row.pid === 1);
    assert.ok(browser);
    assert.equal(browser.tab, false);
    assert.equal(browser.title, "Browser");
    assert.equal(browser.id, "proc-1");
  });

  it("counts one renderer once when two tabs share it", () => {
    const rows = buildTaskRows(
      [
        tab({ id: "tab-1", pid: 10 }),
        tab({ id: "tab-2", pid: 10 }),
      ],
      [metric({ pid: 10, memory: 90 })],
    );
    assert.equal(rows.length, 2);
    assert.equal(totalOf(rows).memory, 180);
  });

  it("keeps a sleeping tab as a row with no process", () => {
    const rows = buildTaskRows([tab({ id: "tab-1", url: "https://a.test/", sleeping: true })], []);
    assert.equal(rows[0].sleeping, true);
    assert.equal(rows[0].pid, 0);
    assert.equal(rows[0].memory, 0);
  });

  it("prefers the metric's memory over a stale tab value", () => {
    const rows = buildTaskRows([tab({ id: "tab-1", pid: 10, memory: 5 })], [metric({ pid: 10, memory: 77 })]);
    assert.equal(rows[0].memory, 77);
  });

  it("calls a renderer a tab", () => {
    const rows = buildTaskRows([], [metric({ pid: 12, type: "Renderer", memory: 8 })]);
    assert.equal(rows[0].type, "Tab");
  });

  it("accepts empty input", () => {
    assert.deepEqual(buildTaskRows([], []), []);
  });
});

describe("sortTasks", () => {
  it("puts tabs first, then the GPU, then the browser, then the rest", () => {
    const rows = sortTasks(
      buildTaskRows(
        [tab({ id: "tab-1", pid: 10, title: "A" })],
        [
          metric({ pid: 3, type: "Utility", memory: 999, title: "Network Service" }),
          metric({ pid: 1, type: "Browser", memory: 300 }),
          metric({ pid: 2, type: "GPU", memory: 100 }),
          metric({ pid: 10, memory: 10 }),
        ],
      ),
    );
    assert.deepEqual(
      rows.map((row) => row.pid),
      [10, 2, 1, 3],
    );
  });

  it("orders by memory inside a group", () => {
    const rows = sortTasks(
      buildTaskRows(
        [
          tab({ id: "tab-1", pid: 10, title: "small" }),
          tab({ id: "tab-2", pid: 11, title: "big" }),
        ],
        [metric({ pid: 10, memory: 10 }), metric({ pid: 11, memory: 400 })],
      ),
    );
    assert.deepEqual(
      rows.map((row) => row.title),
      ["big", "small"],
    );
  });

  it("does not mutate the input", () => {
    const rows = buildTaskRows([tab({ id: "tab-1", pid: 10 })], [metric({ pid: 1, type: "GPU" })]);
    const copy = [...rows];
    sortTasks(rows);
    assert.deepEqual(rows, copy);
  });
});

describe("totalOf and summaryLine", () => {
  it("adds every row, and rounds the CPU", () => {
    const rows = buildTaskRows(
      [tab({ id: "tab-1", pid: 10 })],
      [metric({ pid: 10, memory: 100, cpu: 1.44 }), metric({ pid: 1, type: "Browser", memory: 200, cpu: 2.1 })],
    );
    assert.deepEqual(totalOf(rows), { cpu: 3.5, memory: 300 });
  });

  it("writes a count, the memory and the CPU", () => {
    const rows = buildTaskRows([tab({ id: "tab-1", pid: 10 })], [metric({ pid: 10, memory: 8, cpu: 1 })]);
    assert.equal(summaryLine(rows), "1 process, 8 MB, 1 % CPU");
    assert.equal(summaryLine([...rows, ...rows]).startsWith("2 processes,"), true);
  });

  it("is zero for an empty list", () => {
    assert.deepEqual(totalOf([]), { cpu: 0, memory: 0 });
  });
});
