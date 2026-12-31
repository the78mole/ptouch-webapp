/**
 * ptouch-driver — Print on Brother P-touch label printers from the browser
 *
 * No dependencies, no user interface and no texts for users: problems are
 * thrown as errors with a code. See README.md for an example.
 */

/**
 * @typedef {import("./printer.js").Label} Label
 * @typedef {import("./printer.js").PrinterStatus} PrinterStatus
 * @typedef {import("./printers.js").PrinterModel} PrinterModel
 * @typedef {import("./media.js").Media} Media
 * @typedef {import("./media.js").MediaKind} MediaKind
 */

export { PTouchPrinter, PrinterError } from "./printer.js";
export { ConnectionLostError, WriteTimeoutError } from "./serial.js";
export { PortOpenError } from "./transport.js";
export { MEDIA, TAPE_CONFIG, findMedia, isTube } from "./media.js";
export { supportsMedia } from "./printers.js";
export { dotsToMm, tapeLength } from "./protocol.js";
