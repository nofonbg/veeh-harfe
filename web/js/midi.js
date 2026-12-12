/**
 * MIDI-Parser → Veeh-Melodie (Port von midi_to_veeh.py), ES-Modul,
 * keine Abhängigkeiten. Arbeitet auf der eigenen MIDI-Datei des Nutzers.
 *
 * Logik (wie Python-Version):
 *   - Type-0/1 MIDI wird minimal geparst (Note-On, Tempo ignoriert, nur Ticks).
 *   - Abschnitt ab erstem Ton, `bars` Takte (Zählinhaber beatsPerBar).
 *   - Ein `channel` (Melodie) oder `top: true` (oberste Stimme über alle
 *     Kanäle). Wähle ich zusätzlich einen zweiten, anderen Kanal
 *     (`channel2`, linke Hand), laufen beide auf gemeinsamer Zeitachse
 *     (Zwei-Stimmen-Modus: t = Onset in Schlägen, voice = 0|1).
 *   - Gleichzeitige Töne (quantisiert gleich) werden als Akkord (beats=0) gestapelt.
 *   - Transposition in MIDI 55–79 (g–g''): Oktavung bevorzugt, sonst
 *     chromatisch (kleinster/mittiger Versatz) – siehe fitPitchesToRange.
 *   - Onsets auf Sechzehntel-Raster quantisiert, Dauern als Differenz.
 */

import { NOTE_TO_STRING_25 } from './veeh.js';
import { normalizeScore } from './score.js';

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

/**
 * Kanäle inkl. Note-Anzahl und Tonumfang (für die UI-Auswahl rechte/linke
 * Hand). min/max/avg = tiefster/höchster/Durchschnittston (MIDI-Nummer) je
 * Kanal – damit das Dropdown die Lage jedes Kanals direkt anzeigt.
 */
export function channelInfo(ons) {
  const map = new Map();
  for (const [, pitch, , ch] of ons) {
    if (!map.has(ch)) map.set(ch, { channel: ch, notes: 0, min: pitch, max: pitch, sum: 0 });
    const e = map.get(ch);
    e.notes += 1;
    e.sum += pitch;
    if (pitch < e.min) e.min = pitch;
    if (pitch > e.max) e.max = pitch;
  }
  return [...map.values()]
    .map((e) => ({ channel: e.channel, notes: e.notes, min: e.min, max: e.max, avg: e.sum / e.notes }))
    .sort((a, b) => a.channel - b.channel);
}

/**
 * Sinnvolle Kanäle für die zwei Hände vorschlagen (Erstanzeige): Melodie =
 * Kanal mit der höchsten Durchschnittslage, Begleitung = Kanal mit der
 * niedrigsten Lage (anders als die Melodie). Bei nur einem Kanal bleibt die
 * linke Hand leer. Der Nutzer kann die Wahl danach frei ändern.
 *
 * @param {{ channel: number, avg: number }[]} channels (aus channelInfo)
 * @returns {{ melody: number|null, bass: number|null }}
 */
export function suggestHands(channels) {
  if (!channels.length) return { melody: null, bass: null };
  if (channels.length === 1) return { melody: channels[0].channel, bass: null };
  let mel = channels[0];
  let bass = channels[0];
  for (const c of channels) {
    if (c.avg > mel.avg) mel = c;
    if (c.avg < bass.avg) bass = c;
  }
  if (bass.channel === mel.channel) {
    // Alle Lagen gleich: zweiten Kanal (niedrigste Kanalnummer ≠ Melodie) nehmen
    bass = channels.find((c) => c.channel !== mel.channel) || { channel: null };
  }
  return { melody: mel.channel, bass: bass.channel };
}

/**
 * MIDI-Bytes → { melody, info }
 * opts: { bars=10, channel=null, channel2=null, top=false, beatsPerBar=4,
 *         min, max, shift }
 *   min/max = Tonumfang der Harfe (sonst Standard 55–79, g–g'')
 *   channel  = Kanal rechte Hand (Melodie); ohne Wahl greift der erste Kanal
 *   channel2 = Kanal linke Hand (Begleitung). Zwei verschiedene Kanäle →
 *              Zwei-Stimmen-Modus (gemeinsame Zeitachse, t + voice 0|1);
 *              leer/gleich → Einzel-Stimme (kumulative Schläge, wie bisher)
 */
export function midiToMelody(bytes, opts = {}) {
  const { bars = 10, channel: channelOpt = null, channel2: channel2Opt = null,
    top = false, beatsPerBar = 4, shift = null, min = null, max = null,
    raw = false } = opts;
  const { ons, division } = parseOnsets(bytes);
  const barLen = division * beatsPerBar;
  const totalTarget = bars * beatsPerBar;
  const info = { division, totalOnsets: ons.length, channels: channelInfo(ons) };
  if (!info.channels.length) throw new Error('keine Noten in der MIDI-Datei');

  // Kein hartkodierter Kanal-Default: ohne Wahl greift der erste Kanal.
  let channel = channelOpt;
  if (!top && (channel === null || channel === undefined)) channel = info.channels[0].channel;
  const channel2 = (channel2Opt === null || channel2Opt === undefined || channel2Opt === '')
    ? null : channel2Opt;

  // Zwei-Stimmen-Modus (rechte + linke Hand): nur bei einem zweiten,
  // anderen Kanal – beide laufen auf gemeinsamer Zeitachse.
  if (!top && channel2 !== null && channel2 !== channel) {
    return twoChannelMelody({ ons, division, channel, channel2, totalTarget, shift, min, max, info, raw });
  }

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

  // Roh-Fassung für den Dolmetscher (opts.raw): keine Anpassung an den
  // Harfen-Umfang, keine Veeh-Namen – die Auswahl geht als rohe
  // Onset-/Dauer-/Tonhöhenevents ins neutrale Score-Modell (score.js).
  // Der letzte Ton wird wie im Veeh-Pfad auf das Taktende geschlossen.
  if (raw) {
    const events = [];
    for (let idx = 0; idx < sel.length; idx++) {
      const [, pitch] = sel[idx];
      let beats;
      if (idx + 1 < sel.length) beats = qpos[idx + 1] - qpos[idx];
      else beats = 1.0; // Platzhalter, wird unten auf Taktende gesetzt
      if (beats < 0.12) beats = 0.0; // Akkordton, gleiche Zeit
      else beats = Math.max(0.25, Math.min(beats, 32.0));
      events.push({ t: qpos[idx], dur: beats, midi: pitch, chord: beats === 0 });
    }
    if (events.length) {
      let usedBeforeLast = events.slice(0, -1).reduce((s, m) => s + m.dur, 0);
      let lastDur = Math.round((totalTarget - usedBeforeLast) * 2) / 2;
      if (lastDur < 0.5) {
        events.pop();
        usedBeforeLast = events.length > 1
          ? events.slice(0, -1).reduce((s, m) => s + m.dur, 0) : 0;
        lastDur = Math.round((totalTarget - usedBeforeLast) * 2) / 2;
      }
      events[events.length - 1].dur = Math.max(0.5, lastDur);
    }
    info.totalBeats = totalTarget;
    return { score: normalizeScore({ meta: {}, voices: [{ id: '0', events }] }), info };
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

/**
 * Zwei-Stimmen-Modus: zwei Kanäle (Kanal = rechte Hand/Melodie, Kanal2 =
 * linke Hand/Begleitung) auf gemeinsamer Zeitachse. Jeder Eintrag trägt
 * t = Onset in Schlägen ab Abschnitts-Anfang und voice = 0|1; gleichzeitig
 * klingende Töne teilen sich dieselbe Zeile (wie bei ABC/MusicXML-Zwei-
 * Stimmen). Onsets liegen auf dem Sechzehntel-Raster; Akkorde (gleicher
 * Onset) stapeln mit beats=0, die Dauer misst bis zum nächsten anderen
 * Onset der eigenen Stimme. Alle Töne beider Stimmen werden mit einem
 * einzigen Versatz in den Harfen-Umfang gelegt.
 */
function twoChannelMelody({ ons, division, channel, channel2, totalTarget, shift, min, max, info, raw: rawMode }) {
  // Gemeinsamer Anfang = frühester Onset beider Kanäle (ons ist nach Tick sortiert)
  const both = ons.filter((o) => o[3] === channel || o[3] === channel2);
  if (!both.length) throw new Error(`keine Noten auf Kanal ${channel} oder ${channel2}`);
  const start = both[0][0];
  const endTick = start + totalTarget * division; // bars * Ticks pro Takt

  // Je Kanal: Onsets quantisieren, nach gleicher Zeit gruppieren (Akkorde),
  // Dauer = Abstand zum nächsten anderen Onset (letzte Note bis Abschnitts-
  // Ende). Rohereignisse zuerst sammeln, dann gemeinsam transponieren.
  const raw = []; // { voice, t, pitch, beats }
  for (const vi of [0, 1]) {
    const ch = vi === 0 ? channel : channel2;
    const chOns = ons.filter((o) => o[3] === ch && o[0] >= start && o[0] < endTick);
    if (!chOns.length) throw new Error(`keine Noten auf Kanal ${ch}`);
    chOns.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const groups = []; // { t, pitches: [] }
    for (const [tick, pitch] of chOns) {
      const t = Math.round((tick - start) / division * 4) / 4; // Sechzehntel-Raster
      if (t >= totalTarget - 1e-9) continue;
      if (groups.length && Math.abs(groups[groups.length - 1].t - t) < 1e-9) {
        groups[groups.length - 1].pitches.push(pitch);
      } else {
        groups.push({ t, pitches: [pitch] });
      }
    }
    if (!groups.length) throw new Error(`keine Noten auf Kanal ${ch} im Abschnitt`);
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      // Dauer: bis zum nächsten anderen Onset; letzte Note bis Abschnitts-Ende
      let dur = (i + 1 < groups.length) ? groups[i + 1].t - g.t : totalTarget - g.t;
      dur = Math.max(0.25, Math.min(dur, 32));
      g.pitches.forEach((pitch, j) => {
        // Ton 0 der Gruppe trägt die Dauer, weitere Akkordtöne beats=0
        raw.push({ voice: vi, t: g.t, pitch, beats: j === 0 ? dur : 0 });
      });
    }
  }

  // Roh-Fassung für den Dolmetscher (opts.raw): beide Kanäle als
  // eigenständige Stimmen, kein Umfang-Fit, keine Veeh-Namen.
  if (rawMode) {
    const voices = [0, 1].map((vi) => ({
      id: String(vi),
      events: raw.filter((r) => r.voice === vi)
        .map((r) => ({ t: r.t, dur: r.beats, midi: r.pitch, chord: r.beats === 0 })),
    }));
    info.totalBeats = raw.reduce((s, r) => Math.max(s, r.t + r.beats), 0);
    info.twoVoices = true;
    info.voice = channel;
    info.voice2 = channel2;
    return { score: normalizeScore({ meta: {}, voices }), info };
  }

  // Alle Töne beider Stimmen mit einem Versatz in den Harfen-Umfang legen
  const allPitches = raw.map((r) => r.pitch);
  const fit = fitPitchesToRange(allPitches, { shift, min, max });
  const outSet = new Set(fit.out);
  let transposed = 0;
  const melody = raw.map((r, idx) => {
    const p2 = fit.pitches[idx];
    if (p2 !== r.pitch) transposed += 1;
    const out = outSet.has(idx);
    return {
      note: out ? 'PAUSE' : midiPitchToVeeh(p2),
      beats: r.beats,
      lyric: '',
      t: r.t,
      voice: r.voice,
      outOfRange: out ? midiNoteName(r.pitch) : null,
    };
  });
  melody.sort((a, b) => a.t - b.t || a.voice - b.voice);

  info.voice = channel;
  info.voice2 = channel2;
  info.twoVoices = true;
  info.note = `Kanal ${channel} (rechte Hand) + Kanal ${channel2} (linke Hand): `
    + `${raw.length} Anschläge`;
  info.transposed = transposed;
  info.octaveShift = fit.shift;
  info.autoShift = fit.autoShift;
  info.range = [Math.min(...allPitches), Math.max(...allPitches)];
  info.outOfRange = melody.filter((m) => m.outOfRange).map((m) => m.outOfRange);
  // Zeit-Modus: Länge = Spanne bis zum letzten Onset+Dauer (nicht die Summe
  // beider Stimmen – die würden sich doppeln)
  info.totalBeats = melody.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), 0);
  return { melody, info };
}