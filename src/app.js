/**
 * app.js — Label Designer UI Controller
 *
 * Wires DOM events to the Bluetooth and Protocol modules.
 * Manages the live-preview canvas and print orchestration.
 */

import "./style.css";
import QRCode from "qrcode";
import {
  SerialManager,
  ConnectionLostError,
  WriteTimeoutError,
} from "./serial.js";
import { PortOpenError } from "./transport.js";
import { findModel } from "./printers.js";
import { BatchGrid, clampCopies } from "./batch.js";
import { ImportError, readGoogleSheets, readSheets } from "./import.js";
import { openImportDialog } from "./importDialog.js";
import {
  t,
  getLocale,
  getLocales,
  setLocale,
  tOr,
  applyTranslations,
} from "./i18n.js";
import {
  buildPrintJob,
  buildSeries,
  buildStatusRequest,
  parseStatusResponse,
  isStatusReply,
  STATUS_HEADER,
  STATUS_SIZE,
  jobEvent,
  blockingErrors,
  buildInvalidation,
  buildCutJob,
  TAPE_CONFIG,
  PRINT_DPI,
  MARGIN_DOTS,
} from "./protocol.js";

// ─── Constants ───────────────────────────────────────────────────────────────

/** Extra horizontal dot padding added to each side of the measured text width */
const LABEL_H_PADDING_DOTS = 20;

/** Minimum label width in dots regardless of text length */
const LABEL_MIN_WIDTH_DOTS = 40;

// ─── App version (injected at build time by vite.config.js define) ───────────
/* global __APP_VERSION__, __APP_BUILD_DATE__ */

for (const el of document.querySelectorAll(".app-version")) {
  el.textContent = `${__APP_VERSION__} · ${__APP_BUILD_DATE__}`;
}

// ─── Serial manager ─────────────────────────────────────────────────────────

const serial = new SerialManager();

// ─── DOM refs ────────────────────────────────────────────────────────────────

const connectBtn = /** @type {HTMLButtonElement}  */ (
  document.getElementById("connect-btn")
);
const connectUsbBtn = /** @type {HTMLButtonElement}  */ (
  document.getElementById("connect-usb-btn")
);
const statusDot = /** @type {HTMLSpanElement}    */ (
  document.getElementById("status-dot")
);
const statusText = /** @type {HTMLSpanElement}    */ (
  document.getElementById("status-text")
);

const btHelpBox = /** @type {HTMLElement}        */ (
  document.getElementById("bt-help-box")
);
const btHelpDismiss = /** @type {HTMLButtonElement} */ (
  document.getElementById("bt-help-dismiss")
);
const btHelpShow = /** @type {HTMLButtonElement}   */ (
  document.getElementById("bt-help-show")
);

const langSelect = /** @type {HTMLSelectElement} */ (
  document.getElementById("lang-select")
);

const logToggle = /** @type {HTMLInputElement}   */ (
  document.getElementById("log-toggle")
);
const logPanel = /** @type {HTMLDivElement}     */ (
  document.getElementById("log-panel")
);
const logOutput = /** @type {HTMLPreElement}     */ (
  document.getElementById("log-output")
);
const logClearBtn = /** @type {HTMLButtonElement}  */ (
  document.getElementById("log-clear")
);

const labelTextarea = /** @type {HTMLTextAreaElement}*/ (
  document.getElementById("label-text")
);
const fontSizeInput = /** @type {HTMLInputElement}   */ (
  document.getElementById("font-size")
);
const fontSizeLabel = /** @type {HTMLSpanElement}    */ (
  document.getElementById("font-size-value")
);
const boldToggle = /** @type {HTMLInputElement}   */ (
  document.getElementById("bold-toggle")
);

const tapePills = /** @type {NodeListOf<HTMLInputElement>} */ (
  document.querySelectorAll('input[name="tape-size"]')
);

const halfCutInput = /** @type {HTMLInputElement}   */ (
  document.getElementById("half-cut")
);
const chainInput = /** @type {HTMLInputElement}   */ (
  document.getElementById("chain-print")
);
const copiesMinus = /** @type {HTMLButtonElement}  */ (
  document.getElementById("copies-dec")
);
const copiesPlus = /** @type {HTMLButtonElement}  */ (
  document.getElementById("copies-inc")
);
const copiesInput = /** @type {HTMLInputElement}   */ (
  document.getElementById("copies")
);

const printBtn = /** @type {HTMLButtonElement}  */ (
  document.getElementById("print-btn")
);
const stopBtn = /** @type {HTMLButtonElement}  */ (
  document.getElementById("stop-btn")
);
const cutBtn = /** @type {HTMLButtonElement}  */ (
  document.getElementById("cut-btn")
);
const queryBtn = /** @type {HTMLButtonElement}  */ (
  document.getElementById("query-btn")
);
const tapeInfoEl = /** @type {HTMLSpanElement}     */ (
  document.getElementById("tape-info")
);
const printerEmptyEl = /** @type {HTMLParagraphElement} */ (
  document.getElementById("printer-empty")
);
const printerDetailsEl = /** @type {HTMLDListElement} */ (
  document.getElementById("printer-details")
);
const printerModelEl = /** @type {HTMLElement} */ (
  document.getElementById("printer-model")
);
const printerBatteryEl = /** @type {HTMLElement} */ (
  document.getElementById("printer-battery")
);
const printerCutterEl = /** @type {HTMLElement} */ (
  document.getElementById("printer-cutter")
);
const printerNotesEl = /** @type {HTMLUListElement} */ (
  document.getElementById("printer-notes")
);

const qrTextInput = /** @type {HTMLInputElement}   */ (
  document.getElementById("qr-text")
);
const qrPosPills = /** @type {NodeListOf<HTMLInputElement>} */ (
  document.querySelectorAll('input[name="qr-pos"]')
);
const qrEcPills = /** @type {NodeListOf<HTMLInputElement>} */ (
  document.querySelectorAll('input[name="qr-ec"]')
);

const modePills = /** @type {NodeListOf<HTMLInputElement>} */ (
  document.querySelectorAll('input[name="mode"]')
);
const batchSection = /** @type {HTMLElement} */ (
  document.getElementById("batch-section")
);
const batchSummary = /** @type {HTMLParagraphElement} */ (
  document.getElementById("batch-summary")
);
const batchQrWarning = /** @type {HTMLParagraphElement} */ (
  document.getElementById("batch-qr-warning")
);
const batchCutWarning = /** @type {HTMLParagraphElement} */ (
  document.getElementById("batch-cut-warning")
);
const batchChainWarning = /** @type {HTMLParagraphElement} */ (
  document.getElementById("batch-chain-warning")
);

const previewCanvas = /** @type {HTMLCanvasElement}  */ (
  document.getElementById("preview-canvas")
);
const renderCanvas = /** @type {HTMLCanvasElement}  */ (
  document.getElementById("render-canvas")
);
const scaleInfoEl = /** @type {HTMLSpanElement} */ (
  document.getElementById("scale-info")
);

// ─── Helpers ─────────────────────────────────────────────────────────────────

function selectedTapeMm() {
  for (const pill of tapePills) {
    if (pill.checked) return parseInt(pill.value, 10);
  }
  return 24;
}

function isBatchMode() {
  return document.querySelector('input[name="mode"]:checked').value === "batch";
}

// ─── Debug log ─────────────────────────────────────────────────────────

/** @param {'info'|'ok'|'warn'|'error'} level */
function log(level, ...args) {
  const prefix =
    { info: "ℹ️ ", ok: "✅ ", warn: "⚠️ ", error: "❌ " }[level] ?? "";
  const ts = new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
  const line = `[${ts}] ${prefix}${args.join(" ")}`;
  console[level === "ok" ? "log" : level](...args);
  logOutput.textContent += line + "\n";
  logOutput.scrollTop = logOutput.scrollHeight;
}

logToggle.addEventListener("change", () => {
  logPanel.classList.toggle("hidden", !logToggle.checked);
});

logClearBtn.addEventListener("click", () => {
  logOutput.textContent = "";
});

// Wire the logger into the serial manager now that log() is defined.
serial.setLogger(log);

// ─── Serial status ───────────────────────────────────────────────────────────

/** Track current connection state so localechange can re-apply translated text. */
let _connectionStatus = "disconnected";

const unknownPrinter = () => ({ model: null, status: null, checked: false });

/**
 * The connected printer. `checked` is set once it was asked for its status,
 * whether or not it answered.
 */
let printer = unknownPrinter();

/** True while waiting for the printer's status. */
let querying = false;

serial.onStatusChange = (status) => {
  _connectionStatus = status;
  switch (status) {
    case "connected":
      statusDot.className = "status-dot bg-green-500";
      log("ok", "Connected:", serial.deviceName ?? "Serial Port");
      connectBtn.textContent = t("header.disconnect");
      connectBtn.classList.replace("bg-blue-600", "bg-red-600");
      connectBtn.classList.replace("hover:bg-blue-700", "hover:bg-red-700");
      break;

    case "reconnecting":
      statusDot.className = "status-dot bg-yellow-500 animate-pulse";
      statusText.textContent = t("status.reconnecting");
      break;

    case "disconnected":
    default:
      statusDot.className = "status-dot bg-red-500";
      statusText.textContent = t("status.disconnected");
      connectBtn.textContent = t("header.connect");
      connectBtn.classList.replace("bg-red-600", "bg-blue-600");
      connectBtn.classList.replace("hover:bg-red-700", "hover:bg-blue-700");
      log("warn", "Disconnected");
      printer = unknownPrinter();
      break;
  }
  connectUsbBtn.classList.toggle(
    "hidden",
    status !== "disconnected" || !navigator.usb,
  );
  updateActionButtons();
  updatePrinterUi();
};

// Re-apply dynamic text when the user switches locale.
document.addEventListener("localechange", () => {
  serial.onStatusChange?.(_connectionStatus);
  batchGrid.render();
  updateBatchUi();
  if (printing) printBtn.textContent = t("print.printing");
});

// ─── Connect / disconnect ────────────────────────────────────────────────────

connectBtn.addEventListener("click", async () => {
  if (serial.isConnected()) {
    log("info", "Disconnecting…");
    await serial.disconnect();
    return;
  }
  await connect("serial");
});

connectUsbBtn.addEventListener("click", () => connect("usb"));

/** @param {"serial"|"usb"} kind */
async function connect(kind) {
  connectBtn.disabled = true;
  connectUsbBtn.disabled = true;
  connectBtn.textContent = t("header.connecting");
  log("info", kind === "usb" ? "Requesting USB device…" : "Requesting port…");
  try {
    const name = await serial.connect(kind);
    log("ok", "Port opened:", name);
    printer.model = findModel(null, serial.usbProductId);
    await queryPrinter().catch((err) => {
      // Not fatal: printing works without the status.
      log("warn", "Printer did not report its status:", err.message);
    });
  } catch (err) {
    serial.onStatusChange?.("disconnected");
    if (err.name === "NotFoundError") {
      log("info", "No port selected.");
      return;
    }
    log("error", "Connection failed:", err.message);
    showToast(
      err instanceof PortOpenError
        ? openErrorText(err.kind)
        : t("toast.connection_failed", { msg: err.message }),
      "error",
    );
  } finally {
    connectBtn.disabled = false;
    connectUsbBtn.disabled = false;
  }
}

/** What to check when the printer cannot be opened, for the user's system. */
function openErrorText(kind) {
  if (kind === "usb") {
    return [
      t("toast.open_failed_usb"),
      OS !== "mac" && t(`toast.open_failed_usb_${OS}`),
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  return [
    t("toast.open_failed"),
    OS === "linux" && t("toast.open_failed_linux"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ─── Canvas rendering ────────────────────────────────────────────────────────

let rafId = 0;

function scheduleRender() {
  updateBatchUi();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(renderLabel);
}

/** Return the currently selected QR position ('off' | 'left' | 'right'). */
function selectedQrPos() {
  for (const p of qrPosPills) if (p.checked) return p.value;
  return "off";
}

/** Return the selected QR error-correction level ('L' | 'M' | 'Q' | 'H'). */
function selectedQrEc() {
  for (const p of qrEcPills) if (p.checked) return p.value;
  return "M";
}

/**
 * Generate a QR-code canvas for the given `size` (the raw QR pixel size,
 * without any padding). The caller is responsible for placing it with the
 * desired margin.
 *
 * @param {string} content
 * @param {number} size                    - target pixel size of the QR square
 * @param {string} [errorCorrectionLevel]  - 'L' | 'M' | 'Q' | 'H'
 * @returns {Promise<HTMLCanvasElement>}
 */
async function makeQrCanvas(content, size, errorCorrectionLevel = "M") {
  const c = document.createElement("canvas");
  await QRCode.toCanvas(c, content, {
    width: size,
    margin: 0,
    errorCorrectionLevel,
    color: { dark: "#000000", light: "#ffffff" },
  });
  return c;
}

/** Fractional vertical (and horizontal) margin for the QR block. */
const QR_MARGIN_FRAC = 0.075;

/**
 * @typedef {object} LabelSpec
 * @property {string}  text
 * @property {string}  qr       - QR content, "" for none
 * @property {string}  qrPos    - 'off' | 'left' | 'right'
 * @property {string}  qrEc     - 'L' | 'M' | 'Q' | 'H'
 * @property {number}  fontSize
 * @property {boolean} bold
 * @property {number}  tapeMm
 */

/**
 * Combine label content with the style settings shared by all labels.
 *
 * @param {string} text
 * @param {string} qr
 * @returns {LabelSpec}
 */
function labelSpec(text, qr) {
  return {
    text,
    qr: qr.trim(),
    qrPos: selectedQrPos(),
    qrEc: selectedQrEc(),
    fontSize: Math.max(8, parseInt(fontSizeInput.value, 10)),
    bold: boldToggle.checked,
    tapeMm: selectedTapeMm(),
  };
}

/** The label to show in the preview for the current mode. */
function currentSpec() {
  if (isBatchMode()) {
    const row = batchGrid.previewRow;
    return labelSpec(row?.text ?? "Label Text", row?.qr ?? "");
  }
  return labelSpec(labelTextarea.value || "Label Text", qrTextInput.value);
}

const measureCtx = document.createElement("canvas").getContext("2d");

/** Compute label dimensions (in dots) without drawing anything. */
function layoutLabel(spec) {
  const tapeDots = (TAPE_CONFIG[spec.tapeMm] ?? TAPE_CONFIG[24]).dots;
  const font = `${spec.bold ? "bold " : ""}${spec.fontSize}px sans-serif`;
  const lines = spec.text.split("\n");
  measureCtx.font = font;
  const textW = Math.max(
    ...lines.map((l) => Math.ceil(measureCtx.measureText(l).width)),
  );
  const textAreaW = Math.max(
    textW + LABEL_H_PADDING_DOTS,
    LABEL_MIN_WIDTH_DOTS,
  );
  const hasQr = spec.qrPos !== "off" && spec.qr !== "";
  // The QR block is tapeDots wide (square).
  const qrBlockW = hasQr ? tapeDots : 0;
  const qrRightExtra = hasQr && spec.qrPos === "right" ? 4 : 0;
  return {
    font,
    lines,
    textAreaW,
    hasQr,
    qrBlockW,
    width: textAreaW + qrBlockW + qrRightExtra,
    height: tapeDots,
  };
}

/**
 * Draw a label onto a new canvas at native print resolution.
 *
 * @param {LabelSpec} spec
 * @returns {Promise<HTMLCanvasElement>}
 * @throws If the QR code cannot be generated (e.g. too much content).
 */
async function drawLabel(spec) {
  const { font, lines, textAreaW, hasQr, qrBlockW, width, height } =
    layoutLabel(spec);

  // Within its block the QR is padded by QR_MARGIN_FRAC on all four sides,
  // so all margins are equal.
  const qrPad = Math.round(height * QR_MARGIN_FRAC);
  const qrDrawSize = height - 2 * qrPad;
  const qrCanvas = hasQr
    ? await makeQrCanvas(spec.qr, qrDrawSize, spec.qrEc)
    : null;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  // White background
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  let textOffsetX = 0;
  if (qrCanvas) {
    const qrBlockX = spec.qrPos === "left" ? 0 : textAreaW;
    ctx.drawImage(qrCanvas, qrBlockX + qrPad, qrPad, qrDrawSize, qrDrawSize);
    if (spec.qrPos === "left") textOffsetX = qrBlockW;
  }

  // Black text, centred in the text area
  ctx.font = font;
  ctx.fillStyle = "#000000";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const lineHeight = Math.ceil(spec.fontSize * 1.25);
  const startY = (height - lines.length * lineHeight) / 2 + lineHeight / 2;
  const textCentreX = textOffsetX + textAreaW / 2;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], textCentreX, startY + i * lineHeight);
  }

  return canvas;
}

/** Like drawLabel(), but leaves out a QR code that cannot be generated. */
async function drawLabelLenient(spec) {
  try {
    return await drawLabel(spec);
  } catch {
    return drawLabel({ ...spec, qr: "" });
  }
}

const dotsToMm = (dots) => Math.round((dots * 25.4) / PRINT_DPI);

/** Label length on the tape, including the margins added by the printer. */
const tapeLength = (widthDots) => widthDots + 2 * MARGIN_DOTS;

let renderSeq = 0;

/** Render the current label into the preview. */
async function renderLabel() {
  const seq = ++renderSeq;
  const spec = currentSpec();
  const label = await drawLabelLenient(spec);
  if (seq !== renderSeq) return; // superseded by a newer render

  // ── Update dimension display ──
  if (scaleInfoEl) {
    scaleInfoEl.textContent = `${dotsToMm(tapeLength(label.width))}\u2009×\u2009${spec.tapeMm}\u2009mm`;
  }

  renderCanvas.width = label.width;
  renderCanvas.height = label.height;
  renderCanvas.getContext("2d").drawImage(label, 0, 0);

  updatePreview();
}

function updatePreview() {
  const container = /** @type {HTMLElement} */ (
    document.getElementById("preview-area")
  );
  const maxW = container.clientWidth - 24; // subtract padding
  const maxH = Math.min(160, container.clientHeight - 24);

  if (maxW <= 0 || maxH <= 0) return;

  const scale = Math.min(
    maxW / renderCanvas.width,
    maxH / renderCanvas.height,
    4,
  );

  previewCanvas.width = Math.max(1, Math.round(renderCanvas.width * scale));
  previewCanvas.height = Math.max(1, Math.round(renderCanvas.height * scale));

  const pCtx = previewCanvas.getContext("2d");
  pCtx.imageSmoothingEnabled = false;
  pCtx.drawImage(renderCanvas, 0, 0, previewCanvas.width, previewCanvas.height);
}

// ─── Settings persistence (localStorage) ─────────────────────────────────────

const SETTINGS_KEY = "ptouch_settings";

function saveSettings() {
  const checkedPill = document.querySelector('input[name="tape-size"]:checked');
  const checkedQr = document.querySelector('input[name="qr-pos"]:checked');
  const settings = {
    mode: isBatchMode() ? "batch" : "single",
    text: labelTextarea.value,
    fontSize: fontSizeInput.value,
    bold: boldToggle.checked,
    tape: checkedPill?.value ?? "24",
    halfCut: halfCutInput.checked,
    chain: chainInput.checked,
    copies: copiesInput.value,
    qrPos: checkedQr?.value ?? "off",
    qrText: qrTextInput.value,
    qrEc: selectedQrEc(),
  };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore QuotaExceededError or private-mode restrictions.
  }
}

function loadSettings() {
  let settings;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    settings = JSON.parse(raw);
  } catch {
    return;
  }

  for (const p of modePills) {
    if (p.value === settings.mode) p.checked = true;
  }
  if (settings.text !== undefined) labelTextarea.value = settings.text;
  if (settings.fontSize !== undefined) {
    fontSizeInput.value = settings.fontSize;
    fontSizeLabel.textContent = `${settings.fontSize}px`;
  }
  if (settings.bold !== undefined) boldToggle.checked = settings.bold;
  if (settings.tape !== undefined) {
    for (const pill of tapePills) {
      pill.checked = pill.value === String(settings.tape);
    }
  }
  if (settings.halfCut !== undefined) halfCutInput.checked = settings.halfCut;
  if (settings.chain !== undefined) chainInput.checked = settings.chain;
  if (settings.copies !== undefined)
    copiesInput.value = String(clampCopies(parseInt(settings.copies, 10) || 1));
  if (settings.qrPos !== undefined) {
    for (const p of qrPosPills) p.checked = p.value === settings.qrPos;
    qrTextInput.disabled = settings.qrPos === "off";
  }
  if (settings.qrText !== undefined) qrTextInput.value = settings.qrText;
  if (settings.qrEc !== undefined) {
    for (const p of qrEcPills) p.checked = p.value === settings.qrEc;
  }
}

// Restore saved settings before the first render.
loadSettings();

// ─── Batch mode ──────────────────────────────────────────────────────────────

const batchGrid = new BatchGrid(
  /** @type {HTMLTableSectionElement} */ (
    document.getElementById("batch-body")
  ),
  () => scheduleRender(),
);

/** Show the controls of the active mode and refresh the batch summary. */
function updateBatchUi() {
  const batch = isBatchMode();
  batchSection.classList.toggle("hidden", !batch);
  for (const el of document.querySelectorAll(".single-only")) {
    el.classList.toggle("hidden", batch);
  }
  updatePrintButtonText();
  updateActionButtons();
  if (!batch) return;

  const labels = batchGrid.labels;
  const lengthDots = labels.reduce(
    (sum, row) =>
      sum +
      tapeLength(layoutLabel(labelSpec(row.text, row.qr)).width) * row.copies,
    0,
  );
  batchSummary.textContent = t("batch.summary", {
    rows: labels.length,
    count: batchCount(),
    length: dotsToMm(lengthDots),
  });
  batchQrWarning.classList.toggle(
    "hidden",
    selectedQrPos() !== "off" || !labels.some((row) => row.qr.trim()),
  );
  batchCutWarning.classList.toggle(
    "hidden",
    halfCutInput.checked || halfCutInput.disabled || batchCount() < 2,
  );
  batchChainWarning.classList.toggle("hidden", !chainInput.checked);
}

for (const p of modePills) {
  p.addEventListener("change", () => {
    saveSettings();
    scheduleRender();
  });
}

const importFileInput = /** @type {HTMLInputElement} */ (
  document.getElementById("import-file")
);

document.getElementById("batch-import").addEventListener("click", () => {
  importFileInput.value = ""; // allow picking the same file again
  importFileInput.click();
});

/**
 * Read sheets and let the user choose what to add to the list.
 *
 * @param {Promise<import("./import.js").Sheet[]>} reading
 * @returns {Promise<string|null>} error text, or null on success
 */
async function importSheets(reading) {
  try {
    const sheets = await reading;
    openImportDialog(sheets, batchGrid.labels.length > 0, (rows, replace) => {
      batchGrid.addRows(rows, replace);
      log("ok", `Imported ${rows.length} rows`);
    });
    return null;
  } catch (err) {
    const msg =
      err instanceof ImportError ? t(`import.${err.code}`) : err.message;
    log("error", "Import failed:", msg);
    return t("import.error", { msg });
  }
}

importFileInput.addEventListener("change", async () => {
  const [file] = importFileInput.files;
  if (!file) return;
  const error = await importSheets(readSheets(file, file.name));
  if (error) showToast(error, "error");
});

// Google Sheets: the link is remembered, so an updated list is quick to reload.
const GOOGLE_LINK_KEY = "ptouch_google_link";
const googleDialog = /** @type {HTMLDialogElement} */ (
  document.getElementById("google-dialog")
);
const googleLink = /** @type {HTMLInputElement} */ (
  document.getElementById("google-link")
);
const googleError = /** @type {HTMLParagraphElement} */ (
  document.getElementById("google-error")
);
const googleOkBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("google-ok")
);

/** Aborts the running load; null if there is none. */
let googleLoad = null;

googleDialog.addEventListener("close", () => {
  // Closed while loading: the user changed their mind.
  googleLoad?.abort();
  googleLoad = null;
  googleOkBtn.disabled = false;
});

document.getElementById("batch-google").addEventListener("click", () => {
  googleLink.value = localStorage.getItem(GOOGLE_LINK_KEY) ?? "";
  googleError.textContent = "";
  googleDialog.showModal();
  googleLink.select();
});

document
  .getElementById("google-cancel")
  .addEventListener("click", () => googleDialog.close());

document.getElementById("google-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const link = googleLink.value.trim();
  googleError.textContent = "";
  googleOkBtn.disabled = true;
  const load = new AbortController();
  googleLoad = load;
  const error = await importSheets(
    readGoogleSheets(link, load.signal).then((result) => {
      if (load.signal.aborted) throw new ImportError("cancelled");
      googleLoad = null;
      googleDialog.close();
      return result;
    }),
  );
  if (load.signal.aborted) return;
  googleOkBtn.disabled = false;
  if (error) googleError.textContent = error;
  else localStorage.setItem(GOOGLE_LINK_KEY, link);
});

document.getElementById("batch-clear").addEventListener("click", () => {
  if (confirm(t("batch.clear_confirm"))) batchGrid.clear();
});

// ─── Language switcher ──────────────────────────────────────────────────────

for (const [code, name] of getLocales()) {
  langSelect.add(new Option(name, code));
}
langSelect.value = getLocale();
langSelect.addEventListener("change", () => setLocale(langSelect.value));

// ─── Connection help ─────────────────────────────────────────────────────────

/** Operating system as used for the help texts. */
const OS = /Windows/.test(navigator.userAgent)
  ? "windows"
  : /Mac OS/.test(navigator.userAgent)
    ? "mac"
    : "linux";

for (const el of btHelpBox.querySelectorAll("[data-bt-help]")) {
  el.dataset.i18nHtml = `bt_help.${OS}.${el.dataset.btHelp}`;
}

function toggleHelp(show) {
  btHelpBox.classList.toggle("hidden", !show);
  btHelpShow.setAttribute("aria-expanded", String(show));
  if (show) btHelpBox.scrollIntoView({ behavior: "smooth", block: "start" });
}

btHelpShow.addEventListener("click", () =>
  toggleHelp(btHelpBox.classList.contains("hidden")),
);
btHelpDismiss.addEventListener("click", () => toggleHelp(false));

// ─── UI event listeners ───────────────────────────────────────────────────────

labelTextarea.addEventListener("input", () => {
  saveSettings();
  scheduleRender();
});

fontSizeInput.addEventListener("input", () => {
  fontSizeLabel.textContent = `${fontSizeInput.value}px`;
  saveSettings();
  scheduleRender();
});

boldToggle.addEventListener("change", () => {
  saveSettings();
  scheduleRender();
});

for (const pill of tapePills) {
  pill.addEventListener("change", () => {
    saveSettings();
    scheduleRender();
  });
}

copiesMinus.addEventListener("click", () => {
  copiesInput.value = String(clampCopies(parseInt(copiesInput.value, 10) - 1));
  saveSettings();
});

copiesPlus.addEventListener("click", () => {
  copiesInput.value = String(clampCopies(parseInt(copiesInput.value, 10) + 1));
  saveSettings();
});

copiesInput.addEventListener("change", () => {
  copiesInput.value = String(clampCopies(parseInt(copiesInput.value, 10) || 1));
  saveSettings();
});

halfCutInput.addEventListener("change", () => {
  saveSettings();
  updateBatchUi();
});
chainInput.addEventListener("change", () => {
  saveSettings();
  updateBatchUi();
});

for (const p of qrPosPills) {
  p.addEventListener("change", () => {
    qrTextInput.disabled = p.value === "off";
    saveSettings();
    scheduleRender();
  });
}
qrTextInput.addEventListener("input", () => {
  saveSettings();
  scheduleRender();
});

for (const p of qrEcPills) {
  p.addEventListener("change", () => {
    saveSettings();
    scheduleRender();
  });
}

// Redraw preview on window resize so scaling stays correct.
// Observe the *outer* preview-area, not the tape-wrapper (which is sized by
// the canvas itself — observing it would create a feedback loop).
const resizeObserver = new ResizeObserver(scheduleRender);
resizeObserver.observe(document.getElementById("preview-area"));

// ─── Print ────────────────────────────────────────────────────────────────────

/** True while a print job is being sent. */
let printing = false;
let stopRequested = false;

/** Enable or disable the printer actions for the current state. */
function updateActionButtons() {
  const ready = _connectionStatus === "connected" && !printing && !querying;
  printBtn.disabled = !ready || (isBatchMode() && !batchGrid.labels.length);
  cutBtn.disabled = !ready;
  queryBtn.disabled = !ready;
}

/** Text to show for an error that ended a job. */
function jobErrorText(err) {
  if (err instanceof ConnectionLostError) return t("toast.connection_lost");
  if (err instanceof WriteTimeoutError) return t("toast.write_timeout");
  return err.message;
}

/**
 * Ask the printer whether it is ready and has the right tape loaded. A printer
 * that has never answered since connecting is given the benefit of the doubt.
 *
 * @param {number|null} tapeMm - required tape width, null for any
 * @throws if the job must not be sent
 */
async function checkPrinter(tapeMm) {
  if (printer.model?.support === "incompatible") {
    throw new Error(t("printer.incompatible", { model: printer.model.name }));
  }

  let status;
  try {
    status = await fetchStatus();
  } catch (err) {
    if (err instanceof ConnectionLostError || err instanceof WriteTimeoutError)
      throw err;
    if (printer.status) throw err; // it did answer before
    log("warn", "Tape was not checked:", err.message);
    return;
  }
  printer.status = status;
  updatePrinterUi();

  const errors = blockingErrors(status);
  if (errors.length) throw new Error(errorText(errors));
  if (!status.tapeWidthMm) throw new Error(errorText(["no_media"]));
  if (tapeMm !== null && status.tapeWidthMm !== tapeMm) {
    throw new Error(
      t("toast.wrong_tape", { loaded: status.tapeWidthMm, selected: tapeMm }),
    );
  }
}

/** Follows the notifications of the printer during a job. */
class JobMonitor {
  #sent = 0;
  #printed = 0;
  #started = false;
  #idleSince = 0;
  #lengthMm = 0;

  /** Send one label; reports errors of the labels before it. */
  async send(buffer, lengthMm) {
    try {
      await serial.sendData(buffer);
    } catch (err) {
      if (err instanceof WriteTimeoutError) {
        // The printer may have said why it stopped, e.g. an open cover.
        try {
          await this.#readEvents();
        } finally {
          await serial.recover(buildInvalidation());
        }
      }
      throw err;
    }
    this.#sent++;
    this.#lengthMm += lengthMm;
    await this.#readEvents();
  }

  /**
   * Wait until everything sent is printed.
   *
   * @param {() => boolean} [cancelled]
   * @returns {Promise<boolean>} false if the printer did not confirm it
   */
  async finish(cancelled = () => false) {
    // Slower than any supported printer, plus time for feeding and cutting.
    const end = Date.now() + 4000 + this.#sent * 2000 + this.#lengthMm * 40;
    while (Date.now() < end && !cancelled()) {
      if (this.#printed >= this.#sent) return true;
      const received = await this.#readEvent(500);
      // Fallback for printers that report phases but not single labels. They
      // may be idle for a moment between two labels, too.
      if (
        !received &&
        !this.#printed &&
        this.#idleSince &&
        Date.now() - this.#idleSince > 2000
      )
        return true;
    }
    return this.#printed >= this.#sent;
  }

  async #readEvents() {
    while (await this.#readEvent(0));
  }

  /** @returns {Promise<boolean>} false if nothing arrived in time */
  async #readEvent(timeoutMs) {
    const frame = await serial.readFrame(
      STATUS_HEADER,
      STATUS_SIZE,
      undefined,
      timeoutMs,
    );
    if (!frame) return false;

    const event = jobEvent(frame);
    log("info", `Printer event: ${event ?? `type ${frame[18]}`}`);
    if (event === "error") {
      const { errors } = parseStatusResponse(frame);
      throw new Error(errorText(errors.length ? errors : ["system"]));
    }
    if (event === "printed") this.#printed++;
    if (event === "printing") {
      this.#started = true;
      this.#idleSince = 0;
    }
    if (event === "idle" && this.#started) this.#idleSince = Date.now();
    return true;
  }
}

/** Number of labels the batch will produce, including copies. */
function batchCount() {
  return batchGrid.labels.reduce((sum, row) => sum + row.copies, 0);
}

function updatePrintButtonText() {
  if (printing) return; // progress text is managed by the running job
  printBtn.textContent = isBatchMode()
    ? t("print.print_batch_btn", { count: batchCount() })
    : t("print.print_btn");
}

/** The saved choice is kept, but ignored on printers without half cutter. */
function useHalfCut() {
  return halfCutInput.checked && !halfCutInput.disabled;
}

function jobSettings() {
  return {
    tapeMm: selectedTapeMm(),
    halfCut: useHalfCut(),
    chain: chainInput.checked,
  };
}

async function printSingle() {
  const settings = {
    ...jobSettings(),
    copies: clampCopies(copiesInput.value),
  };
  const label = await drawLabelLenient(currentSpec());
  const buffer = buildPrintJob(label, settings);
  log(
    "info",
    `Sending print job: ${buffer.length} bytes, ${settings.copies} cop${settings.copies === 1 ? "y" : "ies"}, tape ${settings.tapeMm}mm`,
  );

  // Hex dump: first 64 bytes help verify the command sequence
  const hexDump = Array.from(buffer.slice(0, 64))
    .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
    .reduce((acc, h, i) => acc + h + (i % 16 === 15 ? "\n" : " "), "");
  log("info", `Job header (first 64 bytes):\n${hexDump.trimEnd()}`);

  await checkPrinter(settings.tapeMm);
  const job = new JobMonitor();
  for (const part of buildSeries(
    [{ canvas: label, copies: settings.copies }],
    settings,
  )) {
    await job.send(part, dotsToMm(tapeLength(label.width)));
  }
  log("ok", "Print job sent.");
  showJobResult(await job.finish(), t("toast.printed"));
}

async function printBatch() {
  const settings = jobSettings();
  const total = batchCount();

  // Render everything up front: a bad row must not leave a half-printed batch.
  const specs = batchGrid.labels.map((row) => ({
    ...row,
    spec: labelSpec(row.text, row.qr),
  }));
  const labels = [];
  for (const { spec, copies, number } of specs) {
    try {
      labels.push({ canvas: await drawLabel(spec), copies });
    } catch (err) {
      throw new Error(t("batch.qr_error", { row: number, msg: err.message }));
    }
  }

  await checkPrinter(settings.tapeMm);
  const job = new JobMonitor();
  log("info", `Sending batch: ${total} labels, tape ${settings.tapeMm}mm`);
  const lengths = labels.flatMap(({ canvas, copies }) =>
    Array(copies).fill(dotsToMm(tapeLength(canvas.width))),
  );
  let sent = 0;
  for (const buffer of buildSeries(labels, settings)) {
    if (stopRequested) break;
    printBtn.textContent = t("print.progress", { current: sent + 1, total });
    await job.send(buffer, lengths[sent]);
    sent++;
    log("info", `Label ${sent}/${total} sent (${buffer.length} bytes)`);
  }

  if (sent < total) {
    // The last label sent expects a successor, so cut the strip off explicitly.
    // Not before it is printed: the cut job starts with a reset.
    if (sent > 0) {
      const finished = await job.finish();
      if (!finished) log("warn", "Labels not confirmed, strip was not cut.");
      else if (!settings.chain) await sendCut(settings.tapeMm);
    }
    log("warn", `Batch stopped after ${sent}/${total} labels.`);
    showToast(t("toast.batch_stopped", { sent, total }));
    return;
  }
  log("ok", "Batch sent.");
  printBtn.textContent = t("print.printing");
  // Everything is sent, so Stop only ends the waiting.
  showJobResult(
    await job.finish(() => stopRequested),
    t("toast.batch_printed", { count: total }),
  );
}

/** Tell the user how a completely sent job went. */
function showJobResult(confirmed, message) {
  if (confirmed) {
    log("ok", "Printer confirmed the job.");
    showToast(message, "success");
  } else {
    log("warn", "Printer did not confirm the job.");
    showToast(t("toast.print_unconfirmed"));
  }
}

printBtn.addEventListener("click", async () => {
  if (!serial.isConnected()) {
    showToast(t("toast.not_connected"), "error");
    return;
  }

  const batch = isBatchMode();
  printing = true;
  stopRequested = false;
  updateActionButtons();
  connectBtn.disabled = true; // disconnecting would truncate the job
  printBtn.textContent = t("print.printing");
  stopBtn.disabled = false;
  stopBtn.classList.toggle("hidden", !batch);

  try {
    await (batch ? printBatch() : printSingle());
  } catch (err) {
    console.error("Print failed:", err);
    log("error", "Print failed:", err.message);
    showToast(t("toast.print_error", { msg: jobErrorText(err) }), "error");
  } finally {
    printing = false;
    connectBtn.disabled = false;
    stopBtn.classList.add("hidden");
    updateActionButtons();
    updatePrintButtonText();
  }
});

stopBtn.addEventListener("click", () => {
  stopRequested = true;
  stopBtn.disabled = true;
});

// ─── Query tape info ──────────────────────────────────────────────────────────

/** Show what is known about the connected printer. */
function updatePrinterUi() {
  const connected = _connectionStatus === "connected";
  const { model, status, checked } = printer;
  const name = model?.name ?? serial.deviceName ?? t("status.connected");
  if (connected) statusText.textContent = name;

  printerEmptyEl.classList.toggle("hidden", connected);
  printerDetailsEl.classList.toggle("hidden", !connected);
  printerDetailsEl.classList.toggle("grid", connected);
  printerModelEl.textContent = name;
  printerBatteryEl.textContent = batteryText(status?.battery) || "–";
  tapeInfoEl.textContent = status ? tapeText(status) : "–";
  printerCutterEl.textContent = cutterText(model);

  halfCutInput.disabled = model?.halfCut === false;

  const notes = connected && checked ? printerNotes() : [];
  printerNotesEl.replaceChildren(
    ...notes.map((note) => {
      const li = document.createElement("li");
      li.textContent = `⚠ ${note}`;
      return li;
    }),
  );
}

function cutterText(model) {
  if (!model) return "–";
  if (!model.autoCut) return t("printer.cutter_manual");
  return t(model.halfCut ? "printer.cutter_half" : "printer.cutter_full");
}

/** @returns {string} e.g. "🔋 3/4 ⚡", or "" if the printer does not say */
function batteryText(battery) {
  if (!battery) return "";
  if (battery.level === null) return "🔌";
  return `${battery.level ? "🔋" : "🪫"} ${battery.level}/4${battery.ac ? " ⚡" : ""}`;
}

function tapeText({ tapeWidthMm, mediaType, tapeColor }) {
  const type = tOr(`tape_types.${mediaType}`, mediaType);
  const color = tOr(`tape_colors.${tapeColor}`, tapeColor);
  return tapeWidthMm ? `${tapeWidthMm} mm • ${type} • ${color}` : type;
}

const errorText = (errors) =>
  errors.map((name) => t(`printer_errors.${name}`)).join(", ");

/** Errors and limitations of the connected printer. */
function printerNotes() {
  const { model, status } = printer;
  const notes = [];
  if (status?.errors.length)
    notes.push(t("toast.printer_error", { msg: errorText(status.errors) }));
  if (!model) {
    notes.push(t("printer.unknown"));
  } else if (model.support === "incompatible") {
    notes.push(t("printer.incompatible", { model: model.name }));
  } else {
    if (model.support !== "tested")
      notes.push(t("printer.untested", { model: model.name }));
    if (!model.halfCut)
      notes.push(t("printer.no_half_cut", { model: model.name }));
    if (!model.autoCut)
      notes.push(t("printer.manual_cut", { model: model.name }));
  }
  const width = status?.tapeWidthMm;
  if (width && ![...tapePills].some((p) => p.value === String(width))) {
    notes.push(t("printer.tape_width", { width }));
  }
  return notes;
}

/** Request and decode the status of the printer. */
async function fetchStatus() {
  log("info", "Sending status request (ESC i S)…");
  serial.discardInput();
  await serial.sendData(buildStatusRequest());
  const response = await serial.readFrame(
    STATUS_HEADER,
    STATUS_SIZE,
    isStatusReply,
  );
  if (!response) throw new Error(t("toast.no_response"));

  const hex = Array.from(response)
    .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
    .reduce((acc, h, i) => acc + h + (i % 16 === 15 ? "\n" : " "), "")
    .trimEnd();
  log("info", `Status response (32 bytes):\n${hex}`);
  return parseStatusResponse(response);
}

/** Read model, battery, tape and errors from the printer. */
async function queryPrinter() {
  querying = true;
  updateActionButtons();
  try {
    const status = await fetchStatus();
    printer.status = status;
    printer.model = findModel(status.modelCode, serial.usbProductId);
    log("ok", `Printer: ${printer.model?.name ?? "unknown model"}`);
    log("ok", `Tape info: ${tapeText(status)}`);
    if (status.errors.length) {
      showToast(
        t("toast.printer_error", { msg: errorText(status.errors) }),
        "error",
      );
    }

    // Select the loaded tape width
    for (const pill of tapePills) {
      if (pill.value === String(status.tapeWidthMm)) {
        pill.checked = true;
        saveSettings();
      }
    }
  } finally {
    querying = false;
    printer.checked = true;
    updateActionButtons();
    updatePrinterUi();
    scheduleRender();
  }
}

queryBtn.addEventListener("click", async () => {
  if (!serial.isConnected()) {
    showToast(t("toast.not_connected"), "error");
    return;
  }
  try {
    await queryPrinter();
    if (!printer.status.errors.length)
      showToast(tapeText(printer.status), "success");
  } catch (err) {
    log("error", "Query failed:", err.message);
    showToast(t("toast.query_error", { msg: jobErrorText(err) }), "error");
  }
});

// ─── Cut (feed + full cut without printing) ───────────────────────────────────

/** @returns {Promise<boolean>} whether the printer confirmed it */
async function sendCut(tapeMm) {
  const job = new JobMonitor();
  await job.send(buildCutJob(tapeMm), 0);
  return job.finish();
}

cutBtn.addEventListener("click", async () => {
  if (!serial.isConnected()) {
    showToast(t("toast.not_connected"), "error");
    return;
  }

  printing = true;
  updateActionButtons();
  connectBtn.disabled = true;
  try {
    await checkPrinter(null);
    const tapeMm = printer.status?.tapeWidthMm || selectedTapeMm();
    log("info", `Sending cut command (${tapeMm} mm tape)…`);
    showJobResult(await sendCut(tapeMm), t("toast.cut_sent"));
  } catch (err) {
    log("error", "Cut failed:", err.message);
    showToast(t("toast.cut_error", { msg: jobErrorText(err) }), "error");
  } finally {
    printing = false;
    connectBtn.disabled = false;
    updateActionButtons();
    updatePrintButtonText();
  }
});

// ─── Toast notifications ─────────────────────────────────────────────────────

let toastTimeout = 0;

function showToast(message, type = "info") {
  let toast = document.getElementById("toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "toast";
    toast.className =
      "fixed bottom-6 left-1/2 -translate-x-1/2 px-5 py-3 rounded-xl " +
      "w-max max-w-[min(36rem,calc(100vw-2rem))] whitespace-pre-line " +
      "text-sm font-medium shadow-xl transition-all duration-300 z-50";
    document.body.appendChild(toast);
  }

  toast.textContent = message;
  toast.className = toast.className.replace(
    /bg-\S+/g,
    type === "success"
      ? "bg-green-700"
      : type === "error"
        ? "bg-red-700"
        : "bg-zinc-700",
  );
  // ensure base classes survive the replace
  if (!toast.className.includes("bg-")) {
    toast.className +=
      type === "success"
        ? " bg-green-700"
        : type === "error"
          ? " bg-red-700"
          : " bg-zinc-700";
  }
  toast.style.opacity = "1";

  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(
    () => {
      toast.style.opacity = "0";
    },
    Math.max(3000, message.length * 60),
  ); // longer texts take longer to read
}

// ─── Initialise ──────────────────────────────────────────────────────────────

applyTranslations();
serial.onStatusChange?.(_connectionStatus); // apply translated initial status
scheduleRender();
