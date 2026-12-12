/**
 * export-midi.js – MIDI-Exporter für die neutrale Score-IR (score.js).
 *
 * Teil des „Dolmetschens": IR → Standard-MIDI-Datei (SMF). Der eigene
 * MIDI-Parser (midi.js parseOnsets) ist die Referenz – Round-Trip über
 * (Tick, Tonhöhe, Kanal) der Note-Ons garantiert:
 *
 *   - Format 1: Spur 0 = Dirigenten-Spur (Tempo <sound>/Taktart-Wechsel
 *     als Meta-Events), danach je Stimme eine Notenspur. Kanal-Zuordnung:
 *     Stimme 0 → Kanal 0, Stimme 1 → Kanal 1 (wie beim zwei-kanaligen
 *     MIDI-Import).
 *   - Division 480 Ticks je Viertel; Tick = Schläge × 480, gerundet.
 *   - Note-On/Note-Off-Paare; Akkordtöne teilen Onset und Ende des
 *     Haupttons (jeder Ton eine eigene Stimmpaar-Zeile im selben Tick).
 *   - Pausen werden übersprungen (im MIDI gibt es keine Pause-Events).
 *   - Tempo: FF 51 03 (µs je Viertel = 60.000.000 / bpm), nur wenn
 *     tempoBpm gesetzt. Taktart: FF 59 02 bei jedem Wechsel (Zähler,
 *     log2(Nenner), 24/8).
 *   - Note-On-Anschlag: Standard 80, überschreibbar über opts.velocity
 *     (1–127).
 *
 * Rückgabe: Uint8Array (Binärinhalt der MIDI-Datei).
 */
import { normalizeScore, measuresOf } from './score.js';

const TICKS_PER_QUARTER = 480;
const DEFAULT_VELOCITY = 80;
const EPS = 1e-6;

/** Variable-Length-Quantity (Delta-Zeiten im SMF): 7-Bit-Gruppen, MSB first,
 *  alle außer der letzten mit High-Bit. z. B. 511 → [0x83, 0x7F]. */
function writeVarLen(n) {
  n = Math.floor(n);
  if (n < 0) throw new Error('MIDI: negative Delta-Zeit');
  const out = [n & 0x7F];
  n = Math.floor(n / 128);
  while (n > 0) {
    out.push((n & 0x7F) | 0x80);
    n = Math.floor(n / 128);
  }
  return out.reverse();
}

/** Ein Chunk (Vierzeichen-ID + Längswort + Inhalt). */
function chunk(id, bytes) {
  const out = [];
  for (const c of id) out.push(c.charCodeAt(0));
  const len = bytes.length;
  out.push((len >>> 24) & 0xFF, (len >>> 16) & 0xFF, (len >>> 8) & 0xFF, len & 0xFF);
  out.push(...bytes);
  return out;
}

/**
 * Ereignisse einer Stimme zu Onset-Gruppen zusammenfassen (Schema wie in
 * export-abc.js): Hauptton trägt den Onset, Akkordtöne teilen Ende.
 */
function groupsOf(voice) {
  const groups = [];
  for (const e of voice.events) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(e.t - last.t) < EPS) {
      last.tones.push(e);
      if (!e.chord && e.dur > 0 && !last.main) last.main = e;
    } else {
      groups.push({ t: e.t, dur: 0, main: (!e.chord && e.dur > 0) ? e : null, tones: [e] });
    }
  }
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (!g.main) g.main = g.tones.find((e) => e.dur > 0) || g.tones[0];
    g.dur = g.main && g.main.dur > 0
      ? g.main.dur
      : (i + 1 < groups.length ? groups[i + 1].t - g.t : 0);
  }
  return groups;
}

/** Spur-Bytes aus Ereignissen [{ tick, bytes, order }] (inkl. Track-Ende). */
function trackBytes(events) {
  events.sort((a, b) => a.tick - b.tick || (a.order ?? 0) - (b.order ?? 0));
  const out = [];
  let last = 0;
  for (const ev of events) {
    out.push(...writeVarLen(ev.tick - last), ...ev.bytes);
    last = ev.tick;
  }
  out.push(0x00, 0xFF, 0x2F, 0x00); // Ende der Spur
  return out;
}

/**
 * Score-IR → MIDI-Datei (Uint8Array).
 *
 * @param {object} score neutrale IR (siehe score.js)
 * @param {object} [opts] { velocity: 1–127, Standard 80 }
 * @returns {Uint8Array}
 */
export function exportMidi(score, opts = {}) {
  const s = normalizeScore(score);
  if (!s.voices.length) throw new Error('Score hat keine Stimmen');
  if (s.voices.length > 16) throw new Error('Maximal 16 Stimmen (MIDI-Kanäle)');
  const velocity = opts.velocity > 0 && opts.velocity <= 127
    ? Math.round(opts.velocity) : DEFAULT_VELOCITY;
  const meta = s.meta;
  const measures = measuresOf(s);

  // --- Spur 0: Dirigenten-Spur (Taktarten + Tempo) ---
  const conductor = [];
  let lastLabel = null;
  for (const m of measures) {
    const label = `${m.beats}/${m.beatType}`;
    if (label !== lastLabel) {
      const denomPow = Math.round(Math.log2(m.beatType));
      if (Math.pow(2, denomPow) !== m.beatType) {
        throw new Error(`Taktart ${label}: Nenner keine Zweierpotenz`);
      }
      conductor.push({
        tick: Math.round(m.start * TICKS_PER_QUARTER), order: -1,
        // Time-Signature-Meta-Event: 4 Datenbytes (Zähler, Nenner-Potenz,
        // 24/8) – Length muss 04 sein, sonst fehlt jeder Leser daneben.
        bytes: [0xFF, 0x59, 0x04, m.beats & 0xFF, denomPow & 0xFF, 24, 8],
      });
    }
    lastLabel = label;
  }
  if (meta.tempoBpm && meta.tempoBpm > 0) {
    const us = Math.round(60e6 / meta.tempoBpm);
    conductor.unshift({
      tick: 0, order: -2,
      bytes: [0xFF, 0x51, 0x03, (us >>> 16) & 0xFF, (us >>> 8) & 0xFF, us & 0xFF],
    });
  }

  // --- Notenspuren: je Stimme eine, Kanal = Stimmen-Index ---
  const noteTracks = s.voices.map((voice, vi) => {
    const ch = vi & 0x0F;
    const events = [];
    for (const g of groupsOf(voice)) {
      if (g.main.midi === null) continue; // Pause überspringen
      const on = Math.round(g.t * TICKS_PER_QUARTER);
      const off = Math.max(on + 1, Math.round((g.t + g.dur) * TICKS_PER_QUARTER));
      for (const tone of g.tones) {
        if (tone.midi === null) continue;
        const pitch = Math.max(0, Math.min(127, Math.round(tone.midi)));
        events.push({ tick: on, order: 1, bytes: [0x90 | ch, pitch, velocity] });
        events.push({ tick: off, order: 0, bytes: [0x80 | ch, pitch, 0x00] });
      }
    }
    return trackBytes(events);
  });

  // --- zusammenbauen: MThd + Tracks (Dirigenten-Spur durch trackBytes) ---
  const tracks = [trackBytes(conductor), ...noteTracks];
  const format = tracks.length > 1 ? 1 : 0;
  const header = chunk('MThd', [
    (format >>> 8) & 0xFF, format & 0xFF,
    (tracks.length >>> 8) & 0xFF, tracks.length & 0xFF,
    (TICKS_PER_QUARTER >>> 8) & 0xFF, TICKS_PER_QUARTER & 0xFF,
  ]);
  const body = tracks.flatMap((trk) => chunk('MTrk', trk));
  return Uint8Array.from([...header, ...body]);
}