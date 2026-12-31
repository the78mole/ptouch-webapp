/**
 * printer.js — A connected printer: status, checks, print and cut jobs
 */

import { SerialManager, WriteTimeoutError } from "./serial.js";
import { defaultMediaInfo, findMedia, isTube } from "./media.js";
import { findModel, supportsMedia } from "./printers.js";
import {
  STATUS_HEADER,
  STATUS_SIZE,
  blockingErrors,
  buildCutJob,
  buildInvalidation,
  buildSeries,
  buildStatusRequest,
  dotsToMm,
  isStatusReply,
  jobEvent,
  parseStatusResponse,
  tapeLength,
} from "./protocol.js";

/**
 * The printer cannot do the job. `details` depends on the code:
 *
 * - `incompatible`: `{ model }`, the print head differs
 * - `printer_errors`: `{ errors }`, names as in PrinterStatus
 * - `unsupported_media`: `{ model, selectedMedia }`, the model cannot use it
 * - `wrong_tape`: `{ loaded, selected, loadedMedia, selectedMedia }`, widths in
 *   mm and the media; `loadedMedia` is null if its type is not known
 * - `no_response`: none
 */
export class PrinterError extends Error {
  /**
   * @param {"incompatible"|"printer_errors"|"unsupported_media"|"wrong_tape"|"no_response"} code
   * @param {{
   *   model?: string,
   *   errors?: string[],
   *   loaded?: number,
   *   selected?: number,
   *   loadedMedia?: import("./media.js").Media|null,
   *   selectedMedia?: import("./media.js").Media,
   * }} [details]
   */
  constructor(code, details = {}) {
    super(`${code} ${JSON.stringify(details)}`);
    /** @type {"incompatible"|"printer_errors"|"unsupported_media"|"wrong_tape"|"no_response"} */
    this.code = code;
    this.details = details;
  }
}

/** Hex dump for the log, 16 bytes per line. */
const hexDump = (bytes) =>
  Array.from(bytes)
    .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
    .reduce((acc, h, i) => acc + h + (i % 16 === 15 ? "\n" : " "), "")
    .trimEnd();

/** @typedef {ReturnType<typeof parseStatusResponse>} PrinterStatus */

/**
 * @typedef {object} Label
 * @property {HTMLCanvasElement|OffscreenCanvas} canvas - see
 *   canvasToRasterLines() for its size
 * @property {number} copies
 */

export class PTouchPrinter {
  #serial = new SerialManager();
  #log = (_level, ..._args) => {};

  /** @type {import("./printers.js").PrinterModel|null} null if not known */
  model = null;

  /** @type {PrinterStatus|null} the last status, null if it never answered */
  status = null;

  /** @type {((status: "connected"|"disconnected") => void)|null} */
  onStatusChange = null;

  /** Called when `model` or `status` were read again. @type {(() => void)|null} */
  onUpdate = null;

  constructor() {
    this.#serial.onStatusChange = (status) => {
      if (status === "disconnected") this.#forget();
      this.onStatusChange?.(status);
    };
  }

  /** @param {(level: "info"|"ok"|"warn"|"error", ...args: string[]) => void} fn */
  setLogger(fn) {
    this.#log = fn;
    this.#serial.setLogger(fn);
  }

  isConnected() {
    return this.#serial.isConnected();
  }

  /** Name of the port or USB device, null if not connected. */
  get deviceName() {
    return this.#serial.deviceName;
  }

  /**
   * Let the user pick a printer, then connect to it. Must be called from a
   * click handler. Call query() afterwards to find out what it is.
   *
   * @param {"serial"|"usb"} kind - "serial" includes Bluetooth
   * @returns {Promise<string>} the device name
   * @throws {DOMException} NotFoundError if the user cancels
   * @throws {import("./transport.js").PortOpenError}
   */
  async connect(kind) {
    this.#forget();
    const name = await this.#serial.connect(kind);
    this.model = findModel(null, this.#serial.usbProductId);
    return name;
  }

  disconnect() {
    return this.#serial.disconnect();
  }

  /**
   * Read model, battery, tape and errors.
   *
   * @returns {Promise<PrinterStatus>}
   * @throws {PrinterError|import("./serial.js").ConnectionLostError|WriteTimeoutError}
   */
  async query() {
    this.#log("info", "Sending status request (ESC i S)…");
    this.#serial.discardInput();
    await this.#serial.sendData(buildStatusRequest());
    const response = await this.#serial.readFrame(
      STATUS_HEADER,
      STATUS_SIZE,
      isStatusReply,
    );
    if (!response) throw new PrinterError("no_response");

    this.#log("info", `Status response (32 bytes):\n${hexDump(response)}`);
    this.status = parseStatusResponse(response);
    this.model = findModel(this.status.modelCode, this.#serial.usbProductId);
    this.onUpdate?.();
    return this.status;
  }

  /**
   * Print labels as one strip.
   *
   * Asks the printer first whether it is ready and has the right medium loaded.
   *
   * @param {Label[]} labels
   * @param {object} settings
   * @param {import("./media.js").Media} [settings.media] - one of MEDIA
   * @param {number} [settings.tapeMm] - width of a TZe tape, instead of `media`
   * @param {boolean} [settings.halfCut] - half cut between the labels; ignored
   *   for heat-shrink tubes, which cannot be half cut
   * @param {boolean} [settings.chain] - do not cut the strip off at the end
   * @param {(sent: number, total: number) => void} [settings.onProgress] -
   *   called before each label and once all are sent
   * @param {() => boolean} [settings.shouldStop] - checked before each label;
   *   once all are sent, it only ends the waiting for the confirmation
   * @returns {Promise<{ sent: number, total: number, confirmed: boolean }>}
   *   `sent` is below `total` if stopped, `confirmed` whether the printer
   *   reported that everything sent is done
   * @throws {PrinterError|import("./serial.js").ConnectionLostError|WriteTimeoutError}
   */
  async print(labels, settings) {
    const {
      tapeMm,
      media = findMedia("tze", tapeMm),
      chain = false,
      onProgress = () => {},
      shouldStop = () => false,
    } = settings;
    const lengths = labels.flatMap(({ canvas, copies }) =>
      Array(copies).fill(dotsToMm(tapeLength(canvas.width))),
    );
    const total = lengths.length;

    await this.#checkReady(media);
    const mediaInfo = this.#mediaInfo(media);
    this.#log("info", `Sending ${total} label(s), ${media.id}`);
    const job = new JobMonitor(this.#serial, this.#log);
    let sent = 0;
    for (const buffer of buildSeries(labels, {
      media,
      mediaInfo,
      halfCut: settings.halfCut && !isTube(media),
      chain,
    })) {
      if (shouldStop()) break;
      // The first bytes help verify the command sequence.
      if (sent === 0) {
        const start = hexDump(buffer.slice(0, 64));
        this.#log("info", `Job header (first 64 bytes):\n${start}`);
      }
      onProgress(sent, total);
      await job.send(buffer, lengths[sent]);
      sent++;
      this.#log("info", `Label ${sent}/${total} sent (${buffer.length} bytes)`);
    }

    if (sent < total) {
      this.#log("warn", `Stopped after ${sent}/${total} labels.`);
      if (sent === 0) return { sent, total, confirmed: true };
      // The last label sent expects a successor, so cut the strip off
      // explicitly. Not before it is printed: the cut job starts with a reset.
      let confirmed = await job.finish();
      if (!confirmed)
        this.#log("warn", "Labels not confirmed, strip was not cut.");
      else if (!chain) confirmed = await this.#sendCut(mediaInfo);
      return { sent, total, confirmed };
    }

    onProgress(sent, total);
    return { sent, total, confirmed: await job.finish(shouldStop) };
  }

  /**
   * Feed the tape and cut it.
   *
   * @param {import("./media.js").Media|number} media - or the width of a TZe
   *   tape; used if the printer does not report what is loaded
   * @returns {Promise<boolean>} whether the printer confirmed it
   * @throws {PrinterError|import("./serial.js").ConnectionLostError|WriteTimeoutError}
   */
  async cut(media) {
    await this.#checkReady(null);
    return this.#sendCut(
      this.#mediaInfo(
        typeof media === "number" ? findMedia("tze", media) : media,
      ),
    );
  }

  // ─── Private helpers ──────────────────────────────────────────

  #forget() {
    this.model = null;
    this.status = null;
  }

  /**
   * Ask the printer whether it is ready and has the right medium loaded. A
   * printer that has never answered since connecting is given the benefit of
   * the doubt, but not for tubes: only some models can print them.
   *
   * @param {import("./media.js").Media|null} media - null for any
   * @throws if the job must not be sent
   */
  async #checkReady(media) {
    this.#checkModel(media);
    let status;
    try {
      status = await this.query();
    } catch (err) {
      // After a first answer, silence means that something is wrong.
      if (!(err instanceof PrinterError) || this.status) throw err;
      if (media && isTube(media)) throw err;
      this.#log("warn", "Tape was not checked: the printer did not answer.");
      return;
    }
    this.#checkModel(media);

    const errors = blockingErrors(status);
    if (!errors.length && !status.tapeWidthMm) errors.push("no_media");
    if (errors.length) throw new PrinterError("printer_errors", { errors });
    if (media && status.media?.id !== media.id) {
      throw new PrinterError("wrong_tape", {
        loaded: status.media?.width ?? status.tapeWidthMm,
        selected: media.width,
        loadedMedia: status.media,
        selectedMedia: media,
      });
    }
  }

  /** @param {import("./media.js").Media|null} media */
  #checkModel(media) {
    if (!this.model) return;
    const model = this.model.name;
    if (this.model.support === "incompatible")
      throw new PrinterError("incompatible", { model });
    if (media && !supportsMedia(this.model, media))
      throw new PrinterError("unsupported_media", {
        model,
        selectedMedia: media,
      });
  }

  /**
   * What the printer reported as loaded, or else the usual type of the medium.
   *
   * @param {import("./media.js").Media} media
   */
  #mediaInfo(media) {
    return this.status?.tapeWidthMm
      ? this.status.mediaInfo
      : defaultMediaInfo(media);
  }

  /** @param {import("./media.js").MediaInfo} mediaInfo */
  async #sendCut(mediaInfo) {
    this.#log("info", `Sending cut command (${mediaInfo.width} mm)…`);
    const job = new JobMonitor(this.#serial, this.#log);
    await job.send(buildCutJob(mediaInfo), 0);
    return job.finish();
  }
}

/** Follows the notifications of the printer during a job. */
class JobMonitor {
  #serial;
  #log;
  #sent = 0;
  #printed = 0;
  #started = false;
  #idleSince = 0;
  #lengthMm = 0;

  constructor(serial, log) {
    this.#serial = serial;
    this.#log = log;
  }

  /** Send one label; reports errors of the labels before it. */
  async send(buffer, lengthMm) {
    try {
      await this.#serial.sendData(buffer);
    } catch (err) {
      if (err instanceof WriteTimeoutError) {
        // The printer may have said why it stopped, e.g. an open cover.
        try {
          await this.#readEvents();
        } finally {
          await this.#serial.recover(buildInvalidation());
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
    const frame = await this.#serial.readFrame(
      STATUS_HEADER,
      STATUS_SIZE,
      undefined,
      timeoutMs,
    );
    if (!frame) return false;

    const event = jobEvent(frame);
    this.#log("info", `Printer event: ${event ?? `type ${frame[18]}`}`);
    if (event === "error") {
      const { errors } = parseStatusResponse(frame);
      throw new PrinterError("printer_errors", {
        errors: errors.length ? errors : ["system"],
      });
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
