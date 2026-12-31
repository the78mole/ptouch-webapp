/**
 * printers.js — What the known P-touch models can do
 *
 * Sources: Brother raster command references
 *   [E5] PT-E310BT / E510 / E560BT   docp100901/cv_pte3e5_eng_raster_100.pdf
 *   [E7] PT-E550W / P750W / P710BT   docp100064/cv_pte550wp750wp710bt_eng_raster_102.pdf
 *   [P9] PT-P900 / P900W / P950NW / P910BT  docp100407/cv_ptp900_eng_raster_102.pdf
 * (below https://download.brother.com/welcome/), product pages for the cutters
 * of the PT-D series, and the libptouch device table for USB product IDs.
 *
 * Heat-shrink tubes, by the specifications in Brother's manuals:
 *   PT-E310BT / E510 / E560BT: 2:1 and 3:1, only up to 17.7 and 11.2 mm on the
 *     E310BT (https://support.brother.com/g/s/es/htmldoc/ptouch/e310bt/usen/)
 *   PT-E550W / P750W: 2:1. For 3:1, Brother names both on the product page of
 *     the HSe-211E (https://www.brother.ca/en/p/HSE211E); [E7] lists the sizes.
 *   PT-D410 / D460BT / D610BT / P710BT: only TZe tapes are listed
 */

/**
 * @typedef {object} PrinterModel
 * @property {string} name
 * @property {number[]} codes - model codes in the status response
 * @property {number[]} usb - USB product IDs
 * @property {boolean} halfCut - can cut the tape without its backing
 * @property {boolean} autoCut - has a motorised cutter
 * @property {{ hse2: number, hse3: number }} [tubes] - widest HSe heat-shrink
 *   tube in mm by shrink ratio, 2:1 and 3:1; missing if Brother does not list
 *   tubes for the model
 * @property {"tested"|"expected"|"incompatible"} support - whether this app's
 *   commands work: confirmed on hardware / should by documentation or
 *   libptouch / no, the print head differs
 */

/** @type {PrinterModel[]} */
const MODELS = [
  // [E5], same command set
  {
    name: "PT-E560BT",
    codes: [0x7f],
    usb: [0x2203],
    halfCut: true,
    autoCut: true,
    tubes: { hse2: 23.6, hse3: 21 },
    support: "tested",
  },
  {
    name: "PT-E510",
    codes: [0x7e],
    usb: [],
    halfCut: true,
    autoCut: true,
    tubes: { hse2: 23.6, hse3: 21 },
    support: "expected",
  },
  {
    name: "PT-E310BT",
    codes: [0x7d],
    usb: [0x2201],
    halfCut: false,
    autoCut: false,
    tubes: { hse2: 17.7, hse3: 11.2 },
    support: "expected",
  },
  // Same command family according to libptouch; model codes undocumented
  {
    name: "PT-D410",
    codes: [],
    usb: [0x20df],
    halfCut: false,
    autoCut: false,
    support: "expected",
  },
  {
    name: "PT-D460BT",
    codes: [],
    usb: [0x20e0],
    halfCut: false,
    autoCut: false,
    support: "expected",
  },
  {
    name: "PT-D610BT",
    codes: [],
    usb: [0x20e1],
    halfCut: false,
    autoCut: true,
    support: "expected",
  },
  // [E7], same print head, but pages of a job are ended differently
  {
    name: "PT-E550W",
    codes: [0x66],
    usb: [0x2060],
    halfCut: true,
    autoCut: true,
    tubes: { hse2: 23.6, hse3: 21 },
    support: "expected",
  },
  {
    name: "PT-P750W",
    codes: [0x68],
    usb: [0x2062],
    halfCut: true,
    autoCut: true,
    tubes: { hse2: 23.6, hse3: 21 },
    support: "expected",
  },
  {
    name: "PT-P710BT",
    codes: [], // not in [E7],
    usb: [0x20af],
    halfCut: false,
    autoCut: true,
    support: "expected",
  },
  // [P9], 360 dpi and 560 instead of 128 dots
  {
    name: "PT-P900 series",
    codes: [0x71, 0x69, 0x6f, 0x70, 0x78],
    usb: [0x2085, 0x2086, 0x20c7],
    halfCut: true,
    autoCut: true,
    support: "incompatible",
  },
];

/**
 * Identify the printer by its status response, or else by its USB ID.
 *
 * @param {number|null|undefined} modelCode
 * @param {number|null|undefined} usbProductId
 * @returns {PrinterModel|null} null if the model is not known
 */
export function findModel(modelCode, usbProductId) {
  return (
    MODELS.find((m) => m.codes.includes(modelCode)) ??
    MODELS.find((m) => m.usb.includes(usbProductId)) ??
    null
  );
}

/**
 * Whether Brother lists the medium for the model. Tapes are not checked.
 *
 * @param {PrinterModel} model
 * @param {import("./media.js").Media} media
 * @returns {boolean}
 */
export function supportsMedia(model, media) {
  if (media.kind === "tze") return true;
  return media.width <= (model.tubes?.[media.kind] ?? 0);
}
