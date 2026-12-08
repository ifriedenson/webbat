/**
 * Minimal Chrome DevTools Protocol client. Node 22+ ships a global WebSocket,
 * so this needs no dependency at all.
 *
 * Used by scripts/audit/run.mjs to drive a real Obsidian instance and to read
 * the pages inside WebBat's WebContentsViews.
 */

const DEFAULT_PORT = Number(process.env.WEBBAT_CDP_PORT || 9222);

export async function waitForCdp(port = DEFAULT_PORT, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no attempt made";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) return await response.json();
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = String(error?.message || error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`DevTools endpoint on port ${port} never answered (${lastError})`);
}

export async function listTargets(port = DEFAULT_PORT) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`/json/list returned HTTP ${response.status}`);
  return response.json();
}

/**
 * Find the Obsidian app window target. `starter.html` is the vault picker and
 * has no `app` object, so prefer the real window at `index.html`.
 */
export async function findAppTarget(port = DEFAULT_PORT, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let seen = [];
  while (Date.now() < deadline) {
    const targets = await listTargets(port);
    seen = targets.map((target) => target.url);
    const appWindow = targets.find(
      (target) => target.type === "page" && String(target.url).startsWith("app://obsidian.md/index.html"),
    );
    if (appWindow) return appWindow;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`the Obsidian app window never appeared in /json/list (saw ${JSON.stringify(seen)})`);
}

/** Every page target that is not Obsidian itself: these are WebContentsView pages. */
export async function listPageTargets(port = DEFAULT_PORT) {
  const targets = await listTargets(port);
  return targets.filter(
    (target) => target.type === "page" && !String(target.url).startsWith("app://obsidian.md"),
  );
}

export class Cdp {
  #socket;
  #nextId = 1;
  #pending = new Map();
  #listeners = new Map();
  #closed = false;

  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => this.#onMessage(event.data));
    socket.addEventListener("close", () => {
      this.#closed = true;
      for (const { reject } of this.#pending.values()) {
        reject(new Error("the DevTools connection closed"));
      }
      this.#pending.clear();
    });
  }

  static async connect(webSocketDebuggerUrl, timeoutMs = 15000) {
    const socket = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out opening the DevTools socket")), timeoutMs);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error(`could not open ${webSocketDebuggerUrl}`));
      });
    });
    return new Cdp(socket);
  }

  #onMessage(raw) {
    let message;
    try {
      message = JSON.parse(typeof raw === "string" ? raw : String(raw));
    } catch {
      return;
    }
    if (typeof message.id === "number") {
      const waiting = this.#pending.get(message.id);
      if (!waiting) return;
      this.#pending.delete(message.id);
      if (message.error) waiting.reject(new Error(`${message.error.message} (${message.error.code})`));
      else waiting.resolve(message.result);
      return;
    }
    const handlers = this.#listeners.get(message.method);
    if (!handlers) return;
    for (const handler of handlers) handler(message.params);
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (this.#closed) return Promise.reject(new Error("the DevTools connection is closed"));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    const handlers = this.#listeners.get(method) ?? [];
    handlers.push(handler);
    this.#listeners.set(method, handlers);
  }

  /** Evaluate an expression in the page and return its value (awaits promises). */
  async evaluate(expression, timeoutMs = 30000) {
    const result = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: false },
      timeoutMs,
    );
    if (result.exceptionDetails) {
      const detail =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        "unknown evaluation error";
      throw new Error(String(detail).split("\n")[0]);
    }
    return result.result?.value;
  }

  /** Evaluate and return the value as JSON, tolerating non-serialisable results. */
  async evaluateJson(expression, timeoutMs = 30000) {
    const value = await this.evaluate(`JSON.stringify(${expression})`, timeoutMs);
    return value === undefined ? undefined : JSON.parse(value);
  }

  async screenshot({ clip, fullPage = false } = {}) {
    const params = { format: "png" };
    if (clip) params.clip = { ...clip, scale: 1 };
    if (fullPage) params.captureBeyondViewport = true;
    const result = await this.send("Page.captureScreenshot", params, 30000);
    return Buffer.from(result.data, "base64");
  }

  close() {
    this.#closed = true;
    try {
      this.#socket.close();
    } catch {
      /* already gone */
    }
  }
}

export async function connectToTarget(target) {
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  return cdp;
}
