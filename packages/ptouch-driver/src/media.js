/**
 * media.js — Tapes and heat-shrink tubes for the 128-dot print head
 *
 * The width alone does not identify a medium: 9 mm exists as TZe tape and as
 * HSe 3:1 tube, with different print areas.
 */

/**
 * @typedef {"tze"|"hse2"|"hse3"} MediaKind - TZe tape, HSe heat-shrink tube
 *   with a shrink ratio of 2:1 or 3:1
 */

/**
 * @typedef {object} Media
 * @property {string} id - e.g. "tze-3.5"
 * @property {MediaKind} kind
 * @property {number} width - nominal width in mm
 * @property {number} dots - print area across the tape, at 180 dpi; it is
 *   centred on the print head
 */

/** Print areas in dots by width in mm @type {Record<MediaKind, [number, number][]>} */
const PRINT_AREAS = {
  // Brother raster command reference PT-E310BT / E510 / E560BT, section 2.3
  tze: [
    [3.5, 24],
    [6, 32],
    [9, 50],
    [12, 70],
    [18, 112],
    [24, 128],
  ],
  hse2: [
    [5.8, 28],
    [8.8, 48],
    [11.7, 66],
    [17.7, 106],
    [23.6, 128],
  ],
  // Guide values derived from the width of the tube, as in EMoleCAD. The
  // reference above lists 20, 44, 50 and 120 dots instead.
  hse3: [
    [5.2, 26],
    [9, 50],
    [11.2, 64],
    [21, 112],
  ],
};

/** All known media @type {Media[]} */
export const MEDIA = Object.entries(PRINT_AREAS).flatMap(([kind, areas]) =>
  areas.map(([width, dots]) => ({
    id: `${kind}-${width}`,
    kind: /** @type {MediaKind} */ (kind),
    width,
    dots,
  })),
);

/**
 * Print areas of the TZe tapes by width in mm.
 *
 * @type {Record<number, { dots: number }>}
 */
export const TAPE_CONFIG = Object.fromEntries(
  PRINT_AREAS.tze.map(([width, dots]) => [width, { dots }]),
);

/** Media type to print with if the printer did not report one */
const DEFAULT_CODE = { tze: 0x01, hse2: 0x11, hse3: 0x17 };

/**
 * Kind of medium by the media type in the status (byte 11). All these TZe
 * tapes have the same print areas.
 *
 * @type {Record<number, MediaKind>}
 */
const KIND_BY_CODE = {
  0x01: "tze", // laminated
  0x03: "tze", // non-laminated
  0x04: "tze", // fabric
  0x14: "tze", // flexible ID
  0x15: "tze", // satin
  0x11: "hse2",
  0x17: "hse3",
};

/**
 * The medium of a kind whose width is closest.
 *
 * @param {MediaKind} kind
 * @param {number} width - in mm
 * @returns {Media}
 */
export function findMedia(kind, width) {
  return MEDIA.filter((m) => m.kind === kind).reduce((a, b) =>
    Math.abs(b.width - width) < Math.abs(a.width - width) ? b : a,
  );
}

/**
 * The medium the printer reports in its status.
 *
 * @param {number} code - media type, byte 11
 * @param {number} width - byte 10, in whole mm, e.g. 5 for 5.2 mm
 * @returns {Media|null} null if there is none or its type is not known
 */
export function reportedMedia(code, width) {
  const kind = KIND_BY_CODE[code];
  if (!kind || !width) return null;
  // Brother's reference gives the width of the 11.2 mm tube as 11h instead of
  // 11. No 3:1 tube is 17 mm wide, so both can only mean this one.
  if (kind === "hse3" && width === 0x11) return findMedia(kind, 11.2);
  return findMedia(kind, width);
}

/** @param {Media} media */
export const isTube = (media) => media.kind !== "tze";

/**
 * What to tell the printer about the medium in a job.
 *
 * @typedef {{ code: number, width: number }} MediaInfo - `width` in whole mm
 *
 * @param {Media} media
 * @returns {MediaInfo}
 */
export const defaultMediaInfo = ({ kind, width }) => ({
  code: DEFAULT_CODE[kind],
  width: Math.round(width),
});
