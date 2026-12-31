/**
 * protocol.js — Brother PT-E560BTVP Raster Command Protocol
 *
 * Sources:
 *   [1] Brother Raster Command Reference PT-E310BT / E510 / E560BT
 *       https://download.brother.com/welcome/docp100901/cv_pte3e5_eng_raster_100.pdf
 *   [2] libptouch  https://git.familie-radermacher.ch/linux/ptouch-print.git
 *   [3] teip, tested on a PT-E560BT (but see buildAutoCutOff)
 *       https://github.com/petrepa/teip/blob/main/docs/PROTOCOL.md
 *
 * Per-label sequence:
 *   1. 100×0x00 + ESC @       (invalidation + reset, once per job)
 *   2. ESC i a 0x01           (raster mode)
 *   3. ESC i ! 0x00           (report progress and errors, once per job)
 *   4. ESC i z …              (medium and length, n9=0x02 on every label)
 *   5. ESC i M 0x00           (auto cut off, so labels are not cut apart)
 *   6. ESC i d n1 n2          (margin)
 *   7. M 0x00                 (no compression)
 *   8. ESC i K n              (bit 2: half cut, bit 3: feed + cut afterwards)
 *   9. G + len + data …       (raster lines, always 16 bytes each)
 *  10. 0x1A                   (print, always for this family)
 *
 * [1] documents 0x0C and n9=0/1 for all labels but the last, but according to
 * [2] and [3] the PT-E560BT needs 0x1A and n9=2 on every label; joining labels
 * is controlled by bit 3 of ESC i K alone.
 *
 * Canvas rasterization:
 *   canvas.width  = label length in dots (number of raster lines)
 *   canvas.height = tape dot count       (dots per raster line)
 *   Bit packing matches libptouch reference:
 *     rasterline[(16-1)-(pixel/8)] |= 1 << (pixel % 8)   (LSB-first, reverse-indexed)
 */

import { defaultMediaInfo, reportedMedia } from "./media.js";

/** Native print resolution in dots-per-inch */
const PRINT_DPI = 180;

/** Blank margin before and after each label: 2 mm, the documented minimum */
const MARGIN_DOTS = 14;

/**
 * Length in mm, rounded
 *
 * @param {number} dots
 */
export const dotsToMm = (dots) => Math.round((dots * 25.4) / PRINT_DPI);

/**
 * Length of a label on the tape, including the margins the printer adds
 *
 * @param {number} widthDots
 */
export const tapeLength = (widthDots) => widthDots + 2 * MARGIN_DOTS;

/**
 * Shortest label the printer accepts, see [1]. With fewer raster lines a
 * PT-E560BT takes the job but hangs at "Please wait" without printing it.
 */
export const MIN_RASTER_LINES = 34;

/** Width of the print head in dots; narrower media are centred on it */
const HEAD_DOTS = 128;

// ─── Low-level command builders ──────────────────────────────────────────────

/** 100 × 0x00 + ESC @ — invalidation then soft-reset (required by PT-E560BT) */
export function buildInvalidation() {
  const buf = new Uint8Array(102); // zeroed by default
  buf[100] = 0x1b; // ESC
  buf[101] = 0x40; // @
  return buf;
}

/** ESC i a 0x01 — switch to raster mode */
export function buildRasterMode() {
  return new Uint8Array([0x1b, 0x69, 0x61, 0x01]);
}

/**
 * ESC i z — print information command (13 bytes).
 *
 *   cmd[3]    = 0x86: media type (0x02) and width (0x04) are valid, printer
 *               recovery on (0x80). The printer reports an error if another
 *               medium is loaded.
 *   cmd[4]    = media type, as in byte 11 of the status
 *   cmd[5]    = media width in whole mm
 *   cmd[6]    = 0x00 (label height, 0 = continuous)
 *   cmd[7..10]= raster line count (32-bit little-endian)
 *   cmd[11]   = 0x02  (required for FLAG_D460BT_MAGIC devices like PT-E560BT,
 *               see ptouch_info_cmd() in libptouch.c)
 *   cmd[12]   = 0x00
 *
 * @param {import("./media.js").MediaInfo} mediaInfo
 * @param {number} rasterLines - total number of raster lines to follow
 */
export function buildMediaCommand({ code, width }, rasterLines) {
  return new Uint8Array([
    0x1b,
    0x69,
    0x7a,
    0x86,
    code,
    width,
    0x00, // label height (0 = continuous)
    rasterLines & 0xff,
    (rasterLines >> 8) & 0xff,
    (rasterLines >> 16) & 0xff,
    (rasterLines >> 24) & 0xff,
    0x02, // n9: REQUIRED for D460BT/E560BT — feed control
    0x00, // reserved
  ]);
}

/**
 * ESC i K — advanced mode settings.
 *
 * @param {boolean} halfCut - bit 2: cut the tape but not its backing
 * @param {boolean} feedAndCut - bit 3 ("no chain printing"): feed and fully
 *   cut after this label; false keeps it joined to the next one
 */
export function buildAdvancedMode(halfCut, feedAndCut) {
  const flags = (halfCut ? 0x04 : 0) | (feedAndCut ? 0x08 : 0);
  return new Uint8Array([0x1b, 0x69, 0x4b, flags]);
}

/**
 * ESC i M 0x00 — turn auto cut off.
 *
 * Auto cut (bit 6) fully cuts the labels of a job apart, even with half cut on
 * (confirmed on a PT-E560BT). Without it the job stays one strip, and ESC i K
 * alone controls the half cuts and the final full cut.
 */
export function buildAutoCutOff() {
  return new Uint8Array([0x1b, 0x69, 0x4d, 0x00]);
}

/**
 * ESC i M 0x40 + ESC i A 0x01 — auto cut on, after every single label. Only
 * used for the cut job, print jobs use buildAutoCutOff().
 */
export function buildAutoCutOn() {
  return new Uint8Array([0x1b, 0x69, 0x4d, 0x40, 0x1b, 0x69, 0x41, 0x01]);
}

/** ESC i ! 0x00 — let the printer report progress and errors on its own */
export function buildNotificationsOn() {
  return new Uint8Array([0x1b, 0x69, 0x21, 0x00]);
}

/** M 0x00 — disable raster-data compression */
export function buildNoCompression() {
  return new Uint8Array([0x4d, 0x00]);
}

/**
 * ESC i d — blank margin before and after the label (in dots).
 *
 * @param {number} dots
 */
export function buildMarginCommand(dots) {
  return new Uint8Array([0x1b, 0x69, 0x64, dots & 0xff, (dots >> 8) & 0xff]);
}

/**
 * G command — one raster line with data.
 *
 * @param {Uint8Array} lineData - packed raster bytes for this line
 */
export function buildRasterLine(lineData) {
  const result = new Uint8Array(3 + lineData.length);
  result[0] = 0x47; // 'G'
  result[1] = lineData.length & 0xff; // length low byte
  result[2] = (lineData.length >> 8) & 0xff; // length high byte
  result.set(lineData, 3);
  return result;
}

/** 0x1A — print the label; ESC i K decides whether it is cut off afterwards */
export function buildEject() {
  return new Uint8Array([0x1a]);
}

// ─── Canvas rasterization ────────────────────────────────────────────────────

/**
 * Convert an HTMLCanvasElement to an array of raster-line Uint8Arrays.
 *
 * The canvas must be oriented so that:
 *   canvas.width  = label length in dots (= number of raster lines)
 *   canvas.height = tape dots (= height of what is drawn on the tape)
 *
 * Each column (x) of the canvas becomes one raster line.
 * Bit packing matches libptouch reference (rasterline_setpixel):
 *   rasterline[(16-1)-(pixel/8)] |= 1 << (pixel % 8)   LSB-first, reverse-indexed
 *
 * Media narrower than the print head are centred on it:
 *   offsetDots = Math.floor((128 - tapeDots) / 2)
 *
 * @param {HTMLCanvasElement|OffscreenCanvas} canvas
 * @param {number} tapeDots - print area of the medium
 * @returns {Uint8Array[]}
 */
export function canvasToRasterLines(canvas, tapeDots) {
  const HEAD_BYTES = HEAD_DOTS / 8;
  // Centred offset within the 128-dot print head (pixel units, not bytes)
  const offsetDots = Math.floor((HEAD_DOTS - tapeDots) / 2);

  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const imageData = ctx.getImageData(0, 0, width, height);
  const px = imageData.data; // RGBA uint8 array

  const lines = [];

  for (let x = 0; x < width; x++) {
    const lineBytes = new Uint8Array(HEAD_BYTES); // 16 bytes, zeroed

    for (let dot = 0; dot < tapeDots; dot++) {
      // Scale dot index to canvas y coordinate
      // (multiply first: dot / tapeDots * height can round down to dot - 1)
      const y = Math.floor((dot * height) / tapeDots);
      const i = (y * width + x) * 4; // RGBA index

      const alpha = px[i + 3];
      const brightness =
        alpha < 128
          ? 255
          : px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;

      if (brightness < 128) {
        // Canvas top (dot=0) → highest pixel position (matches libptouch flip).
        const pixel = offsetDots + (tapeDots - 1 - dot);
        // Reference: rasterline[(size-1)-(pixel/8)] |= 1 << (pixel % 8)
        const byteIdx = HEAD_BYTES - 1 - Math.floor(pixel / 8);
        const bitIdx = pixel & 7; // LSB-first
        lineBytes[byteIdx] |= 1 << bitIdx;
      }
    }

    lines.push(lineBytes);
  }

  return lines;
}

// ─── Print-job builder ───────────────────────────────────────────────────────

/** Concatenate command segments into one buffer. */
function concatBytes(parts) {
  const result = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/**
 * Build one continuous print job for a series of (different) labels.
 *
 * Yields one buffer per printed label so the caller can report progress or
 * stop between labels. Only the first buffer carries the initialisation, so
 * the buffers must be sent in order.
 *
 * Labels within the series are never fully cut apart: they are separated by
 * a half-cut, or not at all when `halfCut` is off. Labels that are too short
 * for the printer are extended with blank lines.
 *
 * @param {{ canvas: HTMLCanvasElement|OffscreenCanvas, copies: number }[]} labels
 * @param {object}  settings
 * @param {import("./media.js").Media} settings.media
 * @param {import("./media.js").MediaInfo} [settings.mediaInfo] - as reported
 *   by the printer
 * @param {boolean} [settings.halfCut] - insert a half-cut between labels
 * @param {boolean} [settings.chain] - keep chain mode open (no final full-cut)
 * @returns {Generator<Uint8Array>}
 */
export function* buildSeries(labels, settings) {
  const {
    media,
    mediaInfo = defaultMediaInfo(media),
    halfCut = false,
    chain = false,
  } = settings;
  const total = labels.reduce((sum, l) => sum + l.copies, 0);
  let printed = 0;

  for (const { canvas, copies } of labels) {
    const rasterLines = canvasToRasterLines(canvas, media.dots);
    while (rasterLines.length < MIN_RASTER_LINES)
      rasterLines.push(new Uint8Array(HEAD_DOTS / 8));

    for (let copy = 0; copy < copies; copy++) {
      const isFirst = printed === 0;
      const isLast = ++printed === total;
      const parts = [];

      // Initialisation (sent once per job): 100×0x00 + ESC @
      if (isFirst) parts.push(buildInvalidation());

      parts.push(buildRasterMode());
      if (isFirst) parts.push(buildNotificationsOn());
      parts.push(buildMediaCommand(mediaInfo, rasterLines.length));
      parts.push(buildAutoCutOff());
      parts.push(buildMarginCommand(MARGIN_DOTS));
      parts.push(buildNoCompression());
      parts.push(buildAdvancedMode(halfCut, isLast && !chain));
      for (const lineData of rasterLines) {
        parts.push(buildRasterLine(lineData));
      }
      parts.push(buildEject());

      yield concatBytes(parts);
    }
  }
}

// ─── Status / diagnostics ────────────────────────────────────────────────────

/** ESC i S — request printer status (printer replies with 32 bytes).
 *
 * Prefixed with 100 × 0x00 to flush any pending command bytes from the
 * printer’s receive buffer before the status query is sent.  This mirrors
 * the behaviour of ptouch-print’s ptouch_getstatus() and prevents a
 * partially-received prior command from corrupting the status response.
 */
export function buildStatusRequest() {
  // 100 × 0x00 (flush) + ESC i S
  const buf = new Uint8Array(103);
  // bytes 0-99 are already 0x00
  buf[100] = 0x1b; // ESC
  buf[101] = 0x69; // i
  buf[102] = 0x53; // S
  return buf;
}

/** Start of every status frame: head mark, size 32, "B" (Brother), series "0" */
export const STATUS_HEADER = [0x80, 0x20, 0x42, 0x30];

/** Size of a status frame in bytes */
export const STATUS_SIZE = 32;

/**
 * True for the answer to a status request. The printer also sends status
 * frames on its own, e.g. when it finishes printing or on errors.
 */
export function isStatusReply(frame) {
  return frame[18] === 0x00;
}

/** Notification types and phases of a status frame, see [1] section 3 */
const STATUS_TYPE = { printed: 0x01, error: 0x02, phaseChange: 0x06 };
const PHASE = { receiving: 0x00, printing: 0x01 };

/**
 * What a status frame says about the running print job.
 *
 * @param {Uint8Array} frame
 * @returns {"printed"|"error"|"printing"|"idle"|null} "printed" is sent once
 *   per label, "idle" when the printer returns to receiving data
 */
export function jobEvent(frame) {
  const type = frame[18];
  if (
    type === STATUS_TYPE.error ||
    blockingErrors(parseStatusResponse(frame)).length
  ) {
    return "error";
  }
  if (type === STATUS_TYPE.printed) return "printed";
  if (type === STATUS_TYPE.phaseChange) {
    if (frame[19] === PHASE.printing) return "printing";
    if (frame[19] === PHASE.receiving) return "idle";
  }
  return null;
}

/**
 * Errors that keep the printer from printing. A weak battery is only shown.
 *
 * @param {{ errors: string[] }} status
 * @returns {string[]}
 */
export function blockingErrors(status) {
  return status.errors.filter((name) => name !== "weak_batteries");
}

/** Media type of a cassette the printer cannot use */
const INCOMPATIBLE_MEDIA = 0xff;

/** Error flags as [status byte, mask, name]; texts are in the locale files */
const ERROR_FLAGS = [
  [8, 0x01, "no_media"],
  [8, 0x04, "cutter_jam"],
  [8, 0x08, "weak_batteries"],
  [8, 0x10, "in_use"],
  [8, 0x40, "high_voltage"],
  [9, 0x01, "wrong_media"],
  [9, 0x04, "communication"],
  [9, 0x08, "buffer_full"],
  [9, 0x10, "cover_open"],
  [9, 0x20, "overheating"],
  [9, 0x80, "system"],
];

/**
 * Decode the battery byte: 0x20–0x24 on battery, 0x30–0x34 with AC adapter,
 * 0x37 AC adapter without battery. Other models leave the byte at 0.
 *
 * @returns {{ level: number|null, ac: boolean }|null} level 0 (empty) to 4
 *   (full), null without battery
 */
function parseBattery(byte) {
  if (byte === 0x37) return { level: null, ac: true };
  const step = byte & 0x0f;
  const source = byte & 0xf0;
  if ((source !== 0x20 && source !== 0x30) || step > 4) return null;
  return { level: 4 - step, ac: source === 0x30 };
}

/** Byte as used for names in the locale files, e.g. "0x0a" */
const hex = (byte) => `0x${byte.toString(16).padStart(2, "0")}`;

/**
 * Decode a 32-byte status frame, see [1] section 3.
 *
 * @param {Uint8Array} bytes - a complete frame starting with STATUS_HEADER
 * @returns {{
 *   modelCode:   number,
 *   battery:     { level: number|null, ac: boolean }|null,
 *   tapeWidthMm: number,
 *   media:       import("./media.js").Media|null,
 *   mediaInfo:   import("./media.js").MediaInfo,
 *   mediaType:   string,
 *   tapeColor:   string,
 *   errors:      string[],
 * }}
 */
export function parseStatusResponse(bytes) {
  const errors = ERROR_FLAGS.filter(([i, mask]) => bytes[i] & mask).map(
    ([, , name]) => name,
  );
  if (bytes[11] === INCOMPATIBLE_MEDIA) errors.push("incompatible_media");

  return {
    modelCode: bytes[4],
    battery: parseBattery(bytes[6]),
    tapeWidthMm: bytes[10],
    media: reportedMedia(bytes[11], bytes[10]),
    mediaInfo: { code: bytes[11], width: bytes[10] },
    mediaType: hex(bytes[11]),
    tapeColor: hex(bytes[24]),
    errors,
  };
}

/**
 * Build a blank label of minimum length that is fed and fully cut.
 *
 * Can be used both to finalise a chain-print series and to do a standalone
 * cut at any time.
 *
 * @param {import("./media.js").MediaInfo} mediaInfo
 * @returns {Uint8Array}
 */
export function buildCutJob(mediaInfo) {
  const blankLine = buildRasterLine(new Uint8Array(16));
  return concatBytes([
    buildInvalidation(),
    buildRasterMode(),
    buildNotificationsOn(),
    buildMediaCommand(mediaInfo, MIN_RASTER_LINES),
    buildAutoCutOn(),
    buildMarginCommand(MARGIN_DOTS),
    buildNoCompression(),
    buildAdvancedMode(false, true),
    ...Array(MIN_RASTER_LINES).fill(blankLine),
    buildEject(),
  ]);
}
