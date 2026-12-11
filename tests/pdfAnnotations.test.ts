import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  annotationsPath,
  emptyAnnotationFile,
  normalizeAnnotation,
  parseAnnotationFile,
  serializeAnnotationFile,
} from "../src/core/pdfAnnotations";

describe("annotationsPath", () => {
  it("puts the sidecar beside the PDF", () => {
    assert.equal(annotationsPath("Clippings/paper.pdf"), "Clippings/paper.pdf.annotations.json");
    assert.equal(annotationsPath("/paper.pdf"), "paper.pdf.annotations.json");
  });
});

describe("normalizeAnnotation", () => {
  it("keeps a highlight inside the page", () => {
    const mark = normalizeAnnotation({ kind: "highlight", x: 0.1, y: 2, width: 0.3, height: 0.4 });
    assert.deepEqual(mark, { kind: "highlight", x: 0.1, y: 1, width: 0.3, height: 0.4, color: "#ffd54a" });
  });

  it("drops a highlight with no size", () => {
    assert.equal(normalizeAnnotation({ kind: "highlight", x: 0.1, y: 0.1, width: 0, height: 0 }), null);
  });

  it("keeps a note with text and drops an empty one", () => {
    assert.deepEqual(normalizeAnnotation({ kind: "note", x: 0.5, y: 0.5, text: "  look here  " }), {
      kind: "note",
      x: 0.5,
      y: 0.5,
      text: "look here",
    });
    assert.equal(normalizeAnnotation({ kind: "note", x: 0.5, y: 0.5, text: "   " }), null);
  });

  it("keeps a freehand line with at least two points", () => {
    const line = normalizeAnnotation({ kind: "freehand", points: [[0.1, 0.2], [0.3, 0.4]] });
    assert.equal(line?.kind, "freehand");
    assert.equal(normalizeAnnotation({ kind: "freehand", points: [[0.1, 0.2]] }), null);
  });

  it("refuses an unknown mark", () => {
    assert.equal(normalizeAnnotation({ kind: "stamp" }), null);
    assert.equal(normalizeAnnotation(null), null);
  });
});

describe("parseAnnotationFile", () => {
  it("reads a file WebBat wrote", () => {
    const file = emptyAnnotationFile("a.pdf");
    file.annotations.push({ kind: "note", x: 0.2, y: 0.3, text: "hello" });
    const back = parseAnnotationFile(serializeAnnotationFile(file), "a.pdf");
    assert.equal(back.annotations.length, 1);
    assert.equal(back.source, "a.pdf");
  });

  it("returns an empty file for broken JSON", () => {
    const file = parseAnnotationFile("{not json", "a.pdf");
    assert.deepEqual(file.annotations, []);
    assert.equal(file.version, 1);
  });

  it("drops the marks it cannot read and keeps the rest", () => {
    const raw = JSON.stringify({ annotations: [{ kind: "note", x: 0, y: 0, text: "ok" }, { kind: "stamp" }] });
    assert.equal(parseAnnotationFile(raw, "a.pdf").annotations.length, 1);
  });
});
