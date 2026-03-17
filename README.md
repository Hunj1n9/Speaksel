# Speaksel OCR TTS

A Chrome extension that lets you select any screen region, extract text via OCR (Tesseract), and read it aloud via Google Cloud Text-to-Speech.

Great for scanned PDFs, image-only documents, or any non-selectable text.

---

## Architecture

```
Chrome Extension (MV3)
      │  Chrome Native Messaging (stdin/stdout JSON)
      ▼
Python Native Host
  ├── mss         → screenshot
  ├── pytesseract → OCR
  ├── Google TTS  → synthesis
  └── pygame      → audio playback
```

---

## Prerequisites

### System packages

| Package | Purpose | Install |
|---------|---------|---------|
| **Python 3.8+** | Native host runtime | [python.org](https://www.python.org/) |
| **Tesseract OCR** | Text recognition engine | See below |
| **German language data** | Default OCR language | See below |

**Linux (Debian/Ubuntu)**
```bash
sudo apt install tesseract-ocr tesseract-ocr-deu
```

**macOS (Homebrew)**
```bash
brew install tesseract tesseract-lang
```

**Windows**
Download the installer from [UB Mannheim](https://github.com/UB-Mannheim/tesseract/wiki),
select German language data during installation, and add Tesseract to `PATH`.

### Google Cloud TTS API

1. Create a project at [console.cloud.google.com](https://console.cloud.google.com)
2. Enable the **Cloud Text-to-Speech API**
3. Create a **Service Account** and download the JSON key
4. Set the environment variable:
   ```bash
   export GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json
   ```
   On Windows:
   ```bat
   setx GOOGLE_APPLICATION_CREDENTIALS "C:\path\to\key.json"
   ```

---

## Installation

### Step 1 — Load the extension in Chrome

1. Open Chrome → `chrome://extensions`
2. Enable **Developer Mode** (top-right toggle)
3. Click **Load unpacked** → select the `extension/` folder
4. Note the **Extension ID** shown (32-letter string, e.g. `abcdefghijklmnopqrstuvwxyz123456`)

### Step 2 — Install the native host

**Linux / macOS**
```bash
bash install.sh <EXTENSION_ID>
```

**Windows**
```bat
install.bat <EXTENSION_ID>
```

The script will:
- Install Python dependencies (`pip install -r native_host/requirements.txt`)
- Write the native messaging manifest to the correct location
- Register the manifest with Chrome/Chromium

### Step 3 — Restart Chrome

Close and reopen **all** Chrome windows so the new native messaging host is detected.

---

## Usage

| Method | Action |
|--------|--------|
| Click extension icon | Opens popup → click **Select Region** |
| `Ctrl+Shift+S` / `Cmd+Shift+S` | Activates region selection directly |

1. The screen dims with a crosshair cursor
2. **Drag** to select the region containing text
3. Release the mouse — OCR runs and TTS begins automatically
4. The extracted text appears in a floating panel on the page
5. Press **Esc** to cancel at any time

---

## File structure

```
speaksel/
├── extension/
│   ├── manifest.json       Chrome extension manifest (MV3)
│   ├── background.js       Service worker — native host bridge
│   ├── content.js          Overlay UI, region selection
│   ├── popup.html/js       Extension popup
│   └── icons/              Extension icons
├── native_host/
│   ├── main.py             Core: screenshot, OCR, TTS, playback
│   ├── requirements.txt    Python dependencies
│   └── com.speaksel.ocr_tts.json.template
│                           Native messaging manifest template
├── install.sh              Linux/macOS installer
├── install.bat             Windows installer
└── README.md
```

---

## Configuration

Default language is **German** (`deu` for OCR, `de-DE` for TTS).
To change this, edit the defaults in `native_host/main.py`:

```python
lang_ocr = msg.get("lang_ocr", "deu")   # Tesseract lang code
lang_tts = msg.get("lang_tts", "de-DE") # BCP-47 language tag
```

Or pass them from the extension message (future settings UI).

**Common OCR language codes** (Tesseract):
`eng` (English), `deu` (German), `fra` (French), `spa` (Spanish), `chi_sim` (Chinese Simplified)

---

## Troubleshooting

### "Native host not found" (red dot in popup)

- Confirm you ran `install.sh` / `install.bat` with the correct Extension ID
- Make sure you fully restarted Chrome after installation
- On Linux/macOS: check `~/.config/google-chrome/NativeMessagingHosts/com.speaksel.ocr_tts.json` exists

### "No text found in the selected region"

- Select a larger region or one with higher contrast text
- Try a different Tesseract language (check installed langs: `tesseract --list-langs`)

### Google TTS authentication error

- Verify `GOOGLE_APPLICATION_CREDENTIALS` is set and the file exists
- Ensure the Cloud TTS API is enabled in your GCP project
- Check the service account has the `Cloud Text-to-Speech User` role

### Coordinates off on HiDPI / multi-monitor

The extension reads `window.devicePixelRatio` and `window.screenX/Y` to compute physical pixel coordinates. If the captured region is shifted, your OS may report logical rather than physical window positions. Adjust `dpr` handling in `content.js` (`onMouseUp`) if needed.

### Audio plays but text is empty

Tesseract may need pre-processing. The native host applies grayscale + autocontrast automatically. For very low quality images consider pre-processing with `--psm` or a custom `config` argument to `pytesseract.image_to_string`.

---

## Development

```bash
# Watch native host logs (they go to stderr)
python3 native_host/main.py 2>debug.log &
tail -f debug.log
```

To test the native host directly without Chrome, send JSON over stdin:
```bash
echo -n '{"action":"ping"}' | python3 -c "
import sys, struct, json
data = sys.stdin.buffer.read()
sys.stdout.buffer.write(struct.pack('<I', len(data)))
sys.stdout.buffer.write(data)
" | python3 native_host/main.py
```

---

## License

MIT
