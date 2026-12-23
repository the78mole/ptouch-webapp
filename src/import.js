/**
 * import.js — Read label lists from CSV, Excel, LibreOffice and Google Sheets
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
  if (value instanceof Date) {
    // Excel stores times as fractions of a day, which are off by some ms.
    const date = new Date(Math.round(value.getTime() / 1000) * 1000);
    const hasTime = date.getTime() % 86_400_000 !== 0;
    return date.toLocaleString(undefined, {
      timeZone: "UTC",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      ...(hasTime && { hour: "2-digit", minute: "2-digit" }),
    });
  }
  return String(value);
}

/** Why a source cannot be imported; `code` is a key below "import" in the locales. */
export class ImportError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** Far more than a label list needs, but safe for the browser. */
const MAX_FILE_BYTES = 20_000_000;
const MAX_UNPACKED_BYTES = 100_000_000;

/** How long loading from Google Sheets may take */
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** Read an XLSX or ODS file; both are ZIP archives. */
async function readWorkbook(blob, bytes) {
  // Loaded on demand: most visits never import a spreadsheet.
  const { unzipSync, strFromU8 } = await import("fflate");
  let unpackedBytes = 0;
  const content = unzipSync(bytes, {
    filter: ({ name, originalSize }) => {
      unpackedBytes += originalSize;
      if (unpackedBytes > MAX_UNPACKED_BYTES)
        throw new ImportError("too_large");
      return name === "content.xml";
    },
  })["content.xml"];
  if (content) {
    const { parseOdsContent } = await import("./ods.js");
    return parseOdsContent(strFromU8(content));
  }
  const { default: readXlsx } = await import("read-excel-file/browser");
  return (await readXlsx(blob)).map(({ sheet, data }) => ({
    name: sheet,
    rows: data.map((row) => row.map(cellToString)),
  }));
}

/**
 * Read all sheets of a CSV, XLSX or ODS file. The type is detected from the
 * content, not the file name. Empty sheets are left out.
 *
 * @param {Blob} blob
 * @param {string} name - used as sheet name for CSV files
 * @returns {Promise<Sheet[]>} at least one sheet
 * @throws {ImportError}
 */
export async function readSheets(blob, name) {
  if (blob.size > MAX_FILE_BYTES) throw new ImportError("too_large");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new ImportError("old_xls");

  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const sheets = (
    isZip
      ? await readWorkbook(blob, bytes)
      : [{ name, rows: parseCsv(decodeText(bytes)) }]
  )
    .map(({ name, rows }) => ({
      name,
      rows: rows.filter((row) => row.some((cell) => cell.trim())),
    }))
    .filter(({ rows }) => rows.length);
  if (!sheets.length) throw new ImportError("empty");
  return sheets;
}

/**
 * Read all sheets of a Google Sheets document that is shared with anyone who
 * has the link.
 *
 * @param {string} link - address of the document
 * @param {AbortSignal} signal - to cancel loading
 * @returns {Promise<Sheet[]>}
 * @throws {ImportError}
 */
export async function readGoogleSheets(link, signal) {
  const id =
    /docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(
      link,
    )?.[1];
  if (!id) throw new ImportError("google_bad_link");

  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  let blob;
  try {
    const response = await fetch(
      `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`,
      {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.any([signal, timeout]),
      },
    );
    if (response.ok) blob = await response.blob();
  } catch {
    if (signal.aborted) throw new ImportError("cancelled");
    if (timeout.aborted) throw new ImportError("google_timeout");
    // Private documents redirect to the login page, which fetch may not read.
  }
  if (!blob?.type.includes("spreadsheetml"))
    throw new ImportError("google_not_shared");
  return readSheets(blob, "Google Sheets");
}

/** Number of columns of the widest row. */
export const columnCount = (rows) =>
  rows.reduce((max, row) => Math.max(max, row.length), 0);

/**
 * Guess which columns hold what, from the header names or else the content.
 *
 * @param {string[][]} rows
 * @returns {Mapping}
 */
export function guessMapping(rows) {
  const columns = columnCount(rows);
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
