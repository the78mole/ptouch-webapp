/**
 * ods.js — Read OpenDocument spreadsheets (LibreOffice Calc, .ods)
 */

import { ImportError } from "./import.js";

/**
 * Cells are stored as "repeat this N times", so a small file can describe a
 * huge table. Far more than a label list needs, but safe for the browser.
 */
const MAX_CELLS = 1_000_000;

const TABLE_NS = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
const TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";

/** Text of a paragraph; runs of spaces, tabs and breaks are elements. */
function inlineText(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data;
  if (node.namespaceURI === TEXT_NS) {
    if (node.localName === "s")
      return " ".repeat(Number(node.getAttributeNS(TEXT_NS, "c") || 1));
    if (node.localName === "tab") return "\t";
    if (node.localName === "line-break") return "\n";
  }
  return [...node.childNodes].map(inlineText).join("");
}

/** Cell content as displayed, e.g. with leading zeros. Skips comments. */
function cellText(cell) {
  return [...cell.children]
    .filter((el) => el.namespaceURI === TEXT_NS && el.localName === "p")
    .map(inlineText)
    .join("\n");
}

const repeat = (el, what) =>
  Number(el.getAttributeNS(TABLE_NS, `number-${what}-repeated`) || 1);

/** @param {(count: number) => void} reserve - called before cells are created */
function readRow(row, reserve) {
  const cells = [];
  let blanks = 0; // the unused rest of a row is one cell repeated many times
  for (const cell of row.children) {
    const text = cellText(cell);
    const count = repeat(cell, "columns");
    if (!text) {
      blanks += count;
      continue;
    }
    reserve(blanks + count);
    for (let i = 0; i < blanks; i++) cells.push("");
    for (let i = 0; i < count; i++) cells.push(text);
    blanks = 0;
  }
  return cells;
}

/**
 * @param {string} xml - content.xml of the document
 * @returns {import("./import.js").Sheet[]}
 */
export function parseOdsContent(xml) {
  let total = 0;
  const reserve = (count) => {
    total += count;
    if (!(total <= MAX_CELLS)) throw new ImportError("too_large");
  };
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  return [...doc.getElementsByTagNameNS(TABLE_NS, "table")].map((table) => ({
    name: table.getAttributeNS(TABLE_NS, "name"),
    rows: [...table.getElementsByTagNameNS(TABLE_NS, "table-row")].flatMap(
      (row) => {
        const cells = readRow(row, reserve);
        if (!cells.length) return [];
        const count = repeat(row, "rows");
        reserve(cells.length * (count - 1));
        return Array(count).fill(cells);
      },
    ),
  }));
}
