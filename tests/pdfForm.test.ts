import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addMark,
  applyTransform,
  buttonValue,
  choiceValues,
  clearPage,
  emptySidecar,
  fieldKind,
  isChosen,
  marksOnPage,
  normalizeFieldValue,
  pageOf,
  parseSidecar,
  removeMark,
  serializeSidecar,
  valueFor,
  widgetBox,
  type PdfWidget,
} from "../src/core/pdfForm";

const text = (over: Partial<PdfWidget> = {}): PdfWidget => ({
  fieldName: "name",
  fieldType: "Tx",
  rect: [10, 20, 110, 40],
  ...over,
});

describe("widgetBox", () => {
  it("places a widget with the page transform", () => {
    // Scale 2, flipped y with a 200px tall page: y grows downwards.
    const viewport = { width: 600, height: 400, transform: [2, 0, 0, -2, 0, 400] };
    const box = widgetBox([10, 20, 110, 40], viewport);
    assert.deepEqual(box, { left: 20, top: 320, width: 200, height: 40 });
  });

  it("gives a positive box when the corners arrive the other way round", () => {
    const viewport = { width: 600, height: 400, transform: [1, 0, 0, -1, 0, 400] };
    assert.deepEqual(widgetBox([110, 40, 10, 20], viewport), { left: 10, top: 360, width: 100, height: 20 });
  });
});

describe("applyTransform", () => {
  it("multiplies the way pdf.js does", () => {
    assert.deepEqual(applyTransform([1, 0, 0, 1, 5, 7], 2, 3), [7, 10]);
    assert.deepEqual(applyTransform([0, 1, -1, 0, 0, 0], 1, 0), [0, 1]);
  });
});

describe("fieldKind", () => {
  it("names the control a widget needs", () => {
    assert.equal(fieldKind(text()), "text");
    assert.equal(fieldKind(text({ multiLine: true })), "multiline");
    assert.equal(fieldKind(text({ fieldType: "Ch" })), "choice");
    assert.equal(fieldKind(text({ fieldType: "Btn", checkBox: true })), "checkbox");
    assert.equal(fieldKind(text({ fieldType: "Btn", radioButton: true })), "radio");
    assert.equal(fieldKind(text({ fieldType: "Btn" })), "button");
    assert.equal(fieldKind(text({ fieldType: "Sig" })), "signature");
  });
});

describe("normalizeFieldValue", () => {
  it("cuts text at the field's own limit and keeps the rest", () => {
    assert.equal(normalizeFieldValue(text({ maxLen: 4 }), "Bartholomew"), "Bart");
    assert.equal(normalizeFieldValue(text(), 42), "42");
  });

  it("reads a tick as a boolean", () => {
    const box = text({ fieldType: "Btn", checkBox: true, fieldValue: "On" });
    assert.equal(normalizeFieldValue(box, true), true);
    assert.equal(normalizeFieldValue(box, "On"), true);
    assert.equal(normalizeFieldValue(box, "Off"), false);
  });

  it("keeps only a radio value that this button stands for", () => {
    const radio = text({ fieldType: "Btn", radioButton: true, buttonValue: "Blue" });
    assert.equal(normalizeFieldValue(radio, "Blue"), "Blue");
    assert.equal(normalizeFieldValue(radio, "Red"), null);
  });

  it("keeps a choice the PDF offers and refuses one it does not", () => {
    const choice = text({ fieldType: "Ch", options: [{ exportValue: "one" }, { exportValue: "two" }] });
    assert.equal(normalizeFieldValue(choice, "two"), "two");
    assert.equal(normalizeFieldValue(choice, "three"), "");
    assert.deepEqual(normalizeFieldValue({ ...choice, multiSelect: true }, ["one", "three"]), ["one"]);
  });
});

describe("choiceValues and buttonValue", () => {
  it("reads option strings and exports", () => {
    assert.deepEqual(choiceValues(text({ fieldType: "Ch", options: ["a", { exportValue: "b" }, {}] })), ["a", "b"]);
    assert.equal(buttonValue(text({ fieldType: "Btn", checkBox: true })), "Yes");
    assert.equal(buttonValue(text({ fieldType: "Btn", checkBox: true, buttonValue: "On" })), "On");
  });
});

describe("valueFor", () => {
  it("prefers the saved value and falls back to the PDF's own", () => {
    const box = text({ fieldName: "agree", fieldType: "Btn", checkBox: true });
    assert.equal(valueFor(box, { agree: true }), true);
    assert.equal(valueFor(box, {}), false);
  });

  it("ignores a saved value the widget would refuse", () => {
    const radio = text({ fieldName: "colour", fieldType: "Btn", radioButton: true, buttonValue: "Blue" });
    assert.equal(valueFor(radio, { colour: "Green" }), null);
  });

  it("keeps a radio button the PDF already had chosen", () => {
    const radio = text({ fieldType: "Btn", radioButton: true, buttonValue: "Blue", fieldValue: "Blue" });
    assert.equal(valueFor(radio, {}), "Blue");
  });

  it("knows which button of a group is chosen", () => {
    const radio = text({ fieldName: "colour", fieldType: "Btn", radioButton: true, buttonValue: "Blue" });
    assert.equal(isChosen(radio, "Blue"), true);
    assert.equal(isChosen(radio, "Red"), false);
  });
});

describe("sidecar marks", () => {
  const note = (x: number) => ({ kind: "note" as const, x, y: 0.5, text: "look" });

  it("keeps the page with each mark", () => {
    let file = emptySidecar("paper.pdf");
    file = addMark(file, 2, note(0.1));
    file = addMark(file, 5, note(0.2));
    assert.deepEqual(file.annotationPages, [2, 5]);
    assert.equal(pageOf(file, 1), 5);
    assert.equal(marksOnPage(file, 2).length, 1);
    assert.equal(marksOnPage(file, 3).length, 0);
  });

  it("keeps the other pages when one mark or one page goes", () => {
    let file = emptySidecar("paper.pdf");
    file = addMark(file, 1, note(0.1));
    file = addMark(file, 2, note(0.2));
    file = addMark(file, 2, note(0.3));
    const without = removeMark(file, 1);
    assert.deepEqual(without.annotationPages, [1, 2]);
    const cleared = clearPage(file, 2);
    assert.equal(cleared.annotations.length, 1);
    assert.deepEqual(cleared.annotationPages, [1]);
  });

  it("round-trips marks, pages and fields", () => {
    let file = emptySidecar("paper.pdf");
    file = addMark(file, 3, note(0.4));
    file.fields = { name: "Isaac", agree: true };
    const back = parseSidecar(serializeSidecar(file), "paper.pdf");
    assert.equal(back.annotations.length, 1);
    assert.deepEqual(back.annotationPages, [3]);
    assert.deepEqual(back.fields, { name: "Isaac", agree: true });
  });

  it("puts an old file's marks on page 1 and survives broken JSON", () => {
    const raw = JSON.stringify({ annotations: [{ kind: "note", x: 0.2, y: 0.3, text: "old" }] });
    const file = parseSidecar(raw, "paper.pdf");
    assert.equal(file.annotations.length, 1);
    assert.equal(pageOf(file, 0), 1);
    assert.deepEqual(file.fields, {});
    assert.equal(parseSidecar("{not json", "paper.pdf").annotations.length, 0);
  });
});
