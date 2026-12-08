/**
 * Local fixture site for the verification run. Everything WebBat loads during
 * the audit comes from here, so the run never depends on the public internet.
 */

import http from "node:http";

const PAGE = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body>${body}</body></html>`;

const ROUTES = {
  "/a": () =>
    PAGE(
      "Alpha — WebBat fixture",
      `<h1>Alpha page</h1>
       <p id="lead">The quick brown fox jumps over the lazy dog.</p>
       <p>This fixture mentions a needle once, a needle twice, and a needle three times.</p>
       <ul><li>first item</li><li>second item<ul><li>nested item</li></ul></li></ul>
       <blockquote>A quoted line.</blockquote>
       <p><a id="to-beta" href="/b">Go to Beta</a></p>`,
    ),
  "/b": () => PAGE("Beta — WebBat fixture", "<h1>Beta page</h1><p id=\"lead\">Beta body text.</p>"),
  "/c": () => PAGE("Gamma — WebBat fixture", "<h1>Gamma page</h1><p>Gamma body text.</p>"),
};

export async function startFixtureServer() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/download") {
      response.writeHead(200, {
        "Content-Type": "text/plain",
        "Content-Disposition": 'attachment; filename="webbat-fixture.txt"',
      });
      response.end("downloaded by the WebBat audit\n");
      return;
    }
    const route = ROUTES[url.pathname];
    if (!route) {
      response.writeHead(404, { "Content-Type": "text/html" });
      response.end(PAGE("Not found", "<h1>404</h1>"));
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(route());
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = server.address();
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
