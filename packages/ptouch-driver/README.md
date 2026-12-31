# ptouch-driver

Print on Brother P-touch label printers from the browser, over Bluetooth (Web
Serial) and USB (WebUSB). Plain JavaScript modules without dependencies and
without any user interface. Tested on a PT-E560BT, other models are listed under
[Supported Printers](https://github.com/the78mole/ptouch-webapp#supported-printers).

It needs a Chromium-based browser and a page from HTTPS, `localhost` or a local
file.

## Usage

```bash
npm install ptouch-driver
```

TypeScript types are included.

```js
import { PTouchPrinter, PrinterError, findMedia } from "ptouch-driver";

const printer = new PTouchPrinter();
printer.onStatusChange = (status) => console.log(status);

// In a click handler, because the browser requires a user gesture:
await printer.connect("usb"); // or "serial" for Bluetooth
const { media, battery, errors } = await printer.query();
// media: what is loaded, or choose it yourself, e.g. findMedia("hse3", 5.2)

// Width: length of the label in dots (180 dpi), height: dots of the medium
const canvas = document.createElement("canvas");
canvas.width = 200;
canvas.height = media.dots;
// … draw black on white …

try {
  const { confirmed } = await printer.print([{ canvas, copies: 2 }], {
    media,
    halfCut: true,
  });
} catch (err) {
  if (err instanceof PrinterError) console.log(err.code, err.details);
}
```

| Member                           | Purpose                                                      |
| -------------------------------- | ------------------------------------------------------------ |
| `connect(kind)` / `disconnect()` | Open the browser's picker for `"serial"` or `"usb"`          |
| `query()`                        | Read model, battery, tape and errors                         |
| `print(labels, settings)`        | Check the printer, print one strip and wait until it is done |
| `cut(media)`                     | Feed and cut the tape                                        |
| `model`, `status`                | What `query()` found out last                                |
| `onStatusChange`, `onUpdate`     | Called on connect and disconnect, and after each query       |
| `setLogger(fn)`                  | Receive log messages as `fn(level, ...texts)`                |

Instead of `media`, `print()` and `cut()` also accept the width of a TZe tape:
`tapeMm: 12` and `cut(12)`.

`print()` also takes `chain` (leave the strip uncut), `onProgress` and
`shouldStop`; see [`src/printer.js`](src/printer.js).

### Tapes and Tubes

The width alone does not identify a medium: 9 mm exists as tape and as tube.
`MEDIA` lists all of them as `{ id, kind, width, dots }`, `findMedia(kind,
width)` returns the closest one of a kind, and `supportsMedia(printer.model,
media)` tells whether Brother lists it for the model.

| `kind` | Medium                   | Width in mm: print area in dots                  |
| ------ | ------------------------ | ------------------------------------------------ |
| `tze`  | TZe tape                 | 3.5: 24, 6: 32, 9: 50, 12: 70, 18: 112, 24: 128  |
| `hse2` | HSe heat-shrink tube 2:1 | 5.8: 28, 8.8: 48, 11.7: 66, 17.7: 106, 23.6: 128 |
| `hse3` | HSe heat-shrink tube 3:1 | 5.2: 26, 9: 50, 11.2: 64, 21: 112 (guide values) |

The guide values are derived from the width of the tube. Brother's reference
lists 20, 44, 50 and 120 dots instead.

`print()` refuses to print if the loaded medium differs in kind or width.
Heat-shrink tubes cannot be half cut, so `halfCut` is ignored for them.

### Errors

| Class                 | Meaning                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PrinterError`        | `code` is `incompatible`, `printer_errors`, `unsupported_media`, `wrong_tape` or `no_response`, more in `details` |
| `PortOpenError`       | The selected device cannot be opened, `kind` is `"serial"` or `"usb"`                                             |
| `ConnectionLostError` | The connection broke                                                                                              |
| `WriteTimeoutError`   | The printer stopped accepting data                                                                                |

If the user cancels the picker, `connect()` throws the browser's
`NotFoundError`.

## Connection

| Property          | Web Serial                                 | WebUSB      |
| ----------------- | ------------------------------------------ | ----------- |
| Baud Rate         | 115200 (required by the API, but not used) | –           |
| Chunk Size        | 512 bytes                                  | 16384 bytes |
| Inter-chunk delay | 10 ms                                      | none        |
| Timeout per chunk | 20 s                                       | 20 s        |

## Protocol

### Print Area

A raster line always has 16 bytes for the 128 dots of the print head. Narrower
media are **centred** on it, e.g. 12 mm tape with 70 dots starts at dot 29.

### Print Job Pipeline (PT-E560BT / D460BT)

```text
buildInvalidation()          100 × 0x00 + ESC @  — reset printer
  buildNotificationsOn()     1B 69 21 00     — report progress and errors
  per label:
  buildRasterMode()          1B 69 61 01     — raster mode
  buildMediaCommand(m, n)    1B 69 7A 86 …   — media type, width, length
                                               (n9 = 0x02)
  buildAutoCutOff()          1B 69 4D 00     — no full cut between labels
  buildMarginCommand(14)     1B 69 64 0E 00  — 2 mm margin
  buildNoCompression()       4D 00
  buildAdvancedMode(h, c)    1B 69 4B n      — 0x04 half cut,
                                               0x08 feed + full cut (last)
  buildRasterLine(data)      47 lo hi …      — raster lines
  buildEject()               1A              — print
```

### Canvas → Raster Conversion

```text
canvas.width  = label length (dots = number of raster lines)
canvas.height = tape dots    (e.g., 128 for 24 mm)

Bit packing (LSB-first, matches libptouch rasterline_setpixel):
  pixel     = offsetDots + (tapeDots - 1 - dot)   ← centred, Y-flipped
  byteIndex = (15) - floor(pixel / 8)             ← reverse-indexed
  bitIndex  = pixel & 7                           ← LSB-first
  line[byteIndex] |= 1 << bitIndex
```

## Tests

`npm test` checks the generated bytes and the status decoding without a printer.

## Releasing

1. Raise `version` in `package.json` and merge that to `main`.
2. Run **Actions → Publish driver to npm** on `main`.

The workflow needs no token, but npm has to know it as a
[trusted publisher](https://docs.npmjs.com/trusted-publishers) of the package.
That can only be set up once the package exists, so the very first version is
published by hand, from the root of the repository:

```bash
npm ci
npm login
npm publish -w ptouch-driver
```

Then add the trusted publisher in the package settings on npmjs.com: GitHub
Actions, repository `the78mole/ptouch-webapp`, workflow `publish-driver.yml`.
npm drops the entry if no release follows within two days, so do this shortly
before the second release.
