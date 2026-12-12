# Zweite Stimme nachladen – Plan

Branch: `dolmetscher` (ab `ab84307`). Ziel: Bereits berechnete und gerenderte
Seiten können um eine **zweite Stimme** ergänzt werden – nachgeladen aus
**allen möglichen Quellen**, einschließlich OMR. Sobald die zweite Stimme
berechnet ist, wird der Versatz über den **gemeinsamen Umfang beider Stimmen
neu bestimmt** („ggf. neu transponieren").

Entschieden: Die zweite Stimme wird im **bestehenden Dialog „Stimmen, Kanäle &
Takte …"** ergänzt (Gruppe „Zweite Stimme"); der Dialog wird ggf. zweispaltig –
die endgültige Layout-Entscheidung fällt bei der Umsetzung.

---

## 1. Zielbild

Nach dem ersten Laden (Seite 1..n berechnet + gerendert) wird die zweite
Stimme über den **bestehenden Dialog „Stimmen, Kanäle & Takte …"** ergänzt
(neue Gruppe „Zweite Stimme"; der Dialog wird ggf. zweispaltig – siehe §4.5).
Der Nutzer wählt die Stimme aus einer beliebigen Datei (oder aus dem bereits
geladenen/erkannten OMR-Ergebnis) – Part/Kanal/Staff/Stimme je nach Typ –,
optional mit Zeitversatz.
Die App rechnet die zweite Stimme, legt **beide Stimmen mit einem gemeinsamen
Versatz in den Harfen-Umfang** und rendert die Seiten neu – Stimme 1 rot/schwarz,
Stimme 2 blau (bestehende Zweifarb-Darstellung). Wiedergabe, Seitenwahl,
Versatz-Dropdown, Notationstext und Export arbeiten danach mit dem Merge-Ergebnis.

Anwendungsfall, der alles zeigt: Hausschlüsseltanz, OMR Seite 4 – die Seite
liefert 4 monophone Parts (P1–P4 „Voice"; P5 „Piano" ist leer). Bisher wird nur
P1 gerendert. Nach dem Nachladen von P2 (gleiches OMR-Ergebnis, kein erneuter
OMR-Lauf nötig) erscheinen beide Stimmen auf einem Blatt, gemeinsam transponiert.

---

## 2. Bestand – was schon da ist (und wiederverwendet wird)

| Baustein | Ort | Zustand |
|---|---|---|
| Zweistimmiges Rendern (Zeit-Modus) | `veeh.js` (`isTime`, `VOICE_STROKE = ['#c1272d','#2c60c1']`, `ptsByVoice`) | fertig: `t` + `voice` 0\|1; gleichzeitige Töne teilen sich die Zeile; Stimme 2 blau |
| Mehrseiten im Zeit-Modus | `veeh.js` `splitMelody` (`timeOffset`), `app.js` `pageBarLines`/`pageRepeats` | fertig |
| Zweistimmige Wiedergabe | `player.js` `planPlayback` (Zeit-Modus: Onsets sortiert, Länge = Spanne) | fertig |
| Zwei Kanäle aus EINER MIDI-Datei | `midi.js` `twoChannelMelody` | **Vorbild**: Roh-Ereignisse `{voice,t,pitch,beats}` → ein gemeinsames `fitPitchesToRange` über alle Töne → Zeit-Modus-Melodie; `info.twoVoices`, `totalBeats` = Spanne |
| Transpositions-Engine | `midi.js` `fitPitchesToRange` (k ∈ −48..48, Lücken ×10000 + Überlauf, Oktav-Präferenz, `autoShift`, manueller Versatz 1:1) | fertig |
| Voice 2 aus ABC/LilyPond (eine Datei) | `app.js` `convertAbc`/`convertLily` (`#scoreVoice2`) | fertig (eigenes Dateiformat) |
| Part-Wahl im MusicXML-Parser | `musicxml.js` `musicXmlToMelody({ part })` (1-basiert, validiert), `parseMusicXmlInfo` → `{parts, partNames, measures, notesPerPart}` | fertig – **nur die UI fehlt** |
| OMR-Seiten-Cache | `state.omrPages` = `[{name, musicxml}]` – jede Seite enthält ALLE Parts | vorhanden; Part 2..n sind bereits im Speicher |
| IR mit Stimmen-Array | `score.js` (`voices[]`, `normalizeScore`, `scoreTotalBeats` = Maximum über t+dur) | fertig; Exporter lesen Mehrstimmiges |
| Versatz-UI | `setupShiftControls` (beste ±5), `state.shiftOverride` (geclamped), `runConversion`/`reconvertWithShift` | fertig – muss nach Merge auf gemeinsamen Umfang neu laufen |
| OMR-Seitenauswahl-Dialog | `askPdfPages` + `fetchHelperOmr(file, pageSel)` | fertig – für Nachladen aus NEUER PDF/Bild wiederverwendbar |
| Notiz-Editor | `#vn{index}` → `state.melody[idx]`, `idMap` = echte Melodie-Indizes | funktioniert im Zeit-Modus bereits (MIDI-Zweistimmig) |

**OMR-Befund (Hausschlüsseltanz, Seite 4, Audiveris 5.11):**
`<part id="P1..P4">` = je 12 monophone Noten (3/4, divisions 2, fifths −2,
Takt 0 `implicit="yes"` = Auftakt), `<part id="P5">` („Piano") = 0 Noten.
Die aktuelle Seite stammt aus P1 (`applyOmrPages` hartkodiert `part: 1`).
P2–P4 liegen unangetastet im Cache.

---

## 3. Lücken

1. **Kein Nachladen nach dem Rendern**: `loadFile` ersetzt den kompletten State
   (Melodie, `shiftOverride`, `omrPages`, `editTexts` …). Es gibt keinen Weg,
   eine zweite Quelle obendrauf zu legen.
2. **Part 2..n unerreichbar**: `applyOmrPages` nutzt fest `part: 1`; es gibt
   keine Part-Auswahl im UI, obwohl `parseMusicXmlInfo` die Parts und Namen
   liefert.
3. **Kein Zeit-Alignment über Quellen hinweg**: alle Zweistimmig-Pfade
   (`twoChannelMelody`, ABC/Lily `voice2`) setzen eine gemeinsame Zeitachse
   innerhalb EINER Datei voraus.
4. **Transposition ist pro Quelle**: `autoShift`/`shiftOverride` werden je
   Konvertierung über DIESEN Quellen-Umfang bestimmt. Nach dem Merge muss der
   Versatz über den **Vereinigungs-Umfang beider Stimmen** neu laufen.
5. **Export/Notationstext sind eintimmig gebaut**: `buildExportScore` baut die
   IR aus einer Quelle; der Notationstext (`editTexts`) wird pro Ziel aus dieser
   IR erzeugt.

---

## 4. Ziel-Architektur

### 4.1 State

```js
state.voice2 = {
  fileName: '…',          // Quell-Name (Anzeige)
  kind: 'omr'|'musicxml'|'midi'|'mscz'|'abc'|'lilypond'|'image',
  buf: ArrayBuffer,        // Quell-Puffer (für Neu-Konvertierung)
  pages: null,             // OMR/MusicXML: gecachte Seiten [{name, musicxml}]
  sel: { part, channel, staff, voice },  // Stimmen-Wahl je Typ (unzutreffend = null)
  offsetBeats: 0,          // Zeitversatz Stimme 2 gegenüber Stimme 1 (Schläge)
  label: '…',              // Klartext für die Ergebnis-Zeile
}
```

- „2. Stimme nachladen" setzt/ersetzt `state.voice2` und hängt den Merge an.
- „2. Stimme entfernen" löscht ihn → Rückkehr zur eintimmigen Konvertierung
  (bestehender Pfad, unverändert).
- `loadFile` (neue Primär-Datei) löscht `state.voice2` wie alle anderen Zustände.
- `restoreLastGood`/`lastGood`: `voice2` gehört bewusst zum guten Blatt
  (anders als `omrPages`, das heute nicht mitgesichert wird): ein
  fehlgeschlagener Nachlade-Versuch darf den Merge nicht kosten.

### 4.2 Stimmen-Extraktion je Quelle (Nachladen-Matrix)

| Quelle für Stimme 2 | Extraktion | Alignment | Aufwand |
|---|---|---|---|
| **Gleiches OMR-/MusicXML-Ergebnis** (Part 2..n) | `musicXmlToMelody(page.musicxml, { part: k, raw: true })` – Parser steht; Cache bereits geladen | identisches Raster → Versatz 0 erzwungen | **klein (MVP)** |
| **Neues OMR-PDF/-Bild** | bestehender Pfad: `askPdfPages` → `fetchHelperOmr` → Seiten; dann Part-Wahl wie oben | t = 0 + optionales `offsetBeats` | mittel (Dialoge wiederverwenden) |
| MusicXML-Datei (.musicxml/.xml/.mxl) | wie oben, `state.voice2.pages` aus `readMusicXml` | t = 0 / Versatz | klein |
| MIDI-Datei | `midiToMelody(buf, { raw: true, channel: k })` (Roh-IR steht) | t = 0 / Versatz; gleiches Tempo vorausgesetzt | mittel |
| MuseScore (.mscz/.mscx) | `msczToMelody(buf, { raw: true, staff: k })` | t = 0 / Versatz | mittel |
| ABC / LilyPond-Datei | `abcToMelody`/`lilypondToMelody` (`raw: true`, zweite Stimme bzw. Stimme-Wahl) | t = 0 / Versatz | mittel |
| Bild (Browser-Minimal-OMR) | erkannte Melodie → `melodyToScore` (monophon) | t = 0 | klein, monophon |

Jede Extraktion liefert **Roh-Ereignisse** `{ t, dur, midi, chord }` auf ihrer
eigenen Zeitachse (kein Harfen-Umfang, kein Versatz – das passiert im Merge).
Bestehendes Muster: `midi.js` `rawMode`-Zweig, `score.js` `normalizeScore`.

### 4.3 Zeit-Alignment

- **Gleiche Quelle (gleiche OMR-Seiten, anderes Part)**: identisches Raster →
  `offsetBeats = 0`, Feld ausgeblendet/gesperrt. (Hausschlüsseltanz-Fall.)
- **Fremde Quelle**: `offsetBeats` in Schlägen (Viertel), Eingabe im Feld
  „Startversatz (Schläge)" der Dialog-Gruppe „Zweite Stimme"; Default 0
  („Anfang bündig"). Taktbasiertes Alignment (beide Quellen mit Taktart-Info)
  bleibt eine Möglichkeit für Phase 3, nicht MVP.
- Längen-Ungleichheit ist kein Fehler: `totalBeats` = Spanne (Maximum über
  t + dur beider Stimmen – wie `scoreTotalBeats` und `twoChannelMelody`).
  Die kürzere Stimme endet einfach früher.

### 4.4 Transposition nach dem Merge („ggf. neu transponieren")

Kernregel: **Ein gemeinsamer Versatz für beide Stimmen**, bestimmt über den
Vereinigungs-Umfang – wie bei `twoChannelMelody` (Zeilen 453–455 dort:
`fitPitchesToRange(allPitches, …)` über beide Kanäle).

Ablauf beim Merge:

1. Beide Stimmen als Roh-Pitches vorliegen (`rawA`, `rawB` mit `offsetBeats`).
2. `fitPitchesToRange(union(rawA, rawB), { shift, min, max })`:
   - `shift` = effektiver Versatz: `state.shiftOverride` (Nutzerwahl) geclamped
     um den **neuen** `autoShift` – bestehende Clamping-Logik aus
     `setupShiftControls` (Zeilen 242–246) gilt sinngemäß weiter.
   - `autoShift` = bester Versatz über den **gemeinsamen** Umfang. Weicht er
     vom bisherigen ab (Stimme 2 in anderer Tonlage/Oktave), rutscht das
     Dropdown-Mitte – das ist das „neu transponieren".
3. Beide Stimmen erhalten denselben Versatz; `transposed` wird **pro Stimme**
   gezählt und in der Ergebnis-Zeile ausgewiesen
   („… 12 + 12 Töne transponiert (gemeinsamer Versatz +2 Halbtöne)").
4. `outOfRange` je Stimme gesammelt (Warning-Zeile wie bisher, mit Quellen-Label).
5. `setupShiftControls` läuft auf dem gemergten `info` (Original-Tonlage =
   Vereinigungs-Rohbereich beider Stimmen im `shiftHint`).

**Mehrseitige OMR-Quellen** (mehrere Seiten, pro Seite einzeln oktaviert –
bestehendes Verhalten in `applyOmrPages`): die oktavierende Entscheidung pro
Seite wird künftig über den **Vereinigungs-Umfang beider Stimmen dieser Seite**
gefallen, damit beide Stimmen auf einer Seite in einem oktaven Zusammenhalt
bleiben; der globale Fit (Schritt 2) legt das Ergebnis abschließend in den
Harfen-Umfang. Der häufige Fall (eine Seite) reduziert sich auf: Roh-Vereinigung
→ gemeinsamer Fit.

### 4.5 UI – im bestehenden Dialog (entschieden)

Einstieg ist der existierende Knopf **„Stimmen, Kanäle & Takte …"**
(`#convertBtn` → `#convertDialog`) – keine eigene Sektion in der Karten-Spalte.
Der Dialog bekommt eine Gruppe **„Zweite Stimme"** nach dem bestehenden
`voice-group`-Muster (Titel + Wahl Elemente; Sektionen bleiben wie heute immer
sichtbar, nicht zum Typ passende Gruppen erklären das per Hinweis):

- **Gleiche OMR-/MusicXML-Quelle (MVP-Fall):** Part-Dropdown (Namen aus
  `parseMusicXmlInfo(...).partNames`, nur Parts > 1); die Wahl wirkt sofort
  (Dialog bleibt offen, Vorschau rechnet im Hintergrund neu – bestehendes
  Dialog-Muster). `offsetBeats` gesperrt auf 0 (identisches Raster).
- **Fremde Quelle:** Knopf „Datei wählen …" in der Gruppe (Datei-Annahmen wie
  `loadFile`), danach Stimmen-Wahl je Typ (MIDI: `channelInfo`; mscz:
  Staff-Liste; ABC/Lily: Stimmen-Liste; MusicXML/OMR: Part-Wahl) und Feld
  „Startversatz (Schläge)". OMR aus neuer PDF: bestehender Seiten-Dialog
  (`askPdfPages`) läuft zuerst, Ergebnis cached in `state.voice2.pages`.
- **„2. Stimme entfernen"** erscheint, sobald eine zweite Stimme aktiv ist.
- Die Gruppe ist deaktiviert (mit Hinweis), wenn die Primär-Stimme bereits
  zweistimmig ist (MIDI-Kanal-2-Modus; der Renderer kennt nur zwei Farben –
  siehe offene Fragen).
- **Layout:** einspaltig bleibt Default; wird die Gruppe den Dialog zu hoch,
  wechselt er auf zweispaltig (links Primär-Wahlen, rechts Zweite Stimme).
  Ob und wie – Entscheidung bei der Umsetzung („wird sich zeigen"),
  Style-Check im Browser.
- Der Hinweistext unter `#convertBtn` („Wahl der Hand-Stimmen …") nennt künftig
  auch die zweite Stimme.
- **Ergebnis-Zeile** unter der Vorschau: `… | 2. Stimme: <label> (Part 2
  „Voice", Versatz 0)` – so bleibt der Zustand auch bei geschlossenem Dialog
  sichtbar.
- Versatz-Dropdown, Seitenwahl, Wiedergabe, Notationstext: unverändert – sie
  lesen den gemergten `state.melody`/`state.info`.

### 4.6 Rendering, Seiten, Wiedergabe – keine Änderungen an `veeh.js`

- `buildPageSvgs` nutzt `state.info.totalBeats` (nach Merge = Spanne) –
  `minPages`/`maxPages`/Kompressions-Logik (minDy 6,6) bleiben unverändert,
  sie rechnen pro Schlag, nicht pro Note.
- `splitMelody` im Zeit-Modus (`timeOffset`) bereits vorhanden.
- Wiedergabe: `planPlayback` mischt beide Stimmen auf der Zeitachse; das
  Follow-Highlight (`followPlayback`) funktioniert über `#vn{index}` unverändert.
- Noten-Editor: Klick auf Stimme-2-Noten funktioniert (idMap = echte Indizes);
  Bearbeitung ändert `state.melody[idx]` wie bisher.

### 4.7 Export & Notationstext

- `buildExportScore`: bei vorhandenem Merge → IR mit **zwei Stimmen**
  (Roh-Ereignisse beider Quellen, `offsetBeats` auf Stimme 2 addiert; kein
  Harfen-Versatz im Export – wie bisher: der Dolmetscher konvertiert das Stück,
  nicht das Arrangement). Titel/Metadaten von Stimme 1.
- Notationstext-Editor (`editTexts`): wird nach Merge aus der zweistimmigen IR
  neu erzeugt (wie bei jedem Quellen-Wechsel); „Exportieren" lädt den
  bearbeiteten Text wie bisher.
- Veeh-PDF-Export: unangetastet (`saveSheetPdf` rendert `buildPageSvgs` –
  der Merge ist dort schon enthalten).

### 4.8 Neue Datei: `web/js/merge.js`

Reine Funktionen, ohne DOM – node-testbar wie die übrigen Module:

- `extractVoice2(source, sel, opts)` → `{ events, info }` (rohe Ereignisse;
 Dispatch je `kind`, wiederverwendet die bestehenden Parser im Roh-Modus).
- `mergeVoices(rawA, rawB, { offsetBeats, shift, min, max })` →
  `{ melody, info }` – Zeit-Modus-Melodie (`t`, `voice`, Veeh-Namen),
  gemeinsamer Fit, `transposed`/`outOfRange`/`range`/`totalBeats` gemergt,
  `info.twoVoices = true`, `info.voice2Label`.
- `app.js` bleibt Orchestrator: Dialog-Gruppe „Zweite Stimme",
  `runConversion`-Verlängerung
  (bei `state.voice2`: Stimme 1 konvertieren → `extractVoice2` → `mergeVoices`
  → `setupShiftControls` → `render`), State-Lebenszyklus.

---

## 5. Phasen

### Phase 1 – MVP: Stimme 2 aus demselben OMR-/MusicXML-Ergebnis (Part-Wahl)

Deckt den Hausschlüsseltanz-Fall vollständig ab; kein neuer OMR-Lauf, kein
Alignment-Problem (identisches Raster).

- `merge.js` (`extractVoice2` für musicxml/omr, `mergeVoices`).
- Part-Auswahl als Gruppe „Zweite Stimme" im Dialog „Stimmen, Kanäle & Takte …"
  (Namen aus `parseMusicXmlInfo`), Versatz 0 erzwungen.
- Gemeinsamer Versatz über Vereinigungs-Umfang; `shiftOverride` geclamped;
  Ergebnis-Zeile mit zwei `transposed`-Zahlen.
- „2. Stimme entfernen".
- Tests (siehe 6) + Browser-Verifizierung: Hausschlüsseltanz Seite 4,
  P1 + P2, zweifarbige Seite, Wiedergabe, Versatz-Umschalten.

**Akzeptanz:** Seite 4 zeigt beide Stimmen in Rot/Blau auf gemeinsamem Raster;
Versatz-Dropdown mittelt auf den gemeinsamen Umfang; Umschalten auf Seite 1..n
funktioniert; Bestands-Suite grün.

### Phase 2a – Stimme 2 aus anderer Seite (demselben OMR-Ergebnis) – implementiert

Zweiter Hausschlüsseltanz-Fall: Stimme 1 von Seite 4, Stimme 2 von Seite 5
(gleiches Raster, identische 82 Onsets) – ohne neuen OMR-Lauf und ohne
Part-Wahl, sondern über seitenweises Raster-Matching.

- `merge.js`: `onsetSignature(events)` (doppelfreie, sortierte Onset-Liste je
  Seite als „Raster") und `matchPagesByGrid(grids, v2Indices)` →
  `{ pairs, unmatched, flow }` – First-fit in Dokumentreihenfolge, jede
  Stimme-1-Seite höchstens einmal belegt, Stimme-2-Seiten ausgeschlossen,
  keine Seite ist ihr eigenes Gegenstück. `offsetBeats` bleibt 0: Das
  Raster-Matching ist die Voraussetzung für den Merge.
- Dialog: Unter-Gruppe „Zweite Stimme aus anderer Seite" (Seiten-Checkboxen
  mit Roh-Seitennamen, z. B. `page-05.mxl`), sichtbar nur ab zwei Seiten;
  mit der Part-Wahl kombinierbar – für dieselbe Seite gewinnt das Paar.
- `applyOmrPages`: zugeordnete Seiten verlassen die 1.-Stimme-Reihe und
  werden mit ihrem Gegenstück gemergt; unmatched Stimme-2-Seiten bleiben mit
  Warnung („kein Gegenstück") als Stimme 1 dran – kein Tonverlust.
  `v2Active = voice2Part || pairs.length` erzwingt Zeit-Modus für alle
  Flow-Seiten (nie Mix aus Zeit- und Sequenz-Modus).
- State: `state.voice2Pages` (0-basierte Indizes), validiert/dedupliziert in
  `applyOmrPages`, in `lastGood` mitgeführt, Reset in `loadFile` und
  `applyNotationEdit`; Export-Guard auf Seiten-Wahl erweitert.
- Tests: 8 neue Checks (Signatur, Matching-Fälle, Ende-zu-Ende
  Raster → Paar → Merge); Suite 149 PASS / 0 FAIL.

**Akzeptanz:** Checkboxen für Seite 5 + 7 liefern zwei zweistimmige Seiten
(Rot/Blau, je 164 Ereignisse) ohne Warnung; Abwählen stellt die Eintimmigkeit
wieder her; Bestands-Suite grün.

### Phase 2b – Stimme 2 aus anderem Dokument – implementiert

Dritter Hausschlüsseltanz-Fall: die beiden Stimmen liegen als zwei getrennte
Einzel-Seiten-PDFs vor (`…_4.pdf` = Stimme 1, `…_5.pdf` = Stimme 2) – kein
gemeinsames OMR-Ergebnis, keine Seiten-Wahl innerhalb eines Dokuments.

- `merge.js`: `matchDocPages(flowGrids, docGrids, docSel)` →
  `{ pairs: {doc, flow}[], unmatched }` – dieselbe Signatur-Logik wie
  `matchPagesByGrid`, aber die beiden Seiten liegen in getrennten Dokumenten
  (getrennte Signatur-Arrays). Die Haupt-Seiten kommen als Rest-Reihe
  (`match.flow`) hinein, Seiten-Wahl und Dokument-Wahl schließen sich nicht
  in die Quere. First-fit in Haupt-Seiten-Reihenfolge, jede Haupt-Seite
  höchstens einmal.
- Dialog: Unter-Block „Zweite Stimme aus anderem Dokument" – Datei-Wahl
  (PDF → OMR über den Helper, alle Seiten; MusicXML/.mxl direkt als eine
  Seite; andere Typen → Hinweis), Seiten-Checkbox-Liste (alle Seiten
  vorgewählt), „Entfernen".
- `applyOmrPages`: Dokument-Seiten werden gegen die Rest-Reihe der
  1.-Stimme-Seiten gematcht (Versatz 0 – gleiches Raster = gleicher Beginn);
  unzugeordnete Dokument-Seiten → Warning („nicht gemergt", das Haupt-Blatt
  verliert keinen Ton). Kollisionsfall: hat eine Haupt-Seite schon ein 2a-Paar,
  gewinnt das Paar – die Dokument-Seite wird gemeldet statt still zu verwerfen.
- Signatur des Dokuments über alle erkannten Takte der Seite (das Takte-Feld
  kommt erst beim Merge durch `perPage[k]` dazu: gleiche volle Signatur ⇒
  nach Kürzung auf dieselbe Taktzahl wieder gleiche Signatur).
- State: `state.voice2Doc` ({pages, fileName}) + `state.voice2DocSel`. Das
  Dokument ist eine EIGENE Quelle: es überlebt `loadFile` (kein erneutes,
  teures OMR), wird in `lastGood` mitgeführt; `applyNotationEdit` setzt nur
  die Wahl zurück (Dokument bleibt geladen); Export-Guard erweitert.
- Tests: 7 neue Checks (`matchDocPages`: Grundfall, First-Fit, fremdes Raster,
  Seite ohne Noten, Haupt-Seite nur einmal, leere Auswahl, Ende-zu-Ende
  getrennte Dokumente → Merge 3+3); Suite 156 PASS / 0 FAIL.
- Echtdaten (node): OMR beider Desktop-PDFs identisch zu den Signaturen der
  Seiten 4/5 des 10-Seiten-Laufs (je 85 Onsets), Paarung → Merge 82+82 im
  Zeit-Modus, Spanne 75 Schläge.
- Browser-E2E: Haupt = `…_4.pdf`, Dokument = `…_5.pdf` → 164 Ereignisse
  (82 schwarz + 82 blau), Label „2. Stimme: Dokument …", Wiedergabe,
  Export-Guard, PDF-Export (1 Seite A4 quer, 300 dpi), Ab-/Anwählen der
  Seiten-Checkbox, „Entfernen" → eintimmig, erneutes Laden → gemergt;
  fremdes MusicXML (anderes Raster) → Warning, Blatt bleibt eintimmig.

**Akzeptanz:** Zwei getrennte Einzel-Seiten-PDFs werden über die
Checkbox-Liste automatisch zugeordnet und als zweifarbiges Blatt gemergt;
„Entfernen" stellt die Eintimmigkeit wieder her; fremdes Raster warnt ohne
Tonverlust; Bestands-Suite grün.

### Phase 2c – Stimme 2 aus anderem Dokument: alle Dateiformate – implementiert

Phase 2b nahm als Zweit-Dokument nur PDF und MusicXML an. Phase 2c erweitert
den Dokument-Import auf **MIDI, ABC, LilyPond, MSCZ/MSCX und Bilder** –
dieselbe Checkbox-Zuordnung, derselbe Raster-Merge, nur mehr Quelltypen.

- **Dokument-Seiten verallgemeinert**: `state.voice2Doc.pages` trägt jetzt
  entweder `{name, musicxml}` (MusicXML/OMR wie bisher) oder `{name, events}`
  (Roh-IR-Ereignisse `{t, dur, midi}` für alle übrigen Typen). `applyOmrPages`
  liest beide Formen – Signatur (`docGrids`) und Merge-Zweig wählen
  `p.events ? … : musicXmlToMelody(p.musicxml, …)`.
- **`voice2DocPages(file, buf)`** dispatcht per `detectKind` – Vorahlen wie im
  Haupt-Loader „direkt mit Vorwahl":
  - MIDI → `midiToMelody(raw)`: Melodie-Kanal via `suggestHands(channelInfo)`,
    `top:false`, `channel2:null`, `bars` = ganze Stücklänge **+ 1 Takt Marge**
    (der letzte Anschlag liegt so sicher innerhalb des Schnitts und wächst
    nicht bis 200 Takte).
  - ABC / LilyPond → `abcToMelody`/`lilypondToMelody` (`raw`): erste Stimme.
  - MSCZ/MSCX → `msczToMelody(raw)`: erster Staff mit Noten, alle Takte.
  - PDF/Bild → `fetchHelperOmr` (wie 2b), Seiten `{name, musicxml}`.
  - Unbekannt → klare Ablehnung mit Liste der erwarteten Endungen.
- **`onsetSignature` pausen-bewusst**: Pausen (`midi` null/undefined) zählen
  nicht als Anschlag. Erst dadurch paaren sich ein OMR-Raster (mit Pausen-
  Onsets) und ein MIDI-Raster (ohne Pausen) – Cross-Typ-Paarung.
- **`cutEventsAt(events, endBeat)`** (merge.js): verwirft Onsets ≥ `endBeat`,
  kappt die Dauer des letzten Events – schneidet die Roh-Events des Dokuments
  auf die Taktgrenze der Haupt-Seite (`barBeats[bars]`), damit beide Stimmen
  auf dieselbe Taktzahl kürzen.
- **Seiten-Ausrichtung bleibt Voraussetzung**: das Matching verlangt exakt
  gleiches Raster. Ein ganzstückiges Dokument (eine Seite) paart nicht mit einer
  mehrseitigen Haupt-Quelle – das Dokument muss seiten-adjustiert sein
  (bewusste Design-Grenze). MIDI/ABC re-basen Onsets auf den ersten Anschlag
  und quantisieren auf 1/4-Schlag – sicher nur, wenn das Stück bei 0 beginnt
  und alle Onsets auf dem 1/4-Raster liegen.
- Tests: neuer `voice2Types`-Block (Signatur mit Pause, Cross-Typ OMR ≡ MIDI,
  3× `cutEventsAt`); Suite **161 PASS / 0 FAIL**.
- Browser-E2E: Stimme-1-Seite als MusicXML + generierte MIDI- bzw. ABC-Datei
  als Dokument → **164 Ereignisse (82+82)**, zweifärbig (rot/schwarz + blau),
  Paar-Label „2. Stimme: Dokument …"; fremdes Raster → Warning ohne Merge;
  PDF-Pfad (`p.musicxml`-Zweig) deterministisch gegen die OMR-Signaturen
  verifiziert (Paar + 82+82).

**Akzeptanz:** MIDI/ABC/LilyPond/MSCZ/Bild werden wie PDF/MusicXML über die
Checkbox-Liste zugeordnet und als zweifarbiges Blatt gemergt; fremdes Raster
warnt ohne Tonverlust; Bestands-Suite grün.

### Phase 2 – Alle Quellen als Nachlade-Quelle (Rest)

Die Quell-Typen sind erledigt: PDF/MusicXML (Phase 2b) und MIDI/ABC/LilyPond/
MSCZ/Bild (Phase 2c) laufen als Zweit-**Dokument** über die Checkbox-Liste und
den Raster-Merge. Offen bleiben die verbleibenden Bausteine:

- `offsetBeats`-Eingabe (Schläge) im Dialog für Cross-Source mit manuellem
  Versatz (aktuell überall Versatz 0: gleiches Raster = gleicher Beginn).
- Eigener `voice2`-State mit Part-Wahl + Seiten-Dialog + Part-Cache
  (`state.voice2.pages`) für „neues OMR-PDF/-Bild mit Part-Auswahl" – der
  Dokument-Pfad deckt den Fall bereits über die Checkbox-Liste ab.
- `lastGood`/`restoreLastGood` um diesen `voice2`-State erweitert; `loadFile`
  räumt ab.
- Export (`buildExportScore`) + Notationstext auf zweistimmige IR umgestellt
  (der Export-Guard lehnt die Zwei-Stimmen-Wahl derzeit noch ab).

**Akzeptanz:** Jede Quelle kann Stimme 1 UND Stimme 2 liefern; Cross-Source
mit Versatz 0 und mit manuellem Versatz; Entfernen stellt die Eintimmigkeit
wieder her; Suite grün.

### Phase 3 – Feinschliff (optional, nach Rückmeldung)

- Taktbasiertes Alignment (beide Quellen mit Taktart → Versatz in Takten).
- Onset-Vergleich als Versatz-Vorschlag (Korrelation der Onset-Folgen).
- Versatz **pro Stimme** (eigenes Dropdown für Stimme 2) – siehe offene Frage 2.
- Kollisions-Hinweis bei gleichen Saiten beider Stimmen zur gleichen Zeit
  (Renderer-Überlappung – bisher bewusster Kompromiss, eigenes Thema).

---

## 6. Tests

- **Unit (`web/test/test.mjs`, synthetische Fixtures – keine Nutzer-Dateien!):**
  - `mergeVoices`: Versatz 0 + gemeinsamer Fit (zwei tonale Stimmen → gemeinsamer
    `autoShift` weicht vom Einzel-Umfang ab); `offsetBeats` ≠ 0; Spannen-`totalBeats`;
    `transposed` pro Stimme; `outOfRange`-Zusammenführung; Zeit-Modus-Felder
    (`t`, `voice`) korrekt gesetzt.
  - `extractVoice2` für MusicXML: synthetische 2-Part-Datei → Part 2 liefert
    die richtigen Töne/Onsets; unbekannter Part → klare Fehlermeldung.
  - `onsetSignature`/`matchPagesByGrid` (Phase 2a): Signatur doppelfrei +
    sortiert; Paar-Belegung in Dokumentreihenfolge; Selbst-Ausschluss;
    unmatched bleibt in der Reihe; Ende-zu-Ende Raster → Paar → Merge.
  - `matchDocPages` (Phase 2b): Grundfall; First-Fit über die Haupt-Reihe;
    fremdes Raster / Seite ohne Noten / Haupt-Seite nur einmal / leere
    Auswahl → unmatched bzw. nichts; Ende-zu-Ende getrennte Dokumente →
    Paar → Merge (Zeit-Modus, beide Stimmen).
  - Regression: bestehende 130 Checks unverändert.
- **Browser (Verifizierungs-Flow wie bisher):**
  - Hausschlüsseltanz Seite 4 → Nachladen → Part 2 → zweifarbige Seite,
    Dropdown-Verhalten, Wiedergabe mit beiden Stimmen, Versatz-Umschalten.
  - Phase 2a: Hausschlüsseltanz Seiten 4–7 → Checkboxen Seite 5 + 7 →
    zwei zweifarbige Seiten, Label „2. Stimme: Seiten …", Entfernen per
    Abwählen, Export-Guard (Notationstext/MIDI lehnt ab).
  - Phase 2b: zwei getrennte Einzel-Seiten-PDFs → Dokument-Block mit
    Seiten-Liste → gemergtes zweifarbiges Blatt (164 Ereignisse), Label
    „2. Stimme: Dokument …", Ab-/Anwählen, „Entfernen" → eintimmig,
    erneutes Laden → gemergt; fremdes MusicXML → Warning + eintimmig;
    Export-Guard lehnt auch die Dokument-Wahl ab.
  - Phase 2: MIDI-Zweitdatei mit Versatz; Entfernen-Pfad; Notationstext
    zweistimmig (ABC-Ziel).

---

## 7. Risiken & offene Fragen (Entscheidung nötig)

1. **Cross-Source-Alignment** läuft über Schläge-Versatz (kein automatischer
   Tempo-/Tonarten-Abgleich). Zwei Quellen desselben Stücks (aus demselben
   Ausschnitt) haben i. d. R. dasselbe Tempo – reicht das, oder soll Phase 3
   (Takt-Alignment) früher?
2. **Gemeinsamer vs. pro-stimmiger Versatz**: Planung setzt einen gemeinsamen
   Versatz (wie beim MIDI-Zwei-Hände-Modus). Ein Fall für pro-stimmige Versätze:
   Stimme 2 systematisch eine Oktave tiefer notiert. Genug gemeinsam?
3. **Primär-Blatt bereits zweistimmig** (MIDI-Kanal-2-Modus, ABC-voice2):
   Nachladen ist dann deaktiviert (Renderer kennt nur Rot/Blau = 2 Stimmen).
   OK, oder soll Dreistimmig irgendwann dürfen?
4. **Notiz-Editor-Änderungen gehen beim erneuten Merge verloren** (wie bei
   jedem Re-Convert heute – z. B. beim Versatz-Wechsel). Konsistent
   akzeptierbar?
5. **Gleichzeitige Töne beider Stimmen auf gleicher Saite** überlappen im
   Renderer (bestehender Kompromiss bei Dichte). Hinweis oder Separierung
   (andere Seite)? – Phase 3.
6. **Reihenfolge**: „Stimme 1" bleibt immer die bereits gerenderte Quelle;
   das Nachladen ändert daran nichts. Vertauschen (Stimme 2 ↔ 1) nicht geplant.
7. **Raster-Matching ist rein rhythmisch** (Onset-Liste ohne Tonhöhen):
   Stimmen-2-Seiten nehmen die erste freie Gegen-Seite mit gleichem Raster in
   Dokumentreihenfolge – bei mehreren Kandidaten desselben Rasters könnte die
   falsche gewählt werden. Bekanntes Limit: die Taktzahl wird über das
   `perPage`-Feld je Seite geprüft; ungleiche Taktzahlen in einem Paar können
   daneben liegen. Bei Bedarf: Signatur um Tonhöhen erweitern oder manuelle
   Paarung anbieten.
8. **`state.voice2Info` kommt von der ersten Seite** („erste Seite
   repräsentiert das Ergebnis") – bei heterogenen OMR-Dokumenten (Seite mit
   5 Parts, Seite mit 1 Part …) stimmt diese Annahme nicht mehr; bewusst
   akzeptiert, bis ein eigener Info-Pfad je Merge nötig wird.

---

## 8. Nicht-Ziele

- Keine neue Notendarstellung (Veeh-Blatt bleibt einziges rendering-Format).
- Kein OMR-Verbesserungs-Work (das Audiveris-Ergebnis wird genommen, wie es
  ist; Parts P1–P4 der Hausschlüsseltanz sind monophon – akkurat genug für
  den Stimmungsvergleich).
- Keine Änderungen am Druckpfad (`print.js`) in Phase 1/2 – `buildPrintHtml`
  bekommt `state.melody` und kennt den Zeit-Modus bereits, erbt den Merge
  also automatisch; eigene Prüfungen erst in Phase 3.