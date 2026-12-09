/**
 * Harfen-Profile (Layout-Parameter): die drei Veeh-Harfen-Typen gemäß
 * Hersteller-Angaben (https://www.musik-hartwig.de/veeh-harfe-instrumente):
 *   Standard 25: g – g″   (zwei volle Oktaven)
 *   Basis    18: h – e″   (eineinhalb Oktaven; Hersteller nennt H)
 *   Solo     37: G – g″   (drei volle Oktaven) – druckt im QUERFORMAT (A3)
 * Alle Modelle sind chromatisch gestimmt. (Comfort ist eine Basis-Variante
 * mit 16,5-mm-Abstand auf Standard-Korpus – hier nicht separat geführt.)
 *
 * Physisches Bezug Standard 25: Referenz-Blatt veeh1.ods (LibreOffice) –
 * Spaltenraster 0,706 cm, Druckskalierung 118 % ⇒ Saite-Abstand ≈ 8,33 mm
 * (gemessen am exportierten PDF: 8,32 mm). 25 Saiten ⇒ Linie 1→25 =
 * 24 × 8,33 mm ≈ 200 mm. dx ist auf diesen Maßstab abgestimmt: der Export
 * bildet die SVG-Breite 1100 Einheiten auf 210 mm (A4 hoch) ab,
 * dx = 43,65 E ⇒ 8,33 mm pro Saite. (Hersteller nennt für den Standard
 * 11,5 mm – der gemessene Wert gilt bis zur eigenen Messung.)
 *
 * Basis 18: EIGENE MESsung – Abstand tiefster bis höchste Saite
 * (Saite 1 → 18) = 195 mm über 17 Abstände ⇒ Saite-Abstand 195/17 ≈
 * 11,47 mm. dx = (195/17) × 1100/210 ≈ 60,084 E (A4 hoch, 1100 E ↔
 * 210 mm): Linie 1→18 im Export exakt 195 mm breit.
 *
 * Solo 37: Saitenabstand 11,5 mm nach Herstellerangabe (PLACEHOLDER
 * bis zur eigenen Messung). Das Solo-Blatt braucht A3 quer:
 * 36 × 11,5 mm = 414 mm > A3-Hochformat-Breite und > A4 quer; bei
 * 1100 E ↔ 420 mm (A3 quer) ⇒ dx = 30,12 E, reduzierter Rand (left 8 E),
 * damit die Saiten im Druckmaßstab seitlich passen.
 *
 * Jede Harfe ist chromatisch gestimmt: Saite n = baseMidi + n − 1 (aufsteigend
 * in Halbtönen). Die Saiten-Namen (Melodie-Notation) werden daraus über
 * midiPitchToVeeh erzeugt – so passen erkannte Noten beim Wechsel des Harfen-
 * Typs automatisch in den jeweiligen Umfang. Die tiefe Solo-Oktave (G2–h2)
 * heißt vorläufig mit Komma-Suffix („g," … „h,").
 */

import { midiPitchToVeeh } from './midi.js';

// Seitenmaße in mm je Format; [kurz, lang] – Querformat vertauscht sie
const PAGE_MM = { a4: [210, 297], a3: [297, 420] };

function makeProfile({ id, name, strings, baseMidi, dx, orientation,
  printStringMm, placeholder = false, pageSize = 'a4', left = 30 }) {
  // Saiten-Mappe: Name → Saite (1-basiert), aufsteigend chromatisch ab baseMidi
  const stringNames = [];
  const noteToString = {};
  for (let i = 0; i < strings; i++) {
    const n = midiPitchToVeeh(baseMidi + i);
    stringNames.push(n);
    noteToString[n] = i + 1;
  }
  // Seitenhöhe in SVG-Einheiten bei Breite 1100 (Export-Maßstab)
  const [shortMm, longMm] = PAGE_MM[pageSize];
  const [wMm, hMm] = orientation === 'landscape' ? [longMm, shortMm] : [shortMm, longMm];
  const pageHeight = Math.round(1100 * hMm / wMm);
  return {
    id, name, strings, baseMidi, dx, orientation, printStringMm, placeholder,
    pageSize, left, stringNames, noteToString,
    min: baseMidi,
    max: baseMidi + strings - 1,
    pageHeight,
  };
}

export const HARP_PROFILES = {
  standard25: makeProfile({
    id: 'standard25',
    name: 'Standard 25 (g – gʼʼ)',
    strings: 25,
    baseMidi: 55,        // g
    dx: 43.65,           // Saite-Abstand im SVG = 8,33 mm bei 1100 E ↔ 210 mm
    orientation: 'portrait',
    printStringMm: 8.33, // gemessen an der Referenz veeh1.ods
  }),
  basis18: makeProfile({
    id: 'basis18',
    name: 'Basis 18 (h – eʼʼ)',
    strings: 18,
    baseMidi: 59,        // h – Herstellerangabe (chromatisch bis e″)
    // Eigene Messung: Saite 1 → 18 = 195 mm (17 Abstände ⇒ 195/17 ≈ 11,47 mm)
    dx: 60.084,          // (195/17) × 1100/210 – A4 hoch, 1100 E ↔ 210 mm
    orientation: 'portrait',
    printStringMm: 195 / 17, // gemessen: 195 mm über 17 Saite-Abstände
  }),
  solo37: makeProfile({
    id: 'solo37',
    name: 'Solo 37 (G – gʼʼ)',
    strings: 37,
    baseMidi: 43,        // G – Herstellerangabe (chromatisch bis g″)
    dx: 30.12,           // 11,5 mm bei 1100 E ↔ 420 mm (A3 quer)
    orientation: 'landscape', // Solo: 414 mm Saitenraum ⇒ A3 quer
    pageSize: 'a3',
    left: 8,             // reduzierter Rand: 36 × 11,5 mm + Rand müssen auf 420 mm
    printStringMm: 11.5, // PLACEHOLDER: Herstellerangabe, eigene Messung folgt
    placeholder: true,
  }),
};

export const DEFAULT_PROFILE = 'standard25';
