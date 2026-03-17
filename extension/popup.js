// popup.js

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

// ── DOM refs ──────────────────────────────────────────────────────────────────
const btnSelect     = document.getElementById('btn-select');
const btnStop       = document.getElementById('btn-stop');
const btnCopy       = document.getElementById('btn-copy');
const statusText    = document.getElementById('status-text');
const statusDot     = document.getElementById('status-dot');
const resultBox     = document.getElementById('result-box');
const resultText    = document.getElementById('result-text');
const resultLabel   = document.getElementById('result-label');
const langSelect    = document.getElementById('lang-select');
const speedSlider   = document.getElementById('speed-slider');
const speedValue    = document.getElementById('speed-value');
const historyToggle = document.getElementById('history-toggle');
const historyList   = document.getElementById('history-list');

// ── Populate language selector (auto-detect first) ────────────────────────────
const autoOpt = document.createElement('option');
autoOpt.value = -1;
autoOpt.textContent = '🌐 Auto-detect';
langSelect.appendChild(autoOpt);

LANGUAGES.forEach((lang, i) => {
  const opt = document.createElement('option');
  opt.value = i;
  opt.textContent = lang.label;
  langSelect.appendChild(opt);
});

// ── Load saved settings ───────────────────────────────────────────────────────
chrome.storage.sync.get({ langIndex: 0, speakingRate: 1.0 }, ({ langIndex, speakingRate }) => {
  langSelect.value    = langIndex;
  speedSlider.value   = speakingRate;
  speedValue.textContent = parseFloat(speakingRate).toFixed(2) + '×';
});

langSelect.addEventListener('change', () => {
  chrome.storage.sync.set({ langIndex: parseInt(langSelect.value) });
});

speedSlider.addEventListener('input', () => {
  const rate = parseFloat(speedSlider.value);
  speedValue.textContent = rate.toFixed(2) + '×';
  chrome.storage.sync.set({ speakingRate: rate });
});

// ── Ping native host ──────────────────────────────────────────────────────────
chrome.runtime.sendMessage({ action: 'ping_native' }, (resp) => {
  if (chrome.runtime.lastError || !resp?.ok) {
    setDot('error');
    setStatus('Native host not found. See README.', 'error');
  } else {
    setDot('ok');
    setStatus('Ready');
  }
});

// ── Select region ─────────────────────────────────────────────────────────────
btnSelect.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'start_selection' }, () => window.close());
});

// ── Stop TTS ──────────────────────────────────────────────────────────────────
btnStop.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'stop_tts' });
  setBusy(false);
  setStatus('Stopped.');
});

// ── Copy last result ──────────────────────────────────────────────────────────
btnCopy.addEventListener('click', () => {
  const text = resultText.textContent;
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    btnCopy.textContent = 'Copied!';
    btnCopy.classList.add('copied');
    setTimeout(() => {
      btnCopy.textContent = 'Copy';
      btnCopy.classList.remove('copied');
    }, 1500);
  });
});

// ── History toggle ────────────────────────────────────────────────────────────
historyToggle.addEventListener('click', () => {
  const open = historyList.classList.toggle('open');
  historyToggle.classList.toggle('open', open);
  if (open) loadHistory();
});

// ── Load history from storage ─────────────────────────────────────────────────
function loadHistory() {
  chrome.storage.session.get({ ocrHistory: [] }, ({ ocrHistory }) => {
    historyList.innerHTML = '';
    if (!ocrHistory.length) {
      historyList.innerHTML = '<div class="hist-empty">No history yet.</div>';
      return;
    }
    // newest first
    [...ocrHistory].reverse().forEach((item) => {
      const row = document.createElement('div');
      row.className = 'hist-item';
      row.title = item.text;

      const badge = document.createElement('span');
      badge.className = 'hist-lang';
      badge.textContent = item.tts.split('-')[0].toUpperCase();

      const preview = document.createElement('span');
      preview.className = 'hist-text';
      preview.textContent = item.text;

      row.appendChild(badge);
      row.appendChild(preview);

      // Click: re-read via background
      row.addEventListener('click', () => {
        chrome.runtime.sendMessage({ action: 're_read', item });
        window.close();
      });

      historyList.appendChild(row);
    });
  });
}

// ── Listen for status updates from background ─────────────────────────────────
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action !== 'popup_update') return;
  const data = msg.data;

  switch (data.status) {
    case 'processing':
      setBusy(true);
      setStatus('Running OCR…');
      break;
    case 'ocr_done':
      showResult(data.text, data.langLabel);
      setStatus('Reading aloud…');
      break;
    case 'done':
      setBusy(false);
      setStatus('Done.');
      break;
    case 'stopped':
      setBusy(false);
      setStatus('Stopped.');
      break;
    case 'error':
      setBusy(false);
      setStatus('Error: ' + data.error, 'error');
      break;
  }
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function setStatus(msg, type = 'normal') {
  statusText.textContent = msg;
  statusText.style.color = {
    error:   'var(--red)',
    warning: 'var(--yellow)',
    ok:      'var(--green)',
  }[type] ?? 'var(--muted)';
}

function setDot(state) { statusDot.className = state; }

function setBusy(busy) {
  btnStop.disabled   = !busy;
  btnSelect.disabled = busy;
  setDot(busy ? 'busy' : 'ok');
}

function showResult(text, langLabel) {
  resultBox.style.display = 'block';
  resultText.textContent  = text;
  resultLabel.textContent = langLabel ? `${langLabel}` : 'Last result';
}
