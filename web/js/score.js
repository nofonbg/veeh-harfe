/**
 * score.js – neutrale Noten-Zwischenrepräsentation (IR) für den
 * „Dolmetscher": jedes Format wird als Quelle geparst und als Roh-
 * Fassung (opts.raw) in dieses Score-Modell überführt; davon aus
 * arbeiten die Exporter (ABC, MusicXML, MIDI, LilyPond) und die
 * bestehende Veeh-Ansicht (*ToMelody bleibt der Veeh-Pfad).
 *
 * IR-Schema:
 * {
 *   meta: {
 *     title?: string,
 *     keyFifths?: number,            // Quintenzirkel (0 = C-Dur)
 *     meters: [{ beats, beatType }], // Taktart(en), zyklisch; Default 4/4
 *     tempoBpm?: number,
 *   },
 *   voices: [
 *     { id, name?, events: [ev] },
 *   ],
 * }
 * ev = {
 *   t: Onset in Schlägen (Viertel) ab Ausschnitt-Anfang,
 *   dur: Dauer in Schlägen (0 = Akkordton des vorherigen Onsets),
 *   midi: MIDI-Tonhöhe oder null (Pause),
 *   chord?: true,          // Akkordton (gleicher Onset wie Vorgänger)
 *   lyric?: string,
 *   step?, alter?, octave? // Notation-Schreibweise, wenn die Quelle sie
 *                          // kennt (ABC/MusicXML/LilyPond/…); MIDI/mscz
 *                          // liefern nur midi – Exporte leiten die
 *                          // Schreibweise über midiToSpelling() ab.
 * }
 *
 * Keine Abhängigkeiten (reine Zahlen/Strings).
 */

/** Diatonische Stufennamen (C-Lager) und ihre Halbtöne. */
const STEP_NAMES = ['c', 'd', 'e', 'f', 'g', 'a', 'b'];
const STEP_SEMI = [0, 2, 4, 5, 7, 9, 11];

const mod12 = (x) => ((x % 12) + 12) % 12;
const mod7 = (x) => ((x % 7) + 7) % 7;

/** Tonart-Vorzeichen (fifths -7…7) → Großbuchstabe→Alter-Map (wie MusicXML). */
export function fifthsAlterMap(f) {
  const map = {};
  if (f > 0) {
    const L = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
    for (let i = 0; i < f; i++) map[L[i]] = 1;
  } else if (f < 0) {
    const L = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
    for (let i = 0; i < -f; i++) map[L[i]] = -1;
  }
  return map;
}

/**
 * MIDI-Tonhöhe → Notation-Schreibweise {step, alter, octave}.
 * Oktavzahl wie in MusicXML / wissenschaftlicher Notation: C4 = MIDI 60
 * (Rückrechnung: midi = (octave + 1) * 12 + Stufenton + alter, s. auch
 * musicXmlPitch). Mit bekannter Tonart (fifths) wird die tonartgerechte
 * Stufe bevorzugt (z. B. in G-Dur für pc 10 → B statt A#); ohne Tonart
 * gilt eine Vorzeichen-Neigung: kleinster Betrag von alter, Gleichstand →
 * Vorzeichen je nach Neigung (flach bei fifths < 0, sonst scharf).
 * Enharmonik ist bei MIDI-Quellen grundsätzlich nicht eindeutig – die
 * Regel ist dokumentiert und für Round-Trips stabil (immer dieselbe Wahl).
 */
export function midiToSpelling(midi, keyFifths = null) {
  const pc = mod12(midi);
  const keyMap = keyFifths !== null && keyFifths !== undefined
    ? fifthsAlterMap(keyFifths) : {};
  const cands = [];
  for (let s = 0; s < 7; s++) {
    const name = STEP_NAMES[s];
    const alts = new Set([keyMap[name.toUpperCase()] ?? 0, 0, 1, -1, 2, -2]);
    for (const a of alts) {
      if (mod12(STEP_SEMI[s] + a) === pc) cands.push({ step: name, alter: a, s });
    }
  }
  if (!cands.length) cands.push({ step: 'c', alter: pc, s: 0 }); // unerreichbar
  // Gleichstand bei |alter|: Vorzeichen nach Tonart-Neigung (Moll/flach →
  // Flat bevorzugt, sonst Sharp). Danach aufsteigend nach Stufe (stabil).
  const preferFlat = keyFifths !== null && keyFifths < 0;
  cands.sort((a, b) => (Math.abs(a.alter) - Math.abs(b.alter))
    || (preferFlat ? (a.alter - b.alter) : (b.alter - a.alter))
    || (a.s - b.s));
  const best = cands[0];
  const octave = Math.round((midi - best.alter - STEP_SEMI[best.s]) / 12) - 1;
  return { step: best.step, alter: best.alter, octave };
}

/** Notation-Schreibweise → MIDI-Tonhöhe (Kehrwert von midiToSpelling). */
export function spellingToMidi(step, alter, octave) {
  const s = STEP_NAMES.indexOf(String(step).toLowerCase());
  if (s < 0) return null;
  return ((octave + 1) * 12) + STEP_SEMI[s] + (alter || 0);
}

/** Taktart-Label („6/8") → {beats, beatType}; ungültig → null. */
export function parseMeterLabel(label) {
  const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(String(label || ''));
  if (!m) return null;
  const beats = Number(m[1]); const bt = Number(m[2]);
  return beats > 0 && bt > 0 ? { beats, beatType: bt } : null;
}

/** Taktart-Label → Schläge (Viertel), wie in den Pipern (6/8 → 3). */
export function meterBeatsOf(m) {
  return (m.beats * 4) / m.beatType;
}

/**
 * Normalisiert ein Roh-Score-Objekt: Default-Taktart, Stimmen-Reihenfolge
 * und Event-Sortierung je Stimme. Rückgabe ist die kanonische IR.
 */
export function normalizeScore(score) {
  const meta = score && score.meta ? { ...score.meta } : {};
  const meters = (meta.meters || []).filter((m) => m && m.beats > 0);
  meta.meters = meters.length ? meters : [{ beats: 4, beatType: 4 }];
  const voices = (score && score.voices ? score.voices : []).map((v, i) => ({
    id: v.id !== undefined && v.id !== null ? String(v.id) : String(i),
    name: v.name || '',
    events: (v.events || [])
      .map((e) => ({ ...e }))
      .sort((a, b) => a.t - b.t || (a.dur - b.dur)),
  }));
  return { meta, voices };
}

/** Gesamtlänge (Schläge) = Maximum über (t + dur) aller Stimmen. */
export function scoreTotalBeats(score) {
  let end = 0;
  for (const v of score.voices) {
    for (const e of v.events) end = Math.max(end, e.t + e.dur);
  }
  return Math.round(end * 1e6) / 1e6;
}

/**
 * Taktgrenzen der IR: Taktarten aus meta.meters zyklisch über die
 * Gesamtlänge. Rückgabe: [{ start, end, beats, beatType }] – die Länge
 * des letzten Taktes kann kürzer sein (unvollständiger Schluss-Takt).
 */
export function measuresOf(score) {
  const total = scoreTotalBeats(score);
  const meters = score.meta.meters;
  const out = [];
  let start = 0;
  let mi = 0;
  while (start < total - 1e-9) {
    const m = meters[mi % meters.length];
    const len = meterBeatsOf(m);
    const end = Math.min(start + len, total);
    out.push({ start: Math.round(start * 1e6) / 1e6, end: Math.round(end * 1e6) / 1e6,
      beats: m.beats, beatType: m.beatType });
    start = end;
    mi++;
  }
  return out;
}

/** Taktart-Label-Liste (z. B. ['4/4','3/4']) → meta.meters-Objekte. */
export function metersFromLabels(labels) {
  const out = [];
  for (const l of labels || []) {
    const m = parseMeterLabel(l);
    if (m) out.push(m);
  }
  return out;
}

/**
 * Veeh-Melodie → neutrale IR (für den Export von Quellen ohne parsebaren
 * Quelltext – der Browser-Minimal-OMR kennt nur die erkannte Melodie).
 * Die Melodie trägt Veeh-Namen (erzeugt mit midiPitchToVeeh, z. B. „h'"
 * für MIDI 71; deutsche Notation: h = B natur) und Längen in Schlägen.
 * baseMidi + noteToString rechnen die Namen zurück in MIDI-Tonhöhen
 * (Saite n = baseMidi + n − 1, wie im Harfen-Profile); „PAUSE" wird zu
 * midi:null. Onsets sind sequentiell (Summe der vorherigen Längen);
 * Einträge ohne Länge (beats = 0) sind Akkordtöne des vorherigen Onsets.
 * Zwei-Stimmen-Melodien (t/voice-Felder) kommen hier nicht vor – der
 * Zwei-Kanäle-MIDI-Import hat einen eigenen Roh-Pfad (midiToMelody raw).
 */
export function melodyToScore(melody, { baseMidi, noteToString } = {}) {
  const events = [];
  let t = 0;
  let lastOnset = 0; // Onset des letzten Haupttons (Akkordtone teilen ihn)
  for (const m of melody || []) {
    const beats = Number(m.beats) || 0;
    let midi = null;
    if (m.note !== 'PAUSE' && m.note !== null && m.note !== undefined) {
      const s = noteToString ? noteToString[m.note] : null;
      if (!s) throw new Error(`Unbekannter Noten-Name in der Melodie: ${m.note}`);
      midi = baseMidi + s - 1;
    }
    if (beats > 0) {
      const onset = Math.round(t * 1e6) / 1e6;
      events.push({ t: onset, dur: beats, midi });
      t += beats;
      lastOnset = onset;
    } else if (events.length === 0) {
      // Degradierter Fall (kommt in der OMR-Erkennung nicht vor): tonloser
      // Anfangseintrag ohne Hauptton – als Null-Dauer-Event führen.
      events.push({ t: 0, dur: 0, midi });
    } else {
      events.push({ t: lastOnset, dur: 0, midi, chord: true });
    }
  }
  return normalizeScore({ meta: {}, voices: [{ id: '0', name: '', events }] });
}