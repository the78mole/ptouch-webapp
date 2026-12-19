/**
 * batch.js — Spreadsheet-like label list for batch printing
 *
 * Owns the rows (text / QR content / copies), their DOM and persistence.
 * Rendering and printing stay in app.js.
 */

import { t } from "./i18n.js";
import { parseDelimited } from "./import.js";

const STORAGE_KEY = "ptouch_batch";
const COLUMNS = ["text", "qr", "copies"];
const MIN_ROWS = 3;
const MAX_COPIES = 99;

/** @typedef {{ text: string, qr: string, copies: number }} BatchRow */

const blankRow = () => ({ text: "", qr: "", copies: 1 });
const isBlank = (row) => !row.text.trim() && !row.qr.trim();

export function clampCopies(value) {
  return Math.max(1, Math.min(MAX_COPIES, parseInt(value, 10) || 1));
}

/**
 * Parse tab-separated clipboard text as produced by Excel, LibreOffice and
 * Google Sheets. Those quote a cell only if it contains a tab or line break,
 * so any other quotes (e.g. `24" monitor`) are kept literally.
 *
 * @param {string} input
 * @returns {string[][]}
 */
function parseClipboardTable(input) {
  return parseDelimited(input, "\t", (content) => /[\t\n]/.test(content));
}

export class BatchGrid {
  /** @type {BatchRow[]} */
  #rows = [];
  #body;
  #onChange;
  #active = 0;

  /**
   * @param {HTMLTableSectionElement} body - the <tbody> to fill
   * @param {() => void} onChange - called when the data or active row changes
   */
  constructor(body, onChange) {
    this.#body = body;
    this.#onChange = onChange;
    this.#load();
    this.render();
    body.addEventListener("input", (e) => this.#handleInput(e));
    body.addEventListener("change", (e) => this.#handleCommit(e));
    body.addEventListener("focusin", (e) => this.#handleFocus(e));
    body.addEventListener("keydown", (e) => this.#handleKey(e));
    body.addEventListener("paste", (e) => this.#handlePaste(e));
    body.addEventListener("click", (e) => this.#handleClick(e));
  }

  /** Non-empty rows, each with its 1-based row number as shown in the table. */
  get labels() {
    return this.#rows
      .map((row, i) => ({ ...row, number: i + 1 }))
      .filter((row) => !isBlank(row));
  }

  /** Row to preview: the focused one, or the first non-empty row. */
  get previewRow() {
    const active = this.#rows[this.#active];
    return active && !isBlank(active) ? active : this.labels[0];
  }

  /**
   * Add rows after the last used one, or instead of the current rows.
   *
   * @param {{ text: string, qr: string, copies: number|string }[]} rows
   * @param {boolean} replace
   */
  addRows(rows, replace) {
    const used = this.#rows.findLastIndex((r) => !isBlank(r)) + 1;
    const start = replace ? 0 : used;
    this.#rows.splice(
      start,
      Infinity,
      ...rows.map((r) => ({ ...r, copies: clampCopies(r.copies) })),
    );
    this.#active = start;
    this.#commit();
  }

  clear() {
    this.#rows = [];
    this.#active = 0;
    this.#commit();
  }

  /** Rebuild the table from the row data. */
  render() {
    this.#padRows();
    this.#body.replaceChildren(
      ...this.#rows.map((row, i) => this.#createRow(row, i)),
    );
    this.#markActive();
  }

  // ─── Data ─────────────────────────────────────────────────────

  #load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
      this.#rows = saved.map((r) => ({
        text: String(r.text ?? ""),
        qr: String(r.qr ?? ""),
        copies: clampCopies(r.copies),
      }));
    } catch {
      this.#rows = [];
    }
  }

  #save() {
    try {
      const used = this.#rows.findLastIndex((r) => !isBlank(r)) + 1;
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(this.#rows.slice(0, used)),
      );
    } catch {
      // Ignore QuotaExceededError or private-mode restrictions.
    }
  }

  /** Always keep an empty row at the end so there is room to type. */
  #padRows() {
    while (this.#rows.length < MIN_ROWS || !isBlank(this.#rows.at(-1))) {
      this.#rows.push(blankRow());
    }
  }

  /** Persist, rebuild the table and notify after a structural change. */
  #commit() {
    this.render();
    this.#save();
    this.#onChange();
  }

  // ─── DOM ──────────────────────────────────────────────────────

  #createRow(row, index) {
    const tr = document.createElement("tr");

    const num = document.createElement("td");
    num.className = "batch-num";
    num.textContent = String(index + 1);
    tr.append(num);

    for (const col of COLUMNS) {
      const td = document.createElement("td");
      const isNumber = col === "copies";
      const field = document.createElement(isNumber ? "input" : "textarea");
      if (isNumber) {
        field.type = "number";
        field.min = "1";
        field.max = String(MAX_COPIES);
      } else {
        field.rows = 1;
      }
      field.className = "batch-cell";
      field.dataset.col = col;
      field.value = String(row[col]);
      field.ariaLabel = `${t(`batch.col_${col}`)} ${index + 1}`;
      td.append(field);
      tr.append(td);
    }

    const actions = document.createElement("td");
    const del = document.createElement("button");
    del.type = "button";
    del.className = "batch-delete";
    del.textContent = "✕";
    del.title = t("batch.delete_row");
    del.ariaLabel = `${t("batch.delete_row")} ${index + 1}`;
    actions.append(del);
    tr.append(actions);

    return tr;
  }

  #markActive() {
    [...this.#body.rows].forEach((tr, i) =>
      tr.classList.toggle("batch-active", i === this.#active),
    );
  }

  /** Locate the cell an event came from. */
  #cellOf(event) {
    const field = event.target.closest(".batch-cell");
    if (!field) return null;
    return {
      field,
      col: field.dataset.col,
      index: field.closest("tr").sectionRowIndex,
    };
  }

  #focusCell(index, col) {
    const field = this.#body.rows[index]?.querySelector(`[data-col="${col}"]`);
    field?.focus();
    field?.select();
  }

  // ─── Events ───────────────────────────────────────────────────

  #handleInput(event) {
    const cell = this.#cellOf(event);
    if (!cell) return;
    const { field, col, index } = cell;
    this.#rows[index][col] =
      col === "copies" ? clampCopies(field.value) : field.value;

    // Append rather than re-render, so the caret stays where it is.
    const before = this.#rows.length;
    this.#padRows();
    for (let i = before; i < this.#rows.length; i++) {
      this.#body.append(this.#createRow(this.#rows[i], i));
    }
    this.#save();
    this.#onChange();
  }

  /** Show the clamped number once editing of a copies cell is finished. */
  #handleCommit(event) {
    const cell = this.#cellOf(event);
    if (cell?.col === "copies") {
      cell.field.value = String(this.#rows[cell.index].copies);
    }
  }

  #handleFocus(event) {
    const cell = this.#cellOf(event);
    if (!cell || cell.index === this.#active) return;
    this.#active = cell.index;
    this.#markActive();
    this.#onChange();
  }

  /** Enter moves down like in a spreadsheet; Alt/Shift+Enter breaks the line. */
  #handleKey(event) {
    const cell = this.#cellOf(event);
    if (!cell || event.key !== "Enter" || event.isComposing) return;
    if (event.shiftKey && cell.col !== "copies") return; // native line break
    event.preventDefault();
    if (event.altKey && cell.col !== "copies") {
      const { field } = cell;
      field.setRangeText("\n", field.selectionStart, field.selectionEnd, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    this.#focusCell(cell.index + 1, cell.col);
  }

  /** Spread pasted spreadsheet cells over the table, starting at the focus. */
  #handlePaste(event) {
    const cell = this.#cellOf(event);
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!cell || !/[\t\r\n]/.test(text)) return; // plain text: native paste
    event.preventDefault();

    const firstCol = COLUMNS.indexOf(cell.col);
    parseClipboardTable(text).forEach((values, r) => {
      const row = (this.#rows[cell.index + r] ??= blankRow());
      values.slice(0, COLUMNS.length - firstCol).forEach((value, c) => {
        const col = COLUMNS[firstCol + c];
        row[col] = col === "copies" ? clampCopies(value) : value;
      });
    });
    this.#commit();
    this.#focusCell(cell.index, cell.col);
  }

  #handleClick(event) {
    const button = event.target.closest(".batch-delete");
    if (!button) return;
    const index = button.closest("tr").sectionRowIndex;
    this.#rows.splice(index, 1);
    if (this.#active > index) this.#active--;
    this.#commit();
  }
}
