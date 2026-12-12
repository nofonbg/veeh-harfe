# Notations-Dolmetscher

Verwandelt eigene Notendateien oder erkannte Noten aus Bild/PDF (Hinweise beachten) in druckbare
Veeh-Harfen-Spielblätter – und per Export übersetzt zurück in alle Eingangsformate
(ABC, MusicXML, MIDI, LilyPond).

> **Wichtig:** Alle Formate bis einschließlich ABC/LilyPond werden **komplett
> im Browser** umgewandelt – dafür braucht es **weder Audiveris noch den
> OMR-Helfer**.   
> Nur **Bild- und PDF-Erkennung (OMR)** ist optionales
> Zusatz-Werkzeug und nutzt den lokalen Helper. Ohne Helper: App funktioniert
> weiterhin für MIDI/MuseScore/MusicXML/ABC/LilyPond; Bilder haben einen
> Browser-Minimal-OMR als Fallback, PDFs zeigen nur die Dateivorschau.

## Starten

Irgendein statischer Server im Ordner `web/`, z. B.:

    python3 -m http.server 8765

danach im Browser `http://127.0.0.1:8765/` öffnen.
(Ein Server ist nötig, weil ES-Module nicht per `file://` geladen werden.)

## Features

### Unterstützte Formate

**1) Direkte Umwandlung – ohne Zusatzsoftware, komplett im Browser:**
- **MIDI** (`.mid`/`.midi`): Kanalauswahl oder Oberstimme-Modus, Taktzahl
- **MuseScore** (`.mscz`/`.mscx`): Staff-Auswahl, Taktbereich (ab Takt + Takte)
- **MusicXML** (`.musicxml`/`.xml`/`.mxl`): direkt, z. B. von MuseScore-Export
- **ABC-Notation** (`.abc`/`.abh`)
- **LilyPond** (`.ly`/`.ily`)

**2) Noten-Erkennung aus Bild/PDF (OMR) – optional, nur für diese Formate:**
- **Bild** (`.png`/`.jpg`/`.jpeg`/`.gif`/`.webp`): OMR über den lokalen
  Audiveris-Helfer (`tools/start-omr-helper.sh` bzw. Windows
  `tools\start-omr-helper.bat`, macOS/Linux/Windows-Erkennung automatisch);
  **ohne Helper** greift ein Browser-Minimal-OMR als Fallback
- **PDF** (`.pdf`): wie Bild, aber ohne Fallback – ohne Helper erscheint nur
  die Dateivorschau mit Hinweis. Mehrseitige PDFs: Seiten-Auswahl vorher im UI
- **Audiveris-Installation** (AGPL-3.0): siehe „Lizenzen & Quellen“ unten und
  `../tools/README.md` – muss manuell installiert werden

### Unterstützte Instrumente + automatische Layoutanpassung
- **Harfen-Auswahl** (links unter „Optionen"): die drei gängigen Veeh-Harfen-Typen: 
	- **Standard 25** (g–gʼʼ),
	- **Basis 18** (h–eʼʼ) und 
	- **Solo 37** (G–gʼʼ, drei Oktaven).
  Basis 18/Solo 37 nach Herstellerangabe (Basis 18: eigene Messung bestätigt).
- Beim Wechsel des Harfen-Typs passt sich das Blatt automatisch an: eigener
  Saitensatz, Saiten-Labels, Kalibrierlinie, Druckangabe und Seitenformat.
  Die **Standard-Harfe druckt auf A4 quer**, die **Solo-Harfe auf A3 quer**,
  **Basis 18 auf A4 Hochformat** (laut `harp.js`).
- Drucken mit „Tatsächliche Größe / 100 %".

### Transponieren
- **Automatik:** alle erkannten Töne werden als Ganzes in den Saitenumfang der
  gewählten Harfe gelegt – Transponieren bevorzugt, chromatisch der kleinste 
  nötige Versatz; nicht spielbare Töne werden als Lücken markiert und gemeldet.
- **Manuell zusätzlich:** „Versatz"-Dropdown mit 11 Halbton-Stufen um den
  automatischen Versatz zu überschreiben (bestes Ergebnis immer auswählbar).

### Taktbereich
- Dialog „Stimmen, Kanäle & Takte", Gruppe „3. Bereich" (unter der
  2. Stimme): **Ab Takt** + **Takte** begrenzen den Inhalt auf einen
  Ausschnitt – für alle Formate. „Ab Takt" ist nur aktiv, wo der Typ
  einen Starttakt kennt (bei MIDI, MusicXML und Bild/PDF-OMR
  ausgegraut); bei ABC/LilyPond steht für das ganze Stück „alle" im
  leeren Feld, die Obergrenze folgt dort der erkannten Gesamttaktzahl
  der Datei. Die erkannte Taktzahl wird vorgeschlagen und kann
  korrigiert werden – Änderungen wirken sofort auf Vorschau,
  Wiedergabe und PDF-Export.

### Stimmauswahl / Melodieerkennung
- **MIDI:** Kanal-Auswahl oder „Oberstimme" (höchste Note über alle Kanäle als
  Melodie).
- **MuseScore:** Staff-Auswahl (Vorwahl: erster Staff mit Noten).
- **ABC/LilyPond:** Stimmen-Auswahl (`<< … \\ >>`-Voices), Töne pro Stimme sichtbar.

### Seiten
- **Aufteilung über mehrere Seiten nach Wahl:** passt der Inhalt nicht auf eine
  Seite (Notenabstand würde komprimiert), kann frei gewählt werden zwischen
  1 Seite (Abstand verkleinert) und n Seiten (normaler Notenabstand);
  Taktstriche folgen den echten Taktgrenzen über alle Seiten (T-Nummern am
  linken Rand entfallen im App-Blatt – beim Druckmaßstab passt kein Rand).

### Abspielen
- ▶/■-Wiedergabe mit freiem **Tempo (BPM)**; die laufende Note wird auf dem
  Blatt farbig markiert. Zupf-Klang über Web Audio API, keine Libraries.
  Die Wiedergabe folgt dem gewählten Harfen-Profil (Saite = Tonhöhe).

### Korrekturen (Mini-Editor)
- Permanent verfügbar: Schwebt der Cursor über einer Note im Blatt, werden
  **Tonhöhe und Tonlänge** eingeblendet (z. B. „f♯ʼ, 1/2").
- Klick auf eine Note öffnet einen Dialog zum Ändern von beidem –
  Schreibweise wie im Blatt (deutsche Varianten wie „fis'" werden anerkannt),
  Länge als Bruch (z. B. `3/4`). Änderungen wirken sofort auf Vorschau,
  Wiedergabe und PDF-Export.
- **Textblöcke** einfügen und editieren
- **Linien** z. B. für Wiederholungsklammern können gesetzt und editiert werden (STRG-/Cmd-Klick für vertikal/horizontales Einrasten)

### PDF-Export
- **WYSIWYG:** speichert direkt eine `.pdf`-Datei (kein Druckdialog) – genau
  die Seiten, die die App zeigt, 300 dpi, DIN A4 hoch oder quer gemäß Harfe.
- Kalibrierlinie/Marken für das Einlegen unter die Saiten; im Blattkopf steht
  nur der Einlege-Hinweis – die Aufnahme-Details stehen im UI (Ergebnis-Karte).

### Sonstiges
- Beispiel „Hänschen klein" (gemeinfrei) wird beim Start automatisch geladen
  inkl. Umrechnung beim Harfen-Wechsel.
- Busy-Anzeige mit Fortschrittsbalken und Sekunden-Zähler während OMR/Export.
- Während der OMR wird keine Original-Datei angezeigt, sondern ein
  neutraler Platzhalter mit Dateinamen.
- Deutsche Notation (klein geschrieben): B♭ heißt „b", B natur heißt „h",
  E♭ heißt „e♭" (Großbuchstaben nur offiziell ab der Großen Oktave);
  Vorzeichen/Tonarten aus der Quelle.
- Komplett statisch/offline nutzbar; der OMR-Helfer ist optional (lokaler
  Audiveris-Start) und **nur** für Bild/PDF-OMR nötig – alle übrigen Formate
  laufen ganz ohne ihn.

## Struktur

| Datei | Inhalt |
|---|---|
| `index.html` | Upload-Zone, Steuerung (Karten-Gruppen links), Vorschau (rechts) |
| `css/style.css` | Zwei-Spalten-Layout „Karten", gruppierte Optionen, Busy-Stil |
| `js/veeh.js` | Kern: Saite-Layout, `generateVeehSvg()` eigener Saitensatz pro Harfe |
| `js/midi.js` | MIDI-Parser + `midiToMelody()` mit Umfang |
| `js/mscz.js` | MuseScore-Parser + `msczToMelody()`|
| `js/musicxml.js` | MusicXML-Parser (OMR-Helfer-Output + Direkt-Import) |
| `js/abc.js` | ABC-Notation-Parser (relative Töne, Voices, Vorzeichen) |
| `js/lilypond.js` | LilyPond-Subset-Parser (`.ly`/`.ily`, Voices) |
| `js/omr.js` | Browser-Minimal-OMR (Pixel → Notenköpfe), Fallback ohne Helfer |
| `js/filekind.js` | Dateityp-Erkennung (Name/Inhalt/MIME) |
| `js/harp.js` | `HARP_PROFILES`: Standard 25 / Basis 18 / Solo 37 (Platzhalter), Umfang + Seitenformat |
| `js/app.js` | Upload → Typkennung → Parser → SVG-Vorschau; Harfen-Wechsel, Versatz, Seiten |
| `js/player.js` | Abspielfunktion (Web Audio API): Zupf-Klang, Tempo, Note-Highlight |
| `js/pdf.js` | WYSIWYG-PDF-Export (jsPDF, 300 dpi, hoch/quer) |
| `js/print.js` | Fallback-Druckfenster (Kalibrierseite + Blätter) |
| `js/zip.js` | Minimal-ZIP-Reader (STORED/DEFLATE via browsernatives `DecompressionStream`) |
| `js/xml.js` | Minimal-XML-Parser (Browser + Node) |
| `js/vendor/jspdf.umd.min.js` | vendored jsPDF (einzige externe Library, nur für Export) |
| `package.json` | nur `{ "type": "module" }` für Node-Test |


## Lizenzen & Quellen (OMR-Werkzeuge)

- **Audiveris** (OMR-Engine für Bild/PDF): **AGPL-3.0**, Quelle
  <https://github.com/Audiveris/audiveris> (Downloads ausschließlich über die
  [Releases](https://github.com/Audiveris/audiveris/releases) dieses Repos –
  die Seiten `audiveris.com`/`audiveris.net` sind laut dem offiziellen README
  Phishing-Seiten und müssen gemieden werden). Die App wird **unverändert als
  separates lokales Programm** per Kommandozeile (`-batch -transcribe -export`)
  aufgerufen und kommuniziert nur über Dateien (Bild rein → MusicXML raus);
  kein Code wird eingebunden oder weitergegeben, daher keine Lizenzauswirkungen
  auf dieses Projekt (AGPL §5 „aggregate“/§2: Output gehört nicht der Lizenz
  an – es sind ohnehin die eigenen Noten). Eine teilweise „Engine-only“-Variante
  existiert nicht: Die Releases enthalten nur die komplette App (mit
  JRE), der Batch-Modus ist ein Flag derselben Anwendung; eine Teilmenge aus
  den Quellen zu bauen wäre unverändert AGPL-lizenziert und deutlich mehr
  Aufwand. Die App selbst ist deshalb **nicht** im Repo (`.gitignore`).
- **poppler** (`pdftoppm`/`pdfinfo`, via Homebrew): GPL-2.0-or-later,
  ebenfalls nur als externes Kommandozeilen-Tool aufgerufen, nicht
  eingebunden (<https://poppler.freedesktop.org>).
- **jsPDF** (`js/vendor/`): MIT-Lizenz (<https://github.com/parallax/jsPDF>).
- **MusicXML**: offener, gebührenfreier Standard (W3C/MusicXML), keine
  Lizenzpflichten für erzeugte Dateien.

## Lizenz

MIT-Lizenz (siehe [`LICENSE`](../LICENSE) im Projektstammverzeichnis).
Urheberrechtlich geschütztes Notenschrifttum wird nicht mitverteilt;
die App ist für eigene Partituren und gemeinfreies Material bestimmt.
