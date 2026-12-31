/**
 * importDialog.js — Choose sheet and columns before importing a file
 */

import { t } from "./i18n.js";
import { columnCount, guessMapping, mapRows } from "./import.js";
import { clampCopies } from "./batch.js";

const PREVIEW_ROWS = 5;
const FIELDS = ["text", "qr", "copies"];

const $ = (id) => document.getElementById(id);

const dialog = /** @type {HTMLDialogElement} */ ($("import-dialog"));
const sheetRow = $("import-sheet-row");
const sheetSelect = /** @type {HTMLSelectElement} */ ($("import-sheet"));
const headerInput = /** @type {HTMLInputElement} */ ($("import-header"));
const replaceRow = $("import-replace-row");
const replaceInput = /** @type {HTMLInputElement} */ ($("import-replace"));
const previewBody = /** @type {HTMLTableSectionElement} */ (
  $("import-preview")
);
const okBtn = /** @type {HTMLButtonElement} */ ($("import-ok"));
const fieldSelects = Object.fromEntries(
  FIELDS.map((f) => [f, /** @type {HTMLSelectElement} */ ($(`import-${f}`))]),
);

/** @type {import("./import.js").Sheet[]} */
let sheets = [];
/** @type {(rows: object[], replace: boolean) => void} */
let onImport = () => {};

const currentRows = () => sheets[sheetSelect.selectedIndex].rows;

function currentMapping() {
  const mapping = { header: headerInput.checked };
  for (const f of FIELDS) mapping[f] = Number(fieldSelects[f].value);
  return mapping;
}

/** Spreadsheet column name: 0 → A, 26 → AA. */
function columnName(index) {
  const prefix = index >= 26 ? columnName(Math.floor(index / 26) - 1) : "";
  return prefix + String.fromCharCode(65 + (index % 26));
}

/** Fill the column pickers, labelled with the first cell of each column. */
function showMapping(mapping) {
  const rows = currentRows();
  const columns = columnCount(rows);
  for (const f of FIELDS) {
    const options = [new Option(t("import.no_column"), "-1")];
    for (let i = 0; i < columns; i++) {
      const sample = (rows[0][i] ?? "").slice(0, 30);
      options.push(
        new Option(columnName(i) + (sample && `: ${sample}`), String(i)),
      );
    }
    fieldSelects[f].replaceChildren(...options);
    fieldSelects[f].value = String(mapping[f]);
  }
  headerInput.checked = mapping.header;
  updatePreview();
}

function updatePreview() {
  const rows = mapRows(currentRows(), currentMapping());
  previewBody.replaceChildren(
    ...rows.slice(0, PREVIEW_ROWS).map((row) => {
      const tr = document.createElement("tr");
      for (const value of [row.text, row.qr, clampCopies(row.copies)]) {
        const td = document.createElement("td");
        td.className = "import-cell";
        td.textContent = String(value);
        tr.append(td);
      }
      return tr;
    }),
  );
  okBtn.textContent = t("import.ok", { count: rows.length });
  okBtn.disabled = !rows.length;
}

sheetSelect.addEventListener("change", () =>
  showMapping(guessMapping(currentRows())),
);
for (const el of [headerInput, ...Object.values(fieldSelects)]) {
  el.addEventListener("change", updatePreview);
}
$("import-cancel").addEventListener("click", () => dialog.close());
okBtn.addEventListener("click", () => {
  onImport(mapRows(currentRows(), currentMapping()), replaceInput.checked);
  dialog.close();
});

/**
 * @param {import("./import.js").Sheet[]} newSheets - at least one
 * @param {boolean} hasRows - whether the list already contains labels
 * @param {(rows: object[], replace: boolean) => void} callback
 */
export function openImportDialog(newSheets, hasRows, callback) {
  // Two imports may load at the same time; the one that finishes last is shown.
  if (dialog.open) dialog.close();
  sheets = newSheets;
  onImport = callback;
  sheetSelect.replaceChildren(...sheets.map(({ name }) => new Option(name)));
  sheetRow.classList.toggle("hidden", sheets.length < 2);
  replaceInput.checked = false;
  replaceRow.classList.toggle("hidden", !hasRows);
  showMapping(guessMapping(currentRows()));
  dialog.showModal();
}
