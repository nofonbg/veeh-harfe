/**
 * Zwei Roh-Stimmen → eine Zeit-Modus-Melodie für das Veeh-Blatt
 * („Zweite Stimme nachladen", Phase 1).
 *
 * Grundlage ist das Muster aus midi.js twoChannelMelody (zwei MIDI-Kanäle
 * aus einer Datei): Roh-Ereignisse beider Stimmen werden mit EINEM
 * gemeinsamen Versatz in den Harfen-Umfang gelegt (fitPitchesToRange über
 * die Vereinigung beider Tonlagen) – „ggf. neu transponieren". Das Ergebnis
 * ist eine Melodie im Zeit-Modus (Einträge mit t + voice 0|1), die
 * veeh.js (zweifarbige Strichzeichnung: Stimme 1 rot, Stimme 2 blau),
 * player.js (gemeinsame Zeitachse) und der Notiz-Editor bereits kennen.
 *
 * Reine Funktionen, ohne DOM – node-testbar wie die übrigen Module.
 */

import { fitPitchesToRange, midiPitchToVeeh, midiNoteName } from './midi.js';

/**
 * Zwei Roh-Stimmen (IR-Events, wie aus musicXmlToMelody({raw:true}) bzw.
 * score.js) → Zeit-Modus-Melodie + Info.
 *
 * events: { t, dur, midi } – midi = null ist eine Pause (vergeht ohne Note);
 *   { t, dur, midi, chord } – Akkordton (dur = 0, teilt den Onset des
 *   Haupttons). Onsets in Schlägen (Viertel) auf der eigenen Zeitachse.
 *
 * opts:
 *   offsetBeats: Zeitversatz von Stimme 2 gegenüber Stimme 1 (Schläge);
 *     wird auf ihre Onsets addiert (0 = Anfang bündig – bei gleicher Quelle
 *     wie OMR/MusicXML identisches Raster).
 *   shift: manueller Versatz (Halbtöne) wie bei fitPitchesToRange;
 *     null = automatisch bester Versatz über den GEMEINSAMEN Umfang.
 *   min/max: Grenztöne des Harfen-Umfangs (Standard: g–g'').
 *
 * @returns {{ melody: object[], info: object }}
 *   melody: { note, beats, lyric, t, voice, outOfRange } – sortiert nach
 *     (t, voice); note = Veeh-Name oder 'PAUSE' (außerhalb des Umfangs).
 *   info: transposed (gesamt), transposed1/transposed2 (je Stimme),
 *     octaveShift/autoShift (gemeinsamer Fit), range (Vereinigung der
 *     Roh-Töne = Original-Tonlage), outOfRange, totalBeats (Spanne bis zum
 *     letzten Onset+Dauer beider Stimmen), twoVoices = true.
 */
export function mergeVoices(aEvents, bEvents, opts = {}) {
  const { offsetBeats = 0, shift = null, min = null, max = null } = opts;
  // Beide Stimmen auf eine Liste bringen: Stimme 0 unverändert, Stimme 1
  // mit Zeitversatz. Nur echte Töne gehen in den Fit (Pausen haben keine
  // Tonhöhe) – die Indizes in fit.out beziehen sich auf diese Liste.
  const combined = [];
  for (const ev of aEvents) combined.push({ ev, voice: 0 });
  for (const ev of bEvents) combined.push({ ev, voice: 1 });
  const real = combined.filter((c) => c.ev.midi !== null);
  const pitches = real.map((c) => c.ev.midi);
  const fit = fitPitchesToRange(pitches, { shift, min, max });
  const outSet = new Set(fit.out);

  const melody = [];
  const outOfRange = [];
  let t1 = 0, t2 = 0;
  let pi = 0; // Position im Fit (nur echte Töne)
  for (const c of combined) {
    const ev = c.ev;
    if (ev.midi === null) continue; // Pause: Zeit vergeht ohne Note
    const p2 = fit.pitches[pi];
    const out = outSet.has(pi);
    pi += 1;
    if (p2 !== ev.midi) { if (c.voice === 0) t1 += 1; else t2 += 1; }
    if (out) {
      outOfRange.push(midiNoteName(ev.midi) + (c.voice === 1 ? ' (2. Stimme)' : ''));
    }
    melody.push({
      note: out ? 'PAUSE' : midiPitchToVeeh(p2),
      beats: ev.dur,
      lyric: '',
      t: ev.t + (c.voice === 1 ? offsetBeats : 0),
      voice: c.voice,
      outOfRange: out ? midiNoteName(ev.midi) : null,
    });
  }
  melody.sort((a, b) => a.t - b.t || a.voice - b.voice);

  return {
    melody,
    info: {
      transposed: t1 + t2,
      transposed1: t1,
      transposed2: t2,
      octaveShift: fit.shift,
      autoShift: fit.autoShift,
      range: pitches.length
        ? [Math.min(...pitches), Math.max(...pitches)] : null,
      outOfRange,
      // Zeit-Modus: Länge = Spanne bis zum letzten Onset+Dauer (die Summe
      // beider Stimmen würde sich doppeln)
      totalBeats: melody.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), 0),
      twoVoices: true,
    },
  };
}

/**
 * Raster-Signatur einer Roh-Stimme: sortierte, doppelfreie Onset-Liste
 * (Schläge) der NOTEN-Angriffe. Zwei Daten mit gleicher Signatur haben
 * dasselbe Rhythmus-Gerüst (identische Attackpunkte) – die Voraussetzung,
 * um sie übereinanderlegen zu können. Tonhöhen und Dauern dürfen abweichen.
 * Pausen (midi = null) zählen nicht mit: sie sind keine Angriffe. Dadurch
 * paart ein OMR-Blatt (dessen raw-Events Pausen-Onsets tragen) auch mit
 * einer Zweit-Stimme ohne Pausen – z. B. MIDI, dessen Parser nur
 * Note-Ons kennt.
 */
export function onsetSignature(events) {
  const seen = new Set();
  const out = [];
  for (const ev of events) {
    if (ev.midi === null || ev.midi === undefined) continue; // Pause: kein Angriff
    if (!seen.has(ev.t)) { seen.add(ev.t); out.push(ev.t); }
  }
  out.sort((a, b) => a - b);
  return out.join(',');
}

/**
 * Roh-Events auf ein Schnittende begrenzen (Schläge): Onsets ab `endBeat`
 * fallen heraus, der letzte Event wird auf das Schnittende gekappt (Dauer) –
 * wie der bars-Schnitt des MusicXML-Pfads, nur in Schlägen gemessen.
 * Ereignisse werden in sortierter Reihenfolge erwartet (wie die raw-Pfade).
 */
export function cutEventsAt(events, endBeat) {
  const out = [];
  for (const ev of events) {
    if (ev.t >= endBeat - 1e-9) continue;
    out.push(ev);
  }
  const last = out[out.length - 1];
  if (last && last.dur > endBeat - last.t) {
    out[out.length - 1] = { ...last, dur: Math.max(0, endBeat - last.t) };
  }
  return out;
}

/**
 * Externe Stimme-2-Seiten one-eins zu Stimme-1-Seiten zuordnen: gleiche
 * Signatur = gleiches Raster. Dokumentreihenfolge, First-Fit – jede
 * Stimme-1-Seite wird höchstens einmal gebraucht. Bei mehrfach gleichem
 * Raster (z. B. zwei Abschnitte desselben Tanzes mit identischer Takt-
 * struktur) ordnet die Reihenfolge zu: die erste gewählte Seite → die
 * erste freie Gegen-Seite, die zweite → die nächste …
 *
 * @param grids Signatur je Seitenindex (Array über alle Seiten; '' = keine Noten)
 * @param v2Indices Indizes der als zweite Stimme gewählten Seiten
 * @returns {{ pairs: {v2: number, flow: number}[], unmatched: number[], flow: number[] }}
 *   flow = Seitenindizes der 1.-Stimme-Reihenfolge; zugeordnete Stimme-2-
 *   Seiten fallen heraus, nicht zugeordnete bleiben in der Reihe dran
 *   (kein Tonverlust – die Warning kommt aus dem Orchestrator).
 */
export function matchPagesByGrid(grids, v2Indices) {
  const v2Set = new Set(v2Indices);
  const used = new Set();
  const pairs = [];
  const unmatched = [];
  for (const v of v2Indices) {
    if (!grids[v]) { unmatched.push(v); continue; } // Seite ohne Noten
    let found = -1;
    for (let f = 0; f < grids.length; f += 1) {
      if (v2Set.has(f) || used.has(f) || grids[f] !== grids[v]) continue;
      found = f;
      break;
    }
    if (found >= 0) { pairs.push({ v2: v, flow: found }); used.add(found); }
    else unmatched.push(v);
  }
  const matched = new Set(pairs.map((p) => p.v2));
  const flow = [];
  for (let i = 0; i < grids.length; i += 1) {
    if (!matched.has(i)) flow.push(i);
  }
  return { pairs, unmatched, flow };
}

/**
 * Dokument-übergreifende Zuordnung: Seiten eines ZWEIT-Dokuments (eigenes
 * PDF/MusicXML) gegen die 1.-Stimme-Seiten des Haupt-Dokuments – gleiche
 * Signatur = gleiches Raster (wie matchPagesByGrid, aber die beiden Seiten
 * liegen in getrennten Dokumenten, daher getrennte Signatur-Arrays).
 *
 * Die Haupt-Seiten kommen hier schon als „Rest-Reihe" (match.flow aus
 * matchPagesByGrid – Seiten, die einer Seiten-Wahl zugeordnet sind, fehlen);
 * so schließen sich Seiten-Wahl und Dokument-Wahl nicht in die Quere.
 * First-Fit in Reihenfolge der Haupt-Seiten, jede Haupt-Seite höchstens
 * einmal; ohne Gegen-Raster bleibt die Dokument-Seite unzugeordnet (der
 * Orchestrator meldet das und mergt nicht – kein Tonverlust im Haupt-Blatt).
 *
 * @param flowGrids Signatur je 1.-Stimme-Seite (in Reihenfolge der Reihe)
 * @param docGrids Signatur je Seite des Zweit-Dokuments
 * @param docSel Indizes (0-basiert) der im Dialog gewählten Dokument-Seiten
 * @returns {{ pairs: {doc: number, flow: number}[], unmatched: number[] }}
 *   pairs.flow = Position in flowGrids (der Orchestrator übersetzt sie in
 *   Seiten-Indizes), pairs.doc = Seitenindex im Zweit-Dokument.
 */
export function matchDocPages(flowGrids, docGrids, docSel) {
  const used = new Set();
  const pairs = [];
  const unmatched = [];
  for (const d of docSel) {
    if (!docGrids[d]) { unmatched.push(d); continue; } // Seite ohne Noten
    let found = -1;
    for (let f = 0; f < flowGrids.length; f += 1) {
      if (used.has(f) || flowGrids[f] !== docGrids[d]) continue;
      found = f;
      break;
    }
    if (found >= 0) { pairs.push({ doc: d, flow: found }); used.add(found); }
    else unmatched.push(d);
  }
  return { pairs, unmatched };
}