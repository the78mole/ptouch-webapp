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
 *   3. ESC i z …              (print information, n9=0x02 on every label)
 *   4. ESC i M 0x00           (auto cut off, so labels are not cut apart)
 *   5. ESC i d n1 n2          (margin)
 *   6. M 0x00                 (no compression)
 *   7. ESC i K n              (bit 2: half cut, bit 3: feed + cut afterwards)
 *   8. G + len + data …       (raster lines, always 16 bytes each)
 *   9. 0x1A                   (print, always for this family)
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

/** Native print resolution in dots-per-inch */
export const PRINT_DPI = 180;

/** Blank margin before and after each label: 2 mm, the documented minimum */
export const MARGIN_DOTS = 14;

/**
 * Tape configurations keyed by width in mm.
 *
 * Dot counts from libptouch tape_info[] table (180 DPI).
 * The print head is always 128 dots wide; narrower tapes are centred.
 * The pixel offset is computed dynamically: offsetDots = (128 - dots) / 2.
 *
 * `dots` — printable dots for this tape width at 180 DPI
 */
export const TAPE_CONFIG = {
  24: { dots: 128 },
  18: { dots: 120 },
  12: { dots: 76 },
  9: { dots: 52 },
  6: { dots: 32 },
};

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
 * ESC i z — print information command (13 bytes), FLAG_USE_INFO_CMD.
 *
 * Format verified against ptouch_info_cmd() in libptouch.c:
 *   cmd[3..4] = 0x00 0x00  (PI flags, unused)
 *   cmd[5]    = tape width in mm
 *   cmd[6]    = 0x00 (label height, 0 = continuous)
 *   cmd[7..10]= raster line count (32-bit little-endian)
 *   cmd[11]   = 0x02  (required for FLAG_D460BT_MAGIC devices like PT-E560BT)
 *   cmd[12]   = 0x00
 *
 * @param {number} tapeMm      - tape width in mm
 * @param {number} rasterLines - total number of raster lines to follow
 */
export function buildMediaCommand(tapeMm, rasterLines) {
  return new Uint8Array([
    0x1b,
    0x69,
    0x7a,
    0x00,
    0x00, // PI flags (unused)
    tapeMm, // tape width in mm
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

/** Z command — empty raster line (advance tape by one dot, no ink) */
export function buildEmptyLine() {
  return new Uint8Array([0x5a]);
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
 * The print head is 128 dots wide; narrower tapes are centred:
 *   offsetDots = Math.floor((128 - tapeDots) / 2)
 *
 * @param {HTMLCanvasElement} canvas
 * @param {number} tapeMm - tape width in mm (must exist in TAPE_CONFIG)
 * @returns {Uint8Array[]}
 */
export function canvasToRasterLines(canvas, tapeMm) {
  const cfg = TAPE_CONFIG[tapeMm] ?? TAPE_CONFIG[24];
  const tapeDots = cfg.dots;
  const HEAD_BYTES = 16;
  const HEAD_DOTS = 128;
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
      const y = Math.min(Math.floor((dot / tapeDots) * height), height - 1);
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
 * a half-cut, or not at all when `halfCut` is off.
 *
 * @param {{ canvas: HTMLCanvasElement, copies: number }[]} labels
 * @param {object}  settings
 * @param {number}  settings.tapeMm  - tape width in mm (12 | 18 | 24)
 * @param {boolean} settings.halfCut - insert a half-cut between labels
 * @param {boolean} settings.chain   - keep chain mode open (no final full-cut)
 * @returns {Generator<Uint8Array>}
 */
export function* buildSeries(labels, settings) {
  const { tapeMm = 24, halfCut = false, chain = false } = settings;
  const total = labels.reduce((sum, l) => sum + l.copies, 0);
  let printed = 0;

  for (const { canvas, copies } of labels) {
    const rasterLines = canvasToRasterLines(canvas, tapeMm);

    for (let copy = 0; copy < copies; copy++) {
      const isFirst = printed === 0;
      const isLast = ++printed === total;
      const parts = [];

      // Initialisation (sent once per job): 100×0x00 + ESC @
      if (isFirst) parts.push(buildInvalidation());

      parts.push(buildRasterMode());
      parts.push(buildMediaCommand(tapeMm, rasterLines.length));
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

/**
 * Build a complete binary print-job buffer ready to send to the printer.
 *
 * @param {HTMLCanvasElement} canvas  - rendered label canvas
 * @param {object}  settings          - see buildSeries(), plus:
 * @param {number}  settings.copies   - number of copies to print
 * @returns {Uint8Array}
 */
export function buildPrintJob(canvas, settings) {
  const { copies = 1 } = settings;
  return concatBytes([...buildSeries([{ canvas, copies }], settings)]);
}

/**
 * Build a minimal "finalize series" buffer: just an eject command.
 * Send this after a chain-printing session to trigger the final full-cut.
 *
 * @returns {Uint8Array}
 */
export function buildFinalizeJob() {
  return buildEject();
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

const MEDIA_TYPE = {
  0x00: "No tape",
  0x01: "Laminated tape",
  0x03: "Non-laminated tape",
  0x04: "Fabric tape",
  0x11: "Heat-shrink 2:1",
  0x14: "Flexible ID tape",
  0x15: "Satin tape",
  0x16: "Self-laminating tape",
  0x17: "Heat-shrink 3:1",
  0xff: "Incompatible tape",
};

const TAPE_COLOR = {
  0x01: "White",
  0x02: "Other",
  0x03: "Clear",
  0x04: "Red",
  0x05: "Blue",
  0x06: "Yellow",
  0x07: "Green",
  0x08: "Black",
  0x09: "Clear (white text)",
  0x20: "Matte white",
  0x21: "Matte clear",
  0x22: "Matte silver",
  0x23: "Satin gold",
  0x24: "Satin silver",
  0x30: "Blue (D)",
  0x31: "Red (D)",
  0x40: "Fluorescent orange",
  0x41: "Fluorescent yellow",
  0x50: "Berry pink",
  0x51: "Light gray",
  0x52: "Lime green",
  0x60: "Yellow (F)",
  0x61: "Pink (F)",
  0x62: "Blue (F)",
  0x70: "White (heat-shrink tube)",
  0x90: "White (Flex. ID)",
  0x91: "Yellow (Flex. ID)",
  0xf0: "Cleaning",
  0xf1: "Stencil",
  0xff: "Incompatible",
};

/** Error flags as [status byte, mask, description] */
const ERROR_FLAGS = [
  [8, 0x01, "No media"],
  [8, 0x04, "Cutter jam"],
  [8, 0x08, "Weak batteries"],
  [8, 0x10, "Printer in use"],
  [8, 0x40, "High-voltage adapter"],
  [9, 0x01, "Wrong media"],
  [9, 0x04, "Communication error"],
  [9, 0x08, "Communication buffer full"],
  [9, 0x10, "Cover open"],
  [9, 0x20, "Overheating"],
  [9, 0x80, "System error"],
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

const hex = (byte) => `0x${byte.toString(16).padStart(2, "0")}`;

/**
 * Decode a 32-byte status frame, see [1] section 3.
 *
 * @param {Uint8Array} bytes - a complete frame starting with STATUS_HEADER
 * @returns {{
 *   modelCode:   number,
 *   battery:     { level: number|null, ac: boolean }|null,
 *   tapeWidthMm: number,
 *   mediaType:   string,
 *   tapeColor:   string,
 *   errors:      string[],
 * }}
 */
export function parseStatusResponse(bytes) {
  return {
    modelCode: bytes[4],
    battery: parseBattery(bytes[6]),
    tapeWidthMm: bytes[10],
    mediaType: MEDIA_TYPE[bytes[11]] ?? `Unknown (${hex(bytes[11])})`,
    tapeColor: TAPE_COLOR[bytes[24]] ?? `Unknown (${hex(bytes[24])})`,
    errors: ERROR_FLAGS.filter(([i, mask]) => bytes[i] & mask).map(
      ([, , text]) => text,
    ),
  };
}

/**
 * Build a minimal blank print job that performs feed + full cut without
 * printing anything.
 *
 * Sequence: reset → raster mode → media (1 blank line) → margin →
 * 0x1A (eject/cut).  No ESC i K is sent, so the printer does a full cut.
 *
 * Can be used both to finalise a chain-print series and to do a standalone
 * cut at any time.  The tape-width parameter is needed for the media command;
 * pass the currently selected width from the UI.
 *
 * @param {number} [tapeMm=24] - tape width in mm (must exist in TAPE_CONFIG)
 * @returns {Uint8Array}
 */
export function buildCutJob(tapeMm = 24) {
  const parts = [
    buildInvalidation(), // 100×0x00 + ESC @ — reset state
    buildRasterMode(), // 1B 69 61 01
    buildMediaCommand(tapeMm, 1), // 1 blank raster line — printer must see data before eject
    buildMarginCommand(1),
    buildNoCompression(),
    // no ESC i K → full cut (device default)
    buildEmptyLine(), // Z — one blank dot-line (≈ 0.14 mm tape advance)
    buildEject(), // 0x1A — feed + cut
  ];
  return concatBytes(parts);
}
