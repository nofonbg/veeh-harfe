/**
 * MIDI-Parser → Veeh-Melodie (Port von midi_to_veeh.py), ES-Modul,
 * keine Abhängigkeiten. Arbeitet auf der eigenen MIDI-Datei des Nutzers.
 *
 * Logik (wie Python-Version):
 *   - Type-0/1 MIDI wird minimal geparst (Note-On, Tempo ignoriert, nur Ticks).
 *   - Abschnitt ab erstem Ton, `bars` Takte (Zählinhaber beatsPerBar).
 *   - Entweder ein `channel` oder `top: true` (oberste Stimme über alle Kanäle).
 *   - Gleichzeitige Töne (quantisiert gleich) werden als Akkord (beats=0) gestapelt.
 *   - Transposition in MIDI 55–79 (g–g''): Oktavung bevorzugt, sonst
 *     chromatisch (kleinster/mittiger Versatz) – siehe fitPitchesToRange.
 *   - Onsets auf Sechzehntel-Raster quantisiert, Dauern als Differenz.
 */

import { NOTE_TO_STRING_25 } from './veeh.js';

export const VEEH_MIN = 55, VEEH_MAX = 79; // g..g''
// Deutsche Notation (klein geschrieben): h = B natur, b = B♭
const PC_NAMES = ['c', 'c#', 'd', 'Eb', 'e', 'f', 'f#', 'g', 'g#', 'a', 'b', 'h'];

export function midiPitchToVeeh(pitch) {
  const pc = PC_NAMES[pitch % 12];
  const octv = Math.floor(pitch / 12) - 1; // MIDI 60 -> Oktave 4 -> c'
  // Tiefe Oktave (Solo 37: G2–h2) bekommt Komma-Suffix („g," … „h,") –
  // vorläufige Notation, da die offiziellen Solo-Schablonen anders heißen
  // könnten. Standard 25 (ab g) und Basis 18 (ab h) bleiben unberührt.
  if (octv === 2) return pc + ',';
  if (octv <= 3) return pc;
  if (octv === 4) return pc + "'";
  return pc + "''";
}

export function transposeToRange(pitch) {
  while (pitch < VEEH_MIN) pitch += 12;
  while (pitch > VEEH_MAX) pitch -= 12;
  return pitch;
}

const SCI_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'b', 'h'];

/** MIDI-Nummer → wissenschaftliche Notation (z. B. 67 → "G4"). */
export function midiNoteName(pitch) {
  return SCI_NAMES[((pitch % 12) + 12) % 12] + (Math.floor(pitch / 12) - 1);
}

/**
 * Globale Transposition: alle Töne werden um dasselbe Vielfache von 1
 * Halbtönen verschoben, damit möglichst viele in den Umfang 55–79 (g–g'')
 * passen. Töne, die dann immer noch außerhalb liegen (z. B. bei sehr großen
 * Sprüngen), werden als Lücke (PAUSE) dargestellt und zurückgemeldet.
 *
 * Rangfolge der Kandidaten:
 *   1) möglichst wenige Lücken, 2) möglichst wenig Überlauf,
 *   3) Oktavung bevorzugt (Pitch-Klassen/Tonart bleiben erhalten),
 *   4) sonst chromatisch nur so weit wie nötig: so nah an der besten
 *      Oktav-Lösung wie möglich (bewahrt die Original-Lage weitgehend).
 * Beispiel: Umfang E4–b5 (19 Halbtöne) passt in keinen Oktavschritt
 * (beste: -12 mit Lücken), chromatisch -9 macht alle Töne spielbar.
 *
 * @param {number[]} pitches
 * @param {object} [opts]
 * @param {number} [opts.shift] Manueller Versatz in Halbtönen: wird 1:1
 *   übernommen (Nutzeinstellung im „Versatz“-Dropdown), sonst automatisch
 *   bestimmt wie oben.
 * @param {number} [opts.min] Unterer Grenoton des Umfangs (Standard: VEEH_MIN);
 *   vom App-Call-site je nach Harfen-Profile gesetzt (Basis 18 / Solo 37).
 * @param {number} [opts.max] Oberer Grenoton des Umfangs (Standard: VEEH_MAX).
 * @returns {{ pitches: number[], out: number[], shift: number, autoShift: number }}
 *   out = Indizes der Töne außerhalb des Umfangs (nach Verschiebung);
 *   autoShift = automatisch bester Versatz (unchanged by opts.shift) –
 *   Mitte des Versatz-Dropdowns.
 */
export function fitPitchesToRange(pitches, opts = {}) {
  const min = Number.isFinite(opts.min) ? opts.min : VEEH_MIN;
  const max = Number.isFinite(opts.max) ? opts.max : VEEH_MAX;
  if (!pitches.length) return { pitches, out: [], shift: opts.shift || 0, autoShift: 0 };
  const cands = [];
  let bestOct = null; // beste Oktav-Lösung (nur Vielfache von 12)
  for (let k = -48; k <= 48; k += 1) {
    const shifted = pitches.map((p) => p + k);
    const out = [];
    let overflow = 0;
    shifted.forEach((p, i) => {
      if (p < min || p > max) {
        out.push(i);
        overflow += Math.max(0, min - p, p - max);
      }
    });
    const isOct = k % 12 === 0;
    const score = out.length * 10000 + overflow;
    if (isOct && (!bestOct || score < bestOct.score)) bestOct = { k, score };
    cands.push({ k, shifted, out, isOct, score });
  }
  // Rangfolge (key unten): 1) wenige Lücken, 2) Oktavung bevorzugt
  // (Tonart bleibt erhalten), 3) bei mehreren perfekten Oktav-Lösungen die
  // nächst bei 0 liegende (kleinstes |k|) – nicht die erste im Suchlauf.
  // Achtung: Arrays NICHT mit < vergleichen – JS wandelt sie dafür in
  // Strings um („100038,…" < „30004,…", weil '1' < '3'), dann gewinnt
  // kein Ziffern-an-ziffern-Vergleich. Elementweiser Vergleich statt-
  // dessen explizit.
  const keyLess = (a, b) => {
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return a[i] < b[i];
    }
    return false;
  };
  let best = null;
  for (const c of cands) {
    const key = [c.score, c.isOct ? 0 : 1,
      c.isOct ? 0 : Math.abs(c.k - bestOct.k), Math.abs(c.k)];
    if (!best || keyLess(key, best.key)) best = { ...c, key };
  }
  // Manueller Versatz (Dropdown-Wahl): 1:1 übernehmen; autoShift bleibt
  // der automatisch beste Wert (für die Dropdown-Mitte).
  if (typeof opts.shift === 'number' && Number.isFinite(opts.shift)) {
    const k = Math.round(opts.shift);
    const shifted = pitches.map((p) => p + k);
    const out = [];
    shifted.forEach((p, i) => {
      if (p < min || p > max) out.push(i);
    });
    return { pitches: shifted, out, shift: k, autoShift: best.k };
  }
  return { pitches: best.shifted, out: best.out, shift: best.k, autoShift: best.k };
}

function readVarlen(b, i) {
  let v = 0;
  for (;;) {
    const x = b[i]; i += 1;
    v = (v << 7) | (x & 0x7F);
    if (!(x & 0x80)) break;
  }
  return [v, i];
}

/** Parst alle Note-Ons [(tick, pitch, vel, channel), …] sortiert + Division. */
export function parseOnsets(bytes) {
  const d = new Uint8Array(bytes);
  const td = new TextDecoder('ascii');
  if (td.decode(d.slice(0, 4)) !== 'MThd') throw new Error('kein MIDI-File');
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const division = dv.getUint16(12);
  const ntracks = dv.getUint16(10);
  let off = 14;
  const ons = [];
  for (let t = 0; t < ntracks; t++) {
    if (td.decode(d.slice(off, off + 4)) !== 'MTrk') throw new Error('MTrk erwartet');
    const ln = dv.getUint32(off + 4);
    const trk = d.slice(off + 8, off + 8 + ln);
    off += 8 + ln;
    let i = 0, tick = 0, running = null;
    while (i < trk.length) {
      let dd;
      [dd, i] = readVarlen(trk, i);
      tick += dd;
      let s = trk[i];
      if (s < 0x80) {
        s = running;
      } else {
        i += 1;
        running = s;
      }
      if (s === 0xFF) {
        i += 1; // Meta-Type
        let l2;
        [l2, i] = readVarlen(trk, i);
        i += l2;
      } else if (s === 0xF0 || s === 0xF7) {
        let l2;
        [l2, i] = readVarlen(trk, i);
        i += l2;
      } else {
        const cmd = s & 0xF0, ch = s & 0x0F;
        if (cmd === 0x90 || cmd === 0x80 || cmd === 0xA0 || cmd === 0xB0 || cmd === 0xE0) {
          const p1 = trk[i], p2 = trk[i + 1];
          i += 2;
          if (cmd === 0x90 && p2 > 0) ons.push([tick, p1, p2, ch]);
        } else if (cmd === 0xC0 || cmd === 0xD0) {
          i += 1;
        } else {
          throw new Error(`unbekannter MIDI-Status 0x${s.toString(16)}`);
        }
      }
    }
  }
  ons.sort((a, b) => a[0] - b[0]);
  return { ons, division };
}

/** Kanäle inkl. Note-Anzahl (für die UI-Auswahl). */
export function channelInfo(ons) {
  const map = new Map();
  for (const [, , , ch] of ons) map.set(ch, (map.get(ch) || 0) + 1);
  return [...map.entries()].map(([ch, n]) => ({ channel: ch, notes: n }))
    .sort((a, b) => a.channel - b.channel);
}

/**
 * MIDI-Bytes → { melody, info }
 * opts: { bars=10, channel=4|null, top=false, beatsPerBar=4, min, max }
 *   min/max = Tonumfang der Harfe (sonst Standard 55–79, g–g'')
 */
export function midiToMelody(bytes, opts = {}) {
  const { bars = 10, channel = 4, top = false, beatsPerBar = 4, shift = null,
    min = null, max = null } = opts;
  const { ons, division } = parseOnsets(bytes);
  const barLen = division * beatsPerBar;
  const totalTarget = bars * beatsPerBar;
  const info = { division, totalOnsets: ons.length, channels: channelInfo(ons) };

  let sel, qpos;
  if (top) {
    const start = ons.length ? ons[0][0] : 0;
    const end = start + bars * barLen;
    const selAll = ons.filter((o) => o[0] >= start && o[0] < end);
    const tops = new Map();
    for (const [tick, pitch] of selAll) {
      const qb = Math.round((tick - start) / division * 4) / 4;
      if (qb >= totalTarget - 1e-9) continue;
      if (!tops.has(qb) || pitch > tops.get(qb)) tops.set(qb, pitch);
    }
    const qposSorted = [...tops.keys()].sort((a, b) => a - b);
    sel = qposSorted.map((qb) => [null, tops.get(qb), 0, -1]);
    qpos = qposSorted;
    info.note = `Oberstimme: ${selAll.length} Anschläge → ${sel.length} Top-Noten`;
  } else {
    const chOns = ons.filter((o) => o[3] === channel);
    if (!chOns.length) throw new Error(`keine Noten auf Kanal ${channel}`);
    const start = chOns[0][0];
    const end = start + bars * barLen;
    sel = chOns.filter((o) => o[0] >= start && o[0] < end);
    sel.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    // Onsets auf Sechzehntel-Raster (kein Drift), Ende-Grenze sauber
    qpos = sel.map(([tick]) => Math.round((tick - start) / division * 4) / 4);
    while (qpos.length && qpos[qpos.length - 1] >= totalTarget - 1e-9) {
      qpos.pop();
      sel.pop();
    }
    info.note = `Kanal ${channel}: ${chOns.length} Note-Ons, Abschnitt ${sel.length} Anschläge`;
  }

  // Globale Oktav-Transposition: ganzer Abschnitt wird um dasselbe Vielfache
  // von 12 verschoben (kein Zick-Zack von Ton zu Ton). Töne, die immer noch
  // außerhalb liegen (sehr große Sprünge), werden als Lücke dargestellt.
  const fit = fitPitchesToRange(sel.map((s) => s[1]), { shift, min, max });
  const outSet = new Set(fit.out);

  const melody = [];
  let transposed = 0;
  for (let idx = 0; idx < sel.length; idx++) {
    const [, pitch] = sel[idx];
    let beats;
    if (idx + 1 < sel.length) {
      beats = qpos[idx + 1] - qpos[idx];
    } else {
      beats = 1.0; // Platzhalter, wird unten auf Taktende gesetzt
    }
    if (beats < 0.12) {
      beats = 0.0; // Akkordton, gleiche Zeit
    } else {
      beats = Math.max(0.25, Math.min(beats, 32.0));
    }
    const p2 = fit.pitches[idx];
    if (p2 !== pitch) transposed += 1;
    const out = outSet.has(idx);
    melody.push({
      note: out ? 'PAUSE' : midiPitchToVeeh(p2),
      beats,
      lyric: '',
      outOfRange: out ? midiNoteName(pitch) : null,
    });
  }

  // Exakt auf `bars` Takte schließen
  if (melody.length) {
    let usedBeforeLast = melody.slice(0, -1).reduce((s, m) => s + m.beats, 0);
    let lastBeats = Math.round((totalTarget - usedBeforeLast) * 2) / 2;
    if (lastBeats < 0.5) {
      melody.pop();
      usedBeforeLast = melody.length > 1
        ? melody.slice(0, -1).reduce((s, m) => s + m.beats, 0) : 0;
      lastBeats = Math.round((totalTarget - usedBeforeLast) * 2) / 2;
    }
    melody[melody.length - 1].beats = Math.max(0.5, lastBeats);
  }

  info.transposed = transposed;
  info.octaveShift = fit.shift;
  info.autoShift = fit.autoShift;
  info.range = sel.length
    ? [Math.min(...sel.map((s) => s[1])), Math.max(...sel.map((s) => s[1]))]
    : null;
  info.outOfRange = melody.filter((m) => m.outOfRange).map((m) => m.outOfRange);
  info.totalBeats = melody.reduce((s, m) => s + m.beats, 0);
  return { melody, info };
}