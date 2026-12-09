#!/bin/sh
# Startet den lokalen OMR-Helfer (Audiveris-Brücke für die Web-App).
# Läuft unter macOS und Linux (unter Windows: tools\start-omr-helper.bat).
# Das System (macOS/Windows/Linux) und damit der Audiveris-Pfad wird vom
# Helfer automatisch erkannt – Voraussetzung: Audiveris installiert
# (siehe tools/README.md), Java (JDK) und poppler (pdftoppm/pdfinfo) im PATH.
#
#   ./tools/start-omr-helper.sh        # startet im Vordergrund (Strg+C beendet)
#
# Die Web-App (http://127.0.0.1:8765) nutzt den Helfer automatisch für
# Bild-/PDF-Uploads, sobald er läuft.

cd "$(dirname "$0")/.." || exit 1

if ! command -v java >/dev/null 2>&1; then
  echo "Java (JDK) nicht gefunden – Installation siehe tools/README.md" >&2
  exit 1
fi

if [ ! -f tools/OmrHelper.class ]; then
  echo "Übersetze OmrHelper.java …"
  javac -d tools tools/OmrHelper.java || exit 1
fi

exec java -cp tools OmrHelper
