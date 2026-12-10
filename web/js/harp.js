/**
 * Harfen-Profile (Layout-Parameter): die drei Veeh-Harfen-Typen
 * (Saitenabstand 11,5 mm bei allen drei Modellen):
 *   Standard 25: g – g″   (zwei volle Oktaven)
 *   Basis    18: h – e″   (eineinhalb Oktaven; Hersteller nennt H)
 *   Solo     37: G – g″   (drei volle Oktaven)
 * Alle Modelle sind chromatisch gestimmt. (Comfort ist eine Basis-Variante
 * mit 16,5-mm-Abstand auf Standard-Korpus – hier nicht separat geführt.)
 *
 * Saiten-Spanne (Saite 1 → letzte Saite):
 *   Standard 25: 24 × 11,5 mm = 276,0 mm
 *   Basis    18: 17 × 11,5 mm = 195,5 mm (eigene Messung: 195 mm über 17
 *             Abstände – bestätigt 11,5 mm innerhalb der Messgenauigkeit)
 *   Solo     37: 36 × 11,5 mm = 414,0 mm
 *
 * Seitenformat – der Export bildet die SVG-Breite 1100 E auf die Seitenbreite
 * ab (A4 hoch 210 / A4 quer 297 / A3 hoch 297 / A3 quer 420 mm):
 *   Standard 25: 276 mm ⇒ passt ab A4 QUER (A3 ebenfalls möglich) – dx =
 *             11,5 × 1100/297 ≈ 42,59 E
 *   Basis    18: 195,5 mm ⇒ A4 HOCH (A3 ebenfalls möglich) – dx = 11,5 ×
 *             1100/210 ≈ 60,24 E
 *   Solo     37: 414 mm ⇒ NUR A3 quer (reduzierter Rand left 8 E) –
 *             dx = 11,5 × 1100/420 ≈ 30,12 E
 * A4 und A3 haben dasselbe Seitenverhältnis ⇒ die Seitenhöhe (und damit die
 * Schläge pro Seite) ist über die Formate identisch; nur dx skaliert mit der
 * Seitenbreite (siehe paperOptions/withPaperSize), damit der Druckmaßstab
 * auf jedem Format exakt bleibt.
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

/** Seitenbreite in mm je Format + Ausrichtung (Quer = lange Kante). */
export function pageWidthMm(pageSize, orientation) {
  const [shortMm, longMm] = PAGE_MM[pageSize] || PAGE_MM.a4;
  return orientation === 'landscape' ? longMm : shortMm;
}

/** dx (SVG-Einheiten pro Saite) für exakten physikalischen Maßstab:
 *  1100 E ↔ Seitenbreite, Saitenabstand in mm. */
export function dxForSpacing(spacingMm, pageSize, orientation) {
  return spacingMm * 1100 / pageWidthMm(pageSize, orientation);
}

function makeProfile({ id, name, strings, baseMidi, orientation,
  printStringMm, pageSize = 'a4', left = 30 }) {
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
    id, name, strings, baseMidi, orientation, printStringMm, pageSize, left,
    stringNames, noteToString,
    min: baseMidi,
    max: baseMidi + strings - 1,
    pageHeight,
    // Saitenabstand in SVG-Einheiten für das Default-Format des Profils
    dx: dxForSpacing(printStringMm, pageSize, orientation),
  };
}

export const HARP_PROFILES = {
  standard25: makeProfile({
    id: 'standard25',
    name: 'Standard 25 (g – gʼʼ)',
    strings: 25,
    baseMidi: 55,        // g
    // 276 mm Saitenraum ⇒ A4 hoch zu eng, A4 quer passt
    orientation: 'landscape',
    printStringMm: 11.5, // Saitenabstand 11,5 mm
  }),
  basis18: makeProfile({
    id: 'basis18',
    name: 'Basis 18 (h – eʼʼ)',
    strings: 18,
    baseMidi: 59,        // h – Herstellerangabe (chromatisch bis e″)
    orientation: 'portrait',
    // 11,5 mm (Spanne 195,5 mm); eigene Messung 195 mm/17 bestätigt
    printStringMm: 11.5,
  }),
  solo37: makeProfile({
    id: 'solo37',
    name: 'Solo 37 (G – gʼʼ)',
    strings: 37,
    baseMidi: 43,        // G – Herstellerangabe (chromatisch bis g″)
    orientation: 'landscape', // Solo: 414 mm Saitenraum ⇒ nur A3 quer
    pageSize: 'a3',
    left: 8,             // reduzierter Rand: 36 × 11,5 mm + Rand müssen auf 420 mm
    printStringMm: 11.5, // Saitenabstand 11,5 mm
  }),
};

export const DEFAULT_PROFILE = 'standard25';

/** Papierformate, die zum Profil passen (Saiten-Spanne + Rand ≤ Seiten-
 *  breite), in der Reihenfolge A4, A3. Solo 37: nur A3 (erzwungen –
 *  414 mm Saitenraum ⇒ keine Wahlmöglichkeit). */
export function paperOptions(profile) {
  const spanMm = (profile.strings - 1) * profile.printStringMm;
  return ['a4', 'a3'].filter((size) => {
    const w = pageWidthMm(size, profile.orientation);
    return spanMm + profile.left * w / 1100 <= w; // Rand skaliert mit der Breite
  });
}

/** Effektivs Profil für das gewählte Papierformat: dx wird auf die
 *  Seitenbreite umgerechnet (physikalisch exakter Maßstab auf jedem Format;
 *  Seitenhöhe bleibt wegen √2-Verhältnis identisch). Unzulässige Wahl →
 *  Default-Format des Profils. */
export function withPaperSize(profile, pageSize) {
  if (!pageSize || pageSize === profile.pageSize) return profile;
  return {
    ...profile,
    pageSize,
    dx: dxForSpacing(profile.printStringMm, pageSize, profile.orientation),
  };
}