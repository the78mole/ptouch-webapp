# ptouch-webapp

A modern, client-side Single-Page Application (SPA) for designing and printing
labels on a **Brother PT-E560BTVP** (and compatible TZe-tape PT-E/PT-P series
printers) directly from the browser.

Works over **Bluetooth Classic (SPP)** via Web Serial and over **USB** via
WebUSB.

Built with **Vite 8**, **Tailwind CSS v4**, and vanilla **ES2022+ JavaScript**.
No backend required — everything runs entirely in the browser.

> **Why Web Serial instead of Web Bluetooth?**
> The PT-E560BT uses Bluetooth Classic (SPP profile), not Bluetooth Low Energy
> (BLE). Web Bluetooth only supports BLE, making it incompatible with this
> device. Web Serial works because paired Bluetooth SPP devices are available
> as serial ports.

---

## Features

| Feature                    | Details                                          |
| -------------------------- | ------------------------------------------------ |
| 🔌 Web Serial / WebUSB     | Connects via paired Bluetooth or USB             |
| 🖨 Brother Raster Protocol | Full ESC/P command set for PT-E series           |
| ✂ Half-Cut                 | `ESC i K` bit 2 between labels for easy tear-off |
| 🔗 Chain Printing          | `ESC i K` bit 3 off to minimise tape waste       |
| 🔢 Copies                  | Print N copies with a single button press        |
| 🛡 Checks                  | Refuses wrong tape, waits until printing is done |
| 📋 Batch List              | Print a list of labels pasted from Excel         |
| 👁 Live Preview            | Real-time canvas preview updates as you type     |
| 📐 Multi-width tapes       | Supports 12 mm, 18 mm, and 24 mm TZe tapes       |
| 📱 Mobile-first UI         | Responsive dark-mode interface                   |

---

## Browser Requirements

Web Serial is a **privileged API** with strict requirements:

| Requirement                | Notes                                                                    |
| -------------------------- | ------------------------------------------------------------------------ |
| **HTTPS or `localhost`**   | Plain HTTP origins will have `navigator.serial` undefined                |
| **Chromium-based browser** | Chrome 89+, Edge 89+, or Opera 75+ on Windows, macOS, Linux, or ChromeOS |
| **User Activation**        | `serial.requestPort()` must be called from a user gesture (click)        |

> **Firefox and Safari do not support Web Serial.** Use Chrome, Edge, or Opera.

---

## How to Connect

### USB Connection

On USB the printer is a printer, not a serial port, so the app uses WebUSB.

1. Plug the printer into a USB port on your computer and switch it on.
2. Open the web app and click **Connect over USB** in the _Printer_
   card.
3. Select the printer in the browser dialog and click **Connect**. The status
   indicator turns green.

**Windows:** the installed Brother driver blocks access from the browser. Use
Bluetooth, or assign the WinUSB driver to the printer with
[Zadig](https://zadig.akeo.ie/) (the printer is then no longer available to
other programs).

**Linux:** see [USB on Linux](#usb-on-linux).

### Bluetooth — Windows / macOS

Bluetooth Classic (SPP) creates a virtual COM port through the OS. The browser
then treats it like any other serial port.

1. **Pair the printer first:** Open the system Bluetooth settings, scan for
   devices, and pair with `PT-E560BT_xxxx`. Accept any PIN prompt (default
   PIN is usually `0000`).
2. After pairing, a virtual COM port is automatically created
   (e.g., `COM5` on Windows, `/dev/cu.PT-E560BT_xxxx-SerialPort` on macOS).
3. Open the web app and click **Connect Printer**.
4. Select the COM port that corresponds to the printer in the browser dialog.

### Bluetooth & USB — Linux

#### Serial Port Permissions

By default, serial devices on Linux are owned by the `dialout` group.
Without membership in that group the browser will either fail silently or the
port will not appear in the picker.

```bash
# Add your user to the dialout group (Debian, Ubuntu, Mint, Fedora, …)
sudo usermod -a -G dialout $USER

# On Arch-based distros (Manjaro, EndeavourOS, …) use uucp instead:
sudo usermod -a -G uucp $USER
```

> **A logout/login (or full reboot) is required for the group change to take
> effect.** Verify with `groups $USER` — `dialout` (or `uucp`) must appear.

#### USB on Linux

Allow access to Brother USB devices with a udev rule, then plug the printer in
again:

```bash
echo 'SUBSYSTEM=="usb", ATTR{idVendor}=="04f9", MODE="0660", TAG+="uaccess"' |
  sudo tee /etc/udev/rules.d/70-ptouch.rules
sudo udevadm control --reload-rules
```

If the app still cannot open the printer, the kernel's printer module may have
claimed it: `sudo modprobe -r usblp`.

#### Bluetooth on Linux

The OS does not create a virtual serial port for Bluetooth devices
automatically. You need to bind the printer to an `rfcomm` device first.

**Step 1 — Pair the printer:**

```bash
bluetoothctl
# Inside the interactive shell:
power on
scan on
# Wait until PT-E560BT_xxxx appears, note the MAC address, then:
pair   94:DD:F8:A1:35:80   # replace with your printer's MAC address
trust  94:DD:F8:A1:35:80
quit
```

**Step 2 — Bind to an rfcomm device:**

```bash
sudo rfcomm bind 0 94:DD:F8:A1:35:80
# Creates /dev/rfcomm0
```

To make this persistent across reboots, add it to `/etc/rc.local` or create a
small systemd service.

**Step 3 —** Open the web app, click **Connect Printer**, and select
`/dev/rfcomm0` in the port picker.

> **Troubleshooting — port picker is empty:**
>
> - Ensure `dialout` group membership is active (`groups $USER`).
> - Check whether `ModemManager` has claimed the port:
>   `sudo systemctl stop ModemManager`
> - Confirm the rfcomm binding exists: `ls -l /dev/rfcomm*`

---

## Supported Printers

After connecting, the app asks the printer for its model, battery level, tape
and errors, selects the loaded tape width and adapts to what the model can do.

| Model                          | Half cut | Automatic cut | Status                                |
| ------------------------------ | -------- | ------------- | ------------------------------------- |
| PT-E560BT                      | yes      | yes           | **tested**                            |
| PT-E510                        | yes      | yes           | same documented commands, untested    |
| PT-E310BT                      | no       | no            | same documented commands, untested    |
| PT-D410, PT-D460BT             | no       | no            | same command family, untested         |
| PT-D610BT                      | no       | yes           | same command family, untested         |
| PT-E550W, PT-P750W             | yes      | yes           | slightly different commands, untested |
| PT-P710BT                      | no       | yes           | slightly different commands, untested |
| PT-P900, P900W, P950NW, P910BT | yes      | yes           | not supported (360 dpi print head)    |

The data lives in [`src/printers.js`](src/printers.js).

---

## Batch Printing

Switch to **Batch list** to print many different labels in one go:

1. Type into the table or copy cells in Excel / LibreOffice / Google Sheets and
   paste them into a cell. The columns are **Text**, **QR code** and **Copies**.
   Or click **Import file** to load a `.csv`, `.xlsx` or `.ods` file, or
   **Google Sheets** to load a document that is shared with anyone who has the
   link. You then choose which columns to use.
2. `Enter` moves to the next row, `Alt`+`Enter`
   inserts a line break. Empty rows are skipped.
3. Font, tape, QR position and cut settings apply to all labels. Focus a row to
   see it in the preview.
4. Enable **Half-Cut Between Labels** and click **Print batch**. The labels are
   printed top to bottom as one strip, with a full cut after the last one
   (unless _Chain Printing_ is on).

**Stop** takes effect after the label currently being sent; labels already
in the printer's buffer are still printed.

---

## Quick Start

### Prerequisites

- [Node.js](https://nodejs.org/) 20+
- [npm](https://www.npmjs.com/) 10+

### Install & Run

```bash
# Clone the repository
git clone https://github.com/the78mole/ptouch-webapp.git
cd ptouch-webapp

# Install dependencies
npm install

# Start development server (served on http://localhost:5173)
npm run dev
```

The dev server runs on `localhost`, which satisfies the HTTPS requirement for
Web Serial.

### Production Build

```bash
npm run build    # outputs to dist/
npm run preview  # serve the production build locally
```

For deployment, host the `dist/` folder on any HTTPS-capable static host
(GitHub Pages, Netlify, Vercel, Cloudflare Pages, etc.).

---

## Deployment — Docker

No Node.js required on the host:

```bash
docker compose up -d --build
```

| Browser runs on       | Open                                                   |
| --------------------- | ------------------------------------------------------ |
| The Docker host       | `http://localhost:8080`                                |
| Another device on LAN | `https://<host>:8443` (accept the certificate warning) |

The container only serves the web page. The printer is connected to the computer
running the **browser**, so no USB or Bluetooth passthrough is needed.

To put the app behind your own reverse proxy with a trusted certificate, attach
the proxy to the same Docker network and forward to port 80 of the container.

---

## Deployment — GitHub Pages

The app is automatically deployed to
**<https://the78mole.github.io/ptouch-webapp/>** via the
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) workflow.

### One-time repository setup

1. Go to **Settings → Pages** in the GitHub repository.
2. Under _Build and deployment / Source_, select **GitHub Actions** (not the
   legacy "Deploy from a branch" option).
3. Save. That's it — no `gh-pages` branch needed.

### Automated deployments

| Trigger        | Action                                              |
| -------------- | --------------------------------------------------- |
| Push to `main` | Build + deploy automatically                        |
| Manual         | **Actions → Deploy to GitHub Pages → Run workflow** |

The workflow uses three official GitHub Actions:

```text
actions/configure-pages        — reads Pages settings, injects base URL
actions/upload-pages-artifact  — packages dist/ as a Pages artifact
actions/deploy-pages           — publishes the artifact to GitHub Pages
```

Only one deployment runs at a time; a newer push automatically cancels any
in-progress run (`concurrency: group: pages, cancel-in-progress: true`).

---

## Project Structure

```text
ptouch-webapp/
├── index.html          # App shell; Tailwind v4 entry point
├── vite.config.js      # Vite 8 + @tailwindcss/vite plugin
├── package.json
├── scripts/
│   └── scan_ptouch.py  # BLE/BT diagnostic script (uv run)
└── src/
    ├── style.css       # @import "tailwindcss" + custom CSS
    ├── transport.js    # Byte streams over Web Serial and WebUSB
    ├── serial.js       # Connection state, chunked writes & status frames
    ├── batch.js        # Batch list table, Excel paste & persistence
    ├── import.js       # Import sources & column detection
    ├── ods.js          # LibreOffice (.ods) parsing
    ├── importDialog.js # Column picker shown before importing
    ├── printers.js     # Known printer models & their capabilities
    ├── protocol.js     # Brother raster commands & canvas rasterization
    └── app.js          # UI event wiring & canvas rendering
```

---

## Connection (`src/serial.js`, `src/transport.js`)

`transport.js` provides the byte stream over Web Serial or WebUSB.
`serial.js` sends data in chunks and collects the status frames.

| Property          | Web Serial                                 | WebUSB      |
| ----------------- | ------------------------------------------ | ----------- |
| Baud Rate         | 115200 (required by the API, but not used) | –           |
| Chunk Size        | 512 bytes                                  | 16384 bytes |
| Inter-chunk delay | 10 ms                                      | none        |
| Timeout per chunk | 20 s                                       | 20 s        |

```js
import { SerialManager } from "./src/serial.js";

const serial = new SerialManager();
serial.onStatusChange = (status) => console.log(status);

// Must be called inside a user-gesture handler:
await serial.connect("serial"); // or "usb"
await serial.sendData(myUint8Array);
await serial.disconnect();
```

---

## Protocol Module (`src/protocol.js`)

### Tape Configuration

Print areas from Brother's raster command reference. The print head is always 128 dots wide; narrower tapes are **centred** automatically.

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

---

## Troubleshooting

| Symptom                          | Likely Cause                              | Fix                                                             |
| -------------------------------- | ----------------------------------------- | --------------------------------------------------------------- |
| `navigator.serial` is undefined  | Not HTTPS / unsupported browser           | Use localhost in dev, deploy to HTTPS; use Chrome/Edge/Opera    |
| Port picker is empty             | No serial port permission                 | `sudo usermod -a -G dialout $USER`, then re-login               |
| Port picker is empty (BT, Linux) | rfcomm not bound                          | `sudo rfcomm bind 0 <MAC>` first                                |
| Port picker is empty (BT)        | Printer not paired via OS                 | Pair through OS Bluetooth settings before opening the app       |
| Port claimed by ModemManager     | ModemManager auto-connects serial devices | `sudo systemctl stop ModemManager`                              |
| Print garbled / no output        | Wrong tape width selected                 | Match the tape actually loaded in the printer                   |
| Write errors during print        | Buffer overflow                           | Reduce `chunkSize` or increase `chunkDelayMs` in `transport.js` |

---

## License

MIT — see [LICENSE](LICENSE).
