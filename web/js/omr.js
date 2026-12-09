/**
 * Minimal-OMR im Browser (Fallback, wenn der lokale Audiveris-Helfer nicht
 * läuft). Reine Pixel-Funktion, damit sie in Node testbar ist:
 *
 *  analyzePixels(data, width, height) -> { melody, info, warnings }
 *   data = RGBA-Bytes (wie canvas.getImageData)
 *
 * Was es KANN (bewusst minimal, für sauber gedruckte Partituren):
 *   - Notenschlüssel-Systeme erkennen (5 Linien), Notenköpfe als Blob-Kandidaten
 *   - Tonhöhe aus der Position im System (Violinschlüssel-understellt)
 *   - Akkorde (gleiche x-Position) stapeln
 * Was es NICHT kann (→ warnings): Punkte, Balken, Vorzeichen, Triolen,
 *   Mehrstimmigkeit – alle Töne werden als Viertel (beats=1) gesetzt.
 */

import { midiPitchToVeeh } from './midi.js';

const INK_THRESHOLD = 128;

/** Helligkeit → 0..255 (Grauwert); RGBA-Array */
function luminance(data, i) {
  return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
}

/** Diatonische Stufe über MIDI: Buchstabe-Semittöne + Oktave */
const LETTER_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/**
 * Violinschlüssel: Position 0 = oberste Linie (F5), jede Stufe weiter unten
 * = nächsttiefer Diatonischer Schritt. Reihe ab F5: F E D C B A G F E D C …
 * Oktave sinkt nach C (C5 → B4).
 */
function treblePitch(position) {
  const letters = ['F', 'E', 'D', 'C', 'B', 'A', 'G'];
  const p = ((position % 7) + 7) % 7;
  const letter = letters[p];
  const octave = 5 - Math.floor((position + 3) / 7);
  return LETTER_SEMI[letter] + (octave + 1) * 12;
}

/**
 * @param {Uint8ClampedArray|Uint8Array} data RGBA
 * @param {number} width
 * @param {number} height
 */
export function analyzePixels(data, width, height) {
  const warnings = [];
  // 1) Binarisieren (bei dunklem Hintergrund invertieren)
  let inkCount = 0;
  const ink = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const l = luminance(data, i);
    if (l < INK_THRESHOLD) inkCount++;
  }
  const invert = inkCount > (width * height) / 2;
  for (let p = 0; p < ink.length; p++) {
    const i = p * 4;
    const l = luminance(data, i);
    ink[p] = (invert ? l >= INK_THRESHOLD : l < INK_THRESHOLD) ? 1 : 0;
  }

  // 2) Linien-Bänder (Zeilen mit breitem dunklem Anteil) finden
  const rowInk = new Int32Array(height);
  for (let y = 0; y < height; y++) {
    let c = 0;
    for (let x = 0; x < width; x++) c += ink[y * width + x];
    rowInk[y] = c;
  }
  const bands = [];
  let start = -1;
  for (let y = 0; y < height; y++) {
    const line = rowInk[y] > width * 0.5;
    if (line && start < 0) start = y;
    if (!line && start >= 0) { bands.push([start, y - 1]); start = -1; }
  }
  if (start >= 0) bands.push([start, height - 1]);
  // Linien = schmale Bänder (Notenhälse könnten breit sein); 5 aufeinander
  const lines = bands.filter(([a, b]) => b - a <= 6);
  if (lines.length < 5) {
    return { melody: [], info: { notes: 0, staves: 0 }, warnings: ['Kein Notensystem erkannt (zu wenig Linien).'] };
  }
  // Systeme: 5 Linien mit ähnlichen Abständen
  const diffs = [];
  for (let i = 1; i < lines.length; i++) {
    const c0 = (lines[i - 1][0] + lines[i - 1][1]) / 2;
    const c1 = (lines[i][0] + lines[i][1]) / 2;
    diffs.push(c1 - c0);
  }
  diffs.sort((a, b) => a - b);
  const medDiff = diffs[Math.floor(diffs.length / 2)];
  const staves = [];
  let i = 0;
  while (i + 4 < lines.length) {
    const ok = [1, 2, 3, 4].every((k) => {
      const d = (lines[i + k][0] + lines[i + k][1]) / 2 - (lines[i + k - 1][0] + lines[i + k - 1][1]) / 2;
      return d > medDiff * 0.7 && d < medDiff * 1.3;
    });
    if (ok) { staves.push([i, i + 4]); i += 5; } else { i++; }
  }
  if (!staves.length) {
    return { melody: [], info: { notes: 0, staves: 0 }, warnings: ['Notensystem-Erkennung fehlgeschlagen.'] };
  }
  if (staves.length > 1) warnings.push(`${staves.length} Systeme gefunden – nur das erste wird ausgewertet.`);

  // 3) Notenköpfe im ersten System: Blob-Kandidaten (dick × dick)
  const [a, b] = staves[0];
  const topY = (lines[a][0] + lines[a][1]) / 2;
  const botY = (lines[b][0] + lines[b][1]) / 2;
  const spacing = (botY - topY) / 4;
  const bandTop = Math.max(0, Math.round(topY - spacing * 2));
  const bandBot = Math.min(height - 1, Math.round(botY + spacing * 2));

  // Horizontale Lauf pro Zeile (für „dick“)
  const thick = new Uint8Array(width * (bandBot - bandTop + 1));
  const H = bandBot - bandTop + 1;
  for (let y = bandTop; y <= bandBot; y++) {
    let run = 0;
    for (let x = 0; x <= width; x++) {
      const on = x < width && ink[y * width + x];
      if (on) run++;
      else {
        if (run >= Math.max(3, spacing * 0.7)) {
          for (let k = x - run; k < x; k++) thick[(y - bandTop) * width + k] = 1;
        }
        run = 0;
      }
    }
  }
  // Vertikale Läufe auf thick (je Spalte), dann zu Blobs gruppieren
  const vRuns = []; // [x, yStart, yEnd)
  for (let x = 0; x < width; x++) {
    let run = 0;
    for (let y = 0; y <= H; y++) {
      const on = y < H && thick[y * width + x];
      if (on) run++;
      else {
        if (run >= 2) vRuns.push([x, y - run, y]);
        run = 0;
      }
    }
  }
  // Spalten mit überlappenden Läufen = ein Blob (Notenkopf)
  const blobs = [];
  for (const [x, ya, yb] of vRuns) {
    const bl = blobs.find((b) => x - b.x1 <= 1 && !(yb < b.ya || ya > b.yb));
    if (bl) {
      bl.x1 = x;
      bl.ya = Math.min(bl.ya, ya);
      bl.yb = Math.max(bl.yb, yb);
    } else {
      blobs.push({ x0: x, x1: x, ya, yb });
    }
  }
  // Filter: Notenkopf = Höhe ~0.55–1.8 Spalten, Breite ~0.8–2.6 Spalten
  // (Balken: sehr breit; Hälse: sehr schmal; Linien: Höhe 1)
  const cand = [];
  for (const bl of blobs) {
    const vRun = bl.yb - bl.ya;
    const hWidth = bl.x1 - bl.x0 + 1;
    if (vRun >= spacing * 0.55 && vRun <= spacing * 1.8
        && hWidth >= spacing * 0.8 && hWidth <= spacing * 2.6) {
      cand.push([(bl.x0 + bl.x1) / 2, (bl.ya + bl.yb) / 2]);
    }
  }
  // Kandidaten bundeln: gleiche Spalte (±spacing/2) = Akkord; sonst Mittee x
  const groups = [];
  for (const [x, y] of cand) {
    const g = groups.find((gr) => Math.abs(gr.x - x) <= spacing * 0.6);
    if (g) { g.ys.push(y); g.x = (g.x * g.ys.length + x) / (g.ys.length + 1); }
    else groups.push({ x, ys: [y] });
  }
  // Linker Rand (Schlüssel/Vorzeichen) verwerfen: Kandidaten links von
  // 12% der Systembreite sind kein Notenkopf (Schlüssel ist horizontal dick)
  const staffLeft = 0;
  const staffRight = width - 1;
  const cutX = staffLeft + (staffRight - staffLeft) * 0.12;
  const notes = groups
    .filter((g) => g.x > cutX)
    .map((g) => {
      // Jeder y-Mittelpunkt in der Gruppe = eigener Notenkopf (Akkord-ton)
      return g.ys.map((yMid) => ({
        x: g.x,
        y: yMid,
        position: Math.round((yMid - topY) / (spacing / 2)),
      }));
    })
    .flat()
    .sort((p, q) => p.x - q.x || p.position - q.position);

  if (!notes.length) {
    return { melody: [], info: { notes: 0, staves: staves.length }, warnings: ['Keine Notenköpfe gefunden.'] };
  }
  warnings.push('Minimal-OMR: nur Tonhöhen, alle Töne als Viertel; Punkte/Balken/Vorzeichen nicht erfasst.');

  const melody = [];
  let outOfRange = 0;
  let lastX = -1e9;
  for (const n of notes) {
    // gleicher x-Bereich wie vorheriger Ton → Akkordton (beats=0)
    const isChordTone = Math.abs(n.x - lastX) <= spacing * 0.6 && melody.length > 0;
    const midi = treblePitch(n.position);
    const name = midiToVeehName(midi);
    if (name === 'PAUSE') outOfRange++;
    melody.push({ note: name, beats: isChordTone ? 0 : 1, lyric: '' });
    lastX = n.x;
  }
  if (outOfRange) warnings.push(`${outOfRange} Töne außerhalb g–gʼʼ → als Lücken dargestellt.`);

  return {
    melody,
    info: { notes: notes.length, staves: staves.length, source: 'browser-minimal' },
    warnings,
  };
}

/** MIDI → Veeh-Name; einzige Quelle ist midi.js (keine Doppeltabelle) */
function midiToVeehName(midi) {
  if (midi < 55 || midi > 79) return 'PAUSE';
  return midiPitchToVeeh(midi);
}
