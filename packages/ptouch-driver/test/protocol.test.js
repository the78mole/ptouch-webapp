import { test } from "node:test";
import assert from "node:assert/strict";

import { MEDIA, defaultMediaInfo, findMedia } from "../src/media.js";
import {
  buildCutJob,
  buildSeries,
  jobEvent,
  parseStatusResponse,
} from "../src/protocol.js";

/** Stands in for a canvas that is black all over. */
const blackCanvas = (width, height) => ({
  width,
  height,
  getContext: () => ({
    getImageData: () => ({
      data: new Uint8Array(width * height * 4).map((_, i) =>
        i % 4 === 3 ? 255 : 0,
      ),
    }),
  }),
});

/**
 * Split a job into its commands, e.g. `["ESC i z", 0x86, …]`. Fails on
 * anything the printer would not understand.
 */
function parse(bytes) {
  const commands = [];
  const lengths = { a: 1, "!": 1, z: 10, M: 1, A: 1, K: 1, d: 2 };
  let i = 0;
  const take = (n) => Array.from(bytes.slice(i, (i += n)));
  while (i < bytes.length) {
    if (bytes[i] === 0x00) {
      i++;
    } else if (bytes[i] === 0x1b && bytes[i + 1] === 0x40) {
      take(2);
      commands.push(["ESC @"]);
    } else if (bytes[i] === 0x1b && bytes[i + 1] === 0x69) {
      const name = String.fromCharCode(take(3)[2]);
      assert.ok(name in lengths, `unknown command ESC i ${name}`);
      commands.push([`ESC i ${name}`, ...take(lengths[name])]);
    } else if (bytes[i] === 0x4d) {
      commands.push(["M", take(2)[1]]);
    } else if (bytes[i] === 0x47) {
      const [, low, high] = take(3);
      commands.push(["G", ...take(low + high * 256)]);
    } else if (bytes[i] === 0x1a) {
      take(1);
      commands.push(["print"]);
    } else {
      assert.fail(`unknown byte 0x${bytes[i].toString(16)} at ${i}`);
    }
  }
  return commands;
}

const only = (commands, name) => commands.filter(([n]) => n === name);

/** One label, as commands. */
function printed(media, settings = {}, width = 40) {
  const canvas = blackCanvas(width, media.dots);
  const [job] = buildSeries([{ canvas, copies: 1 }], { media, ...settings });
  return parse(job);
}

/** Positions on the print head that a raster line sets, 0 to 127. */
const setDots = ([, ...line]) =>
  line.flatMap((byte, i) =>
    [0, 1, 2, 3, 4, 5, 6, 7]
      .filter((bit) => byte & (0x80 >> bit))
      .map((bit) => i * 8 + bit),
  );

const status = (values) => {
  const frame = new Uint8Array(32);
  frame.set([0x80, 0x20, 0x42, 0x30, 0x7f]);
  for (const [i, value] of Object.entries(values)) frame[i] = value;
  return frame;
};

for (const [id, code, width, first, last] of [
  ["tze-3.5", 0x01, 4, 52, 75],
  ["tze-12", 0x01, 12, 29, 98],
  ["hse2-5.8", 0x11, 6, 50, 77],
  ["hse2-17.7", 0x11, 18, 11, 116],
  ["hse3-5.2", 0x17, 5, 51, 76],
  ["hse3-11.2", 0x17, 11, 32, 95],
]) {
  test(`print job for ${id}`, () => {
    const media = MEDIA.find((m) => m.id === id);
    const commands = printed(media);

    assert.deepEqual(
      commands.filter(([name]) => name !== "G"),
      [
        ["ESC @"],
        ["ESC i a", 1],
        ["ESC i !", 0],
        ["ESC i z", 0x86, code, width, 0, 40, 0, 0, 0, 2, 0],
        ["ESC i M", 0],
        ["ESC i d", 14, 0],
        ["M", 0],
        ["ESC i K", 0x08],
        ["print"],
      ],
    );
    const lines = only(commands, "G");
    assert.equal(lines.length, 40);
    for (const line of lines) {
      assert.equal(line.length, 1 + 16);
      const dots = setDots(line);
      assert.equal(dots.length, media.dots);
      assert.deepEqual([dots[0], dots.at(-1)], [first, last]);
    }
  });
}

test("the media type and width reported by the printer are used", () => {
  const [z] = only(
    printed(findMedia("tze", 12), { mediaInfo: { code: 0x14, width: 12 } }),
    "ESC i z",
  );
  assert.deepEqual(z.slice(1, 4), [0x86, 0x14, 12]);
});

test("a series is one job with half cuts and one full cut at the end", () => {
  const media = findMedia("tze", 12);
  const labels = [40, 50, 60].map((width) => ({
    canvas: blackCanvas(width, media.dots),
    copies: 1,
  }));
  const commands = [...buildSeries(labels, { media, halfCut: true })].flatMap(
    parse,
  );
  assert.equal(only(commands, "ESC @").length, 1);
  assert.equal(only(commands, "print").length, 3);
  assert.deepEqual(
    only(commands, "ESC i K").map(([, flags]) => flags),
    [0x04, 0x04, 0x0c],
  );
  assert.deepEqual(
    only(commands, "ESC i z").map((z) => [z[5], z[9]]),
    [
      [40, 2],
      [50, 2],
      [60, 2],
    ],
  );
});

test("labels that are too short are extended to 34 lines", () => {
  const commands = printed(findMedia("tze", 12), {}, 3);
  const lines = only(commands, "G");
  assert.equal(only(commands, "ESC i z")[0][5], 34);
  assert.equal(lines.length, 34);
  assert.deepEqual(
    lines.map((line) => setDots(line).length),
    [70, 70, 70, ...Array(31).fill(0)],
  );
});

test("feed and cut names the medium, too", () => {
  for (const [info, expected] of [
    [defaultMediaInfo(findMedia("hse3", 5.2)), [0x86, 0x17, 5]],
    [{ code: 0x03, width: 24 }, [0x86, 0x03, 24]],
  ]) {
    const commands = parse(buildCutJob(info));
    assert.deepEqual(only(commands, "ESC i z")[0].slice(1, 4), expected);
    assert.equal(only(commands, "ESC i z")[0][5], 34);
    assert.equal(only(commands, "G").length, 34);
    assert.deepEqual(only(commands, "ESC i M"), [["ESC i M", 0x40]]);
    assert.deepEqual(only(commands, "ESC i K"), [["ESC i K", 0x08]]);
  }
});

test("status: loaded medium by type (byte 11) and width (byte 10)", () => {
  for (const [code, width, id] of [
    [0x01, 4, "tze-3.5"],
    [0x01, 6, "tze-6"],
    [0x03, 9, "tze-9"],
    [0x04, 12, "tze-12"],
    [0x14, 18, "tze-18"],
    [0x15, 24, "tze-24"],
    [0x11, 6, "hse2-5.8"],
    [0x11, 9, "hse2-8.8"],
    [0x11, 12, "hse2-11.7"],
    [0x11, 18, "hse2-17.7"],
    [0x11, 24, "hse2-23.6"],
    [0x17, 5, "hse3-5.2"],
    [0x17, 9, "hse3-9"],
    [0x17, 11, "hse3-11.2"],
    [0x17, 0x11, "hse3-11.2"], // as printed in Brother's reference
    [0x17, 21, "hse3-21"],
    [0x42, 12, undefined], // unknown type
    [0x00, 0, undefined], // nothing loaded
  ]) {
    const { media, mediaInfo } = parseStatusResponse(
      status({ 10: width, 11: code }),
    );
    assert.equal(media?.id, id, `type ${code}, ${width} mm`);
    assert.deepEqual(mediaInfo, { code, width });
  }
});

test("status: a cassette the printer cannot use is an error", () => {
  const frame = status({ 10: 12, 11: 0xff });
  assert.deepEqual(parseStatusResponse(frame).errors, ["incompatible_media"]);
  assert.equal(jobEvent(frame), "error");
});

test("the print areas fit on the print head and ids are unique", () => {
  assert.equal(new Set(MEDIA.map((m) => m.id)).size, 15);
  for (const { dots } of MEDIA) assert.ok(dots <= 128 && dots % 2 === 0);
});
