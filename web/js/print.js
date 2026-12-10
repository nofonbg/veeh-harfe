/**
 * Druck-/PDF-Export (Phase 4): baut ein eigenständiges Druckdokument
 * (Kalibrierseite + Blattseiten) mit EXAKTEM physikalischem Maßstab.
 *
 * Physik: Die 25 Saiten liegen 11,5 mm auseinander → Linie Saite 1→25 =
 * 24 × 11,5 mm = 276 mm. Im SVG
 * sind das 24 × dx = 720 Einheiten, also 1 SVG-Einheit = 276/720 mm.
 * Horizontal wird dieser Maßstab erzwungen (Spalten unter den Saiten!),
 * vertikal darf bei Bedarf komprimiert werden (Zeitachse ist frei).
 *
 * Formato: DIN A4 quer (297 × 210 mm), @page margin 0. Der Browser-
 * Druckdialog ("Als PDF speichern") liefert das PDF – keine Bibliothek.
 */

import { generateVeehSvg, splitMelody } from './veeh.js?v=44';

export const STRINGS = 25;
export const STRING_SPACING_MM = 11.5; // Saitenabstand in mm
export const PRINT_DX = 30; // SVG-Einheiten pro Saite im Druck-SVG
export const SPAN_MM = (STRINGS - 1) * STRING_SPACING_MM; // 276
export const SPAN_UNITS = (STRINGS - 1) * PRINT_DX; // 720 Einheiten
export const MM_PER_UNIT = SPAN_MM / SPAN_UNITS; // 0,38333…

// Druck-SVG: schmale Ränder, damit die 276-mm-Spanne auf A4 quer passt
export const PRINT_SVG = {
  left: 25,
  top: 110,
  dx: PRINT_DX, // explizit: nicht vom veeh.js-Standard (43,65) erben
  width: 770, // 770 × MM_PER_UNIT ≈ 295,2 mm < 297 mm
  dyQuarter: 30,
  bottomPad: 70,
  compactHeader: true,
  barLabels: false,
};
export const PRINT_PAGE_MM = { w: 297, h: 210 }; // A4 quer
export const PRINT_FIT_UNITS = Math.round(PRINT_PAGE_MM.h / MM_PER_UNIT); // 548
// Ohne Kompression passen so viele Schläge pro Seite (avail/dyQuarter):
export const PRINT_BEATS_PER_PAGE =
  Math.floor((PRINT_FIT_UNITS - PRINT_SVG.top - PRINT_SVG.bottomPad) / PRINT_SVG.dyQuarter); // 12

/** Seitenzahl für Druck: Nutzer-Wahl, mindestens die physikalisch nötigen */
export function printPageCount(totalBeats, userPages = 1) {
  return Math.max(1, userPages || 1, Math.ceil(totalBeats / PRINT_BEATS_PER_PAGE));
}

/** Kalibrierseite: 100-mm-LINEAL + Saiten-Spanne 276 mm (exakte Maße) */
export function calibrationSvg() {
  const mm = (v) => +(v / MM_PER_UNIT).toFixed(2); // mm → Einheiten
  const x0 = PRINT_SVG.left;
  const rulerY = 90;
  const spanY = 150;
  let s = '';
  // Lineal 0–100 mm, Striche alle 10 mm
  s += `<line x1="${x0}" y1="${rulerY}" x2="${x0 + mm(100)}" y2="${rulerY}" stroke="#000" stroke-width="2"/>`;
  for (let v = 0; v <= 100; v += 10) {
    const x = x0 + mm(v);
    const tall = v % 50 === 0;
    s += `<line x1="${x}" y1="${rulerY - (tall ? 14 : 8)}" x2="${x}" y2="${rulerY}" stroke="#000" stroke-width="${tall ? 2 : 1}"/>`;
    s += `<text x="${x}" y="${rulerY + 22}" text-anchor="middle" class="num">${v}</text>`;
  }
  s += `<text x="${x0}" y="${rulerY - 24}" class="small">Lineal: diese Linie ist exakt 100 mm lang (Striche alle 10 mm)</text>`;
  // Saiten-Spanne 276 mm mit Endmarken
  s += `<line x1="${x0}" y1="${spanY}" x2="${x0 + SPAN_UNITS}" y2="${spanY}" stroke="#c1272d" stroke-width="2"/>`;
  s += `<line x1="${x0}" y1="${spanY - 12}" x2="${x0}" y2="${spanY + 12}" stroke="#c1272d" stroke-width="2"/>`;
  s += `<line x1="${x0 + SPAN_UNITS}" y1="${spanY - 12}" x2="${x0 + SPAN_UNITS}" y2="${spanY + 12}" stroke="#c1272d" stroke-width="2"/>`;
  s += `<text x="${x0}" y="${spanY + 34}" text-anchor="middle" class="num" fill="#c1272d">Saite 1 (g)</text>`;
  s += `<text x="${x0 + SPAN_UNITS}" y="${spanY + 34}" text-anchor="middle" class="num" fill="#c1272d">Saite 25 (gʼʼ)</text>`;
  s += `<text x="${x0 + SPAN_UNITS / 2}" y="${spanY - 20}" text-anchor="middle" class="small" fill="#c1272d">276,0 mm = Saitenabstand 24 × 11,50 mm – muss exakt auf die Saitenbreite passen</text>`;  // Anleitung
  s += `<text x="${x0}" y="40" class="small">Druck: 100 % / „Tatsächliche Größe“ – NICHT „An Seiten anpassen“ oder „Seitenanpassung“.</text>`;
  s += `<text x="${x0}" y="${spanY + 60}" class="small">Kontrolle mit Lineal: 100-mm-Linie = 100 mm (±1 mm). Weicht sie ab, im Druckdialog die Skalierung anpassen.</text>`;
  s += `<text x="${x0}" y="${spanY + 78}" class="small">Blatt unter die Saiten legen: rote Kalibrierlinie bündig mit Saite 1 (links, tief), Spalten von links nach rechts.</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PRINT_SVG.width}" height="260" viewBox="0 0 ${PRINT_SVG.width} 260">`
    + '<style>.small{font:11px sans-serif}.num{font:10px sans-serif;fill:#555}</style>'
    + `<rect width="${PRINT_SVG.width}" height="260" fill="white"/>` + s + '</svg>';
}

/**
 * Komplettes Druckdokument (HTML-String) für ein neues Fenster.
 * opts: { title, melody, pages }
 */
export function buildPrintHtml({ title, melody, pages }) {
  // Zeit-Modus-aware: Zwei-Stimmen (Einträge mit t) spannen eine
  // gemeinsame Zeitachse – die Länge ist die Spanne bis zum letzten
  // Onset+Dauer, nicht die Summe beider Stimmen (die würden sich doppeln).
  const isTime = melody.some((m) => m.t !== undefined && m.t !== null);
  const totalBeats = isTime
    ? melody.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), 0)
    : melody.reduce((s, m) => s + m.beats, 0);
  const n = printPageCount(totalBeats, pages);
  const parts = splitMelody(melody, n);
  let body = `<div class="page cal">` + calibrationSvg() + '</div>';
  for (const part of parts) {
    const svg = generateVeehSvg(title, '', part.events, {
      ...PRINT_SVG,
      fitHeight: PRINT_FIT_UNITS,
      idOffset: part.start,
    });
    const hUnits = +svg.match(/height="(\d+)"/)[1];
    const hMm = (hUnits * MM_PER_UNIT).toFixed(1);
    const wMm = (PRINT_SVG.width * MM_PER_UNIT).toFixed(1);
    body += `<div class="page">`
      + svg.replace('<svg ', `<svg style="width:${wMm}mm;height:${hMm}mm" `)
      + '</div>';
  }
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8">
<title>${title} – Druck</title>
<style>
  @page { size: A4 landscape; margin: 0; }
  html, body { margin: 0; padding: 0; background: #eee; }
  .page { width: ${PRINT_PAGE_MM.w}mm; height: ${PRINT_PAGE_MM.h}mm; overflow: hidden;
          background: #fff; margin: 4mm auto; page-break-after: always; position: relative; }
  .page svg { display: block; margin: 0 auto; }
  @media print { html, body { background: #fff; } .page { margin: 0; } }
</style></head>
<body>
${body}
</body></html>`;
}
