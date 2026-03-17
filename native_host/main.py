#!/usr/bin/env python3
"""
Speaksel OCR TTS — Native Messaging Host
Communicates with the Chrome extension via stdin/stdout using the
Chrome Native Messaging protocol (4-byte little-endian length prefix).

Supported messages (JSON):
  { "action": "ping" }
  { "action": "ocr_tts", "x": int, "y": int, "width": int, "height": int,
    "dpr": float, "lang_ocr": str, "lang_tts": str }

Responses:
  { "status": "ok" }                         — ping reply
  { "status": "processing" }                 — screenshot taken
  { "status": "ocr_done", "text": str }      — OCR finished, TTS starting
  { "status": "done" }                       — TTS playback complete
  { "status": "error", "error": str }        — something went wrong
"""

import sys
import os
import json
import struct
import logging
import tempfile
import threading

# ── Logging (to stderr so it doesn't interfere with the protocol) ────────────

logging.basicConfig(
    stream=sys.stderr,
    level=logging.DEBUG,
    format='%(asctime)s [%(levelname)s] %(message)s',
)
log = logging.getLogger('speaksel')


# ── Native Messaging I/O ─────────────────────────────────────────────────────

def read_message() -> dict | None:
    """Block until a message arrives on stdin, return parsed dict or None on EOF."""
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) < 4:
        return None
    msg_len = struct.unpack('<I', raw_len)[0]
    raw_msg = sys.stdin.buffer.read(msg_len)
    return json.loads(raw_msg.decode('utf-8'))


_send_lock = threading.Lock()

def send_message(payload: dict) -> None:
    """Send a JSON message to Chrome via stdout (thread-safe)."""
    encoded = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    with _send_lock:
        sys.stdout.buffer.write(struct.pack('<I', len(encoded)))
        sys.stdout.buffer.write(encoded)
        sys.stdout.buffer.flush()


# ── Image decode ─────────────────────────────────────────────────────────────

def decode_image(image_base64: str):
    """Decode a base64-encoded PNG (sent by the extension) into a PIL Image."""
    import base64
    import io
    from PIL import Image

    img_bytes = base64.b64decode(image_base64)
    img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
    log.debug("Decoded image: %dx%d", img.width, img.height)
    return img


# ── OCR ───────────────────────────────────────────────────────────────────────

def ocr_image(img, lang: str = "deu") -> tuple[str, list]:
    """Run Tesseract OCR on a PIL Image and return (text, words).

    words is a list of dicts: {text, x, y, w, h} in image-pixel coordinates.
    """
    try:
        import pytesseract
    except ImportError:
        raise RuntimeError("pytesseract is not installed. Run: pip install pytesseract")

    # Auto-orient and improve quality for OCR
    import PIL.ImageOps
    img_gray = img.convert("L")          # grayscale
    img_gray = PIL.ImageOps.autocontrast(img_gray)

    try:
        data = pytesseract.image_to_data(img_gray, lang=lang, output_type=pytesseract.Output.DICT)
    except pytesseract.TesseractNotFoundError:
        raise RuntimeError(
            "Tesseract OCR engine not found. "
            "Install it: https://github.com/tesseract-ocr/tesseract"
        )
    except pytesseract.TesseractError as e:
        msg = str(e)
        if "tessdata" in msg or "Failed loading language" in msg:
            pkg = TESSDATA_PKG.get(lang, f"tesseract-ocr-{lang}")
            raise RuntimeError(
                f"Tesseract language pack '{lang}' is not installed. "
                f"Fix: sudo apt install {pkg}"
            )
        raise RuntimeError(f"Tesseract error: {e}")

    words = []
    text_parts = []
    for i, word in enumerate(data['text']):
        word = word.strip()
        if not word:
            continue
        conf = int(data['conf'][i])
        if conf < 0:
            continue
        text_parts.append(word)
        words.append({
            'text': word,
            'x': data['left'][i],
            'y': data['top'][i],
            'w': data['width'][i],
            'h': data['height'][i],
        })

    text = ' '.join(text_parts)
    return text.strip(), words


# ── TTS via edge-tts (Microsoft Edge neural voices, free, no API key) ────────
#
# Requires: pip install edge-tts
# Needs internet access. Supports 400+ neural voices across 100+ languages.
# Full voice list: https://speech.microsoft.com/portal/voicegallery
#
# Tesseract lang code → apt package name (for helpful error messages)
TESSDATA_PKG: dict[str, str] = {
    "deu": "tesseract-ocr-deu",
    "eng": "tesseract-ocr-eng",
    "fra": "tesseract-ocr-fra",
    "spa": "tesseract-ocr-spa",
    "ita": "tesseract-ocr-ita",
    "nld": "tesseract-ocr-nld",
    "pol": "tesseract-ocr-pol",
    "rus": "tesseract-ocr-rus",
    "chi_sim": "tesseract-ocr-chi-sim",
    "jpn": "tesseract-ocr-jpn",
    "kor": "tesseract-ocr-kor",
    "vie": "tesseract-ocr-vie",
}

# BCP-47 lang tag → Edge TTS voice name.
EDGE_VOICE_MAP: dict[str, str] = {
    "de-DE": "de-DE-KatjaNeural",
    "en-US": "en-US-JennyNeural",
    "en-GB": "en-GB-SoniaNeural",
    "fr-FR": "fr-FR-DeniseNeural",
    "es-ES": "es-ES-ElviraNeural",
    "it-IT": "it-IT-ElsaNeural",
    "nl-NL": "nl-NL-ColetteNeural",
    "pl-PL": "pl-PL-AgnieszkaNeural",
    "pt-PT": "pt-PT-RaquelNeural",
    "ru-RU": "ru-RU-SvetlanaNeural",
    "zh-CN": "zh-CN-XiaoxiaoNeural",
    "ja-JP": "ja-JP-NanamiNeural",
    "ko-KR": "ko-KR-SunHiNeural",
    "vi-VN": "vi-VN-HoaiMyNeural",
}
DEFAULT_VOICE = "de-DE-KatjaNeural"


def detect_tts_lang(text: str) -> str:
    """Detect language of text and return a BCP-47 tag (e.g. 'de-DE').

    Falls back to 'de-DE' on failure or if langdetect is unavailable.
    """
    try:
        from langdetect import detect
        code = detect(text)          # e.g. 'de', 'en', 'fr', …
    except Exception:
        return 'de-DE'

    # Map ISO 639-1 → BCP-47 using our known voices
    prefix_map = {
        'de': 'de-DE', 'en': 'en-US', 'fr': 'fr-FR', 'es': 'es-ES',
        'it': 'it-IT', 'nl': 'nl-NL', 'pl': 'pl-PL', 'pt': 'pt-PT',
        'ru': 'ru-RU', 'zh': 'zh-CN', 'ja': 'ja-JP', 'ko': 'ko-KR',
        'vi': 'vi-VN',
    }
    return prefix_map.get(code, 'en-US')


def synthesize_speech(text: str, lang: str = "de-DE", speaking_rate: float = 1.0) -> bytes:
    """Synthesise speech with edge-tts and return raw MP3 bytes."""
    try:
        import edge_tts
        import asyncio
    except ImportError:
        raise RuntimeError(
            "edge-tts is not installed. Run: pip install edge-tts"
        )

    voice = EDGE_VOICE_MAP.get(lang, DEFAULT_VOICE)

    # Convert multiplier to edge-tts percentage string (e.g. 1.5 → "+50%", 0.8 → "-20%")
    pct = round((speaking_rate - 1.0) * 100)
    rate_str = f"+{pct}%" if pct >= 0 else f"{pct}%"

    log.info("edge-tts: voice=%s, rate=%s, text length=%d", voice, rate_str, len(text))

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.mp3', delete=False) as f:
            tmp_path = f.name

        async def _synthesize():
            communicate = edge_tts.Communicate(text, voice, rate=rate_str)
            await communicate.save(tmp_path)

        asyncio.run(_synthesize())

        with open(tmp_path, 'rb') as f:
            return f.read()
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.unlink(tmp_path)


def play_audio(audio_bytes: bytes) -> None:
    """Play MP3 bytes synchronously using pygame."""
    try:
        import pygame
    except ImportError:
        raise RuntimeError("pygame is not installed. Run: pip install pygame")

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.mp3', delete=False) as f:
            f.write(audio_bytes)
            tmp_path = f.name

        pygame.mixer.init()
        pygame.mixer.music.load(tmp_path)
        pygame.mixer.music.play()

        while pygame.mixer.music.get_busy() and not _stop_event.is_set():
            pygame.time.wait(50)
        if _stop_event.is_set():
            pygame.mixer.music.stop()
    finally:
        pygame.mixer.quit()
        if tmp_path and os.path.exists(tmp_path):
            os.unlink(tmp_path)


# ── Stop signal ───────────────────────────────────────────────────────────────

_stop_event   = threading.Event()
_worker_thread: threading.Thread | None = None


def _cancel_worker():
    """Signal the running worker to stop and wait briefly for it."""
    global _worker_thread
    _stop_event.set()
    try:
        import pygame
        pygame.mixer.music.stop()
    except Exception:
        pass
    if _worker_thread and _worker_thread.is_alive():
        _worker_thread.join(timeout=2)
    _stop_event.clear()


def _spawn_worker(fn, *args):
    """Cancel any running job, then run fn(*args) in a daemon thread."""
    global _worker_thread
    _cancel_worker()
    t = threading.Thread(target=fn, args=args, daemon=True)
    _worker_thread = t
    t.start()


# ── Action handlers ──────────────────────────────────────────────────────────

def handle_ping():
    send_message({"status": "ok"})


def handle_stop():
    _cancel_worker()
    send_message({"status": "stopped"})


def _run_ocr_tts(image_base64: str, lang_ocr: str, lang_tts: str, lang_label: str,
                 speaking_rate: float = 1.0):
    # 1. Decode image
    try:
        img = decode_image(image_base64)
    except Exception as e:
        log.exception("Image decode failed")
        send_message({"status": "error", "error": f"Image decode failed: {e}"})
        return

    if _stop_event.is_set(): return

    # 2. OCR
    ocr_lang = "eng" if lang_ocr == "auto" else lang_ocr
    try:
        text, words = ocr_image(img, lang=ocr_lang)
    except Exception as e:
        log.exception("OCR failed")
        send_message({"status": "error", "error": f"OCR failed: {e}"})
        return

    if not text:
        send_message({"status": "error", "error": "No text found in the selected region."})
        return

    # 3. Auto-detect language if requested
    if lang_tts == "auto":
        lang_tts = detect_tts_lang(text)
        lang_label = lang_tts  # use detected tag as label

    log.info("OCR result (%d chars): %s…", len(text), text[:80])
    send_message({
        "status": "ocr_done",
        "text": text,
        "words": words,
        "langTts": lang_tts,
        "langLabel": lang_label,
    })

    if _stop_event.is_set(): return

    # 4. TTS synthesis
    try:
        audio_bytes = synthesize_speech(text, lang=lang_tts, speaking_rate=speaking_rate)
    except Exception as e:
        log.exception("TTS synthesis failed")
        send_message({"status": "error", "error": f"TTS failed: {e}"})
        return

    if _stop_event.is_set(): return

    # 5. Playback
    send_message({"status": "tts_playing"})
    try:
        play_audio(audio_bytes)
    except Exception as e:
        log.exception("Audio playback failed")
        send_message({"status": "error", "error": f"Audio playback failed: {e}"})
        return

    if not _stop_event.is_set():
        send_message({"status": "done"})


def handle_ocr_tts(msg: dict):
    _spawn_worker(
        _run_ocr_tts,
        msg.get("image_base64", ""),
        msg.get("lang_ocr", "deu"),
        msg.get("lang_tts", "de-DE"),
        msg.get("lang_label", ""),
        float(msg.get("speaking_rate", 1.0)),
    )


def _run_re_read(text: str, lang_tts: str, lang_label: str, speaking_rate: float = 1.0):
    try:
        audio_bytes = synthesize_speech(text, lang=lang_tts, speaking_rate=speaking_rate)
    except Exception as e:
        send_message({"status": "error", "error": f"TTS failed: {e}"})
        return
    if _stop_event.is_set(): return
    send_message({"status": "tts_playing"})
    try:
        play_audio(audio_bytes)
    except Exception as e:
        send_message({"status": "error", "error": f"Audio playback failed: {e}"})
        return
    if not _stop_event.is_set():
        send_message({"status": "done"})


def handle_re_read(msg: dict):
    _spawn_worker(
        _run_re_read,
        msg.get("text", ""),
        msg.get("lang_tts", "de-DE"),
        msg.get("lang_label", ""),
        float(msg.get("speaking_rate", 1.0)),
    )


# ── Main loop ────────────────────────────────────────────────────────────────

def main():
    log.info("Speaksel native host started (PID %d)", os.getpid())

    while True:
        try:
            msg = read_message()
        except Exception as e:
            log.exception("Error reading message")
            break

        if msg is None:
            log.info("stdin closed, exiting")
            break

        log.debug("Received: %s", msg)
        action = msg.get("action", "")

        try:
            if action == "ping":
                handle_ping()
            elif action == "ocr_tts":
                handle_ocr_tts(msg)
            elif action == "re_read":
                handle_re_read(msg)
            elif action == "stop":
                handle_stop()
            else:
                send_message({"status": "error", "error": f"Unknown action: {action}"})
        except Exception as e:
            log.exception("Unhandled error for action '%s'", action)
            send_message({"status": "error", "error": str(e)})


if __name__ == "__main__":
    main()
