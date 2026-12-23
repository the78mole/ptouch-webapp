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
import { PTouchPrinter, PrinterError, TAPE_CONFIG } from "ptouch-driver";

const printer = new PTouchPrinter();
printer.onStatusChange = (status) => console.log(status);

// In a click handler, because the browser requires a user gesture:
await printer.connect("usb"); // or "serial" for Bluetooth
const { tapeWidthMm, battery, errors } = await printer.query();

// Width: length of the label in dots (180 dpi), height: dots of the tape
const canvas = document.createElement("canvas");
canvas.width = 200;
canvas.height = TAPE_CONFIG[tapeWidthMm].dots;
// … draw black on white …

try {
  const { confirmed } = await printer.print([{ canvas, copies: 2 }], {
    tapeMm: tapeWidthMm,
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
| `cut(tapeMm)`                    | Feed and cut the tape                                        |
| `model`, `status`                | What `query()` found out last                                |
| `onStatusChange`, `onUpdate`     | Called on connect and disconnect, and after each query       |
| `setLogger(fn)`                  | Receive log messages as `fn(level, ...texts)`                |

`print()` also takes `chain` (leave the strip uncut), `onProgress` and
`shouldStop`; see [`src/printer.js`](src/printer.js).

### Errors

| Class                 | Meaning                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `PrinterError`        | `code` is `incompatible`, `printer_errors`, `wrong_tape` or `no_response`, more in `details` |
| `PortOpenError`       | The selected device cannot be opened, `kind` is `"serial"` or `"usb"`                        |
| `ConnectionLostError` | The connection broke                                                                         |
| `WriteTimeoutError`   | The printer stopped accepting data                                                           |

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

### Tape Configuration

Print areas from Brother's raster command reference. The print head is always
128 dots wide; narrower tapes are **centred** automatically.

| Width | Printable Dots | Offset (dots) | Bytes / Line |
| ----- | -------------- | ------------- | ------------ |
| 24 mm | 128            | 0             | 16           |
| 18 mm | 112            | 8             | 16           |
| 12 mm | 70             | 29            | 16           |
| 9 mm  | 50             | 39            | 16           |
| 6 mm  | 32             | 48            | 16           |

### Print Job Pipeline (PT-E560BT / D460BT)

```text
buildInvalidation()          100 × 0x00 + ESC @  — reset printer
  buildNotificationsOn()     1B 69 21 00     — report progress and errors
  per label:
  buildRasterMode()          1B 69 61 01     — raster mode
  buildMediaCommand(mm, n)   1B 69 7A …      — media info (n9 = 0x02)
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
