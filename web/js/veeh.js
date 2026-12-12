/**
 * Veeh-Harfe SVG-Generator – Standard 25 Saiten (g – g'')
 * Port von veeh_svg.py (1:1), keine Abhängigkeiten, ES-Modul.
 *
 * Melodie-Format:
 *   melody = [
 *     { note: "g'", beats: 0.5, lyric: "Häns-" },
 *     { note: "PAUSE", beats: 1.0, lyric: "" },
 *   ]
 *   - note: Saite-Name aus STRINGS_STANDARD_25 oder "PAUSE"
 *   - beats: Dauer in Viertelschlägen; beats=0 = Akkordton (kein Zeitvorschub)
 *   - lyric: Silbe, rechts neben der Note
 *   Zwei Stimmen (optional): jeder Eintrag trägt zusätzlich t = absoluter
 *   Onset in Schlägen und voice = 0|1. Dann läuft die Zeitachse über t
 *   (nicht kumulativ), gleichzeitig klingende Töne beider Stimmen teilen
 *   sich dieselbe Zeile; Verbindungslinien je Stimme (rot / blau).
 *
 * Koordinaten:
 *   x = left + (saite-1)*dx,  y = top + kumulative Schläge * dy_quarter
 */

// Deutsche Notation (klein geschrieben): h = B natur, b = B♭
export const STRINGS_STANDARD_25 = [
  'g', 'g#', 'a', 'b', 'h',
  "c'", "c#'", "d'", "Eb'", "e'", "f'", "f#'",
  "g'", "g#'", "a'", "b'", "h'",
  "c''", "c#''", "d''", "Eb''", "e''", "f''", "f#''", "g''",
];

export const NOTE_TO_STRING_25 = {
  'g': 1, 'g#': 2, 'a': 3, 'b': 4, 'h': 5,
  "c'": 6, "c#'": 7, "d'": 8, "Eb'": 9, "e'": 10, "f'": 11, "f#'": 12,
  "g'": 13, "g#'": 14, "a'": 15, "b'": 16, "h'": 17,
  "c''": 18, "c#''": 19, "d''": 20, "Eb''": 21, "e''": 22,
  "f''": 23, "f#''": 24, "g''": 25,
};

// Beispiel: Hänschen klein, C-Dur, 2/4, gemeinfrei
export const HAENSCHEN_KLEIN = [
  ["g'", 0.5, "Häns-"], ["e'", 0.5, "chen"], ["e'", 1.0, "klein"],
  ["f'", 0.5, "ging"], ["d'", 0.5, "al-"], ["d'", 1.0, "lein"],
  ["c'", 0.5, "in"], ["d'", 0.5, "die"], ["e'", 0.5, "wei-"], ["f'", 0.5, "te"],
  ["g'", 0.5, "Welt"], ["g'", 0.5, "hin-"], ["g'", 1.0, "ein."],
  ["g'", 0.5, "Stock"], ["e'", 0.5, "und"], ["e'", 1.0, "Hut"],
  ["f'", 0.5, "stehn"], ["d'", 0.5, "ihm"], ["d'", 1.0, "gut,"],
  ["c'", 0.5, "wan-"], ["e'", 0.5, "dert"], ["g'", 0.5, "wohl-"],
  ["g'", 0.5, "ge-"], ["c'", 1.0, "mut."],
  ["PAUSE", 1.0, ""],
  ["d'", 0.5, "Doch"], ["d'", 0.5, "die"], ["d'", 0.5, "Mut-"], ["d'", 0.5, "ter"],
  ["d'", 0.5, "weint"], ["e'", 0.5, "so"], ["f'", 1.0, "sehr,"],
  ["e'", 0.5, "hat"], ["e'", 0.5, "ja"], ["e'", 0.5, "gar"], ["e'", 0.5, "kein"],
  ["e'", 0.5, "Häns-"], ["f'", 0.5, "chen"], ["g'", 1.0, "mehr."],
  ["g'", 0.5, "Da"], ["e'", 0.5, "be-"], ["e'", 1.0, "sinnt"],
  ["f'", 0.5, "sich"], ["d'", 0.5, "das"], ["d'", 1.0, "Kind,"],
  ["c'", 0.5, "läuft"], ["e'", 0.5, "nach"], ["g'", 0.5, "Haus"],
  ["g'", 0.5, "ge-"], ["c'", 1.0, "schwind."],
  ["PAUSE", 1.0, ""],
];

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function shortLabel(name) {
  // Anzeige: klein geschrieben – „Eb" wird als „e♭" gerendert (Groß-
  // buchstaben stehen offiziell nur in der Großen Oktave; hier: e♭ʼ, e♭ʼʼ).
  return name.replace(/'/g, 'ʼ').replace(/#/g, '♯')
    .replace(/Eb/g, 'e♭');
}

function isChromatic(name) {
  // Schwarze Tasten: g#, b (B♭), c#, Eb, f# – „b" matched dabei auch
  // das b in „Eb" (beide sind chromatisch), „h" (B natur) ist weiß.
  return name.includes('#') || name.includes('b');
}

// Seiten-Layout in SVG-Einheiten (Breite 1100): Minimal-Kopf (Titel mit
// Kalibrier-Label links in einer Zeile, Saiten-Labels direkt über den
// Saiten), Fuß-Labelzeile im Vorschau-Modus,
// untere Grenze des Notenabstands, wenn ein Stück auf eine Seite
// eingepasst wird, und obere Grenze des Abstands-Wachstums, wenn das
// Stück kürzer als die Seite ist (maxScale × dyQuarter; Notenköpfe
// bleiben in natürlicher Größe). app.js leitet daraus die Seiten-
// Kapazität (beatsPerPage) und die minimal nötige Seitenzahl ab.
// minDy = Ø der langen Notenköpfe bei der Notengrößen-Untergrenze: die
// Köpfe (lange Ø 33) schrumpfen bei Überlappung über einen gemeinsamen
// Seiten-Faktor bis auf 0,3 (Ø 9,9) – zwei aufeinanderfolgende Töne
// gleicher Saite im Abstand 1 Schlag berühren sich dann gerade, darunter
// wird es unlesbar.
// app.js leitet daraus die minimal nötige Seitenzahl ab (minPages),
// damit die Seite nicht überläuft. Dazwischen ist der Abstand nur
// verdichtet: lange Stücke werden deshalb zuerst auf eine Seite
// gequetscht, die Seitenzahl bleibt dem Nutzer überlassen (Dropdown in
// app.js).
export const PAGE_LAYOUT = { top: 96, foot: 40, minDy: 9.9, maxScale: 2 };

export function generateVeehSvg(title, subtitle, melody, opts = {}) {
  const {
    left = 30, top: topOpt = 230, dx = 43.65, dyQuarter = 40, width = 1100,
    fontAdd = 0, // px-Zuschlag auf alle Schriftgrößen (0 = Druckmaßstab/Python-Parität)
    stringLines = false, // Saitenraster (vertikale Linien): aus – nur Kalibrierlinie
    fitHeight = 0, // Maximalhöhe (SVG-Einheiten): Notenabstand schrumpft dafür (A4-Format)
    idOffset = 0, // Startindex für Note-IDs (vn…) bei Mehrseiten-Rendering
    idMap = null, // echte Melodie-Indizes je Event (Editor: Klick → Index)
    bottomPad = 160, // Fußhöhe (SVG-Einheiten): untere Saite-Labels + Anleitext
    pagePad = 0, // Vorschau: untere Label-Reihe am Seitenfuß (Seite = fitHeight hoch)
    compactHeader = false, // Druckmodus: Titel/Untertitel kompakt, Legende entfällt
    minimalHeader = false, // Bildschirm-Modus: nur Titel + Einlege-Hinweis
    stringNames = null, // Saite-Liste (Index 0 = Saite 1); null = Standard 25 (g–g'')
    noteToString = null, // Name→Saite-Map zu stringNames; null = NOTE_TO_STRING_25
    printStringMm = 11.5, // physischer Saite-Abstand in mm
    timeOffset = 0, // Zeit-Modus: Onset-Nullpunkt der Seite (Mehrseiten je t)
    overlays = null, // Blatt-Bearbeitung: { texts: [{id, x, y, lines}], lines: [{id, points, ghost?}] }
  } = opts;

  // Die Seite behält ihr Seitenformat (A4-Verhältnis). Taktstriche und
  // Wiederholungs-Bögen entfallen (wie in der Vorlage): die Zeitachse ist
  // reine Fluss-Notation; Klammern/Wiederholungen zeichnet der Nutzer
  // selbst als Linien-Overlays (Bearbeitungsmodus, siehe overlays unten).
  const W = width;

  // Minimal-Kopf (App-Blatt): verdichteter Kopfbereich – Titel mit dem
  // Kalibrier-Label („Saite 1“, Balken + Text) links in derselben Zeile;
  // der Einlege-Hinweis entfällt (Platz für die Noten), die Label-Zeile
  // sitzt direkt unter dem Titel. Mit Untertitel (Platzhalter) steht die
  // Label-Zeile unter dem Untertitel (70 + 32 + 24 = 126), das Feld
  // beginnt dann tiefer.
  const top = minimalHeader
    ? Math.min(topOpt, subtitle ? 126 : PAGE_LAYOUT.top)
    : topOpt;

  // Aktiver Saizensatz (Harfen-Profile): Standard 25, sofern nichts anderes
  // übergeben wird – dann bit-identisch zum Python-Referenz-Output.
  const names = stringNames || STRINGS_STANDARD_25;
  const n2s = noteToString || NOTE_TO_STRING_25;

  // Tuple-Format [note, beats, lyric] tolerieren (wie in Python)
  melody = (melody.length && Array.isArray(melody[0]))
    ? melody.map(([note, beats, lyric]) => ({ note, beats, lyric }))
    : melody;

  for (const m of melody) {
    if (m.note !== 'PAUSE' && !(m.note in n2s)) {
      throw new Error(`Unbekannter Ton ${m.note}. Erlaubt: ${names.join(', ')}`);
    }
  }

  // Zeit-Modus (zwei Stimmen): Höhe = Spanne bis zum letzten Onset+Dauer,
  // einzimmig wie bisher die Summe aller Schläge.
  const isTime = (m) => m.t !== undefined && m.t !== null;
  const timeMode = melody.some(isTime);
  const totalQ = timeMode
    ? melody.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), 0) - timeOffset
    : melody.reduce((s, m) => s + m.beats, 0);

  // Seitenformat einhalten: wenn der Inhalt höher als fitHeight wäre,
  // werden die Abstände zwischen den Noten (dy) komprimiert und die
  // Notenköpfe entsprechend verkleinert (Minimum PAGE_LAYOUT.minDy).
  let dy = dyQuarter;
  let noteScale = 1;
  if (fitHeight > 0 && totalQ > 0) {
    // Vorschau (pagePad): feste Seitenhöhe – das Saitenfeld läuft vom Kopf
    // bis zur Fuß-Labelzeile und das Stück wird darauf eingepasst (bis zum
    // unteren Rand gefüllt, kein Totraum). Druck (pagePad = 0): Inhaltshöhe
    // bis bottomPad, höchstens fitHeight.
    const foot = pagePad > 0 ? PAGE_LAYOUT.foot : bottomPad;
    const avail = fitHeight - top - foot;
    const dyFit = avail / totalQ;
    if (pagePad > 0 && dyFit > dy) {
      // Vorschau: Stück kürzer als die Seite – der Notenabstand wächst,
      // damit das Blatt bis zur Fuß-Labelzeile gefüllt ist (kein Totraum
      // am Seitenfuß); Notenköpfe bleiben in natürlicher Größe.
      dy = Math.min(dyFit, dyQuarter * PAGE_LAYOUT.maxScale);
      noteScale = dy / dyQuarter;
    } else if (dyFit < dy) {
      dy = Math.max(PAGE_LAYOUT.minDy, dyFit);
      noteScale = Math.max(0.3, dy / dyQuarter);
    }
  }

  // Vorschau (pagePad): exakte Seitenhöhe (Seitenformat) – die untere
  // Label-Reihe steht am Seitenfuß (numY), der Inhalt füllt bis dorthin.
  // Druck: Inhaltshöhe (Label-Zeile direkt unter dem Saitenfeld).
  const height = pagePad > 0
    ? (fitHeight > 0 ? fitHeight
      : Math.round(top + totalQ * dy + bottomPad + pagePad))
    : Math.round(top + totalQ * dy + bottomPad);
  const plotW = (names.length - 1) * dx;
  const yTopLine = top - 40;
  // Untere Kante der Saitenlinien: 20 Einheiten unter dem letzten onset –
  // in der Vorschau dürfen sie die Fuß-Labelzeile (numY) nicht berühren.
  const yBot = pagePad > 0
    ? Math.min(top + totalQ * dy + 20, height - 36)
    : top + totalQ * dy + 20;
  const numY = pagePad > 0 ? height - 26 : yBot + 18;

  const p = [];
  p.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}">`);
  const fs = (px) => `${px + fontAdd}px`;
  p.push(`<style>.small{font:${fs(11)} sans-serif}.lyr{font:${fs(13)} sans-serif}`
    + `.title{font:bold ${fs(28)} sans-serif}.sub{font:${fs(15)} sans-serif}`
    + `.str{font:bold ${fs(12)} sans-serif}.num{font:${fs(10)} sans-serif;fill:#555}`
    + `.ovtext{font:${fs(16)} sans-serif;fill:#000}</style>`);
  p.push(`<rect x="0" y="0" width="${W}" height="${height}" fill="white"/>`);

  // Bild-Blatt zentriert auf der Seite (minimalHeader = App-Vorschau/PDF):
  // Der Inhalt sitzt an fixen Konstanten (Titel-Baseline 45, untere Labels
  // kurz vor dem Seitenfuß) und am Saiten-Raster „left" – das ergibt
  // ungleiche Ränder (oben knapp, unten groß; links/rechts versetzt).
  // Eine kleine Gesamtverschiebung gleicht das aus, damit der Rand ringsum
  // gleich breit ist:
  //   x: Saiten-Raster auf die Seitenmitte zentrieren.
  //   y: um die Hälfte der Differenz zwischen unterem (~23 E) und oberem
  //      (~17 E) Restrand nach unten – Titel-Koppen oben ≈ Fuß-Labels unten.
  let centered = false;
  if (minimalHeader) {
    const tx = W / 2 - (left + plotW / 2);
    const ty = 3;
    if (Math.abs(tx) > 0.01 || ty !== 0) {
      p.push(`<g transform="translate(${tx.toFixed(2)},${ty})">`);
      centered = true;
    }
  }
  if (compactHeader) {
    // Druckmodus: kompakter Kopf – Platz für die Saiten-Skalierung
    p.push(`<text x="${W / 2}" y="30" text-anchor="middle" class="title">${esc(title)}</text>`);
    if (subtitle) { // leer = kein Untertitel (App-Export zeigt nur den Titel)
      p.push(`<text x="${W / 2}" y="50" text-anchor="middle" class="sub">${esc(subtitle)}</text>`);
    }
  } else if (minimalHeader) {
    // Minimal-Kopf (Bildschirm-Vorschau + PDF-Export der App): nur Titel –
    // die Aufnahme-Details stehen im UI (Ergebnis); der Einlege-Hinweis
    // entfällt (Platz für die Noten), das Kalibrier-Label „Saite 1“ steht
    // links in der Titelzeile. Ein Untertitel wird gerendert, wenn einer
    // übergeben wird (Platzhalter) – die Label-Zeile steht dann unter ihm
    // (siehe top oben).
    p.push(`<text x="${W / 2}" y="45" text-anchor="middle" class="title">${esc(title)}</text>`);
    if (subtitle) {
      p.push(`<text x="${W / 2}" y="70" text-anchor="middle" class="sub">${esc(subtitle)}</text>`);
    }
  } else {
    p.push(`<text x="${W / 2}" y="45" text-anchor="middle" class="title">${esc(title)}</text>`);
    p.push(`<text x="${W / 2}" y="72" text-anchor="middle" class="sub">${esc(subtitle)}</text>`);
    p.push(`<text x="${W / 2}" y="94" text-anchor="middle" class="small">Von oben nach unten spielen • `
      + `Notenköpfe liegen direkt unter der zu zupfenden Saite • Saiten 1–${names.length} von links (tief) nach rechts (hoch)</text>`);
    p.push(`<text x="${left}" y="120" class="small">● Kurzer Ton (unter 1 Schlag)   `
      + `○ Langer Ton (1 Schlag oder länger)   · rechts = punktierte Note</text>`);
    // Druckangabe aus dem aktiven Saizensatz + physischem Saite-Abstand
    const spanMm = (names.length - 1) * printStringMm;
    const spanCm = spanMm / 10;
    const spanCmStr = Math.abs(spanCm - Math.round(spanCm)) < 0.05
      ? String(Math.round(spanCm))
      : spanCm.toFixed(1).replace('.', ',');
    const mmStr = printStringMm.toFixed(2).replace('.', ',');
    p.push(`<text x="${left}" y="138" class="small">Druckbreite: Linie 1→${names.length} = ${spanCmStr} cm (${names.length - 1} × ${mmStr} mm).</text>`);
  }

  names.forEach((name, i) => {
    const x = left + i * dx;
    const chrom = isChromatic(name);
    if (stringLines) {
      const col = chrom ? '#bbbbbb' : '#333333';
      const dash = chrom ? ' stroke-dasharray="6,4"' : '';
      const w = chrom ? '1' : '1.6';
      p.push(`<line x1="${x}" y1="${yTopLine}" x2="${x}" y2="${yBot}" stroke="${col}" stroke-width="${w}"${dash}/>`);
    }
    const short = shortLabel(name);
    p.push(`<text x="${x}" y="${top - 24}" text-anchor="middle" class="str" fill="${chrom ? '#888' : '#000'}">${esc(short)}</text>`);
    p.push(`<text x="${x}" y="${top - 10}" text-anchor="middle" class="num">${i + 1}</text>`);
    p.push(`<text x="${x}" y="${numY}" text-anchor="middle" class="num">${esc(short)}</text>`);
  });

  // Kalibrierlinie: kurzer Balken an der Position von Saite 1 (einzige
  // vertikale Linie – Ausrichten unter den Saiten). Im Minimal-Kopf steht
  // Balken + Label links in der Titelzeile (Platz gespart – keine eigene
  // Zeile); im Standard-/Druck-Kopf endet der Balken an der oberen
  // Blattlinie, das Label darüber.
  const calMini = minimalHeader;
  const calBarY1 = calMini ? 32 : yTopLine - 30;
  const calBarY2 = calMini ? 60 : yTopLine;
  const calY = calMini ? 52 : compactHeader ? yTopLine - 6 : yTopLine - 34;
  p.push(`<line x1="${left}" y1="${calBarY1}" x2="${left}" y2="${calBarY2}" `
    + 'stroke="#c1272d" stroke-width="4"/>');
  p.push(`<text x="${left + 10}" y="${calY}" class="num" fill="#c1272d">Saite 1</text>`);

  // Keine Taktstriche und keine T-Nummern (bewusst wie in der Vorlage):
  // die Zeitachse ist reine Fluss-Notation – für unmusikalische Spieler
  // einfacher. Taktangaben stehen im UI, nicht auf dem Blatt.

  // Notenpositionen: einzimmig kumulativ (y = aufsummierte Schläge ab
  // Seitenanfang); im Zeit-Modus (zwei Stimmen) liegt y am absoluten Onset
  // minus Seiten-Nullpunkt – gleichzeitig klingende Töne beider Stimmen
  // teilen sich damit dieselbe Zeile.
  let cum = 0;
  const ptsByVoice = [[], []];
  const items = [];
  melody.forEach((m, mi) => {
    const onset = (isTime(m) ? m.t : cum) - timeOffset;
    const y = top + onset * dy;
    if (m.note !== 'PAUSE') {
      const x = left + (n2s[m.note] - 1) * dx;
      ptsByVoice[m.voice === 1 ? 1 : 0].push([x, y]);
      items.push([x, y, m.note, m.beats, m.lyric || '', mi, m.voice === 1 ? 1 : 0]);
    }
    if (!isTime(m)) cum += m.beats;
  });

  // Drei Kopf-Formen: kurze Töne (< 0.5 Schlag) kleine Gefüllte (r 10),
  // mittlere (0.5 – < 1 Schlag) normal große Gefüllte (r 13,5), lange
  // (≥ 1 Schlag) Hohlkreise (r 16,5) – Radien × noteScale.
  const baseR = (b) => (b >= 1 ? 16.5 : b >= 0.5 ? 13.5 : 10);

  // Überlappungs-Prüfung: ein GEMEINSAMER Verkleinerungsfaktor für alle
  // Köpfe der Seite – so bleiben genau die drei Varianten (Formen und
  // Größenverhältnisse unverändert). Der Faktor ist das Minimum über alle
  // Paare, deren Köpfe sich sonst überschneiden würden:
  // f ≤ (Abstand − CLEAR) / (Summe der Grundradien). CLEAR (0,11) deckt
  // den Rundungsfehler der ausgegebenen Radien (±0,05 je Kopf via
  // toFixed) ab. Untergrenze 0,3 wie bei noteScale (darunter nicht
  // lesbar); deckungsgleiche Köpfe (Abstand ≤ 0,5) sind prinzipbedingt
  // nicht trennbar und werden übersprungen.
  const CLEAR = 0.11;
  let headScale = 1;
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const d = Math.hypot(items[i][0] - items[j][0], items[i][1] - items[j][1]);
      const sum = (baseR(items[i][3]) + baseR(items[j][3])) * noteScale;
      if (d > 0.5 && sum * headScale > d - CLEAR)
        headScale = Math.max(0.3, (d - CLEAR) / sum);
    }
  }

  // Verbindungslinie je Stimme: Stimme 1 rot (Bestandfarbe der Melodie-
  // Linie), Stimme 2 in Akzent-Blau – gleichzeitig klingende Töne bleiben
  // auf ihrer gemeinsamen Zeile unterscheidbar.
  const VOICE_STROKE = ['#c1272d', '#2c60c1'];
  ptsByVoice.forEach((pts, vi) => {
    if (!pts.length) return;
    const pl = pts.map(([x, y]) => `${x},${y}`).join(' ');
    p.push(`<polyline points="${pl}" fill="none" stroke="${VOICE_STROKE[vi]}" stroke-width="3" `
      + 'stroke-linejoin="round" stroke-linecap="round" opacity="0.9"/>');
  });
  items.forEach(([x, y, _note, beats, lyr, mi, vi]) => {
    const ink = vi === 1 ? '#2c60c1' : 'black';
    // Note-IDs: mit idMap = echte Melodie-Indizes (Editor-Klick findet das
    // korrekte Ereignis auch bei Mehrseiten mit Akkord-Verschiebung).
    p.push(`<g id="vn${idMap ? idMap[mi] : mi + idOffset}" class="note">`);
    // Drei Kopf-Formen: kurze Töne (< 0.5 Schlag) kleine Gefüllte,
    // mittlere (0.5 – < 1 Schlag) normal große Gefüllte, lange (≥ 1
    // Schlag) Hohlkreise – kein Punkt in der Mitte. Punktierte Töne
    // (1,5 × 2^k: 0.75, 1.5, 3, 6 …) bekommen den Punkt rechts neben
    // dem Kopf (Tripolen 2/3, 4/3 … und einfache Werte 2^k haben
    // keinen Punkt). Radius/Linienstärke: Grundform × noteScale ×
    // headScale (gemeinsamer Überlappungs-Faktor der Seite).
    const tier = beats >= 1 ? 'long' : beats >= 0.5 ? 'mid' : 'short';
    const dotted = beats > 0
      && Math.abs(beats - 1.5 * 2 ** Math.round(Math.log2(beats / 1.5))) < 1e-6;
    const hr = baseR(beats) * noteScale * headScale; // Kopf-Radius
    const hw = (tier === 'long' ? 3.75 : tier === 'mid' ? 2.25 : 1.8)
      * noteScale * headScale;                       // Kopf-Linienstärke
    const dr = 3.5 * noteScale;                  // Punkt-Radius
    const gap = 4 * noteScale;                   // Kopf → Punkt
    const flip = x > left + plotW - 80;          // rechter Rand: Punkt/Lyric nach links
    const dir = flip ? -1 : 1;
    if (tier === 'long') {
      p.push(`<circle cx="${x}" cy="${y}" r="${+hr.toFixed(1)}" fill="white" `
        + `stroke="${ink}" stroke-width="${+hw.toFixed(1)}"/>`);
    } else {
      p.push(`<circle cx="${x}" cy="${y}" r="${+hr.toFixed(1)}" fill="${ink}" `
        + `stroke="white" stroke-width="${+hw.toFixed(1)}"/>`);
    }
    let cursor = hr + 6 * noteScale; // Kopf → nächstes Element (Punkt bzw. Lyric)
    if (dotted) {
      const dxp = x + dir * (hr + gap + dr);
      p.push(`<circle cx="${dxp}" cy="${y}" r="${+dr.toFixed(1)}" fill="${ink}"/>`);
      cursor = hr + gap + 2 * dr + 5 * noteScale;
    }
    if (lyr) {
      const lx = x + dir * cursor;
      p.push(`<text x="${lx}" y="${y + 5}" text-anchor="${flip ? 'end' : 'start'}" class="lyr">${esc(lyr)}</text>`);
    }
    p.push('</g>');
  });

  if (centered) p.push('</g>');

  // Blatt-Bearbeitung – Overlays (außerhalb der Zentrier-Gruppe:
  // Seiten-Koordinaten). Freie Textblöcke (Liedtext, „beim 1. Mal" …)
  // und Linien/Klammern wie in der Vorlage; Zustand in app.js,
  // Klick/Ziehen im Bearbeitungsmodus. ghost = laufende Strichzeichnung.
  // Textzeilen mit ABSOLUTEM y je Zeile (nicht dy-Kumulierung): leere
  // tspans rücken den Text im Browser nicht weiter – nur so bleiben
  // Leerzeilen (Strophentrennung …) als echter Abstand erhalten.
  if (overlays) {
    for (const t of overlays.texts || []) {
      const tspans = (t.lines || [])
        .map((ln, i) => `<tspan x="${t.x}" y="${t.y + i * 22}">${esc(ln)}</tspan>`)
        .join('');
      p.push(`<text data-ov="text:${t.id}" class="ovtext" x="${t.x}" y="${t.y}">${tspans}</text>`);
    }
    for (const l of overlays.lines || []) {
      const pts = (l.points || []).map(([px, py]) => `${px},${py}`).join(' ');
      p.push(`<polyline data-ov="line:${l.id}" points="${pts}" fill="none" `
        + `stroke="#000" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"`
        + (l.ghost ? ' stroke-dasharray="8,6" opacity="0.55"' : '') + '/>');
    }
  }

  p.push('</svg>');
  return p.join('\n');
}

/**
 * Teilt eine Melodie für den Mehrseiten-Druck in `pages` Abschnitte.
 * Geschnitten wird so, dass jede Seite etwa total/pages Schläge umfasst;
 * Akkorde (beats=0) bleiben bei ihrer auslösenden Note.
 *
 * Im Zeit-Modus (Einträge mit t) wird nach t geschnitten: jede Seite
 * beginnt beim ersten Ereignis mit t >= Seitenanfang; der Seitenanfang
 * (timeOffset) wird am ersten Ereignis der Seite zurückgegeben und vom
 * Renderer als Nullpunkt abgezogen.
 *
 * @returns {{ start: number, events: object[], timeOffset?: number }[]}
 *   start = Index der ersten Note in der ursprünglichen Melodie (für
 *   idOffset beim Rendern); timeOffset = onset-Nullpunkt der Seite.
 */
export function splitMelody(melody, pages) {
  if (pages <= 1) {
    const first = melody.find((m) => m.t !== undefined && m.t !== null);
    return [{ start: 0, events: melody, timeOffset: first ? first.t : undefined }];
  }
  const timeMode = melody.some((m) => m.t !== undefined && m.t !== null);
  if (!timeMode) {
    const total = melody.reduce((s, m) => s + m.beats, 0);
    const share = total / pages;
    const parts = [{ events: [], idx: [] }];
    let cum = 0;
    for (let i = 0; i < melody.length; i++) {
      const m = melody[i];
      if (parts.length < pages && m.beats > 0 && cum >= parts.length * share - 1e-9) {
        parts.push({ events: [], idx: [] });
      }
      parts[parts.length - 1].events.push(m);
      parts[parts.length - 1].idx.push(i);
      cum += m.beats;
    }
    // Akkorde (beats=0) gehören zur vorangehenden Note: Seitenanfang
    // mit beats=0-Note zurück zur vorherigen Seite legen.
    for (let k = 1; k < parts.length; k++) {
      while (parts[k].events.length && parts[k].events[0].beats === 0) {
        parts[k - 1].events.push(parts[k].events.shift());
        parts[k - 1].idx.push(parts[k].idx.shift());
      }
    }
    return parts.filter((pt) => pt.events.length)
      .map((pt) => ({ start: pt.idx[0], events: pt.events, idx: pt.idx }));
  }
  // Zeit-Modus: Seiten brechen beim ersten Ereignis ab dem Soll-Anfang –
  // so beginnt jede Seite bei einem echten Onset (beide Stimmen sauber).
  const total = melody.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), 0);
  const share = total / pages;
  const parts = [{ events: [], idx: [] }];
  for (let i = 0; i < melody.length; i++) {
    const m = melody[i];
    if (parts.length < pages && (m.t || 0) >= parts.length * share - 1e-9) {
      parts.push({ events: [], idx: [] });
    }
    parts[parts.length - 1].events.push(m);
    parts[parts.length - 1].idx.push(i);
  }
  return parts.filter((pt) => pt.events.length)
    .map((pt) => ({
      start: pt.idx[0], events: pt.events, idx: pt.idx,
      timeOffset: pt.events.find((m) => m.t !== undefined && m.t !== null)?.t,
    }));
}