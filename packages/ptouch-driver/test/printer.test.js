import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { PTouchPrinter, findMedia } from "../src/index.js";
import { findModel, supportsMedia } from "../src/printers.js";

const E560BT = 0x7f;
const P710BT_USB = 0x20af;

/** Connect to a simulated printer over a WebUSB stand-in. */
async function connect({ model = E560BT, usb = 0x2203, code, width, silent }) {
  const sent = [];
  const answers = [];
  const frame = (type, phase = 0) => {
    const f = new Uint8Array(32);
    f.set([0x80, 0x20, 0x42, 0x30, model]);
    [f[10], f[11], f[18], f[19]] = [width, code, type, phase];
    return f;
  };
  const alternate = {
    alternateSetting: 0,
    interfaceClass: 7,
    endpoints: [
      { type: "bulk", direction: "in", endpointNumber: 1 },
      { type: "bulk", direction: "out", endpointNumber: 2 },
    ],
  };
  let open = true;
  const device = {
    productId: usb,
    configuration: {
      interfaces: [{ interfaceNumber: 0, alternate, alternates: [alternate] }],
    },
    open: async () => {},
    claimInterface: async () => {},
    close: async () => {
      open = false;
    },
    async transferOut(_endpoint, data) {
      const bytes = Array.from(data);
      if (bytes.at(-1) === 0x53 && bytes.length === 103) {
        if (!silent) answers.push(frame(0));
      } else {
        sent.push(bytes);
        if (bytes.at(-1) === 0x1a) answers.push(frame(1));
      }
      return { status: "ok" };
    },
    async transferIn() {
      while (!answers.length) {
        if (!open) throw new Error("closed");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return { status: "ok", data: new DataView(answers.shift().buffer) };
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { usb: { requestDevice: async () => device } },
  });
  const printer = new PTouchPrinter();
  await printer.connect("usb");
  connected = printer;
  return { printer, sent };
}

let connected = null;
afterEach(() => connected?.disconnect());

const label = (media) => ({
  copies: 1,
  canvas: {
    width: 40,
    height: media.dots,
    getContext: () => ({
      getImageData: () => ({ data: new Uint8Array(40 * media.dots * 4) }),
    }),
  },
});

/** Parameters of a command `ESC i <name>` in the sent bytes. */
function command(bytes, name, count) {
  const code = name.charCodeAt(0);
  const i = bytes.findIndex(
    (b, k) => b === 0x1b && bytes[k + 1] === 0x69 && bytes[k + 2] === code,
  );
  return bytes.slice(i + 3, i + 3 + count);
}

test("prints on a tube with the reported medium and without half cut", async () => {
  const { printer, sent } = await connect({ code: 0x17, width: 5 });
  const media = findMedia("hse3", 5.2);
  const { confirmed } = await printer.print([label(media), label(media)], {
    media,
    halfCut: true,
  });
  assert.equal(confirmed, true);
  assert.deepEqual(command(sent[0], "z", 3), [0x86, 0x17, 5]);
  assert.deepEqual(command(sent[0], "K", 1), [0x00]);
  assert.deepEqual(command(sent[1], "K", 1), [0x08]);
});

test("tapeMm still selects a TZe tape", async () => {
  const { printer, sent } = await connect({ code: 0x14, width: 12 });
  await printer.print([label(findMedia("tze", 12))], { tapeMm: 12 });
  assert.deepEqual(command(sent[0], "z", 3), [0x86, 0x14, 12]);
});

test("same width, but another kind is refused", async () => {
  const { printer, sent } = await connect({ code: 0x01, width: 9 });
  const selectedMedia = findMedia("hse3", 9);
  await assert.rejects(
    printer.print([label(selectedMedia)], { media: selectedMedia }),
    {
      code: "wrong_tape",
      details: {
        loaded: 9,
        selected: 9,
        loadedMedia: findMedia("tze", 9),
        selectedMedia,
      },
    },
  );
  assert.equal(sent.length, 0);
});

test("a medium of unknown type is refused for printing, not for cutting", async () => {
  const { printer, sent } = await connect({ code: 0x42, width: 12 });
  const media = findMedia("tze", 12);
  await assert.rejects(printer.print([label(media)], { media }), {
    code: "wrong_tape",
  });
  assert.equal(await printer.cut(media), true);
  assert.deepEqual(command(sent[0], "z", 3), [0x86, 0x42, 12]);
});

test("feed and cut uses the loaded medium, not the selected one", async () => {
  const { printer, sent } = await connect({ code: 0x11, width: 12 });
  assert.equal(await printer.cut(24), true);
  assert.deepEqual(command(sent[0], "z", 3), [0x86, 0x11, 12]);
});

test("models without heat-shrink tubes refuse them", async () => {
  const { printer, sent } = await connect({
    model: 0,
    usb: P710BT_USB,
    code: 0x11,
    width: 12,
  });
  const media = findMedia("hse2", 11.7);
  await assert.rejects(printer.print([label(media)], { media }), {
    code: "unsupported_media",
  });
  assert.equal(sent.length, 0);
});

test("a printer that never answered prints tapes, but no tubes", async () => {
  const { printer, sent } = await connect({ silent: true, code: 0, width: 0 });
  const tube = findMedia("hse2", 5.8);
  await assert.rejects(printer.print([label(tube)], { media: tube }), {
    code: "no_response",
  });
  const tape = findMedia("tze", 3.5);
  await printer.print([label(tape)], { media: tape });
  assert.deepEqual(command(sent[0], "z", 3), [0x86, 0x01, 4]);
});

test("tubes by model", () => {
  const can = (code, kind, width) =>
    supportsMedia(findModel(code), findMedia(kind, width));
  assert.equal(can(E560BT, "hse2", 23.6), true);
  assert.equal(can(E560BT, "hse3", 21), true);
  assert.equal(can(0x7d, "hse2", 17.7), true); // PT-E310BT
  assert.equal(can(0x7d, "hse2", 23.6), false);
  assert.equal(can(0x7d, "hse3", 11.2), true);
  assert.equal(can(0x7d, "hse3", 21), false);
  const p710 = findModel(null, P710BT_USB);
  assert.equal(supportsMedia(p710, findMedia("hse2", 5.8)), false);
  assert.equal(supportsMedia(p710, findMedia("tze", 24)), true);
});
