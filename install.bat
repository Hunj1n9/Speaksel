@echo off
setlocal enabledelayedexpansion
:: install.bat — Register the Speaksel native messaging host on Windows
:: Usage: install.bat <EXTENSION_ID>

title Speaksel OCR TTS Installer

:: ── Args ─────────────────────────────────────────────────────────────────────

set EXTENSION_ID=%~1

if "%EXTENSION_ID%"=="" (
    echo.
    echo  Usage: install.bat ^<EXTENSION_ID^>
    echo.
    echo  Where to find your extension ID:
    echo   1. Open Chrome and go to chrome://extensions
    echo   2. Enable Developer Mode (top-right toggle^)
    echo   3. Load the 'extension\' folder with 'Load unpacked'
    echo   4. Copy the generated ID (e.g. abcdefghijklmnopqrstuvwxyz123456^)
    echo.
    pause
    exit /b 1
)

:: ── Paths ─────────────────────────────────────────────────────────────────────

set SCRIPT_DIR=%~dp0
set NATIVE_DIR=%SCRIPT_DIR%native_host
set HOST_SCRIPT=%NATIVE_DIR%\main.py
set TEMPLATE=%NATIVE_DIR%\com.speaksel.ocr_tts.json.template
set MANIFEST_NAME=com.speaksel.ocr_tts.json
set MANIFEST_PATH=%NATIVE_DIR%\%MANIFEST_NAME%
set WRAPPER=%NATIVE_DIR%\speaksel_host.bat

if not exist "%HOST_SCRIPT%" (
    echo [error] Native host not found: %HOST_SCRIPT%
    pause
    exit /b 1
)

:: ── Find Python ───────────────────────────────────────────────────────────────

for /f "delims=" %%P in ('where python 2^>nul') do (
    set PYTHON_BIN=%%P
    goto :found_python
)
echo [error] python not found in PATH. Install Python 3.8+ and add to PATH.
pause
exit /b 1
:found_python
echo [info]  Using Python: %PYTHON_BIN%

:: ── Create wrapper bat ────────────────────────────────────────────────────────

echo @echo off > "%WRAPPER%"
echo "%PYTHON_BIN%" "%HOST_SCRIPT%" %%* >> "%WRAPPER%"
echo [ok]    Created wrapper: %WRAPPER%

:: ── Write native messaging manifest ──────────────────────────────────────────
:: PowerShell is used for the string replacement to avoid escaping hell.

powershell -NoProfile -Command ^
  "(Get-Content '%TEMPLATE%') ^
   -replace 'NATIVE_HOST_PATH', '%WRAPPER:\=\\%' ^
   -replace 'EXTENSION_ID', '%EXTENSION_ID%' ^
   | Set-Content '%MANIFEST_PATH%'"

if errorlevel 1 (
    echo [error] Failed to write manifest. Is PowerShell available?
    pause
    exit /b 1
)
echo [ok]    Manifest written: %MANIFEST_PATH%

:: ── Register in Windows Registry (all Chromium-based browsers) ──────────────

set HOST_KEY=NativeMessagingHosts\com.speaksel.ocr_tts

for %%B in (
    "Chrome:HKCU\Software\Google\Chrome\%HOST_KEY%"
    "Chromium:HKCU\Software\Chromium\%HOST_KEY%"
    "Brave:HKCU\Software\BraveSoftware\Brave-Browser\%HOST_KEY%"
    "Edge:HKCU\Software\Microsoft\Edge\%HOST_KEY%"
    "Opera:HKCU\Software\Opera Software\Opera Stable\%HOST_KEY%"
) do (
    for /f "tokens=1,2 delims=:" %%x in (%%B) do (
        reg add "%%y" /ve /t REG_SZ /d "%MANIFEST_PATH%" /f >nul 2>&1
        if not errorlevel 1 (
            echo [ok]    [%%x] Registry key set
        ) else (
            echo [info]  [%%x] Skipped or not installed
        )
    )
)

:: ── Python dependencies ────────────────────────────────────────────────────────

echo [info]  Installing Python dependencies...
"%PYTHON_BIN%" -m pip install --quiet -r "%NATIVE_DIR%\requirements.txt"
if errorlevel 1 (
    echo [warn]  pip install failed. Run manually:
    echo         pip install -r native_host\requirements.txt
) else (
    echo [ok]    Python dependencies installed.
)

:: ── Tesseract check ───────────────────────────────────────────────────────────

where tesseract >nul 2>&1
if errorlevel 1 (
    echo [warn]  Tesseract not found in PATH.
    echo [warn]  Download installer from: https://github.com/UB-Mannheim/tesseract/wiki
    echo [warn]  Add Tesseract to PATH and install German language data.
) else (
    echo [ok]    Tesseract found.
)

:: ── Done ──────────────────────────────────────────────────────────────────────

echo.
echo  [ok] Installation complete!
echo.
echo   Next steps:
echo    1. Set GOOGLE_APPLICATION_CREDENTIALS environment variable to your key JSON:
echo       setx GOOGLE_APPLICATION_CREDENTIALS "C:\path\to\key.json"
echo    2. Restart Chrome completely (all windows).
echo    3. Click the Speaksel icon or press Ctrl+Shift+S on any page.
echo.
pause
