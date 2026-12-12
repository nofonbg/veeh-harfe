/**
 * MuseScore (.mscz) → Veeh-Melodie (Port von mscx_to_veeh.py).
 * .mscz = ZIP mit .mscx-XML; Entpacken über zip.js (DecompressionStream,
 * keine externe Library), Parsen über xml.js (browser- und node-tauglich).
 *
 * Logik (wie Python-Version):
 *   - Staff N, Takte firstBar..firstBar+bars-1, alle Stimmen zeitlich gemischt
 *     (Akkorde zur gleichen Zeit → beats=0 gestapelt).
 *   - Dauern aus durationType + dots (Grace Notes ohne durationType → 0).
 *   - Pausen schieben die Zeit weiter, erzeugen keinen Punkt.
 *   - Oktav-Transposition nach MIDI 55–79, Pitch-Class bleibt erhalten.
 */

import { extractByExtension } from './zip.js';
import { parseXml, children, child, textOf } from './xml.js';
import { midiPitchToVeeh, fitPitchesToRange, midiNoteName } from './midi.js';
import { normalizeScore, metersFromLabels } from './score.js';

const BEATS = {
  breve: 8.0, longa: 16.0, whole: 4.0, semibreve: 4.0,
  half: 2.0, minima: 2.0, quarter: 1.0, crotchet: 1.0,
  eighth: 0.5, quaver: 0.5, '16th': 0.25, semiquaver: 0.25,
  '32nd': 0.125, '64th': 0.0625, '128th': 0.03125,
};

function chordBeats(el, fullBar = 0) {
  const dt = textOf(el, 'durationType');
  if (dt === null) return 0.0; // Grace Note o. ä.: keine Zeit
  if (dt === 'measure') return fullBar; // ganze Takt-Pause = Taktlänge
  const dots = children(el, 'dots').length;
  const b = BEATS[dt];
  if (b === undefined) throw new Error(`unbekannter durationType ${dt}`);
  return dots ? b * (2 - 0.5 ** dots) : b;
}

/** Lädt .mscx-Bytes aus .mscz (oder direkt aus .mscx-Text). */
export async function readMscx(bytes) {
  // .mscz ist ein ZIP (Start-Signatur „PK"); .mscx ist reiner XML-Text.
  // Text nie mit dem ZIP-Pfad schicken, sonst „kein ZIP (EOCD)".
  const d = new Uint8Array(bytes);
  const isZip = d.length > 3 && d[0] === 0x50 && d[1] === 0x4b;
  if (!isZip) return new TextDecoder().decode(d);
  const xmlBytes = await extractByExtension(bytes, '.mscx');
  return new TextDecoder().decode(xmlBytes);
}

/**
 * Parst den Score-Text → Strukturinfos (für die UI: Staves/Takte/Noten pro Staff).
 */
export function parseScoreInfo(mscxText) {
  const root = parseXml(mscxText);
  const score = child(root, 'Score');
  if (!score) throw new Error('kein <Score>-Element in der .mscx');
  const staves = children(score, 'Staff');
  return {
    staves: staves.length,
    measures: staves.length ? children(staves[0], 'Measure').length : 0,
    notesPerStaff: countNotesPerStaff(mscxText),
  };
}

/**
 * Zählt Notenereignisse pro Staff (für UI-Vorwahl: erster Staff mit Noten).
 */
export function countNotesPerStaff(mscxText) {
  const root = parseXml(mscxText);
  const score = child(root, 'Score');
  if (!score) throw new Error('kein <Score>-Element in der .mscx');
  return children(score, 'Staff').map((st) => {
    let n = 0;
    for (const m of children(st, 'Measure')) {
      for (const v of children(m, 'voice')) {
        for (const el of v.children) {
          if (el.tag === 'Chord') {
            n += children(el, 'Note').filter((x) => textOf(x, 'pitch') !== null).length;
          }
        }
      }
    }
    return n;
  });
}

/**
 * .mscz-Bytes → { melody, info }
 * opts: { staff=2, bars=4, firstBar=1, beatsPerBar=4 }
 */
export async function msczToMelody(bytes, opts = {}) {
  const { staff = 2, bars = 4, firstBar = 1, beatsPerBar = 4, shift = null,
    min = null, max = null, raw = false } = opts;
  const mscxText = await readMscx(bytes);
  const root = parseXml(mscxText);
  const score = child(root, 'Score');
  if (!score) throw new Error('kein <Score>-Element in der .mscx');
  const staves = children(score, 'Staff');
  if (staff < 1 || staff > staves.length) {
    throw new Error(`Staff ${staff} gibt es nicht (${staves.length} Staves)`);
  }
  const measures = children(staves[staff - 1], 'Measure');
  const sel = measures.slice(firstBar - 1, firstBar - 1 + bars);
  if (!sel.length) throw new Error(`keine Takte ab ${firstBar}`);

  // Events: (abs_beats, pitch, voice) – Stimmen laufen parallel.
  // Taktart je Takt aus <TimeSig> (sigN/sigD, geerbt bis zur Änderung);
  // Taktlänge = Taktart, nicht immer 4/4 (gemischte Takte möglich).
  const findTimeSig = (el) => {
    if (el.tag === 'TimeSig') return el;
    for (const c of el.children || []) {
      const r = findTimeSig(c);
      if (r) return r;
    }
    return null;
  };
  const events = [];
  let cum = 0;
  let curBpb = beatsPerBar;
  const meters = [];
  const barBeats = [0];
  for (const m of sel) {
    const sig = findTimeSig(m);
    if (sig) {
      const sn = parseInt(textOf(sig, 'sigN'), 10);
      const sd = parseInt(textOf(sig, 'sigD'), 10);
      if (sn > 0 && sd > 0) {
        curBpb = (sn * 4) / sd;
        const label = `${sn}/${sd}`;
        if (!meters.includes(label)) meters.push(label);
      }
    }
    const voices = children(m, 'voice');
    voices.forEach((v, vi) => {
      let t = cum;
      for (const el of v.children) {
        if (el.tag === 'Chord') {
          const b = chordBeats(el, curBpb);
          for (const note of children(el, 'Note')) {
            const p = textOf(note, 'pitch');
            if (p !== null && textOf(note, 'play') !== '0') {
              events.push([Math.round(t * 1e6) / 1e6, parseInt(p, 10), vi]);
            }
          }
          t += b;
        } else if (el.tag === 'Rest') {
          t += chordBeats(el, curBpb);
        }
      }
    });
    cum += curBpb; // Taktlänge = aktuelle Taktart (wie Python, aber geerbt)
    cum = Math.round(cum * 1e6) / 1e6;
    barBeats.push(cum);
  }

  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  // Roh-Fassung für den Dolmetscher (opts.raw): kein Harfen-Umfang-Fit,
  // keine Veeh-Namen. mscz liefert nur numerische Tonhöhen (keine
  // Notation-Schreibweise) – die Schreibweise leiten die Exporter später
  // über midiToSpelling ab. Die <voice>-Elemente des Staffs werden zu
  // eigenständigen IR-Stimmen; gleiche Onsets innerhalb einer Stimme sind
  // Akkorde (dur=0+chord).
  if (raw) {
    const totalTarget = cum; // wahres Ende (Summe der Taktlängen)
    const r6 = (x) => Math.round(x * 1e6) / 1e6;
    const voiceIdx = [...new Set(events.map((e) => e[2]))].sort((a, b) => a - b);
    const irVoices = voiceIdx.map((vi, k) => {
      const evs = events.filter((e) => e[2] === vi);
      const out = [];
      for (let i = 0; i < evs.length; i++) {
        const [t, p] = evs[i];
        // gleicher Onset wie der Vorgänger → Akkordton (Dur 0)
        if (i > 0 && Math.abs(evs[i - 1][0] - t) < 1e-9) {
          out.push({ t: r6(t), dur: 0, midi: p, chord: true });
          continue;
        }
        const nxt = i + 1 < evs.length && Math.abs(evs[i + 1][0] - t) > 1e-9
          ? evs[i + 1][0] : totalTarget;
        out.push({ t: r6(t), dur: Math.max(0, r6(nxt - t)), midi: p });
      }
      return { id: String(k), name: `Stimme ${vi + 1}`, events: out };
    });
    const info = {
      kind: 'mscz',
      note: `MuseScore • Staff ${staff}`
        + (firstBar > 1 ? ` • Takte ${firstBar}–${firstBar + sel.length - 1}` : ''),
      staves: staves.length,
      measuresTotal: measures.length,
      staff,
      firstBar,
      barsUsed: sel.length,
      events: events.length,
      meters,
      totalBeats: totalTarget,
    };
    return {
      score: normalizeScore({ meta: { meters: metersFromLabels(meters) }, voices: irVoices }),
      info,
    };
  }
  const pitches = events.map((e) => e[1]);
  const info = {
    staves: staves.length,
    measuresTotal: measures.length,
    staff,
    firstBar,
    barsUsed: sel.length,
    events: events.length,
    range: pitches.length ? [Math.min(...pitches), Math.max(...pitches)] : null,
    meters,
    barBeats,
  };

  // Globale Oktav-Transposition (wie bei MIDI); Restjenseits des Umfangs
  // wird als Lücke (PAUSE) dargestellt und gemeldet.
  const fit = fitPitchesToRange(events.map((e) => e[1]), { shift, min, max });
  const outSet = new Set(fit.out);
  const melody = [];
  let transposed = 0;
  const totalTarget = cum; // wahres Ende (Summe der Taktlängen)
  for (let i = 0; i < events.length; i++) {
    const [t, p] = events[i];
    const nxt = i + 1 < events.length ? events[i + 1][0] : totalTarget;
    let beats = Math.round((nxt - t) * 1e6) / 1e6;
    if (beats < 1e-9) beats = 0.0;
    const p2 = fit.pitches[i];
    if (p2 !== p) transposed += 1;
    const out = outSet.has(i);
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
