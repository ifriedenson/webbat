/**
 * Local fixture site for the verification run. Everything WebBat loads during
 * the audit comes from here, so the run never depends on the public internet.
 */

import http from "node:http";

const PAGE = (title, body, head = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>${head}</head>
<body>${body}</body></html>`;

/** A one-pixel PNG, so the image document has something real to draw. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);

/** The smallest PDF that has a page with text on it. */
// A one-page PDF with a text field, for the internal viewer's form filling. It
// has no cross-reference table: pdf.js rebuilds one, which is also what makes
// this a fair test of a PDF that arrives half-formed.
const FORM_PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [6 0 R] >> endobj
4 0 obj << /Length 74 >> stream
BT /F1 16 Tf 30 250 Td (WebBat form fixture) Tj ET
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
6 0 obj << /Type /Annot /Subtype /Widget /FT /Tx /T (name) /Rect [30 170 300 198] /F 4 /P 3 0 R /DA (/Helv 12 Tf 0 g) /MaxLen 40 >> endobj
trailer << /Root 1 0 R >>
%%EOF
`;

const PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 60 >> stream
BT /F1 18 Tf 30 120 Td (WebBat PDF fixture) Tj ET
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R >>
%%EOF
`;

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
  "/article": () =>
    PAGE(
      "A long article — WebBat fixture",
      `<nav><a href="/a">Home</a> | <a href="/b">Beta</a></nav>
       <article>
         <h1>The quiet page</h1>
         <p id="lead">Reader mode should keep this paragraph and drop the navigation around it.</p>
         <p>${"A sentence about reading on a screen, repeated to give the article some length. ".repeat(6)}</p>
         <h2>A heading inside the article</h2>
         <p>Second paragraph with <strong>bold</strong> and <em>italic</em> text.</p>
         <img src="/pixel.png" alt="a pixel">
       </article>
       <footer>Footer that reader mode should drop.</footer>`,
    ),
  "/framed": () =>
    PAGE(
      "Framed — WebBat fixture",
      `<h1>Framed page</h1>
       <p>The word lives in the frame below.</p>
       <iframe id="frame" src="/a" width="600" height="300"></iframe>`,
    ),
  "/popup": () =>
    PAGE(
      "Popup — WebBat fixture",
      `<h1>Popup page</h1>
       <p><a id="blank" href="/b" target="_blank">Open Beta in a new tab</a></p>
       <button id="js" onclick="window.open('/c', '_blank')">window.open Gamma</button>`,
    ),
  "/perm": () =>
    PAGE(
      "Permission — WebBat fixture",
      `<h1>Permission page</h1>
       <p id="state">asking…</p>
       <script>
         navigator.geolocation.getCurrentPosition(
           function () { document.getElementById('state').textContent = 'location granted'; },
           function (error) { document.getElementById('state').textContent = 'location refused: ' + error.message; }
         );
       </script>`,
    ),
  "/login": () =>
    PAGE(
      "Login — WebBat fixture",
      `<h1>Login page</h1>
       <form id="form" method="get" action="/a">
         <label>User <input id="user" name="user" type="text"></label>
         <label>Password <input id="pass" name="pass" type="password"></label>
         <button id="submit" type="submit">Sign in</button>
       </form>`,
    ),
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

    if (url.pathname === "/slow") {
      // Big enough and slow enough that a pause lands in the middle of it.
      const total = 4 * 1024 * 1024;
      response.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="webbat-slow.bin"',
        "Content-Length": String(total),
      });
      let sent = 0;
      const timer = setInterval(() => {
        if (sent >= total) {
          clearInterval(timer);
          response.end();
          return;
        }
        const chunk = Buffer.alloc(16 * 1024, 0x61);
        sent += chunk.length;
        response.write(chunk);
      }, 40);
      request.on("close", () => clearInterval(timer));
      return;
    }

    if (url.pathname === "/slowpage") {
      // A page that arrives in pieces, so the pane has a load to show.
      const body = Buffer.from(
        PAGE("Slow page — WebBat fixture", `<h1>Slow page</h1><p>This page arrives one piece at a time.</p>`),
      );
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(body.length),
      });
      let at = 0;
      const timer = setInterval(() => {
        if (at >= body.length) {
          clearInterval(timer);
          response.end();
          return;
        }
        response.write(body.subarray(at, at + 8));
        at += 8;
      }, 90);
      request.on("close", () => clearInterval(timer));
      return;
    }

    if (url.pathname === "/pixel.png") {
      response.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(PNG.length) });
      response.end(PNG);
      return;
    }

    if (url.pathname === "/image.png") {
      response.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(PNG.length) });
      response.end(PNG);
      return;
    }

    if (url.pathname === "/form.pdf") {
      response.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Length": String(Buffer.byteLength(FORM_PDF)),
      });
      response.end(FORM_PDF);
      return;
    }
    if (url.pathname === "/doc.pdf") {
      response.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Length": String(Buffer.byteLength(PDF)),
      });
      response.end(PDF);
      return;
    }

    if (url.pathname === "/slow-page") {
      // A page whose images are blocked by a site rule, used by the audit.
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(
        PAGE(
          "Images — WebBat fixture",
          `<h1>Images page</h1><img id="pic" src="/pixel.png" alt="a pixel">`,
        ),
      );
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
