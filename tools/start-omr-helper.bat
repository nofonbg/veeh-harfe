@echo off
rem Startet den lokalen OMR-Helfer (Audiveris-Bruecke fuer die Web-App).
rem Unter macOS/Linux: tools/start-omr-helper.sh. Das System und damit der
rem Audiveris-Pfad wird vom Helfer automatisch erkannt - Voraussetzung:
rem Audiveris installiert (MSI/winget/scoop, siehe tools\README.md),
rem Java (JDK) und poppler (pdftoppm/pdfinfo) im PATH.
rem
rem   tools\start-omr-helper.bat       (Fenster offen halten; Strg+C beendet)
rem
rem Die Web-App (http://127.0.0.1:8765) nutzt den Helfer automatisch fuer
rem Bild-/PDF-Uploads, sobald er laeuft.

cd /d "%~dp0.."

where java >nul 2>nul
if errorlevel 1 (
  echo Java ^(JDK^) nicht gefunden - Installation siehe tools\README.md
  pause
  exit /b 1
)

if not exist tools\OmrHelper.class (
  echo Uebersetze OmrHelper.java ...
  javac -d tools tools\OmrHelper.java
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

java -cp tools OmrHelper
if errorlevel 1 pause
