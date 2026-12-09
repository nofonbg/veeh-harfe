# OMR-Werkzeuge (lokaler Noten-Erkennungs-Helfer)

Dieser Ordner enthält alles, was die Web-App (`web/`) für das automatische
Auslesen von Noten aus Bildern und PDFs braucht. **Nur lokal, nicht im Repo**
(Audiveris-Installation + Kompilat), ausgenommen `OmrHelper.java`,
`start-omr-helper.sh`, `start-omr-helper.bat` und diese Datei.

Der Helper erkennt das Betriebssystem (macOS/Windows/Linux) und den
Audiveris-Pfad automatisch (siehe „Umgebungsvariablen“ unten).

## Bestandteil: Audiveris (OMR-Engine)

**Lizenz/Quelle:** Audiveris steht unter **AGPL-3.0**
(<https://github.com/Audiveris/audiveris>, Datei `LICENSE`). Downloads
ausschließlich von der [Releases](https://github.com/Audiveris/audiveris/releases)-Seite
dieses Repos – die Seiten `audiveris.com`/`audiveris.net` sind laut dem
offiziellen README **Phishing-Seiten** (Issue [#934](https://github.com/Audiveris/audiveris/issues/934))
und dürfen nicht verwendet werden.

**Warum die komplette App:** Es gibt keine „Engine-only“- oder Headless-Auslieferung;
die Releases enthalten nur die vollständige App (inkl. JRE), und der von uns
genutzte Batch-Modus (`-batch -transcribe -export`) ist ein Flag derselben
Anwendung. Eine Teilmenge aus den Quellen zu bauen wäre ebenfalls AGPL und
deutlich mehr Aufwand. Wir rufen die unveränderte App deshalb nur als
**separates lokales Programm** per Kommandozeile auf (Kommunikation ausschließlich
über Dateien: Bild rein → MusicXML raus). Kein Audiveris-Code wird in dieses
Projekt eingebunden oder weitergegeben; die App und das Kompilat des Helpers
sind daher per `.gitignore` ausgeschlossen.

**Installation** – je nach Betriebssystem (immer von den offiziellen
GitHub-Releases; Java/JDK wird zusätzlich benötigt, um den Helper zu
starten – die App bringt für den Audiveris-Betrieb ein eigenes JRE mit):

*macOS:*

1. DMG laden (Arm64-Mac):
   https://github.com/Audiveris/audiveris/releases → `Audiveris-5.11.0-macosx-arm64.dmg`
2. In diesen Ordner kopieren und Entfernen der Quarantäne:
   ```sh
   cp -R /Volumes/Audiveris*/Audiveris.app tools/
   xattr -dr com.apple.quarantine tools/Audiveris.app
   ```
3. Prüfen:
   ```sh
   tools/Audiveris.app/Contents/MacOS/Audiveris -version
   ```
(Nach der Installation ist die DMG-Datei entbehrlich und kann gelöscht werden.)

*Windows:*

1. MSI laden:
   https://github.com/Audiveris/audiveris/releases → `Audiveris-5.11.0-windows-x86_64.msi`
   und ausführen (Alternative: `winget install Audiveris` oder
   `scoop install audiveris` – der Helper findet auch einen PATH-Shim)
2. Zusätzlich poppler installieren (für `pdftoppm`/`pdfinfo`, z. B.
   `winget install oschwitzer.poppler`) und in den PATH legen
3. Prüfen:
   ```bat
   "%ProgramFiles%\Audiveris\Audiveris.exe" -version
   ```

*Linux:*

1. deb laden:
   https://github.com/Audiveris/audiveris/releases → z. B.
   `Audiveris-5.11.0-ubuntu24.04-x86_64.deb`
2. Installieren + poppler nachziehen:
   ```sh
   sudo apt install ./Audiveris-*.deb poppler-utils
   ```
   Alternative: `flatpak install flathub org.audiveris.audiveris`
   (der Helper nutzt dann automatisch `flatpak run …`)
3. Prüfen:
   ```sh
   audiveris -version    # bzw. /opt/audiveris/bin/Audiveris -version
   ```

## Bestandteil: OmrHelper (lokale HTTP-Brücke)

`OmrHelper.java` ist eine einzige JDK-Datei (keine Abhängigkeiten, kein
Python) und lauscht auf `127.0.0.1:8766`:

- `GET  /ping` → `{"ok":true}` (Erreichbarkeits-Check der Web-App)
- `POST /pdfpages?name=DATEI` mit rohen PDF-Bytes → `{"ok":true,"pages":N}`
  (Seitenanzahl via `pdfinfo`; die Web-App fragt damit bei mehrseitigen
  PDFs zuerst, welche Seiten ausgewertet werden sollen)
- `POST /omr?name=DATEI[&pages=1,3]` mit rohen Dateibytes →
  `{"ok":true,"pages":[{"name":…,"musicxml":…}]}`
  (`pages` = 1-basierte Seitenauswahl, nur für PDF; ohne Angabe alle Seiten)

Ablauf: Bild/PDF temporär speichern → PDF seitenweise mit `pdftoppm`
(poppler, via Homebrew; ebenfalls GPL-2.0-or-later, nur als externes CLI-Tool
aufgerufen, nicht eingebunden) rastern → `Audiveris -batch` → `.mxl` (ZIP mit
MusicXML) → als JSON mit MusicXML-Text zurückgeben.

### Start

```sh
./tools/start-omr-helper.sh        # macOS/Linux: übersetzt bei Bedarf und startet
```

```bat
tools\start-omr-helper.bat         :: Windows: dito
```

Läuft der Helper, nutzt die Web-App (http://127.0.0.1:8765) ihn bei
Bild-/PDF-Uploads automatisch. Läuft er nicht, greift bei Bildern ein
Browser-Minimal-OMR (`web/js/omr.js`); bei PDFs erscheint ein Hinweis.

### Umgebungsvariablen

- `OMR_PORT` – Port (Standard 8766)
- `AUDIVERIS_BIN` – Pfad zum Audiveris-Binary (überschreibt die automatische
  Erkennung; ohne Angabe wird systemtypisch gesucht: macOS
  `tools/Audiveris.app` bzw. `/Applications`, Windows `%ProgramFiles%\Audiveris\`
  bzw. PATH, Linux PATH bzw. `/opt/audiveris/bin/` bzw. Flatpak)

## Manuelle Prüfung (ohne Web-App)

```sh
curl -s http://127.0.0.1:8766/ping
curl -s -X POST --data-binary @pfad/zur/partitur.png \
  "http://127.0.0.1:8766/omr?name=test.png" | head -c 400
```
