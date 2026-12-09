/**
 * MusicXML (score-partwise) → Veeh-Melodie.
 * Quelle: Audiveris-OMR (.mxl = ZIP mit .musicxml) oder direkt .musicxml.
 * Nutzt denselben xml.js-Parser wie mscz.js (browser- und node-tauglich).
 *
 * MusicXML-Semantik (wichtig!):
 *   - <divisions> = Divisionen pro Viertel
 *   - Tonhöhe = <step> + <alter> (Halbtöne); FEHLT <alter>, gilt das
 *     Vorzeichen aus <key><fifths> (z. B. B in F-Dur = B!).
 *   - <chord> neben vorheriger Note = Akkordton (gestapelt, beats=0)
 *   - <rest> schiebt die Zeit, erzeugt keinen Ton
 *   - <backup>/<forward> steuern Stimmen-Versatz (bei OMR selten)
 */

import { parseXml, children, child, textOf } from './xml.js';
import { midiPitchToVeeh, fitPitchesToRange, midiNoteName } from './midi.js';

const STEP_SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// Vorzeichen-Kreise (fifths): Reihenfolge der veränderten Schritte
const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

/** Vorzeichen → { Schritt: Alter } (fifths > 0 = Kreuze, < 0 = Bässe) */
export function keySignatureAlter(fifths) {
  const map = {};
  if (fifths > 0) for (let i = 0; i < fifths && i < 7; i++) map[SHARP_ORDER[i]] = 1;
  if (fifths < 0) for (let i = -fifths; i > 0 && i <= 7; i--) map[FLAT_ORDER[i - 1]] = -1;
  return map;
}

/** step + octave + alter (+ Vorzeichen-Fallback) → MIDI-Note */
export function musicXmlPitch(step, octave, alter, keyMap) {
  const base = STEP_SEMITONES[step];
  if (base === undefined) return null;
  const a = alter !== null && alter !== undefined ? alter : (keyMap[step] || 0);
  return base + a + (octave + 1) * 12;
}

/**
 * Strukturinfos für die UI: parts, measures, notesPerPart.
 */
export function parseMusicXmlInfo(text) {
  const root = parseXml(text);
  const partList = child(root, 'part-list');
  const parts = partList ? children(partList, 'score-part').length : 0;
  const partNames = partList
    ? children(partList, 'score-part').map((p) => textOf(p, 'part-name') || p.attrs.id)
    : [];
  const scores = children(root, 'part');
  const measures = scores.length ? children(scores[0], 'measure').length : 0;
  const notesPerPart = scores.map((s) =>
    children(s, 'measure').reduce((n, m) => n + children(m, 'note').length, 0));
  return { parts, partNames, measures, notesPerPart };
}

/**
 * MusicXML-Text → { melody, info }
 * opts: { part=1, bars, firstBar=1, beatsPerBar=4 }
 *   part: 1-basiert; beatsPerBar: Taktart (OMR-Score kann unterschiedlich sein)
 */
export function musicXmlToMelody(text, opts = {}) {
  const { part = 1, bars = 4, firstBar = 1, beatsPerBar = 4, shift = null,
    min = null, max = null } = opts;
  const root = parseXml(text);
  if (child(root, 'score-partwise') === null && root.tag !== 'score-partwise') {
    throw new Error('keine MusicXML-Datei (score-partwise erwartet)');
  }
  const parts = children(root, 'part');
  if (part < 1 || part > parts.length) {
    throw new Error(`Part ${part} gibt es nicht (${parts.length} Parts)`);
  }
  const measures = children(parts[part - 1], 'measure');
  const sel = measures.slice(firstBar - 1, firstBar - 1 + bars);
  if (!sel.length) throw new Error(`keine Takte ab ${firstBar}`);

  // Events: (abs_beats, midi_pitch|null, isChord) – Vorzeichen/Fifths und die
  // Taktart laufen über Takte fort (OMR schreibt <time> nur bei Änderungen).
  // midi=null = Pause: Zeit vergeht, kein Ton (Auffüllen kurzer Takte).
  const events = [];
  let keyMap = {};
  let divisions = 4;
  let curBpb = beatsPerBar; // Taktart in Viertel-Schlägen (geerbt)
  const meters = [];        // Taktarten in Reihenfolge (für Anzeige)
  const barBeats = [0];     // Taktgrenzen (Schläge) – für Taktstriche/Labels
  let t = 0; // aktuelle Zeit in Schlägen (Viertel)
  for (const m of sel) {
    const measureStart = t; // Taktanfang (für Auffüllen bis zur Taktlänge)
    for (const el of m.children) {
      if (el.tag === 'attributes') {
        const div = textOf(el, 'divisions');
        if (div !== null) divisions = parseInt(div, 10);
        const key = child(el, 'key');
        if (key) {
          const f = textOf(key, 'fifths');
          if (f !== null) keyMap = keySignatureAlter(parseInt(f, 10));
        }
        const time = child(el, 'time');
        if (time) {
          const bn = parseInt(textOf(time, 'beats'), 10);
          const bt = parseInt(textOf(time, 'beat-type'), 10);
          if (bn > 0 && bt > 0) {
            curBpb = (bn * 4) / bt; // z. B. 3/4 → 3, 2/4 → 2, 6/8 → 3
            const label = `${bn}/${bt}`;
            if (!meters.includes(label)) meters.push(label);
          }
        }
      } else if (el.tag === 'note') {
        const dur = parseInt(textOf(el, 'duration') || '0', 10);
        const beats = divisions > 0 ? dur / divisions : 0;
        const isChord = child(el, 'chord') !== null;
        const pitchEl = child(el, 'pitch');
        const restEl = child(el, 'rest');
        if (restEl) {
          t += beats; // Pause: Zeit schieben, kein Ton
        } else if (pitchEl) {
          const step = textOf(pitchEl, 'step');
          const octave = parseInt(textOf(pitchEl, 'octave') || '4', 10);
          const alterEl = child(pitchEl, 'alter');
          const alter = alterEl ? parseFloat(textOf(pitchEl, 'alter')) : null;
          const midi = musicXmlPitch(step, octave, alter, keyMap);
          if (midi !== null) {
            events.push([Math.round(t * 1e6) / 1e6, midi, isChord]);
            if (!isChord) t += beats;
          }
        }
      } else if (el.tag === 'backup') {
        const dur = parseInt(textOf(el, 'duration') || '0', 10);
        t -= divisions > 0 ? dur / divisions : 0;
      } else if (el.tag === 'forward') {
        const dur = parseInt(textOf(el, 'duration') || '0', 10);
        t += divisions > 0 ? dur / divisions : 0;
      }
    }
    // Taktende: kurzer Takt wird BIS zur Taktlänge als Pause aufgefüllt –
    // erfundene Zeit darf nicht in die vorherige Note hineinwachsen;
    // überfüllte Takte (OMR-Fehler) bleiben, wie sie sind.
    if (t < measureStart + curBpb - 1e-9) {
      events.push([Math.round(t * 1e6) / 1e6, null, false]);
      t = measureStart + curBpb;
    }
    t = Math.round(t * 1e6) / 1e6;
    barBeats.push(t);
  }

  events.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] ? 1 : 0) - (b[2] ? 1 : 0));
  // Fit nur über echte Töne (Pausen-Sentinels haben keine Tonhöhe)
  const realIdx = [];
  const pitches = [];
  events.forEach((e, i) => {
    if (e[1] !== null) { realIdx.push(i); pitches.push(e[1]); }
  });
  const info = {
    parts: parts.length,
    measuresTotal: measures.length,
    part,
    firstBar,
    barsUsed: sel.length,
    events: pitches.length,
    range: pitches.length ? [Math.min(...pitches), Math.max(...pitches)] : null,
    meters,
    barBeats,
  };

  // Globale Oktav-Transposition (wie bei MIDI/mscz); Extremtöne → Lücke
  const fit = fitPitchesToRange(pitches, { shift, min, max });
  const fitAt = new Map();
  const outSet = new Set(fit.out); // fit.out = Indizes in der Pitches-Liste
  realIdx.forEach((ei, k) => fitAt.set(ei, { p2: fit.pitches[k], out: outSet.has(k) }));
  const totalTarget = t; // wahres Ende (inkl. Auffüllung des letzten Taktes)
  const melody = [];
  let transposed = 0;
  for (let i = 0; i < events.length; i++) {
    const [tt, p, isChord] = events[i];
    // Dauer = bis zum nächsten Nicht-Akkord-Onset (wie MIDI/mscz: Pausenzeit
    // wird in die Haltezeit des vorherigen Tones eingezogen); Akkorde = 0.
    let j = i + 1;
    while (j < events.length && events[j][2]) j++;
    const nxt = j < events.length ? events[j][0] : totalTarget;
    let beats = isChord ? 0 : Math.round((nxt - tt) * 1e6) / 1e6;
    if (beats < 1e-9) beats = 0.0;
    if (p === null) {
      // Auffüll-Pause kurzer Takte: eigener Schritt, keine gedehnte Note
      melody.push({ note: 'PAUSE', beats, lyric: '', outOfRange: null });
      continue;
    }
    const { p2, out } = fitAt.get(i);
    if (p2 !== p) transposed += 1;
    melody.push({
      note: out ? 'PAUSE' : midiPitchToVeeh(p2),
      beats,
      lyric: '',
      outOfRange: out ? midiNoteName(p) : null,
    });
  }

  info.transposed = transposed;
  info.octaveShift = fit.shift;
  info.autoShift = fit.autoShift;
  info.outOfRange = melody.filter((m) => m.outOfRange).map((m) => m.outOfRange);
  info.totalBeats = melody.reduce((s, m) => s + m.beats, 0);
  return { melody, info };
}

/**
 * Verteilt eine Nutzer-Taktzahl proportional auf mehrere OMR-Seiten.
 * measureCounts: erkannte Takte pro Seite; total: gewünschte Gesamtzahl.
 * Die letzte Seite bekommt den Rest; jede Seite bleibt in [0, erkannt].
 * Ergebnis: Takte pro Seite (0 = Seite überspringen).
 */
export function distributeBars(measureCounts, total) {
  const sum = measureCounts.reduce((s, n) => s + n, 0);
  if (!sum) return measureCounts.map(() => 0);
  const out = [];
  let used = 0;
  measureCounts.forEach((n, k) => {
    let t;
    if (k === measureCounts.length - 1) t = total - used;
    else t = Math.round((total * n) / sum);
    t = Math.min(Math.max(t, 0), n);
    used += t;
    out.push(t);
  });
  return out;
}

/**
 * Liest MusicXML aus Bytes: entweder reiner Text (.musicxml/.xml)
 * oder .mxl/.mscz-ZIP (internes .xml/.musicxml).
 */
export async function readMusicXml(bytes) {
  const head = new Uint8Array(bytes.slice(0, 4));
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  if (isZip) {
    const { extractByExtension } = await import('./zip.js');
    // .mxl enthält meist eine .xml- oder .musicxml-Datei
    for (const ext of ['.musicxml', '.xml']) {
      try {
        const inner = await extractByExtension(bytes, ext);
        return new TextDecoder().decode(inner);
      } catch { /* nächste Extension probieren */ }
    }
    throw new Error('.mxl: keine .musicxml/.xml gefunden');
  }
  return new TextDecoder().decode(bytes);
}
