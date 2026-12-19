/**
 * import.js — Read label lists from CSV and Excel files
 *
 * Pure data handling: file → table → label rows. The dialog lives in
 * importDialog.js.
 */

/** @typedef {{ name: string, rows: string[][] }} Sheet */
/** @typedef {{ header: boolean, text: number, qr: number, copies: number }} Mapping - column indexes, -1 for none */

const HEADER_NAMES = {
  qr: /^(qr|url|link)\b/i,
  copies:
    /^(copies|kopie|kopii|kopien|ilość|ilosc|liczba|szt|qty|quantity|count|anzahl|menge)/i,
  text: /^(text|tekst|nazwa|name|label|etykieta|etikett|title|opis|description|bezeichnung)/i,
};

/**
 * Split delimited text into cells. Quoted cells may contain delimiters, line
 * breaks and doubled quotes.
 *
 * @param {string} input
 * @param {string} delimiter - a single character
 * @param {(content: string) => boolean} [isQuoted] - decides whether a cell in
 *   quotes is really quoted or just contains literal quotes
 * @returns {string[][]}
 */
export function parseDelimited(input, delimiter, isQuoted = () => true) {
  const src = input.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const cellPattern = new RegExp(
    `"([^"]*(?:""[^"]*)*)"(?=[${delimiter}\\n]|$)|[^${delimiter}\\n]*`,
    "y",
  );
  const rows = [[]];
  let pos = 0;

  for (;;) {
    cellPattern.lastIndex = pos;
    const [raw, quoted] = cellPattern.exec(src);
    rows
      .at(-1)
      .push(
        quoted !== undefined && isQuoted(quoted)
          ? quoted.replaceAll('""', '"')
          : raw,
      );
    pos += raw.length;
    if (pos >= src.length) return rows;
    if (src[pos] === "\n") rows.push([]);
    pos++; // skip the separator
  }
}

/** Parse CSV text; the delimiter is detected from the first line. */
export function parseCsv(input) {
  const hint = /^sep=([;,\t])\r?\n/i.exec(input); // written by/for Excel
  if (hint) return parseDelimited(input.slice(hint[0].length), hint[1]);

  const firstLine = input.replace(/"[^"]*"/g, "").split(/\r?\n/, 1)[0];
  const count = (d) => firstLine.split(d).length;
  const delimiter = [";", "\t", ","].reduce((best, d) =>
    count(d) > count(best) ? d : best,
  );
  return parseDelimited(input, delimiter);
}

/** Decode a text file: Unicode, or the legacy encoding Excel uses for CSV. */
function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Central European; also covers the German umlauts of windows-1252.
    return new TextDecoder("windows-1250").decode(bytes);
  }
}

function cellToString(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date)
    return value.toLocaleDateString(undefined, { timeZone: "UTC" });
  return String(value);
}

/**
 * Read all sheets of a CSV or XLSX file. The type is detected from the
 * content, not the file name. Empty sheets are left out.
 *
 * @param {File} file
 * @returns {Promise<Sheet[]>}
 * @throws {Error} with message "xls" for the old binary Excel format
 */
export async function readSheets(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let sheets;
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    throw new Error("xls");
  } else if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    // Loaded on demand: most visits never import an Excel file.
    const { default: readXlsx } = await import("read-excel-file/browser");
    sheets = (await readXlsx(file)).map(({ sheet, data }) => ({
      name: sheet,
      rows: data.map((row) => row.map(cellToString)),
    }));
  } else {
    sheets = [{ name: file.name, rows: parseCsv(decodeText(bytes)) }];
  }
  return sheets
    .map(({ name, rows }) => ({
      name,
      rows: rows.filter((row) => row.some((cell) => cell.trim())),
    }))
    .filter(({ rows }) => rows.length);
}

/**
 * Guess which columns hold what, from the header names or else the content.
 *
 * @param {string[][]} rows
 * @returns {Mapping}
 */
export function guessMapping(rows) {
  const columns = Math.max(...rows.map((row) => row.length));
  const indexes = Array.from({ length: columns }, (_, i) => i);
  const mapping = { header: false, text: -1, qr: -1, copies: -1 };
  const isFree = (i) => i !== mapping.qr && i !== mapping.copies;

  for (const field of ["qr", "copies", "text"]) {
    mapping[field] = indexes.findIndex(
      (i) => isFree(i) && HEADER_NAMES[field].test((rows[0][i] ?? "").trim()),
    );
    if (mapping[field] !== -1) mapping.header = true;
  }

  if (!mapping.header) {
    const every = (i, pattern) =>
      rows.every((row) => pattern.test((row[i] ?? "").trim())) &&
      rows.some((row) => row[i]?.trim());
    mapping.qr = indexes.findIndex((i) => every(i, /^(https?:\/\/.*)?$/i));
    // Same layout as the batch list: text, QR code, copies.
    if (columns === 3 && every(2, /^([1-9]\d?)?$/)) mapping.copies = 2;
  }
  if (mapping.text === -1) mapping.text = indexes.findIndex(isFree);
  return mapping;
}

/**
 * Pick the mapped columns; rows without text and QR content are dropped.
 *
 * @param {string[][]} rows
 * @param {Mapping} mapping
 * @returns {{ text: string, qr: string, copies: string }[]}
 */
export function mapRows(rows, mapping) {
  const cell = (row, column) => (row[column] ?? "").trim();
  return rows
    .slice(mapping.header ? 1 : 0)
    .map((row) => ({
      text: cell(row, mapping.text),
      qr: cell(row, mapping.qr),
      copies: cell(row, mapping.copies),
    }))
    .filter((row) => row.text || row.qr);
}
