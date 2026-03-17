// background.js — Service worker for Speaksel OCR TTS

const NATIVE_HOST = 'com.speaksel.ocr_tts';

const LANGUAGES = [
  { label: '🇩🇪 German',       ocr: 'deu',     tts: 'de-DE' },
  { label: '🇺🇸 English (US)', ocr: 'eng',     tts: 'en-US' },
  { label: '🇬🇧 English (UK)', ocr: 'eng',     tts: 'en-GB' },
  { label: '🇫🇷 French',       ocr: 'fra',     tts: 'fr-FR' },
  { label: '🇪🇸 Spanish',      ocr: 'spa',     tts: 'es-ES' },
  { label: '🇮🇹 Italian',      ocr: 'ita',     tts: 'it-IT' },
  { label: '🇳🇱 Dutch',        ocr: 'nld',     tts: 'nl-NL' },
  { label: '🇵🇱 Polish',       ocr: 'pol',     tts: 'pl-PL' },
  { label: '🇷🇺 Russian',      ocr: 'rus',     tts: 'ru-RU' },
  { label: '🇨🇳 Chinese',      ocr: 'chi_sim', tts: 'zh-CN' },
  { label: '🇯🇵 Japanese',     ocr: 'jpn',     tts: 'ja-JP' },
  { label: '🇰🇷 Korean',       ocr: 'kor',     tts: 'ko-KR' },
  { label: '🇻🇳 Vietnamese',   ocr: 'vie',     tts: 'vi-VN' },
];

// ── State ─────────────────────────────────────────────────────────────────────

let nativePort       = null;
let pendingResolvers = [];
let selectionTabId   = null;
let lastRegion       = null;   // viewport region of last OCR — used for word boxes

// ── Native host ───────────────────────────────────────────────────────────────

function connectNativeHost() {
  if (nativePort) return nativePort;
  try {
    nativePort = chrome.runtime.connectNative(NATIVE_HOST);
  } catch (err) {
    console.error('[Speaksel] Native connect failed:', err);
    return null;
  }

  nativePort.onMessage.addListener((msg) => {
    console.log('[Speaksel] Native msg:', msg);

    // Progress updates — forward to tab and popup; don't resolve yet
    if (msg.status === 'ocr_done' || msg.status === 'tts_playing' || msg.status === 'processing') {
      broadcastStatus(msg);
      if (msg.status === 'ocr_done') saveToHistory(msg.text, msg.langTts, msg.langLabel);
      return;
    }

    // Terminal messages
    broadcastStatus(msg);
    const resolver = pendingResolvers.shift();
    if (!resolver) return;
    if (msg.status === 'error') resolver.reject(new Error(msg.error));
    else                        resolver.resolve(msg);
  });

  nativePort.onDisconnect.addListener(() => {
    console.warn('[Speaksel] Native disconnected:', chrome.runtime.lastError?.message);
    nativePort = null;
    for (const r of pendingResolvers) r.reject(new Error('Native host disconnected'));
    pendingResolvers = [];
  });

  return nativePort;
}

function sendToNative(message) {
  return new Promise((resolve, reject) => {
    const port = connectNativeHost();
    if (!port) { reject(new Error('Cannot connect to native host')); return; }
    pendingResolvers.push({ resolve, reject });
    port.postMessage(message);
  });
}

// ── Keyboard shortcuts ────────────────────────────────────────────────────────

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'start-selection') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) startSelectionInTab(tab.id);
  }
  if (command === 'stop-tts') {
    stopTts();
  }
});

// ── Message router ────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.action) {
    case 'start_selection': {
      chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
        if (tab) startSelectionInTab(tab.id);
        sendResponse({ ok: true });
      });
      return true;
    }

    case 'region_selected': {
      selectionTabId = sender.tab?.id ?? null;
      handleRegion(message.region, sender.tab?.id)
        .then((r) => sendResponse({ ok: true, result: r }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }

    case 're_read': {
      // Re-read a history item
      const { text, tts, ocr } = message.item;
      reRead(text, ocr, tts)
        .then(() => sendResponse({ ok: true }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }

    case 'stop_tts': {
      stopTts();
      sendResponse({ ok: true });
      break;
    }

    case 'ping_native': {
      sendToNative({ action: 'ping' })
        .then(() => sendResponse({ ok: true }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }

    case 'cancel':
      sendResponse({ ok: true });
      break;
  }
});

// ── Helpers ───────────────────────────────────────────────────────────────────

async function startSelectionInTab(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { action: 'start_selection' });
  } catch (_) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      await chrome.tabs.sendMessage(tabId, { action: 'start_selection' });
    } catch (err) {
      console.error('[Speaksel] Cannot inject content script:', err.message);
    }
  }
}

async function getLang() {
  const { langIndex = 0 } = await chrome.storage.sync.get({ langIndex: 0 });
  if (langIndex === -1) {
    // Auto-detect: use eng for OCR (broad), then Python will detect TTS lang
    return { label: '🌐 Auto-detect', ocr: 'eng', tts: 'auto' };
  }
  return LANGUAGES[langIndex] ?? LANGUAGES[0];
}

async function getSpeakingRate() {
  const { speakingRate = 1.0 } = await chrome.storage.sync.get({ speakingRate: 1.0 });
  return speakingRate;
}

async function handleRegion(region, tabId) {
  const lang  = await getLang();
  const rate  = await getSpeakingRate();
  lastRegion  = region;

  if (tabId != null)
    chrome.tabs.sendMessage(tabId, { action: 'status_update', data: { status: 'processing' } }).catch(() => {});

  // Capture visible tab and crop to selection
  const dataUrl     = await chrome.tabs.captureVisibleTab(null, { format: 'png' });
  const imageBase64 = await cropToBase64(dataUrl, region);

  const result = await sendToNative({
    action:        'ocr_tts',
    image_base64:  imageBase64,
    lang_ocr:      lang.ocr,
    lang_tts:      lang.tts,
    lang_label:    lang.label,
    speaking_rate: rate,
  });

  return result;
}

async function reRead(text, langOcr, langTts) {
  const rate = await getSpeakingRate();
  const lang = LANGUAGES.find(l => l.tts === langTts) ?? LANGUAGES[0];
  await sendToNative({
    action:        're_read',
    text,
    lang_tts:      langTts,
    lang_label:    lang.label,
    speaking_rate: rate,
  });
}

function stopTts() {
  const port = connectNativeHost();
  if (port) port.postMessage({ action: 'stop' });
  // No resolver expected — fire-and-forget
}

async function cropToBase64(dataUrl, region) {
  const dpr = region.dpr || 1;
  const sx  = Math.round(region.x      * dpr);
  const sy  = Math.round(region.y      * dpr);
  const sw  = Math.round(region.width  * dpr);
  const sh  = Math.round(region.height * dpr);

  const resp   = await fetch(dataUrl);
  const blob   = await resp.blob();
  const bitmap = await createImageBitmap(blob);

  const canvas = new OffscreenCanvas(sw, sh);
  canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);

  const outBlob = await canvas.convertToBlob({ type: 'image/png' });
  const buf     = await outBlob.arrayBuffer();
  const bytes   = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function broadcastStatus(data) {
  // Attach region to ocr_done so content.js can position word boxes
  const enriched = (data.status === 'ocr_done' && lastRegion)
    ? { ...data, region: lastRegion }
    : data;

  // Forward to active tab content script
  if (selectionTabId != null)
    chrome.tabs.sendMessage(selectionTabId, { action: 'status_update', data: enriched }).catch(() => {});

  // Forward to popup if open
  chrome.runtime.sendMessage({ action: 'popup_update', data }).catch(() => {});
}

async function saveToHistory(text, langTts, langLabel) {
  const { ocrHistory = [] } = await chrome.storage.session.get({ ocrHistory: [] });
  ocrHistory.push({ text, tts: langTts ?? 'de-DE', label: langLabel ?? '', ts: Date.now() });
  if (ocrHistory.length > 20) ocrHistory.shift(); // keep last 20
  await chrome.storage.session.set({ ocrHistory });
}
