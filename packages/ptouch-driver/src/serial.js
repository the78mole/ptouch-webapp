/**
 * serial.js — Connection manager for Brother P-touch printers
 *
 * Sends print data in chunks, collects the status frames of the printer and
 * notices when the connection breaks or the printer stops accepting data. The
 * byte streams themselves (Web Serial, WebUSB) are in transport.js.
 */

import { openSerial, openUsb } from "./transport.js";

/** Received bytes to keep; more is only sent by a malfunctioning device. */
const MAX_RECEIVED = 4096;

/**
 * How long the printer may refuse a single chunk. It takes in data only as
 * fast as it prints, so the limit applies per chunk, not per job.
 */
const WRITE_TIMEOUT_MS = 20_000;

/** The connection broke while it was in use. */
export class ConnectionLostError extends Error {
  constructor() {
    super("The connection to the printer was lost.");
  }
}

/** The printer does not accept data any more. */
export class WriteTimeoutError extends Error {
  constructor() {
    super("The printer does not accept data.");
  }
}

/** Resolves with `promise`, or rejects with `error` after `ms`. */
function withTimeout(promise, ms, error) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(error), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export class SerialManager {
  /** @type {import("./transport.js").Transport|null} */
  #transport = null;
  #log = null;
  /** Received bytes that were not read yet */
  #received = [];
  /** Wakes up readFrame() when there is new data or the connection ended */
  #wake = () => {};

  /** @type {((status: 'connected'|'disconnected') => void)|null} */
  onStatusChange = null;

  isConnected() {
    return this.#transport !== null;
  }

  /** @returns {string|null} */
  get deviceName() {
    return this.#transport?.name ?? null;
  }

  /** USB product ID, or null for Bluetooth and other serial ports. */
  get usbProductId() {
    return this.#transport?.usbProductId ?? null;
  }

  /**
   * Let the user pick a printer, then connect to it.
   *
   * MUST be called from a user-activation context (click handler etc.).
   *
   * @param {"serial"|"usb"} kind - "serial" includes Bluetooth
   * @returns {Promise<string>} Resolves with a port description on success.
   * @throws If the API is unavailable or the user cancels the picker.
   */
  async connect(kind = "serial") {
    this.#received = [];
    let ended = false;
    let transport = null;

    transport = await (kind === "usb" ? openUsb : openSerial)({
      onData: (data) => {
        for (const byte of data) this.#received.push(byte);
        if (this.#received.length > MAX_RECEIVED)
          this.#received.splice(0, this.#received.length - MAX_RECEIVED);
        this.#wake();
      },
      onEnd: () => {
        ended = true;
        if (transport) this.#drop(transport);
      },
    });
    if (ended) {
      await transport.close();
      throw new ConnectionLostError();
    }

    this.#transport = transport;
    this.#notifyStatus("connected");
    return transport.name;
  }

  /**
   * Attach an optional logger callback (receives level + ...args).
   * Called by app.js to forward messages to the UI log panel.
   *
   * @param {(level: string, ...args: string[]) => void} fn
   */
  setLogger(fn) {
    this.#log = fn;
  }

  async disconnect() {
    if (this.#transport) await this.#drop(this.#transport);
  }

  /**
   * Send a buffer to the printer in chunks.
   *
   * @param {Uint8Array} data
   * @throws {ConnectionLostError|WriteTimeoutError}
   */
  async sendData(data) {
    const transport = this.#transport;
    if (!transport) throw new ConnectionLostError();

    const { chunkSize, chunkDelayMs } = transport;
    for (let offset = 0; offset < data.length; offset += chunkSize) {
      if (offset > 0 && chunkDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
      }
      try {
        await withTimeout(
          transport.write(data.slice(offset, offset + chunkSize)),
          WRITE_TIMEOUT_MS,
          new WriteTimeoutError(),
        );
      } catch (err) {
        if (err instanceof WriteTimeoutError) throw err;
        this.#log?.("error", "Write failed:", err.message);
        await this.#drop(transport);
        throw new ConnectionLostError();
      }
    }
  }

  /**
   * After a WriteTimeoutError: drop what the printer did not take and reset
   * it, so that it does not wait for the rest of the job. Disconnects if that
   * is not possible.
   *
   * @param {Uint8Array} resetCommand
   */
  async recover(resetCommand) {
    const transport = this.#transport;
    if (!transport) return;
    try {
      const writable = await withTimeout(
        transport.abortWrite(),
        3000,
        new WriteTimeoutError(),
      );
      if (!writable) throw new WriteTimeoutError();
      await withTimeout(
        transport.write(resetCommand),
        3000,
        new WriteTimeoutError(),
      );
      this.#log?.("info", "Printer was reset.");
    } catch {
      await this.#drop(transport);
    }
  }

  /** Forget everything received so far. */
  discardInput() {
    this.#received = [];
  }

  /**
   * Wait for a fixed-size frame from the printer. Bytes in front of the frame
   * and frames that are not accepted (e.g. older notifications) are skipped.
   *
   * @param {number[]} header - bytes every frame starts with
   * @param {number} size - frame length including the header
   * @param {(frame: Uint8Array) => boolean} [accept]
   * @param {number} [timeoutMs=3000] - 0 returns only what is already there
   * @returns {Promise<Uint8Array|null>} null if there was no frame in time
   * @throws {ConnectionLostError}
   */
  async readFrame(header, size, accept = () => true, timeoutMs = 3000) {
    const transport = this.#transport;
    const end = Date.now() + timeoutMs;

    for (;;) {
      for (let frame; (frame = this.#takeFrame(header, size)); ) {
        if (accept(frame)) return frame;
      }
      if (!transport || this.#transport !== transport) {
        throw new ConnectionLostError();
      }
      const remaining = end - Date.now();
      if (remaining <= 0) return null;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  // ─── Private helpers ──────────────────────────────────────────

  /** Remove the next complete frame from the received bytes. */
  #takeFrame(header, size) {
    const start = this.#received.findIndex((_, i) =>
      header.every((byte, k) => this.#received[i + k] === byte),
    );
    if (start === -1) {
      // Keep the tail, which may be the start of a header.
      this.#received = this.#received.slice(-(header.length - 1));
      return null;
    }
    this.#received.splice(0, start);
    if (this.#received.length < size) return null;
    return Uint8Array.from(this.#received.splice(0, size));
  }

  /** Close a transport and report the disconnect, once. */
  async #drop(transport) {
    if (this.#transport !== transport) return;
    this.#transport = null;
    this.#wake();
    // A hanging device may never confirm that it is closed.
    await withTimeout(transport.close(), 3000, null).catch(() => {});
    this.#notifyStatus("disconnected");
  }

  #notifyStatus(status) {
    this.onStatusChange?.(status);
  }
}
