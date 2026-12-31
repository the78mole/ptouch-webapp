/**
 * transport.js — Byte streams to the printer
 *
 * - Serial: Web Serial, for Bluetooth Classic (SPP) and serial ports
 * - USB:    WebUSB, bulk endpoints of the printer class interface. The printer
 *           is not a serial device on USB, so Web Serial does not list it.
 *
 * Both carry the same raster commands and share this interface:
 *
 * @typedef {object} Transport
 * @property {string} name
 * @property {number|null} usbProductId
 * @property {number} chunkSize - maximum bytes per write() call
 * @property {number} chunkDelayMs - pause between two write() calls
 * @property {(data: Uint8Array) => Promise<void>} write
 * @property {() => Promise<boolean>} abortWrite - give up a write that hangs;
 *   false if the transport cannot be written to afterwards
 * @property {() => Promise<void>} close
 *
 * @typedef {object} TransportEvents
 * @property {(data: Uint8Array) => void} onData
 * @property {() => void} onEnd - the connection broke (not called after close())
 */

const BROTHER_VENDOR_ID = 0x04f9;
const USB_CLASS_PRINTER = 7;

/** The selected device could not be opened, e.g. because the printer is off. */
export class PortOpenError extends Error {
  /**
   * @param {"serial"|"usb"} kind
   * @param {Error} cause
   */
  constructor(kind, cause) {
    super(cause.message, { cause });
    this.kind = kind;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Let the user pick a serial port and open it. Must be called from a click
 * handler, because the browser requires a user gesture.
 *
 * @param {TransportEvents} events
 * @returns {Promise<Transport>}
 */
export async function openSerial({ onData, onEnd }) {
  if (!navigator.serial) {
    throw new Error(
      "Web Serial API is not supported in this browser. " +
        "Use Chrome 89+, Edge 89+, or Opera 75+ over HTTPS or localhost.",
    );
  }

  // No filters — also lists paired Bluetooth printers (SPP).
  const port = await navigator.serial.requestPort();
  try {
    // The baud rate is required by the API but ignored by virtual ports.
    await port.open({ baudRate: 115200 });
  } catch (err) {
    throw new PortOpenError("serial", err);
  }

  let closing = false;
  let reader = null;
  let writer = port.writable.getWriter();

  const reading = (async () => {
    // After a non-fatal error the port provides a new stream; after the
    // connection is lost, `readable` is null.
    while (!closing && port.readable) {
      reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value.length) onData(value);
        }
      } catch {
        await sleep(20);
      } finally {
        reader.releaseLock();
      }
    }
    if (!closing) onEnd();
  })();

  const { usbVendorId, usbProductId } = port.getInfo();
  const hex = (id) => id.toString(16).toUpperCase().padStart(4, "0");

  return {
    name:
      usbVendorId != null
        ? `USB ${hex(usbVendorId)}:${hex(usbProductId)}`
        : "Serial Port",
    usbProductId: usbProductId ?? null,
    chunkSize: 512,
    chunkDelayMs: 10,
    write: (data) => writer.write(data),
    async abortWrite() {
      await writer.abort().catch(() => {});
      writer.releaseLock();
      if (!port.writable) return false;
      writer = port.writable.getWriter();
      return true;
    },
    async close() {
      closing = true;
      await reader.cancel().catch(() => {});
      await reading;
      // Also discards data that the printer does not accept, which would
      // otherwise keep close() waiting.
      await writer.abort().catch(() => {});
      writer.releaseLock();
      await port.close().catch(() => {});
    },
  };
}

/**
 * Let the user pick a Brother USB printer and open it. Must be called from a
 * click handler, because the browser requires a user gesture.
 *
 * @param {TransportEvents} events
 * @returns {Promise<Transport>}
 */
export async function openUsb({ onData, onEnd }) {
  if (!navigator.usb) {
    throw new Error("WebUSB is not supported in this browser.");
  }

  const device = await navigator.usb.requestDevice({
    filters: [{ vendorId: BROTHER_VENDOR_ID }],
  });

  let endpointIn;
  let endpointOut;
  try {
    await device.open();
    if (!device.configuration) await device.selectConfiguration(1);

    const isPrinter = (alt) => alt.interfaceClass === USB_CLASS_PRINTER;
    const intf = device.configuration.interfaces.find((i) =>
      i.alternates.some(isPrinter),
    );
    if (!intf) throw new Error("The device has no printer interface.");
    await device.claimInterface(intf.interfaceNumber);

    const alt = intf.alternates.find(isPrinter);
    if (alt.alternateSetting !== intf.alternate.alternateSetting) {
      await device.selectAlternateInterface(
        intf.interfaceNumber,
        alt.alternateSetting,
      );
    }
    const bulk = (direction) =>
      alt.endpoints.find((e) => e.type === "bulk" && e.direction === direction);
    endpointIn = bulk("in");
    endpointOut = bulk("out");
    if (!endpointIn || !endpointOut) {
      throw new Error("The printer interface has no bulk endpoints.");
    }
  } catch (err) {
    await device.close().catch(() => {});
    throw new PortOpenError("usb", err);
  }

  let closing = false;

  (async () => {
    try {
      while (!closing) {
        const { status, data } = await device.transferIn(
          endpointIn.endpointNumber,
          64,
        );
        if (status === "stall") {
          await device.clearHalt("in", endpointIn.endpointNumber);
        } else if (data?.byteLength) {
          onData(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        } else {
          await sleep(100); // nothing to report: printers answer right away
        }
      }
    } catch {
      if (!closing) onEnd();
    }
  })();

  return {
    name: device.productName || "USB",
    usbProductId: device.productId,
    chunkSize: 16384,
    chunkDelayMs: 0,
    async write(data) {
      const { status } = await device.transferOut(
        endpointOut.endpointNumber,
        data,
      );
      if (status !== "ok") throw new Error(`USB transfer failed (${status})`);
    },
    // WebUSB cannot cancel a single transfer, only close the device.
    abortWrite: async () => false,
    async close() {
      closing = true;
      await device.close().catch(() => {}); // also releases the interface
    },
  };
}
