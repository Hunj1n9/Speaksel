// content.js — Overlay UI for region selection
// Injected into every page. Activates only when triggered by the background SW.

(function () {
  'use strict';

  // Guard against double-injection
  if (window.__speakselLoaded) return;
  window.__speakselLoaded = true;

  // ── Constants ────────────────────────────────────────────────────────────

  const OVERLAY_ID = 'speaksel-overlay';
  const TOAST_ID   = 'speaksel-toast';

  // ── State ─────────────────────────────────────────────────────────────────

  let overlay   = null;
  let selection = null; // { el, startX, startY }
  let active    = false;

  // Keyboard selection state
  let kbState   = null; // { x, y, anchorX, anchorY, anchored, cursorEl, rectEl, hintEl }
  let wordBoxEls = [];  // currently displayed word-highlight elements

  // ── Listen for messages from background ──────────────────────────────────

  chrome.runtime.onMessage.addListener((message) => {
    switch (message.action) {
      case 'start_selection':
        startSelection();
        break;
      case 'status_update':
        handleStatusUpdate(message.data);
        break;
    }
  });

  // ── Overlay ───────────────────────────────────────────────────────────────

  function startSelection() {
    if (active) return;
    active = true;

    overlay = document.createElement('div');
    overlay.id       = OVERLAY_ID;
    overlay.tabIndex = -1;   // make focusable so keyboard events reach the page
    Object.assign(overlay.style, {
      position:        'fixed',
      top:             '0',
      left:            '0',
      width:           '100vw',
      height:          '100vh',
      background:      'rgba(0, 0, 0, 0.45)',
      zIndex:          '2147483647',
      cursor:          'crosshair',
      userSelect:      'none',
      WebkitUserSelect:'none',
      outline:         'none',
    });

    // Instruction label
    const hint = document.createElement('div');
    Object.assign(hint.style, {
      position:   'absolute',
      top:        '50%',
      left:       '50%',
      transform:  'translate(-50%, -50%)',
      color:      '#fff',
      fontSize:   '18px',
      fontFamily: 'sans-serif',
      pointerEvents: 'none',
      textShadow: '0 1px 4px #000',
      textAlign:  'center',
    });
    hint.textContent = 'Drag to select  ·  Space = keyboard mode  ·  Esc = cancel';
    overlay.appendChild(hint);

    document.body.appendChild(overlay);
    overlay.focus();   // pull keyboard focus to the page so keydown fires

    overlay.addEventListener('mousedown', onMouseDown);
    // Use capture phase: fires before page handlers, can't be blocked by stopImmediatePropagation
    document.addEventListener('keydown', onKeyDown, true);

    // Start keyboard cursor in the center of the viewport
    initKbCursor(hint);
  }

  function teardown() {
    if (overlay) {
      overlay.removeEventListener('mousedown', onMouseDown);
      overlay.remove();
      overlay = null;
    }
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup',   onMouseUp);
    document.removeEventListener('keydown',   onKeyDown, true);
    selection = null;
    kbState   = null;
    active    = false;
  }

  // ── Mouse handlers ────────────────────────────────────────────────────────

  function onMouseDown(e) {
    e.preventDefault();
    e.stopPropagation();

    const rect = document.createElement('div');
    Object.assign(rect.style, {
      position:   'fixed',
      border:     '2px solid #00bfff',
      background: 'rgba(0, 191, 255, 0.12)',
      pointerEvents: 'none',
      zIndex:     '2147483647',
    });
    overlay.appendChild(rect);

    selection = { el: rect, startX: e.clientX, startY: e.clientY };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup',   onMouseUp);
  }

  function onMouseMove(e) {
    if (!selection) return;
    const { el, startX, startY } = selection;
    const x = Math.min(e.clientX, startX);
    const y = Math.min(e.clientY, startY);
    const w = Math.abs(e.clientX - startX);
    const h = Math.abs(e.clientY - startY);
    Object.assign(el.style, {
      left:   x + 'px',
      top:    y + 'px',
      width:  w + 'px',
      height: h + 'px',
    });
  }

  function onMouseUp(e) {
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup',   onMouseUp);

    if (!selection) return;

    const { startX, startY } = selection;
    const endX = e.clientX;
    const endY = e.clientY;

    const w = Math.abs(endX - startX);
    const h = Math.abs(endY - startY);

    if (w < 10 || h < 10) {
      teardown();
      showToast('Selection too small. Try again.', 'warning');
      return;
    }

    // Viewport-relative coordinates in logical (CSS) pixels.
    // background.js will use captureVisibleTab() and crop — no screen coords needed.
    const dpr         = window.devicePixelRatio || 1;
    const logicalLeft = Math.min(startX, endX);
    const logicalTop  = Math.min(startY, endY);

    const region = {
      x:      logicalLeft,
      y:      logicalTop,
      width:  w,
      height: h,
      dpr,
    };

    // Remove overlay before screenshot so it doesn't appear in capture
    teardown();

    // Small delay so the overlay fully disappears before the screenshot
    setTimeout(() => {
      chrome.runtime.sendMessage({ action: 'region_selected', region }, (resp) => {
        if (chrome.runtime.lastError) {
          showToast('Extension error: ' + chrome.runtime.lastError.message, 'error');
          return;
        }
        if (!resp?.ok) {
          showToast('Error: ' + (resp?.error ?? 'Unknown'), 'error');
        }
      });
    }, 120);

    showToast('Processing…', 'info');
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      teardown();
      chrome.runtime.sendMessage({ action: 'cancel' }).catch(() => {});
      return;
    }

    // Keyboard selection mode
    if (!kbState) return;

    const ARROW_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    if (!ARROW_KEYS.includes(e.key) && e.key !== ' ' && e.key !== 'Enter') return;

    e.preventDefault();
    e.stopPropagation();

    if (e.key === ' ') {
      if (!kbState.anchored) {
        // Set anchor point
        kbState.anchored = true;
        kbState.anchorX  = kbState.x;
        kbState.anchorY  = kbState.y;
        updateKbHint('Arrows to expand  ·  Enter to confirm  ·  Esc to cancel');
        kbState.rectEl.style.display = 'block';
      } else {
        // Confirm selection (same as Enter)
        confirmKbSelection();
      }
      return;
    }

    if (e.key === 'Enter' && kbState.anchored) {
      confirmKbSelection();
      return;
    }

    // Arrow movement
    const step = e.shiftKey ? 50 : 10;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp'   ? -step : e.key === 'ArrowDown'  ? step : 0;

    kbState.x = Math.max(0, Math.min(window.innerWidth  - 1, kbState.x + dx));
    kbState.y = Math.max(0, Math.min(window.innerHeight - 1, kbState.y + dy));
    updateKbCursor();
  }

  // ── Keyboard selection helpers ────────────────────────────────────────────

  function initKbCursor(hintEl) {
    const cx = Math.round(window.innerWidth  / 2);
    const cy = Math.round(window.innerHeight / 2);

    // Crosshair cursor element
    const cursorEl = document.createElement('div');
    Object.assign(cursorEl.style, {
      position:      'fixed',
      width:         '22px',
      height:        '22px',
      marginLeft:    '-11px',
      marginTop:     '-11px',
      border:        '2px solid #fff',
      borderRadius:  '50%',
      pointerEvents: 'none',
      zIndex:        '2147483647',
      boxShadow:     '0 0 0 1px #000',
      left:          cx + 'px',
      top:           cy + 'px',
    });
    overlay.appendChild(cursorEl);

    // Selection rectangle (shown after Space)
    const rectEl = document.createElement('div');
    Object.assign(rectEl.style, {
      position:      'fixed',
      border:        '2px solid #00bfff',
      background:    'rgba(0, 191, 255, 0.12)',
      pointerEvents: 'none',
      zIndex:        '2147483647',
      display:       'none',
    });
    overlay.appendChild(rectEl);

    kbState = { x: cx, y: cy, anchorX: cx, anchorY: cy, anchored: false, cursorEl, rectEl, hintEl };
  }

  function updateKbCursor() {
    if (!kbState) return;
    const { x, y, cursorEl, rectEl } = kbState;
    cursorEl.style.left = x + 'px';
    cursorEl.style.top     = y + 'px';

    if (kbState.anchored) {
      const lx = Math.min(x, kbState.anchorX);
      const ly = Math.min(y, kbState.anchorY);
      const rw = Math.abs(x - kbState.anchorX);
      const rh = Math.abs(y - kbState.anchorY);
      Object.assign(rectEl.style, {
        left:   lx + 'px',
        top:    ly + 'px',
        width:  rw + 'px',
        height: rh + 'px',
      });
    }
  }

  function updateKbHint(text) {
    if (kbState && kbState.hintEl) kbState.hintEl.textContent = text;
  }

  function confirmKbSelection() {
    if (!kbState || !kbState.anchored) return;
    const { x, y, anchorX, anchorY } = kbState;
    const w = Math.abs(x - anchorX);
    const h = Math.abs(y - anchorY);

    if (w < 10 || h < 10) {
      showToast('Selection too small. Use arrow keys to expand.', 'warning');
      return;
    }

    const dpr         = window.devicePixelRatio || 1;
    const logicalLeft = Math.min(x, anchorX);
    const logicalTop  = Math.min(y, anchorY);
    const region      = { x: logicalLeft, y: logicalTop, width: w, height: h, dpr };

    teardown();
    setTimeout(() => {
      chrome.runtime.sendMessage({ action: 'region_selected', region }, (resp) => {
        if (chrome.runtime.lastError) {
          showToast('Extension error: ' + chrome.runtime.lastError.message, 'error');
          return;
        }
        if (!resp?.ok) showToast('Error: ' + (resp?.error ?? 'Unknown'), 'error');
      });
    }, 120);

    showToast('Processing…', 'info');
  }

  // ── Status updates from background ───────────────────────────────────────

  function handleStatusUpdate(data) {
    switch (data.status) {
      case 'processing':
        showToast('Taking screenshot & running OCR…', 'info');
        break;
      case 'ocr_done':
        showToast('Reading aloud…', 'info', 3000);
        showTextPanel(data.text);
        if (data.words && data.region) showWordBoxes(data.words, data.region);
        break;
      case 'tts_playing':
        break;
      case 'done':
        clearWordBoxes();
        break;
      case 'stopped':
        clearWordBoxes();
        showToast('Stopped.', 'info', 2000);
        break;
      case 'error':
        clearWordBoxes();
        showToast('Error: ' + data.error, 'error', 6000);
        break;
    }
  }

  // ── Toast notification ────────────────────────────────────────────────────

  function showToast(msg, type = 'info', duration = 3500) {
    let toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = document.createElement('div');
      toast.id = TOAST_ID;
      Object.assign(toast.style, {
        position:     'fixed',
        bottom:       '24px',
        right:        '24px',
        padding:      '10px 18px',
        borderRadius: '8px',
        fontFamily:   'sans-serif',
        fontSize:     '14px',
        color:        '#fff',
        zIndex:       '2147483647',
        boxShadow:    '0 4px 14px rgba(0,0,0,0.4)',
        transition:   'opacity 0.3s',
        maxWidth:     '340px',
        wordBreak:    'break-word',
      });
      document.body.appendChild(toast);
    }

    const colors = { info: '#1a73e8', warning: '#f9a825', error: '#d93025' };
    toast.style.background = colors[type] || colors.info;
    toast.style.opacity    = '1';
    toast.textContent      = msg;

    clearTimeout(toast.__timer);
    toast.__timer = setTimeout(() => { toast.style.opacity = '0'; }, duration);
  }

  // ── Text panel ────────────────────────────────────────────────────────────

  function showTextPanel(text) {
    const existing = document.getElementById('speaksel-panel');
    if (existing) existing.remove();

    const panel = document.createElement('div');
    panel.id = 'speaksel-panel';
    Object.assign(panel.style, {
      position:     'fixed',
      bottom:       '70px',
      right:        '24px',
      width:        '340px',
      background:   '#1e1e2e',
      color:        '#cdd6f4',
      fontFamily:   'sans-serif',
      fontSize:     '13px',
      borderRadius: '10px',
      boxShadow:    '0 6px 20px rgba(0,0,0,0.5)',
      zIndex:       '2147483647',
      overflow:     'hidden',
    });

    // Header row: label + copy + close
    const header = document.createElement('div');
    Object.assign(header.style, {
      display:        'flex',
      alignItems:     'center',
      padding:        '7px 10px',
      borderBottom:   '1px solid #3c3c55',
      gap:            '6px',
    });

    const label = document.createElement('span');
    label.textContent = 'OCR result';
    Object.assign(label.style, { flex: '1', color: '#888aaa', fontSize: '11px' });

    const copyBtn = document.createElement('button');
    copyBtn.textContent = 'Copy';
    Object.assign(copyBtn.style, {
      background: 'none', border: '1px solid #3c3c55', borderRadius: '4px',
      color: '#89b4fa', fontSize: '11px', padding: '2px 8px', cursor: 'pointer',
    });
    copyBtn.onclick = () => {
      navigator.clipboard.writeText(text).then(() => {
        copyBtn.textContent = 'Copied!';
        copyBtn.style.color = '#a6e3a1';
        setTimeout(() => { copyBtn.textContent = 'Copy'; copyBtn.style.color = '#89b4fa'; }, 1500);
      });
    };

    const close = document.createElement('button');
    close.textContent = '✕';
    Object.assign(close.style, {
      background: 'none', border: 'none', color: '#888', fontSize: '14px',
      cursor: 'pointer', padding: '0 2px',
    });
    close.onclick = () => panel.remove();

    header.appendChild(label);
    header.appendChild(copyBtn);
    header.appendChild(close);
    panel.appendChild(header);

    const content = document.createElement('div');
    content.textContent = text;
    Object.assign(content.style, {
      padding:    '10px 12px',
      maxHeight:  '180px',
      overflowY:  'auto',
      whiteSpace: 'pre-wrap',
      wordBreak:  'break-word',
      lineHeight: '1.6',
      fontFamily: 'monospace',
      fontSize:   '12px',
    });
    panel.appendChild(content);

    document.body.appendChild(panel);

    // Auto-remove after 30 s
    setTimeout(() => panel.remove(), 30000);
  }

  // ── Word bounding boxes ───────────────────────────────────────────────────

  function showWordBoxes(words, region) {
    clearWordBoxes();
    const dpr = region.dpr || 1;
    for (const w of words) {
      if (!w.text.trim()) continue;
      const box = document.createElement('div');
      // words coords are in image-pixel space; convert back to logical viewport coords
      const lx = region.x + w.x / dpr;
      const ly = region.y + w.y / dpr;
      const lw = w.w / dpr;
      const lh = w.h / dpr;
      Object.assign(box.style, {
        position:      'fixed',
        left:          lx + 'px',
        top:           ly + 'px',
        width:         lw + 'px',
        height:        lh + 'px',
        border:        '1px solid rgba(137, 180, 250, 0.7)',
        borderRadius:  '2px',
        background:    'rgba(137, 180, 250, 0.08)',
        pointerEvents: 'none',
        zIndex:        '2147483646',
        boxSizing:     'border-box',
      });
      document.body.appendChild(box);
      wordBoxEls.push(box);
    }
    // Auto-clear after 8 s
    setTimeout(clearWordBoxes, 8000);
  }

  function clearWordBoxes() {
    for (const el of wordBoxEls) el.remove();
    wordBoxEls = [];
  }
})();
