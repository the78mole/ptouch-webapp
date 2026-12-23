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
 */

export { PTouchPrinter, PrinterError } from "./printer.js";
export { ConnectionLostError, WriteTimeoutError } from "./serial.js";
export { PortOpenError } from "./transport.js";
export { TAPE_CONFIG, dotsToMm, tapeLength } from "./protocol.js";
