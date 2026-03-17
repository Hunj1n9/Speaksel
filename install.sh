#!/usr/bin/env bash
# install.sh — Register the Speaksel native messaging host on Linux / macOS
# Usage: bash install.sh <EXTENSION_ID>

set -euo pipefail

# ── Colours ──────────────────────────────────────────────────────────────────

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'
info()    { echo -e "${CYAN}[info]${NC}  $*"; }
success() { echo -e "${GREEN}[ok]${NC}    $*"; }
warn()    { echo -e "${YELLOW}[warn]${NC}  $*"; }
error()   { echo -e "${RED}[error]${NC} $*"; exit 1; }

# ── Args ──────────────────────────────────────────────────────────────────────

EXTENSION_ID="${1:-}"

if [[ -z "$EXTENSION_ID" ]]; then
  echo ""
  echo "  Usage: bash install.sh <EXTENSION_ID>"
  echo ""
  echo "  Where to find your extension ID:"
  echo "   1. Open Chrome and go to chrome://extensions"
  echo "   2. Enable Developer Mode (top-right toggle)"
  echo "   3. Load the 'extension/' folder with 'Load unpacked'"
  echo "   4. Copy the generated ID (e.g. abcdefghijklmnopqrstuvwxyz123456)"
  echo ""
  exit 1
fi

# Validate extension ID format (32 lowercase letters)
if ! echo "$EXTENSION_ID" | grep -qE '^[a-z]{32}$'; then
  warn "Extension ID looks unusual: '$EXTENSION_ID'"
  warn "Expected 32 lowercase letters. Continuing anyway…"
fi

# ── Paths ─────────────────────────────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NATIVE_DIR="$SCRIPT_DIR/native_host"
HOST_SCRIPT="$NATIVE_DIR/main.py"
TEMPLATE="$NATIVE_DIR/com.speaksel.ocr_tts.json.template"
MANIFEST_NAME="com.speaksel.ocr_tts.json"

if [[ ! -f "$HOST_SCRIPT" ]]; then
  error "Native host not found at: $HOST_SCRIPT"
fi

# ── Python wrapper ────────────────────────────────────────────────────────────
# Chrome expects the "path" to be directly executable.
# We create a small wrapper script that runs main.py with the right Python.

WRAPPER="$NATIVE_DIR/speaksel_host"
VENV_DIR="$NATIVE_DIR/venv"
VENV_PYTHON="$VENV_DIR/bin/python3"

# Prefer venv Python if it exists, fall back to system Python
if [[ -f "$VENV_PYTHON" ]]; then
  PYTHON_BIN="$VENV_PYTHON"
  info "Using venv Python: $PYTHON_BIN"
else
  PYTHON_BIN="$(command -v python3 || command -v python)"
  if [[ -z "$PYTHON_BIN" ]]; then
    error "python3 not found in PATH. Install Python 3.8+."
  fi
  info "Using system Python: $PYTHON_BIN ($($PYTHON_BIN --version 2>&1))"
fi

cat > "$WRAPPER" <<EOF
#!/usr/bin/env bash
# Ensure display env vars are available when Chrome launches this as a subprocess
export DISPLAY="\${DISPLAY:-:0}"
export XAUTHORITY="\${XAUTHORITY:-\$HOME/.Xauthority}"
export WAYLAND_DISPLAY="\${WAYLAND_DISPLAY:-wayland-0}"
export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/\$(id -u)}"
exec "$PYTHON_BIN" "$HOST_SCRIPT" "\$@"
EOF
chmod +x "$WRAPPER"
success "Created wrapper: $WRAPPER"

# ── Native Messaging Hosts directories ────────────────────────────────────────

OS="$(uname -s)"
case "$OS" in
  Linux)
    ALL_NM_DIRS=(
      "Chrome:$HOME/.config/google-chrome/NativeMessagingHosts"
      "Chromium:$HOME/.config/chromium/NativeMessagingHosts"
      "Brave:$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
      "Edge:$HOME/.config/microsoft-edge/NativeMessagingHosts"
      "Opera:$HOME/.config/opera/NativeMessagingHosts"
    )
    ;;
  Darwin)
    ALL_NM_DIRS=(
      "Chrome:$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
      "Chromium:$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
      "Brave:$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
      "Edge:$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
      "Opera:$HOME/Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts"
    )
    ;;
  *)
    error "Unsupported OS: $OS. Use install.bat on Windows."
    ;;
esac

# ── Write manifest ────────────────────────────────────────────────────────────

MANIFEST_CONTENT=$(sed \
  -e "s|NATIVE_HOST_PATH|$WRAPPER|g" \
  -e "s|EXTENSION_ID|$EXTENSION_ID|g" \
  "$TEMPLATE")

INSTALLED=0
SKIPPED=0
for ENTRY in "${ALL_NM_DIRS[@]}"; do
  BROWSER="${ENTRY%%:*}"
  NM_DIR="${ENTRY#*:}"

  # Only install if the browser config directory already exists (browser is installed)
  BROWSER_CONFIG_DIR="$(dirname "$NM_DIR")"
  if [[ ! -d "$BROWSER_CONFIG_DIR" ]]; then
    info "Skipping $BROWSER (not installed)"
    SKIPPED=$((SKIPPED + 1))
    continue
  fi

  mkdir -p "$NM_DIR"
  echo "$MANIFEST_CONTENT" > "$NM_DIR/$MANIFEST_NAME"
  success "[$BROWSER] Manifest written: $NM_DIR/$MANIFEST_NAME"
  INSTALLED=$((INSTALLED + 1))
done

if [[ $SKIPPED -gt 0 ]]; then
  info "$SKIPPED browser(s) skipped (not installed on this system)"
fi

if [[ $INSTALLED -eq 0 ]]; then
  error "Could not install manifest — no NativeMessagingHosts directory found."
fi

# ── Python dependencies ────────────────────────────────────────────────────────

info "Installing Python dependencies…"
# Create venv if it doesn't exist yet
if [[ ! -f "$VENV_PYTHON" ]]; then
  info "Creating virtual environment at $VENV_DIR …"
  "$(command -v python3)" -m venv "$VENV_DIR" \
    || error "Failed to create venv. Install python3-venv: sudo apt install python3-venv"
  PYTHON_BIN="$VENV_PYTHON"
  # Update wrapper to use venv Python
  sed -i "s|exec .*main.py|exec \"$PYTHON_BIN\" \"$HOST_SCRIPT\"|" "$WRAPPER"
fi
"$PYTHON_BIN" -m pip install --quiet -r "$NATIVE_DIR/requirements.txt" \
  && success "Python dependencies installed." \
  || warn "pip install failed. Run manually: $VENV_DIR/bin/pip install -r native_host/requirements.txt"

# ── Tesseract check ───────────────────────────────────────────────────────────

if command -v tesseract &>/dev/null; then
  TESS_VER=$(tesseract --version 2>&1 | head -1)
  success "Tesseract found: $TESS_VER"
else
  warn "Tesseract not found in PATH."
  warn "Install it:"
  if [[ "$OS" == "Darwin" ]]; then
    warn "  brew install tesseract tesseract-lang"
  else
    warn "  sudo apt install tesseract-ocr tesseract-ocr-deu"
  fi
fi

# ── Done ──────────────────────────────────────────────────────────────────────

echo ""
success "Installation complete!"
echo ""
echo "  Next steps:"
echo "   1. Restart Chrome completely (all windows)."
echo "   2. Click the Speaksel icon or press Ctrl+Shift+S on any page."
echo "   3. TTS uses Microsoft Edge neural voices (free, no API key, needs internet)."
echo ""
