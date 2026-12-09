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

export function generateVeehSvg(title, subtitle, melody, opts = {}) {
  const {
    beatsPerBar = 2, left = 30, top: topOpt = 230, dx = 43.65, dyQuarter = 40, width = 1100,
    fontAdd = 0, // px-Zuschlag auf alle Schriftgrößen (0 = Druckmaßstab/Python-Parität)
    stringLines = false, // Saitenraster (vertikale Linien): aus – nur Kalibrierlinie
    fitHeight = 0, // Maximalhöhe (SVG-Einheiten): Notenabstand schrumpft dafür (A4-Format)
    idOffset = 0, // Startindex für Note-IDs (vn…) bei Mehrseiten-Rendering
    idMap = null, // echte Melodie-Indizes je Event (Editor: Klick → Index)
    bottomPad = 160, // Fußhöhe (SVG-Einheiten): untere Saite-Labels + Anleitext
    pagePad = 0, // Vorschau: untere Label-Reihe am Seitenfuß (Seite = fitHeight hoch)
    compactHeader = false, // Druckmodus: Titel/Untertitel kompakt, Legende entfällt
    minimalHeader = false, // Bildschirm-Modus: nur Titel + Einlege-Hinweis
    barLabels = true, // T-Nummern links an den Taktstrichen (Druck: aus, Platz mangelt)
    barLines = null, // echte Taktgrenzen [{beat, bar}] (Converter); null = Raster
    barStartNo = 1, // T-Nummer am Seitenanfang (bei Mehrseiten: erster Takt)
    stringNames = null, // Saite-Liste (Index 0 = Saite 1); null = Standard 25 (g–g'')
    noteToString = null, // Name→Saite-Map zu stringNames; null = NOTE_TO_STRING_25
    printStringMm = 8.33, // physischer Saite-Abstand (für Kopfzeilen-Druckangabe)
    timeOffset = 0, // Zeit-Modus: Onset-Nullpunkt der Seite (Mehrseiten je t)
    repeats = null, // Wiederholungs-Bögen [{start, end, voice?}] (Seiten-Schläge)
  } = opts;

  // Die Seite behält ihr Seitenformat (A4-Verhältnis): Wiederholungs-
  // Bögen laufen im rechten Rand um das Notelfeld herum, ihre Wölbung
  // wird pro Bogen so gesucht, dass die Kurve keine Notenköpfe und keine
  // Verbindungslinien schneidet (Freiraum-Suche, siehe unten).
  const W = width;

  // Minimal-Kopf (App-Blatt): verdichteter Kopfbereich – Titel, Einlege-
  // Hinweis und Kalibrier-Label stehen kompakt übereinander, der Balken
  // endet an der oberen Blattlinie direkt über den Saiten-Labels.
  const top = minimalHeader ? Math.min(topOpt, 180) : topOpt;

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
  // Notenköpfe entsprechend verkleinert (Minimum 9 px pro Schlag).
  let dy = dyQuarter;
  let noteScale = 1;
  if (fitHeight > 0 && totalQ > 0) {
    const avail = fitHeight - top - bottomPad; // Rest unterhalb des Kopf-Bereichs
    const dyFit = avail / totalQ;
    if (dyFit < dy) {
      dy = Math.max(9, dyFit);
      noteScale = Math.max(0.3, dy / dyQuarter);
    }
  }

  // Vorschau (pagePad): feste Seitenhöhe – die untere Label-Reihe wandert
  // an den Seitenfuß, das Layout ist damit unabhängig von der Stücklänge.
  const height = pagePad > 0
    ? Math.max(fitHeight, top + totalQ * dy + bottomPad + pagePad)
    : Math.round(top + totalQ * dy + bottomPad);
  const plotW = (names.length - 1) * dx;
  const yTopLine = top - 40;
  const yBot = top + totalQ * dy + 20;
  const numY = pagePad > 0 ? height - 26 : yBot + 18;

  const p = [];
  let miniHintY = 0; // y der Einlege-Hinweis-Zeile (minimalHeader) – Label direkt darunter
  p.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}">`);
  const fs = (px) => `${px + fontAdd}px`;
  p.push(`<style>.small{font:${fs(11)} sans-serif}.lyr{font:${fs(13)} sans-serif}`
    + `.title{font:bold ${fs(28)} sans-serif}.sub{font:${fs(15)} sans-serif}`
    + `.str{font:bold ${fs(12)} sans-serif}.num{font:${fs(10)} sans-serif;fill:#555}</style>`);
  p.push(`<rect x="0" y="0" width="${W}" height="${height}" fill="white"/>`);

  // Bild-Blatt zentriert auf der Seite (minimalHeader = App-Vorschau/PDF):
  // Der Inhalt sitzt an fixen Konstanten (Titel-Baseline 45, untere Labels
  // kurz vor dem Seitenfuß) und am Saiten-Raster „left" – das ergibt
  // ungleiche Ränder (oben knapp, unten groß; links/rechts versetzt).
  // Eine kleine Gesamtverschiebung gleicht das aus, damit der Rand ringsum
  // gleich breit ist:
  //   x: Saiten-Raster (inkl. Taktstrich-Überstand ±14, symmetrisch) auf
  //      die Seitenmitte zentrieren.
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
    // Minimal-Kopf (Bildschirm-Vorschau + PDF-Export der App): nur Titel
    // und Einlege-Hinweis – die Aufnahme-Details stehen im UI (Ergebnis).
    // Ein Untertitel wird gerendert, wenn einer übergeben wird (Platzhalter).
    p.push(`<text x="${W / 2}" y="45" text-anchor="middle" class="title">${esc(title)}</text>`);
    let hy = 80;
    if (subtitle) {
      p.push(`<text x="${W / 2}" y="${hy}" text-anchor="middle" class="sub">${esc(subtitle)}</text>`);
      hy += 26;
    }
    miniHintY = hy;
    p.push(`<text x="${W / 2}" y="${hy}" text-anchor="middle" class="small">`
      + `Blatt so einlegen, dass Saite 1 links auf Linie 1 liegt.</text>`);
  } else {
    p.push(`<text x="${W / 2}" y="45" text-anchor="middle" class="title">${esc(title)}</text>`);
    p.push(`<text x="${W / 2}" y="72" text-anchor="middle" class="sub">${esc(subtitle)}</text>`);
    p.push(`<text x="${W / 2}" y="94" text-anchor="middle" class="small">Von oben nach unten spielen • `
      + `Notenköpfe liegen direkt unter der zu zupfenden Saite • Saiten 1–${names.length} von links (tief) nach rechts (hoch)</text>`);
    p.push(`<text x="${left}" y="120" class="small">● Achtel (½ Schlag)   ○ Viertel (1 Schlag)   ― ${
      barLines ? 'Taktstriche an den Taktgrenzen' : `Taktstrich alle ${beatsPerBar} Schläge`}</text>`);
    // Druckangabe aus dem aktiven Saizensatz + physischem Saite-Abstand
    const spanMm = (names.length - 1) * printStringMm;
    const spanCm = spanMm / 10;
    const spanCmStr = Math.abs(spanCm - Math.round(spanCm)) < 0.05
      ? String(Math.round(spanCm))
      : spanCm.toFixed(1).replace('.', ',');
    const mmStr = printStringMm.toFixed(2).replace('.', ',');
    p.push(`<text x="${left}" y="138" class="small">Blatt so einlegen, dass Saite 1 links auf Linie 1 liegt. Druckbreite: Linie 1→${names.length} = ${spanCmStr} cm (${names.length - 1} × ${mmStr} mm).</text>`);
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
  // das Label kompakt unter dem Einlege-Hinweis; der Balken endet wie im
  // Standard-Kopf an der oberen Blattlinie – knapp über den Saiten-Labels.
  const calY = minimalHeader ? miniHintY + 24
    : compactHeader ? yTopLine - 6 : yTopLine - 34;
  p.push(`<line x1="${left}" y1="${yTopLine - 30}" x2="${left}" y2="${yTopLine}" `
    + 'stroke="#c1272d" stroke-width="4"/>');
  p.push(`<text x="${left + 8}" y="${calY}" class="num" fill="#c1272d">Kalibrierlinie · Saite 1 (${esc(shortLabel(names[0]))})</text>`);

  // Taktstriche: echte Taktgrenzen (barLines vom Converter) oder Raster
  // alle beatsPerBar Schläge. barLines[0] kann vor dem Seitenanfang liegen
  // (Mitte eines Taktes) – liefert nur die T-Nummer oben.
  p.push(`<line x1="${left - 14}" y1="${top}" x2="${left + plotW + 14}" y2="${top}" stroke="#000" stroke-width="2"/>`);
  const barMarks = [{ y: top, n: barStartNo }];
  const pushMark = (beat, n) => {
    const y = top + beat * dy;
    if (y < top - 1e-6) return; // Anfangs-Marke ohne Linie (Nummer reicht)
    if (Math.abs(y - barMarks[barMarks.length - 1].y) > 1e-6) barMarks.push({ y, n });
  };
  if (barLines) {
    for (const bl of barLines) pushMark(bl.beat, bl.bar);
  } else {
    let cum = 0;
    for (const m of melody) {
      cum += m.beats;
      if (Math.abs(cum / beatsPerBar - Math.round(cum / beatsPerBar)) < 1e-9) {
        pushMark(cum, barStartNo + Math.round(cum / beatsPerBar));
      }
    }
  }
  barMarks.slice(1).forEach((bm) => {
    const isEnd = bm === barMarks[barMarks.length - 1];
    p.push(`<line x1="${left - 14}" y1="${bm.y}" x2="${left + plotW + 14}" y2="${bm.y}" `
      + `stroke="#000" stroke-width="${isEnd ? 2 : 1}" opacity="${isEnd ? 1 : 0.45}"/>`);
    if (!isEnd && barLabels) p.push(`<text x="${left - 28}" y="${bm.y - 6}" class="num">T${bm.n}</text>`);
  });
  if (barLabels) p.push(`<text x="${left - 28}" y="${top - 6}" class="num">T${barStartNo}</text>`);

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
  for (const [x, y, _note, beats, lyr, mi, vi] of items) {
    const ink = vi === 1 ? '#2c60c1' : 'black';
    // Note-IDs: mit idMap = echte Melodie-Indizes (Editor-Klick findet das
    // korrekte Ereignis auch bei Mehrseiten mit Akkord-Verschiebung).
    p.push(`<g id="vn${idMap ? idMap[mi] : mi + idOffset}" class="note">`);
    if (noteScale < 1) {
      // komprimiertes Format: Notenköpfe verkleinern, damit sie sich nicht überlappen
      const r1 = +(11 * noteScale).toFixed(1), r2 = +(3 * noteScale).toFixed(1);
      const r3 = +(9 * noteScale).toFixed(1);
      if (beats >= 1.0) {
        p.push(`<circle cx="${x}" cy="${y}" r="${r1}" fill="white" stroke="${ink}" stroke-width="${+(2.5 * noteScale).toFixed(1)}"/>`);
        p.push(`<circle cx="${x}" cy="${y}" r="${r2}" fill="${ink}"/>`);
      } else {
        p.push(`<circle cx="${x}" cy="${y}" r="${r3}" fill="${ink}" stroke="white" stroke-width="${+(1.5 * noteScale).toFixed(1)}"/>`);
      }
    } else if (beats >= 1.0) {
      p.push(`<circle cx="${x}" cy="${y}" r="11" fill="white" stroke="${ink}" stroke-width="2.5"/>`);
      p.push(`<circle cx="${x}" cy="${y}" r="3" fill="${ink}"/>`);
    } else {
      p.push(`<circle cx="${x}" cy="${y}" r="9" fill="${ink}" stroke="white" stroke-width="1.5"/>`);
    }
    if (lyr) {
      if (x > left + plotW - 80) {
        p.push(`<text x="${x - 16}" y="${y + 5}" text-anchor="end" class="lyr">${esc(lyr)}</text>`);
      } else {
        p.push(`<text x="${x + 16}" y="${y + 5}" text-anchor="start" class="lyr">${esc(lyr)}</text>`);
      }
    }
    p.push('</g>');
  }

  // Wiederholungs-Bogen (:| … |:): Kurve vom Ende des Wiederholteils zurück
  // zum Anfang, Bogenfarbe je Stimme (Stimme 1 rot, Stimme 2 blau). Die
  // Kurvenform wird pro Bogen gesucht: unter allen freilaufenden Kandidaten
  // gewinnt der engste (möglichst nah am Notelfeld entlang); weiche Wölbungen
  // (A/B) und Umläufe/Eckige Klammern (C/D) stehen zur Wahl. Gezeichnet nur,
  // wenn Anfang und Ende auf dieser Seite liegen (Mehrseiten-Schutz) und
  // mindestens zwei Töne im Bereich liegen.
  if (repeats && repeats.length) {
    // Hindernisse: alle Notenköpfe beider Stimmen und alle Verbindungs-
    // linien. Die zwei Endnoten des Bogens und die Linien, die sie
    // berühren, sind ausgenommen (der Bogen endet dort bewusst).
    const segs = [];
    for (const pts of ptsByVoice) {
      for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]]);
    }
    const CLEAR = 16; // Mindestabstand Kurve–Hindernis (Kopf + Bogen-/Linienrand)
    const BAND = 40;  // Raumband am Seitenrand (Strafe in measure, nicht Verbot)
    const SAMP = 48;
    for (const r of repeats) {
      const vi = r.voice === 1 ? 1 : 0;
      const inRep = items.filter((it) => it[6] === vi
        && it[1] >= top + r.start * dy - 1e-6
        && it[1] <= top + r.end * dy + 1e-6);
      if (inRep.length < 2) continue;
      const [xs, ys] = inRep[0];
      const [xe, ye] = inRep[inRep.length - 1];
      const isEnd = (x, y) => Math.hypot(x - xs, y - ys) < 1 || Math.hypot(x - xe, y - ye) < 1;
      const heads = items.filter((it) => !isEnd(it[0], it[1])).map((it) => [it[0], it[1]]);
      // Verbindungslinien als Hindernisse: die Endstücke direkt an den
      // Bogen-Endnoten werden um STUB px gekürzt (der Bogen muss seine
      // Endnoten erreichen dürfen), der Rest der Melodielinie darf aber
      // nicht geschnitten werden.
      const STUB = 30;
      const obsSegs = [];
      for (const [ax, ay, bx, by] of segs) {
        const L = Math.hypot(bx - ax, by - ay);
        if (L < 2 * STUB) continue;
        let t0 = 0, t1 = 1;
        if (isEnd(ax, ay)) t0 = STUB / L;
        if (isEnd(bx, by)) t1 = 1 - STUB / L;
        obsSegs.push([ax + (bx - ax) * t0, ay + (by - ay) * t0,
          ax + (bx - ax) * t1, ay + (by - ay) * t1]);
      }
      // Sperrbox: Ausdehnung ALLER Noten (inkl. der Bogen-Endnoten – sie
      // begrenzen das optische Notelfeld, an dessen Rand der Bogen
      // möglichst-eng entlanglaufen soll).
      let fieldX0 = xs, fieldX1 = xs, fieldY0 = ys, fieldY1 = ys;
      for (const [hx, hy] of items) {
        fieldX0 = Math.min(fieldX0, hx); fieldX1 = Math.max(fieldX1, hx);
        fieldY0 = Math.min(fieldY0, hy); fieldY1 = Math.max(fieldY1, hy);
      }
      // Kurvenvorlagen (kubisch, Start (xe,ye) → Ende (xs,ys)); jede
      // Vorlage liefert eine Liste von Kubik-Abschnitten, gespiegelt für
      // die Laufrichtung (nach rechts oder innen links):
      //  A) Wölbung b trägt die Kurve am Notelfeld vorbei; der Tieferstart
      //     dip lässt sie am Anfang absacken (Umweg über Noten auf der
      //     Starthöhe);
      //  B) Umlauf in einem Zug: senkrechter Abgang vom Start, dann weite
      //     Schwingung zurück zur Anfangsnote;
      //  C) Umlauf über drei Abschnitte: unten am Notelfeld entlang, am
      //     Rand hoch, oben zurück zur Anfangsnote – nötig, wenn weder A
      //     noch B freier Lauf möglich ist (z.B. Note der anderen Stimme
      //     direkt rechts auf der Starthöhe + verworrenes
      //     Zickzack-Verbindungsnetz der eigenen Stimme).
      const tpls = [
        { cp: (b, dip) => [xe, ye, xe + b, ye + dip, xs + b, ys, xs, ys], dips: [0, 20, 40, 60, 80, 100, 120, -20, -40] },
        { cp: (b, dip) => [xe, ye, xe, ye + dip, xe + b, ys, xs, ys], dips: [20, 40, 60, 80, -20, -40] },
        // Gespiegelt („nach innen"): wenn die Stimme am Seitenrand sitzt und
        // rechts kein Platz ist, läuft der Bogen in die freie Mitte.
        { cp: (b, dip) => [xe, ye, xe - b, ye + dip, xs - b, ys, xs, ys], dips: [0, 20, 40, 60, 80, 100, 120, -20, -40] },
        { cp: (b, dip) => [xe, ye, xe, ye + dip, xe - b, ys, xs, ys], dips: [20, 40, 60, 80, -20, -40] },
      ];
      // Hindernis-Ausdehnung für die Umlauf-Vorlagen (rechter und linker Rand)
      let minX = Math.min(xs, xe), maxX = Math.max(xs, xe), maxY = Math.max(ys, ye);
      for (const [hx, hy] of heads) { minX = Math.min(minX, hx); maxX = Math.max(maxX, hx); maxY = Math.max(maxY, hy); }
      for (const s of obsSegs) { minX = Math.min(minX, s[0], s[2]); maxX = Math.max(maxX, s[0], s[2]); maxY = Math.max(maxY, s[1], s[3]); }
      // Umlauf-Vorlagen C, gespiegelt für beide Seiten (s = +1 rechts, -1 links)
      const loopTpls = [];
      for (const s of [1, -1]) {
        for (const dxr of [55, 100]) {
          const X = s > 0 ? maxX + dxr : minX - dxr;
          if (X > W - 40 || X < 40) continue;
          for (const dyb of [70, 130]) {
            const Yb = ye + dyb;
            if (Yb > height - 40) continue;
            for (const dyt of [-55, -110]) {
              const Yt = ys + dyt;
              if (Yt < 40) continue;
              for (const k4 of [90, 160]) {
                loopTpls.push({
                  s,
                  cubics: [
                    [xe, ye, xe, ye + 50, X - s * 50, Yb, X, Yb],
                    [X, Yb, X, Yb, X, Yt, X, Yt], // degeneriert = Gerade
                    [X, Yt, X - s * 50, Yt, xs - s * k4, ys, xs, ys],
                  ],
                });
              }
            }
          }
        }
      }
      // Messung einer Kurvenliste (alle Kubik-Abschnitte):
      //  min   – kleinster Abstand zu allen Hindernissen (Freiraum-Check),
      //  score – „Ausladung“: größter auswärtsiger Overhang eines
      //          Kurvenpunkts über die Sperrbox aller Noten (0 = Punkt
      //          liegt innerhalb der Box). Klein = eng am Notelfeld entlang;
      //          Punkte im Seitenrand-Band werden zusätzlich bestraft.
      // null, wenn ein Punkt den Seitenrand verlässt.
      const measure = (cubics) => {
        let min = Infinity, score = 0;
        for (const c of cubics) {
          for (let i = 0; i <= SAMP; i++) {
            const t = i / SAMP, mt = 1 - t;
            const x = mt ** 3 * c[0] + 3 * mt * mt * t * c[2] + 3 * mt * t * t * c[4] + t ** 3 * c[6];
            const y = mt ** 3 * c[1] + 3 * mt * mt * t * c[3] + 3 * mt * t * t * c[5] + t ** 3 * c[7];
            if (x > W - 14 || x < 14 || y > height - 14 || y < 14) return null;
            let dm = Infinity;
            for (const [hx, hy] of heads) dm = Math.min(dm, Math.hypot(x - hx, y - hy));
            for (const [ax, ay, bx, by] of obsSegs) {
              const vx = bx - ax, vy = by - ay, len2 = vx * vx + vy * vy;
              const u = len2 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / len2)) : 0;
              dm = Math.min(dm, Math.hypot(x - ax - u * vx, y - ay - u * vy));
            }
            if (dm < min) min = dm;
            // Ausladung: Abstand eines Kurvenpunkts zur Begrenzung der
            // Sperrbox (Notelausdehnung inkl. Endnoten) – außerhalb der
            // Box der auswärtsige Überhang, innerhalb die Nähe zur
            // nächsten Boxseite. Klein = der Lauf bleibt nah am Rand des
            // Notelfelds; eine Quere mitten durch das Feld oder ein weiter
            // Ballon darum bekommt große Werte.
            const outX = Math.max(fieldX0 - x, 0, x - fieldX1);
            const outY = Math.max(fieldY0 - y, 0, y - fieldY1);
            let d = outX || outY ? Math.hypot(outX, outY)
              : Math.min(x - fieldX0, fieldX1 - x, y - fieldY0, fieldY1 - y);
            // Raumband am Seitenrand: Punkte darin sind erlaubt (der Bogen
            // darf an einer randnahen Endnote starten), werden aber bestraft
            // – bevorzugt wird, wo möglich, der Lauf nach innen.
            const over = Math.max(0, x - (W - BAND), BAND - x, y - (height - BAND), BAND - y);
            if (over > 0) d = Math.max(d, 3 * over);
            if (d > score) score = d;
          }
        }
        return { min, score };
      };
      // Kandidaten: { cubics, bracket } – bracket = Umlauf-/Klammerfamilie
      // (C und D), wird dünner gezeichnet als die weichen Wölbungen A/B.
      const candidates = [];
      const addTpl = (ti) => {
        const tpl = tpls[ti];
        for (const dip of tpl.dips) {
          // kleine Wölbungen zuerst: enge Kandidaten bekommen eine Chance,
          // bevor die Suche zwangsläufig weiter über das Notelfeld hinausläuft
          for (let b = 50; b <= W; b += 25) candidates.push({ cubics: [tpl.cp(b, dip)], bracket: false });
        }
      };
      const addLoops = (side) => {
        for (const c of loopTpls) if (c.s === side) candidates.push({ cubics: c.cubics, bracket: true });
      };
      // Eckige Klammern (Vorlage D): rechtwinklige Linien – vom Ende des
      // Wiederholteils senkrecht unter das Notelfeld, waagerecht zum
      // Seitenkorridor, senkrecht hoch zur Höhe der Anfangsnote, waagerecht
      // in die Anfangsnote hinein. Wie die grüne Klammer im Editor-Beispiel.
      const addSquares = (side) => {
        for (const dxr of [55, 100, 160]) {
          const X = side > 0 ? maxX + dxr : minX - dxr;
          if (X > W - 40 || X < 40) continue;
          for (const dyb of [60, 110]) {
            const Yb = ye + dyb;
            if (Yb > height - 40) continue;
            const L = (x0, y0, x1, y1) => [x0, y0,
              x0 + (x1 - x0) / 3, y0 + (y1 - y0) / 3,
              x0 + 2 * (x1 - x0) / 3, y0 + 2 * (y1 - y0) / 3, x1, y1];
            candidates.push({
              bracket: true,
              cubics: [
                L(xe, ye, xe, Yb),
                L(xe, Yb, X, Yb),
                L(X, Yb, X, ys),
                L(X, ys, xs, ys),
              ],
            });
          }
        }
      };
      // Reihenfolge (nur noch Rangfolge bei Gleichstand): weiche Bögen nach
      // rechts, Umläufe/Klammern rechts, dann innenLinks; bei Gleichstand
      // gewinnt die frühere Kandidaten-Position.
      addTpl(0); addTpl(1);
      addLoops(1); addSquares(1);
      addTpl(2); addTpl(3);
      addLoops(-1); addSquares(-1);
      // Auswahl: unter allen Lösungen mit Freiraum ≥ CLEAR gewinnt die
      // ENGSTE (kleinste Ausladung zur Sperrbox) – die Klammer läuft also
      // möglichst nah am Notelfeld entlang statt als weiter Ballon darum.
      // Ohne gültige Lösung: Best-Effort mit dem größten Freiraum; ganz ohne
      // Freiraum bleibt der Bogen weg.
      let best = null, bestScore = Infinity, bestClear = -1, bestFallback = null;
      for (const cand of candidates) {
        const m = measure(cand.cubics);
        if (!m) continue;
        if (m.min >= CLEAR) {
          if (m.score < bestScore) { bestScore = m.score; best = cand; }
        } else if (m.min > bestClear) { bestClear = m.min; bestFallback = cand; }
      }
      if (!best) best = bestFallback;
      if (!best) continue;
      let d = `M ${xe.toFixed(2)} ${ye.toFixed(2)}`;
      for (const c of best.cubics) {
        d += ` C ${c[2].toFixed(2)} ${c[3].toFixed(2)}, ${c[4].toFixed(2)} ${c[5].toFixed(2)}, ${c[6].toFixed(2)} ${c[7].toFixed(2)}`;
      }
      p.push(`<path d="${d}" `
        + `fill="none" stroke="${VOICE_STROKE[vi]}" `
        + `stroke-width="${best.bracket ? 2 : 5}" ` // Klammer dünner als die Verbindungslinie (3)
        + 'stroke-linecap="round" opacity="0.9"/>');
    }
  }

  if (centered) p.push('</g>');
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