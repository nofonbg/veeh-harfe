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
import { metersFromLabels, normalizeScore, scoreTotalBeats } from './score.js';
import { onsetSignature, matchPagesByGrid, matchDocPages, cutEventsAt } from './merge.js';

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
    min = null, max = null, raw = false } = opts;
  const root = parseXml(text);
  if (child(root, 'score-partwise') === null && root.tag !== 'score-partwise') {
    throw new Error('keine MusicXML-Datei (score-partwise erwartet)');
  }
  const parts = children(root, 'part');
  if (part < 1 || part > parts.length) {
    throw new Error(`Part ${part} gibt es nicht (${parts.length} Parts)`);
  }
  // Werktitel + Stimmenname für den Roh-Pfad (Roh-Modus führt sie im IR-meta
  // bzw. als Stimmenname; der Veeh-Pfad bleibt unverändert).
  const titleEl = child(root, 'movement-title');
  const docTitle = titleEl && titleEl.text ? titleEl.text.trim() : '';
  const partListEl = child(root, 'part-list');
  const scoreParts = partListEl ? children(partListEl, 'score-part') : [];
  const partNameEl = scoreParts[part - 1] ? child(scoreParts[part - 1], 'part-name') : null;
  const partName = partNameEl && partNameEl.text ? partNameEl.text.trim() : '';
  const measures = children(parts[part - 1], 'measure');
  const sel = measures.slice(firstBar - 1, firstBar - 1 + bars);
  if (!sel.length) throw new Error(`keine Takte ab ${firstBar}`);

  // Events: (abs_beats, midi_pitch|null, isChord) – Vorzeichen/Fifths und die
  // Taktart laufen über Takte fort (OMR schreibt <time> nur bei Änderungen).
  // midi=null = Pause: Zeit vergeht, kein Ton (Auffüllen kurzer Takte).
  const events = [];
  let keyMap = {};
  let keyFifthsSeen = null;
  let tempoBpmSeen = null; // erstes <sound tempo> / <metronome> (Viertel-Note)
  let divisions = 4;
  let curBpb = beatsPerBar; // Taktart in Viertel-Schlägen (geerbt)
  const meters = [];        // Taktarten in Reihenfolge (für Anzeige)
  const barBeats = [0];     // Taktgrenzen (Schläge) – für Taktstriche/Labels
  let t = 0; // aktuelle Zeit in Schlägen (Viertel)
  let groupStart = 0; // Onset des aktuellen Noten-Haufens (für Akkorde)

  // Attribut-Erbteilung (MusicXML-Konvention): Tonart, Taktart und Divisionen
  // stehen in einem Score üblicherweise nur in Part 1 (MuseScore & Co. schreiben
  // Attribute nur dort); weitere Parts erben sie. Ohne Erbteilung hätte etwa
  // Part 2 kein Vorzeichen (falsche Höhen: B natur statt B♭) und die
  // Default-Taktart (falsche Taktstriche / Auffüllung kurzer Takte). Erste
  // Angabe je Feld gewinnt; eigene Angaben des geparsten Parts behalten
  // Vorrang – das Attribut-Handling in der Schleife unten setzt dieselben
  // Variablen erneut. Limitation (Phase 1): Taktart-/Vorzeichenwechsel mitten
  // im Stück, die nur in Part 1 notiert sind, folgen damit nicht mit.
  if (part > 1 && parts[0]) {
    const found = { div: false, key: false, time: false };
    for (const m0 of children(parts[0], 'measure')) {
      if (found.div && found.key && found.time) break;
      const a0 = child(m0, 'attributes');
      if (!a0) continue;
      if (!found.div) {
        const div0 = textOf(a0, 'divisions');
        if (div0 !== null) { divisions = parseInt(div0, 10); found.div = true; }
      }
      if (!found.key) {
        const key0 = child(a0, 'key');
        if (key0) {
          const f0 = textOf(key0, 'fifths');
          if (f0 !== null) {
            keyMap = keySignatureAlter(parseInt(f0, 10));
            keyFifthsSeen = parseInt(f0, 10);
            found.key = true;
          }
        }
      }
      if (!found.time) {
        const time0 = child(a0, 'time');
        if (time0) {
          const bn0 = parseInt(textOf(time0, 'beats'), 10);
          const bt0 = parseInt(textOf(time0, 'beat-type'), 10);
          if (bn0 > 0 && bt0 > 0) { curBpb = (bn0 * 4) / bt0; found.time = true; }
        }
      }
    }
  }
  for (const m of sel) {
    const measureStart = t; // Taktanfang (für Auffüllen bis zur Taktlänge)
    for (const el of m.children) {
      if (el.tag === 'attributes') {
        const div = textOf(el, 'divisions');
        if (div !== null) divisions = parseInt(div, 10);
        const key = child(el, 'key');
        if (key) {
          const f = textOf(key, 'fifths');
          if (f !== null) {
            keyMap = keySignatureAlter(parseInt(f, 10));
            keyFifthsSeen = parseInt(f, 10);
          }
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
        // Metronom-Angabe (MuseScore): per-minute je Note; umgerechnet auf
        // Viertel-BPM ( eighth = 2×, half = ÷2).
        const metr = child(el, 'metronome');
        if (metr && tempoBpmSeen === null) {
          const pm = parseFloat(textOf(metr, 'per-minute'));
          const bu = textOf(metr, 'beat-unit');
          if (pm > 0 && (!bu || bu === 'quarter')) tempoBpmSeen = pm;
          else if (pm > 0 && bu === 'eighth') tempoBpmSeen = pm / 2;
          else if (pm > 0 && bu === 'half') tempoBpmSeen = pm * 2;
        }
      } else if (el.tag === 'sound') {
        // <sound tempo="120"> (Audiveris-OMR u. a.): erste Angabe gewinnt.
        const tp = parseFloat(el.attrs.tempo);
        if (tp > 0 && tempoBpmSeen === null) tempoBpmSeen = tp;
      } else if (el.tag === 'note') {
        const dur = parseInt(textOf(el, 'duration') || '0', 10);
        const beats = divisions > 0 ? dur / divisions : 0;
        const isChord = child(el, 'chord') !== null;
        const pitchEl = child(el, 'pitch');
        const restEl = child(el, 'rest');
        if (restEl) {
          // Pause: Zeit schieben, kein Ton. Im Roh-Pfad (Dolmetscher) bleibt
          // sie als midi=null-Event erhalten; der Veeh-Pfad zieht die
          // Pausenzeit in die Haltezeit der vorherigen Note (dokumentierte
          // Auffassung, s. Dauer-Berechnung unten).
          if (raw) events.push([Math.round(t * 1e6) / 1e6, null, false]);
          t += beats;
        } else if (pitchEl) {
          const step = textOf(pitchEl, 'step');
          const octave = parseInt(textOf(pitchEl, 'octave') || '4', 10);
          const alterEl = child(pitchEl, 'alter');
          const alter = alterEl ? parseFloat(textOf(pitchEl, 'alter')) : null;
          const midi = musicXmlPitch(step, octave, alter, keyMap);
          if (midi !== null) {
            // Notations-Schreibweise für den Roh-Pfad: explizites <alter>,
            // sonst das Vorzeichen der Tonart, sonst natürlich.
            const eff = alter !== null && alter !== undefined
              ? alter : (keyMap[step] ?? 0);
            // Akkord-Semantik (MusicXML): <chord/> folgt dem Hauptton und
            // schiebt die Zeit NICHT – der Akkordton teilt dessen Onset.
            // Deshalb wird der Haufen-Onset gemerkt und für Akkorde benutzt.
            if (!isChord) groupStart = t;
            events.push([Math.round((isChord ? groupStart : t) * 1e6) / 1e6, midi, isChord,
              { step: step.toLowerCase(), alter: eff, octave }]);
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
    // Ausnahme – Auftakt: ein kurzer ERSTER Takt (Auftakt-Takt, als
    // implicit="yes" / number="0" notiert, wie ihn Audiveris und MuseScore
    // schreiben) ist Notations-Konvention, keine Stille: er fließt ohne
    // Pause in den nächsten Takt. Eine Auffüllung würde beim Abspielen
    // eine erfundene Verzögerung nach dem Auftakt erzeugen.
    const isPickup = m.attrs !== undefined
      && (m.attrs.implicit === 'yes' || m.attrs.number === '0');
    if (t < measureStart + curBpb - 1e-9 && !isPickup) {
      events.push([Math.round(t * 1e6) / 1e6, null, false]);
      t = measureStart + curBpb;
    }
    t = Math.round(t * 1e6) / 1e6;
    barBeats.push(t);
  }

  events.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] ? 1 : 0) - (b[2] ? 1 : 0));

  // Roh-Fassung für den Dolmetscher (opts.raw): kein Fit, keine Veeh-
  // Namen; Pausen bleiben midi=null-Events, Akkorde tragen dur=0 + chord.
  if (raw) {
    const totalTarget = t;
    const evs = [];
    for (let i = 0; i < events.length; i++) {
      const [tt, p, isChord, spell] = events[i];
      let j = i + 1;
      while (j < events.length && events[j][2]) j++;
      const nxt = j < events.length ? events[j][0] : totalTarget;
      let beats = isChord ? 0 : Math.round((nxt - tt) * 1e6) / 1e6;
      if (beats < 1e-9) beats = 0.0;
      evs.push(p === null
        ? { t: tt, dur: beats, midi: null }
        : { t: tt, dur: beats, midi: p, chord: true === isChord, ...spell });
    }
    const meta = { meters: metersFromLabels(meters) };
    if (keyFifthsSeen !== null) meta.keyFifths = keyFifthsSeen;
    if (tempoBpmSeen !== null) meta.tempoBpm = tempoBpmSeen;
    if (docTitle) meta.title = docTitle;
    const rawInfo = {
      kind: 'musicxml',
      note: `MusicXML • Part ${part}`
        + (firstBar > 1 ? ` • Takte ${firstBar}–${firstBar + sel.length - 1}` : ''),
      parts: parts.length,
      measuresTotal: measures.length,
      part,
      firstBar,
      barsUsed: sel.length,
      events: evs.filter((e) => e.midi !== null).length,
      meters,
      // Taktgrenzen (Seiten-Bezüge) – der Merge (merge.js) braucht sie für
      // die Taktstriche; Pausen/Rests ändern daran nichts.
      barBeats: barBeats.slice(),
    };
    return { score: normalizeScore({ meta, voices: [{ id: '0', name: partName, events: evs }] }), info: rawInfo };
  }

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
 * OMR-/MusicXML-Seiten als ROH-Score-IR (für die Dolmetscher-Ziele:
 * Notationstext ABC/MusicXML/LilyPond und MIDI) – reine Funktion, damit
 * der Export auch aus dem Node-Test lauffähig ist und app.js nur noch
 * verdrahtet. Seiten werden wie in der Vorschau aneinandergereiht (je
 * Seite Part 1, Takte je Seite aus barsTotal), Titel/Tonart/Tempo/Taktarten
 * nimmt die erste Seite; bei ungleich großen Taktarten gilt die erste.
 *
 * Zweite Stimme (Roh – ohne Harfen-Umfang und Versatz, wie der Rest des
 * Dolmetschens):
 *   - voice2Part: anderer Part derselben Seite (Phase 1),
 *   - v2Sel:      andere Seite desselben Ergebnisses (Phase 2a),
 *   - docPages/docSel: Seiten eines ZWEIT-DOKUMENTS (Phase 2b/2c;
 *     {name, events?|musicxml?} – Raw-Events tragen die Signatur direkt,
 *     MusicXML-Seiten werden über alle erkannten Takte geparst).
 * Zuordnung über merge.js (Raster-Signatur, First-Fit); Stimme 2 läuft
 * bündig (Versatz 0) gegenüber ihrer Gegen-Seite. Ohne Zuordnung (oder
 * ohne Wahl) bleibt die 1-Stimmen-Roh-Fassung stehen – das entspricht
 * dem Blatt (keine Merge = keine zweite Stimme im Export).
 */
export function pagesToRawScore(pages, opts = {}) {
  const { barsTotal = null, voice2Part = null, v2Sel = [],
    docPages = null, docSel = [] } = opts;
  // Part-Wahl wie in applyOmrPages validaroten: Part 1 ist die 1. Stimme,
  // ein Part < 2 wäre ein Duplikat – dann gilt die Wahl als nicht gesetzt.
  const v2Part = voice2Part !== null && voice2Part !== undefined && voice2Part >= 2
    ? voice2Part : null;
  const infos = pages.map((p) => parseMusicXmlInfo(p.musicxml));
  const perPage = barsTotal == null
    ? infos.map((i) => Math.min(i.measures, 200))
    : distributeBars(infos.map((i) => i.measures), barsTotal);
  const rawEvents = (musicxml, bars, part = 1) => musicXmlToMelody(musicxml, {
    part, bars, firstBar: 1, raw: true,
  }).score.voices[0].events;
  // Signatur je Seite (Part 1, mit derselben Takt-Begrenzung wie das Blatt)
  const grids = pages.map((p, k) => onsetSignature(rawEvents(p.musicxml, perPage[k])));
  let match = { pairs: [], flow: pages.map((_, i) => i) };
  if (v2Sel.length) match = matchPagesByGrid(grids, v2Sel);
  // Zweit-Dokument gegen die REST-Reihe der 1.-Stimme-Seiten (wie applyOmrPages)
  const docPairByPage = new Map();
  if (docPages && docSel.length) {
    const docGrids = docPages.map((p) => onsetSignature(p.events
      ? p.events
      : rawEvents(p.musicxml, Math.min(parseMusicXmlInfo(p.musicxml).measures, 200))));
    const dm = matchDocPages(match.flow.map((k) => grids[k]), docGrids, docSel);
    for (const pr of dm.pairs) {
      const k = match.flow[pr.flow];
      // Kollisionsfall wie in applyOmrPages: das 2a-Paar gewinnt
      if (match.pairs.some((pp) => pp.flow === k)) continue;
      docPairByPage.set(k, pr.doc);
    }
  }
  const v0 = [];
  const v1 = [];
  let offset = 0;
  let meta = null;
  for (const k of match.flow) {
    const bars = perPage[k];
    if (bars < 1) continue; // durch das Takte-Feld ausgeschlossen
    const ra = musicXmlToMelody(pages[k].musicxml, { part: 1, bars, firstBar: 1, raw: true });
    if (!meta) meta = ra.score.meta;
    const endBeat = ra.info.barBeats
      ? ra.info.barBeats[Math.min(bars, ra.info.barBeats.length - 1)]
      : Infinity;
    for (const e of ra.score.voices[0].events) v0.push({ ...e, t: e.t + offset });
    const pair = match.pairs.find((pr) => pr.flow === k);
    if (pair) {
      // Zweite Stimme aus anderer Seite: gleiche Takt-Begrenzung wie die
      // Haupt-Seite (gleiches Raster ist die Voraussetzung für das Paar)
      for (const e of rawEvents(pages[pair.v2].musicxml, bars)) {
        v1.push({ ...e, t: e.t + offset });
      }
    } else if (docPairByPage.has(k)) {
      // Zweite Stimme aus anderem Dokument: auf die Taktgrenzen der
      // Haupt-Seite schneiden (endBeat = bars. Taktende)
      const dp = docPages[docPairByPage.get(k)];
      const evs = dp.events
        ? cutEventsAt(dp.events, endBeat)
        : rawEvents(dp.musicxml, bars);
      for (const e of evs) v1.push({ ...e, t: e.t + offset });
    } else if (v2Part
      && infos[k].parts >= v2Part
      && (infos[k].notesPerPart || [])[v2Part - 1] > 0) {
      // Zweite Stimme aus demselben Ergebnis: anderer Part derselben Seite
      for (const e of rawEvents(pages[k].musicxml, bars, v2Part)) {
        v1.push({ ...e, t: e.t + offset });
      }
    }
    offset += scoreTotalBeats({ meta: {}, voices: [{ id: '0', events: ra.score.voices[0].events }] });
  }
  if (!v0.length) throw new Error('keine Takte – Takte-Feld erhöhen');
  const voices = [{ id: '0', name: '', events: v0 }];
  if (v1.length) voices.push({ id: '1', name: '2. Stimme', events: v1 });
  return normalizeScore({ meta: meta || {}, voices });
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
