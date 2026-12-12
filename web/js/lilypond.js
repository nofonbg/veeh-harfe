/**
 * LilyPond-Subset-Parser → Veeh-Melodie (ES-Modul, keine Abhängigkeiten).
 *
 * Praktischer Teilmenge-Parser für einfache LilyPond-Dateien:
 *   - \version, \header (Titel), \paper, \layout, \midi, \addlyrics … werden
 *     übersprungen; Notentext in geschweiften Blöcken { … } wird geparst.
 *   - Tonlagen: \relative <Tonart> { … } (Verkettkette vom Vorgänger, Oktaven
 *     werden so gewählt, dass der Ton am nächsten liegt; bei genauem Tritonus
 *     oben) und absolute Lage wie in echtem LilyPond (c = C3/MIDI 48,
 *     c' = C4/MIDI 60) mit \key-Vorzeichen.
 *   - \key <Tonart> \major|\minor setzt das Vorzeichenschema (Quintenzirkel,
 *     natürlich Moll); explizite Vorzeichen (cis/ces/cen bzw. ^ _ =) gelten
 *     bis zum Taktende.
 *   - \time n/m setzt die Taktart; Taktgrenzen werden aus der Taktlänge
 *     abgeleitet (| erzwingt zusätzlich eine Grenze, kurzer Takt wird on
 *     PAUSE aufgefüllt).
 *   - Noten: a–g mit Vorzeichen-Namen (is = #, es = b, en = natürlich,
 *     auch doppelt: cisis/ceses), Oktavmarken , und ' (relativ bzw.
 *     absolut), Dauern 1–64 mit Punkte(n), Standarddauer wird übernommen.
 *   - Pausen: r (mit Dauer), R (ganzer Takt), s (Still-Note) → PAUSE.
 *   - Akkorde <c e g>4: erster Ton trägt die Dauer, weitere = 0.
 *   - Bindung ~ bzw. -- : der gebundene zweite Tonfall hat keinen eigenen
 *     Onset, seine Zeit wächst der Haltezeit des ersten Tones zu.
 *   - \tuplet a/b { … } skaliert die Dauer im Block mit b/a.
 *   - Mehrstimmigkeit: << … \\ … >> – jede Seite wird eine eigene Stimme
 *     (eigener Stream, eigene Taktgrenzen).
 *   - Nicht unterstützt (v1): Wiederholungen/\volta, \transpose, Grace Notes
 *     (werden übersprungen), Lyric-Text, Complex-Tuplets, #{ #-Scheme-Blöcke.
 *
 * Ergebnis wie abcToMelody: { melody, info } mit
 * melody = [{note, beats, lyric, outOfRange}] (note = Saite oder PAUSE)
 * und info mit autoShift/octaveShift/range/meters/barBeats/voices …
 */

import { fitPitchesToRange, midiPitchToVeeh, midiNoteName } from './midi.js';
import { keyFifths, keyAlterMap } from './abc.js';
import { normalizeScore, metersFromLabels } from './score.js';

// Diatonische Stufe innerhalb der Oktave (C = 0 … B = 6) und halbtönige
// Abstand der natürlichen Stufen (C-Dur-Lager).
const LETTER_STEP = { c: 0, d: 1, e: 2, f: 3, g: 4, a: 5, b: 6 };
const DEGREE_LETTER = ['c', 'd', 'e', 'f', 'g', 'a', 'b'];
const STEP_SEMI = [0, 2, 4, 5, 7, 9, 11];

/** Diatonische Stufe (kann negativ sein) → Halbtöne (natürlich, C-Lager;
 *  Stufe 28 = c' = C4 = MIDI 60). */
function stepToSemi(step) {
  const oct = Math.floor(step / 7);
  return oct * 12 + STEP_SEMI[step - oct * 7] + 12;
}

const round6 = (x) => Math.round(x * 1e6) / 1e6;

// Notentoken: Buchstabe (a–g, r/R, s) + Vorzeichen-Namen + Oktavmarken +
// Dauer + Punkte.
const NOTE_RE = /^([a-grRs])((?:is|es|en)*)([,']*)(\d*)(\.*)/;

// Commands, deren Block/Inhalt blind übersprungen wird (Meta-Daten).
const SKIP_BLOCK_CMDS = new Set([
  'header', 'paper', 'layout', 'midi', 'addlyrics', 'lyricmode',
  'grace', 'acciaccatura', 'graceSettings', 'markup',
]);

/**
 * Parst einen LilyPond-Text zu Veeh-Ereignissen.
 *
 * @param {string} text Dateiinhalt
 * @param {object} [opts]
 * @param {number|string} [opts.voice] Stimmenummer; leer = erste Stimme mit Noten.
 * @param {number} [opts.shift] Manueller Versatz in Halbtönen (null = auto).
 * @returns {{ melody: object[], info: object }}
 */
export function lilypondToMelody(text, opts = {}) {
  const { voice = null, voice2 = null, shift = null, min = null, max = null,
    firstBar = 1, bars = null, raw = false } = opts;

  // Block-Kommentare %{ … %} und Zeilenkommentare entfernen
  const clean = String(text).replace(/%\{[\s\S]*?%\}/g, '')
    .split(/\r?\n/).map((l) => l.replace(/%.*$/, '')).join('\n');
  const titleM = /title\s*=\s*"([^"]*)"/.exec(clean);

  // Globaler Zustand (alle Stimmen gemeinsam)
  const cfg = { keyMap: {}, curBpb: 4, meters: [], fifths: null, tempoBpm: null };
  const states = new Map(); // id → state
  let nextVoiceId = 1;

  const newState = () => {
    const id = String(nextVoiceId++);
    const st = {
      id,
      events: [],
      t: 0,
      measureStart: 0,
      barBeats: [0],
      meters: [],
      accidental: {}, // "Buchstabe+Oktav" → Vorzeichen, Gültigkeit bis Taktende
      defBeats: 1,    // überkommene Standarddauer (in Schlägen)
      tiePending: false,
      rel: null,      // relative Lage: { step, semi } des Vorgängers
    };
    states.set(id, st);
    return st;
  };

  // --- Tokenizer ---
  const tokenize = (src) => {
    const toks = [];
    let i = 0;
    const n = src.length;
    while (i < n) {
      const ch = src[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '"') { // String (z. B. \version "2.24") überspringen
        i++;
        while (i < n && src[i] !== '"') i++;
        i++;
        continue;
      }
      if (ch === '\\') {
        if (src[i + 1] === '\\') { toks.push({ t: 'cmd', v: '' }); i += 2; continue; }
        let j = i + 1;
        while (j < n && /[a-zA-Z]/.test(src[j])) j++;
        toks.push({ t: 'cmd', v: src.slice(i + 1, j) });
        i = j;
        continue;
      }
      if (ch === '{' || ch === '}') { toks.push({ t: ch }); i++; continue; }
      if (src.startsWith('<<', i)) { toks.push({ t: '<<' }); i += 2; continue; }
      if (src.startsWith('>>', i)) { toks.push({ t: '>>' }); i += 2; continue; }
      if (ch === '|') { toks.push({ t: 'bar' }); i++; continue; }
      if (ch === '~') { toks.push({ t: 'tie' }); i++; continue; }
      if (src.startsWith('--', i)) { toks.push({ t: 'tie' }); i += 2; continue; }
      if (ch === '<') { // Akkord: Inhalt bis >
        let k = i + 1;
        while (k < n && src[k] !== '>') k++;
        toks.push({ t: 'chord', v: src.slice(i + 1, k) });
        i = k + 1;
        continue;
      }
      const rest = src.slice(i);
      const m = NOTE_RE.exec(rest);
      if (m) {
        const after = rest[m[0].length];
        if (after && /[a-zA-Z]/.test(after)) {
          // Bezeichner-Wort (Variable etc.), kein Notentoken – überspringen
          let j = m[0].length;
          while (j < rest.length && /[a-zA-Z0-9_-]/.test(rest[j])) j++;
          i += j;
          continue;
        }
        toks.push({ t: 'note', v: m[0] });
        i += m[0].length;
        continue;
      }
      const nm = /^\d+/.exec(rest);
      if (nm) { toks.push({ t: 'num', v: nm[0] }); i += nm[0].length; continue; }
      if (ch === '/') { toks.push({ t: 'slash' }); i++; continue; }
      i++; // alles Übrige (=, #, Klammern, Artikelierungen …) überlesen
    }
    return toks;
  };

  // --- Tokenizer-Helfer: geschweifte/ spitze Blöcke finden ---
  const matchBlock = (toks, start, open, close) => {
    let depth = 0;
    for (let i = start; i < toks.length; i++) {
      if (toks[i].t === open) depth++;
      else if (toks[i].t === close) {
        depth--;
        if (depth === 0) return { inner: toks.slice(start + 1, i), end: i };
      }
    }
    return { inner: toks.slice(start + 1), end: toks.length - 1 };
  };

  // --- Notentoken auswerten (Gemeinsames für absolut/relativ) ---
  const parseNoteTok = (tok) => {
    const m = NOTE_RE.exec(tok);
    if (!m) return null;
    let acc = 0;
    let hasAcc = false;
    for (const piece of m[2].match(/is|es|en/g) || []) {
      hasAcc = true;
      if (piece === 'is') acc += 1;
      else if (piece === 'es') acc -= 1;
      else acc = 0; // en = natürlich (überschreibt Vorzeichenschema)
    }
    const marks = (m[3].match(/'/g) || []).length - (m[3].match(/,/g) || []).length;
    const durN = m[4] ? Number(m[4]) : 0;
    const dots = m[5].length;
    const dotFactor = dots === 0 ? 1 : 2 - Math.pow(2, -dots); // 1 Punkt = 1,5; 2 = 1,75
    return { letter: m[1], acc, hasAcc, marks, durN, dotFactor };
  };

  // Taktgrenzen aus der Taktlänge ableiten (auch ohne | -Striche).
  const autoBar = (st) => {
    while (st.t >= st.measureStart + cfg.curBpb - 1e-9) {
      st.barBeats.push(round6(st.measureStart + cfg.curBpb));
      st.measureStart = round6(st.measureStart + cfg.curBpb);
      st.accidental = {}; // Vorzeichen-Gedächtnis endet mit dem Takt
    }
  };

  // einen Notenkopf (Lage + Vorzeichen) für den aktuellen Zustand bestimmen
  const notePitch = (st, nt) => {
    let step;
    if (st.rel) {
      // Relativ: der Ton wird zuerst in die Oktave gelegt, die am nächsten
      // bei der Vorgängernote liegt (bei genauem Tritonus oben); die
      // Oktavmarken verschieben dann diese Lage um ganze Oktaven.
      const lastOct = Math.floor(st.rel.step / 7);
      step = lastOct * 7 + LETTER_STEP[nt.letter];
      let d = stepToSemi(step) - st.rel.semi;
      while (d > 6) { step -= 7; d -= 12; }
      while (d < -6) { step += 7; d += 12; }
      step += 7 * nt.marks;
    } else {
      // Absolute Lage wie in echtem LilyPond: c = C3 (MIDI 48), c' = C4
      // (mittleres C, MIDI 60) – jedes ' hebt eine Oktave, jedes , senkt.
      step = (3 + nt.marks) * 7 + LETTER_STEP[nt.letter];
    }
    const memKey = nt.letter + Math.floor(step / 7);
    let eff;
    if (nt.hasAcc) { eff = nt.acc; st.accidental[memKey] = eff; }
    else eff = st.accidental[memKey] ?? cfg.keyMap[nt.letter]
      ?? cfg.keyMap[nt.letter.toUpperCase()] ?? 0;
    const midi = stepToSemi(step) + eff;
    // Notations-Schreibweise für den Roh-Pfad (IR): Grad-Buchstabe +
    // Oktave + effektives Vorzeichen. floor(step/7) ist die wissenschaft-
    // liche Oktavzahl (Stufe 28 = C4 = MIDI 60, s. stepToSemi).
    const oct = Math.floor(step / 7);
    const spell = { step: DEGREE_LETTER[step - oct * 7], alter: eff, octave: oct };
    // Vorgänger-Merkpunkt nur in der relativen Lage pflegen (absolute Töne
    // dürfen keine Verkettkette erzeugen)
    if (st.rel) st.rel = { step, semi: midi };
    return { midi, spell };
  };

  // Dauer eines Notentokens in Schlägen (Tuplet-Faktor inklusive)
  const noteBeats = (st, nt, durMult, factor) => {
    const base = nt.durN > 0 ? (4 / nt.durN) : st.defBeats;
    const beats = base * nt.dotFactor * durMult * factor;
    st.defBeats = base * nt.dotFactor;
    return beats;
  };

  // --- Tokenfolge parsen (rekursiv für Blöcke/Stimmen) ---
  const parseTokens = (toks, st, factor) => {
    for (let i = 0; i < toks.length; i++) {
      const tk = toks[i];

      if (tk.t === '{') {
        const { inner, end } = matchBlock(toks, i, '{', '}');
        parseTokens(inner, st, factor);
        i = end;
        continue;
      }
      if (tk.t === '}') continue; // überzählige schließende Klammer

      if (tk.t === '<<') {
        const { inner, end } = matchBlock(toks, i, '<<', '>>');
        // an \\ (cmd ohne Name) auf Tiefe 0 teilen → je Seite eine Stimme
        const parts = [[]];
        let depth = 0;
        for (const p of inner) {
          if (p.t === '{' || p.t === '<<') depth++;
          else if (p.t === '}' || p.t === '>>') depth--;
          if (p.t === 'cmd' && p.v === '' && depth === 0) parts.push([]);
          else parts[parts.length - 1].push(p);
        }
        for (const part of parts) {
          // erste Seite übernimmt die (noch leere) Sammel-Stimme, wenn
          // bisher keine Stimme mit Noten existiert
          const reuse = states.size === 1 && root.events.length === 0;
          const target = (parts.length > 1 && reuse) ? root : newState();
          parseTokens(part, target, factor);
        }
        i = end;
        continue;
      }

      if (tk.t === 'cmd') {
        if (tk.v === 'relative') {
          // Anker-Ton direkt hinter \relative (z. B. c' oder cis,)
          const nxt = toks[i + 1];
          if (nxt && nxt.t === 'note') {
            const nt = parseNoteTok(nxt.v);
            if (nt && LETTER_STEP[nt.letter] !== undefined) {
              // Anker in absoluter Lage deuten (c' = C4/MIDI 60, s. notePitch)
              const step = (3 + nt.marks) * 7 + LETTER_STEP[nt.letter];
              st.rel = { step, semi: stepToSemi(step) + nt.acc };
              i++;
            }
          }
          continue;
        }
        if (tk.v === 'absolute') { st.rel = null; continue; } // absolute Lage
        if (tk.v === 'key') {
          // \key <Tonart> \major|\minor → Vorzeichenschema
          const km = toks[i + 1] && toks[i + 1].t === 'note' ? parseNoteTok(toks[i + 1].v) : null;
          if (km && LETTER_STEP[km.letter] !== undefined) {
            const mode = toks[i + 2] && toks[i + 2].t === 'cmd' ? toks[i + 2].v : 'major';
            let spec = km.letter.toUpperCase();
            if (km.acc > 0) spec += '#'.repeat(km.acc);
            else if (km.acc < 0) spec += 'b'.repeat(-km.acc);
            if (/^minor$/.test(mode)) spec += 'm';
            cfg.fifths = keyFifths(spec);
            cfg.keyMap = keyAlterMap(cfg.fifths);
            i += 2;
          }
          continue;
        }
        if (tk.v === 'time') {
          const a = toks[i + 1] && toks[i + 1].t === 'num' ? Number(toks[i + 1].v) : 0;
          const b = toks[i + 3] && toks[i + 3].t === 'num' ? Number(toks[i + 3].v) : 0;
          if (a > 0 && b > 0) {
            cfg.curBpb = (a * 4) / b;
            const label = `${a}/${b}`;
            if (!cfg.meters.includes(label)) cfg.meters.push(label);
            if (!st.meters.includes(label)) st.meters.push(label);
            i += 3;
          }
          continue;
        }
        if (tk.v === 'tuplet') {
          const a = toks[i + 1] && toks[i + 1].t === 'num' ? Number(toks[i + 1].v) : 0;
          const b = toks[i + 3] && toks[i + 3].t === 'num' ? Number(toks[i + 3].v) : 0;
          const blk = toks[i + 4] && toks[i + 4].t === '{' ? matchBlock(toks, i + 4, '{', '}') : null;
          if (a > 0 && b > 0 && blk) {
            parseTokens(blk.inner, st, factor * (b / a));
            i = blk.end;
          }
          continue;
        }
        if (SKIP_BLOCK_CMDS.has(tk.v)) {
          // Meta-/Lyric-Block blind überspringen
          const blk = toks[i + 1] && toks[i + 1].t === '{' ? matchBlock(toks, i + 1, '{', '}') : null;
          if (blk) i = blk.end;
          continue;
        }
        if (tk.v === 'tempo') {
          // \tempo <Zahl> bzw. \tempo <Notendauer> = <Zahl> (= wird vom
          // Tokenizer übersprungen): die letzte Zahl im Folgescan ist die BPM.
          // Ende auch am nächsten Command – sonst fräße „\tempo 4 = 120
          // \time 3/4" die Taktart-Zahlen als Tempo auf.
          for (let k = i + 1; k < Math.min(i + 7, toks.length); k++) {
            if (toks[k].t === 'num') cfg.tempoBpm = Number(toks[k].v);
            if (toks[k].t === 'note' || toks[k].t === 'bar' || toks[k].t === 'cmd') break;
          }
          continue;
        }
        continue; // übrige Commands (\version, \bar, Deko …) ignorieren
      }

      if (tk.t === 'bar') {
        // Gebundener Ton über den Taktstrich: den Strich verschlucken (kein
        // Auffüllen, keine Grenze) – der gebundene Ton läuft in den nächsten
        // Takt weiter. Das Vorzeichen-Gedächtnis endet wie sonst mit dem Takt.
        if (st.tiePending) {
          st.accidental = {};
          continue;
        }
        // Taktstrich: nur einen wirklich unvollständigen Takt (Noten schon
        // begonnen, Ende vor der Taktlänge) mit PAUSE auffüllen; volle Takte
        // (t == Grenze) bleiben unberührt.
        if (st.t > st.measureStart + 1e-9 && st.t < st.measureStart + cfg.curBpb - 1e-9) {
          st.events.push([round6(st.t), null, false]);
          st.t = round6(st.measureStart + cfg.curBpb);
        }
        autoBar(st);
        st.accidental = {};
        continue;
      }

      if (tk.t === 'tie') { st.tiePending = true; continue; }

      if (tk.t === 'chord') {
        // Akkord: erster Ton trägt die Dauer (auch außerhalb von <…>),
        // weitere Tonhöhen teilen den Onset (beats 0)
        const inner = [];
        let pos = 0;
        while (pos < tk.v.length) {
          const m = NOTE_RE.exec(tk.v.slice(pos));
          if (!m) { pos++; continue; }
          inner.push(m[0]);
          pos += m[0].length;
        }
        // Explizite Dauer hinter </…> = absoluter Notenwert (Viertel-
        // Bezugsgröße), nicht Vielfaches der überkommenen Dauer; ohne
        // Angabe gilt die überkommene Dauer (wie bei Einzelnoten).
        let chordDurN = 0;
        const nxt = toks[i + 1];
        if (nxt && nxt.t === 'num') { chordDurN = Number(nxt.v); i++; }
        const onset = round6(st.t);
        // Gebundener Akkord: der ganze Akkord ist Fortsetzung des
        // Vorgängers – ein Onset entfällt, die Haltezeit wächst um die
        // Akkorddauer (alle Töne teilen sie).
        if (st.tiePending) {
          st.tiePending = false;
          let beats = 0;
          for (const tok of inner) {
            const nt0 = parseNoteTok(tok);
            if (!nt0) continue;
            const nt = chordDurN > 0 ? { ...nt0, durN: chordDurN } : nt0;
            notePitch(st, nt); // Vorzeichen-Gedächtnis/Lage wie sonst pflegen
            if (!beats) beats = noteBeats(st, nt, 1, factor);
          }
          st.t = round6(st.t + beats);
          autoBar(st);
          continue;
        }
        inner.forEach((tok, ni) => {
          const nt0 = parseNoteTok(tok);
          if (!nt0) return;
          const nt = chordDurN > 0 ? { ...nt0, durN: chordDurN } : nt0;
          const beats = noteBeats(st, nt, 1, factor);
          if (ni === 0) {
            const np = notePitch(st, nt);
            st.events.push([onset, np.midi, false, np.spell]);
            st.t = round6(st.t + beats);
          } else {
            const np = notePitch(st, nt);
            st.events.push([onset, np.midi, true, np.spell]);
          }
        });
        autoBar(st);
        continue;
      }

      if (tk.t === 'note') {
        const nt = parseNoteTok(tk.v);
        if (!nt) continue;
        if (nt.letter === 'R') {
          // Ganzer Takt Pause
          st.events.push([round6(st.t), null, false]);
          st.t = round6(st.t + cfg.curBpb);
          autoBar(st);
          continue;
        }
        if (nt.letter === 'r' || nt.letter === 's') {
          // Pause bzw. Still-Note → eigener PAUSE-Event
          const beats = noteBeats(st, nt, 1, factor);
          st.events.push([round6(st.t), null, false]);
          st.t = round6(st.t + beats);
          autoBar(st);
          continue;
        }
        if (LETTER_STEP[nt.letter] === undefined) continue;
        const beats = noteBeats(st, nt, 1, factor);
        if (st.tiePending) {
          // gebundener Tonfall: kein eigener Onset, Zeit wächst der Haltezeit
          st.tiePending = false;
          notePitch(st, nt);
          st.t = round6(st.t + beats);
          autoBar(st);
          continue;
        }
        const np = notePitch(st, nt);
        st.events.push([round6(st.t), np.midi, false, np.spell]);
        st.t = round6(st.t + beats);
        autoBar(st);
        continue;
      }
      // num/slash: außerhalb von \time/\tuplet ohne Bedeutung
    }
  };

  const tokens = tokenize(clean);
  const root = newState();
  parseTokens(tokens, root, 1);

  // Letzten (unvollständigen) Takt abschließen wie bei ABC/MusicXML
  for (const st of states.values()) {
    if (st.t > st.measureStart + 1e-9) {
      if (st.t < st.measureStart + cfg.curBpb - 1e-9) {
        st.events.push([round6(st.t), null, false]);
        st.t = round6(st.measureStart + cfg.curBpb);
      }
      st.barBeats.push(round6(st.t));
    }
  }

  // Stimme wählen: explizit oder die erste (in Deklarationsreihenfolge)
  // mit Noten – nicht die stimmenreichste.
  let selId = voice !== null && voice !== undefined && voice !== '' ? String(voice) : null;
  if (selId === null) {
    for (const [id, st] of states) {
      if (st.events.some((e) => e[1] !== null)) { selId = id; break; }
    }
    if (selId === null) selId = root.id;
  }
  const st = states.get(selId);
  if (!st) throw new Error(`Stimme ${selId} gibt es nicht`);
  if (!st.events.length) throw new Error(`Stimme ${selId}: keine Noten`);

  // --- Takt-Auswahl (wie ABC/MSCZ): „Ab Takt"–„Ab Takt + Takte – 1";
  // ohne „Takte" das ganze Stück. Ausschnitt relativ zum ersten Takt.
  const fileMeasures = st.barBeats.length - 1;
  const fb = Math.max(1, Math.round(Number(firstBar)) || 1);
  if (fb > fileMeasures) throw new Error(`keine Takte ab ${fb}`);
  const nb = bars === null || bars === undefined || bars === ''
    ? fileMeasures : Math.max(1, Math.round(Number(bars)));
  const t0 = st.barBeats[fb - 1] ?? 0;
  const t1 = st.barBeats[Math.min(fb - 1 + nb, fileMeasures)] ?? st.t;
  if (t1 - t0 < 1e-9) throw new Error(`keine Takte ab ${fb}`);
  const events = st.events.filter((e) => e[0] >= t0 - 1e-9 && e[0] < t1 - 1e-9);

  // Roh-Fassung für den Dolmetscher (opts.raw): kein Harfen-Umfang-Fit,
  // keine Veeh-Namen – die gesliceten Events gehen unverändert ins neutrale
  // Score-Modell (score.js). Pausen bleiben midi:null-Events, Akkordtöne
  // tragen dur=0 + chord. meta führt Titel, Tonart, Taktarten und Tempo.
  if (raw) {
    const v2Id = voice2 !== null && voice2 !== undefined && voice2 !== '' ? String(voice2) : null;
    const chosen = [{ id: selId, stv: st }];
    if (v2Id && v2Id !== selId && states.has(v2Id)) {
      chosen.push({ id: v2Id, stv: states.get(v2Id) });
    }
    const toEvents = (stv) => {
      const evs = stv.events
        .filter((e) => e[0] >= t0 - 1e-9 && e[0] < t1 - 1e-9)
        .sort((a, b) => a[0] - b[0]);
      const out = [];
      for (let i = 0; i < evs.length; i++) {
        const [tt, p, isChord, spell] = evs[i];
        // Dauer bis zum nächsten Onset – Akkordtöne teilen ihren Onset
        let j = i + 1;
        while (j < evs.length && evs[j][2]) j++;
        const nxt = j < evs.length ? evs[j][0] : t1;
        const beats = round6(nxt - tt);
        out.push(p === null
          ? { t: round6(tt - t0), dur: beats, midi: null }
          : { t: round6(tt - t0), dur: isChord ? 0 : beats, midi: p,
            chord: !!isChord, ...(spell || {}) });
      }
      return out;
    };
    const irVoices = chosen.map(({ id, stv }, vi) => ({
      id: String(vi),
      name: `Stimme ${id}`,
      events: toEvents(stv),
    }));
    const meta = { meters: metersFromLabels(st.meters.length ? st.meters : cfg.meters) };
    if (cfg.fifths !== null) meta.keyFifths = cfg.fifths;
    if (cfg.tempoBpm !== null) meta.tempoBpm = cfg.tempoBpm;
    if (titleM) meta.title = titleM[1];
    const info = {
      kind: 'lilypond',
      note: `LilyPond ${titleM ? `„${titleM[1]}“ • ` : ''}Stimme ${selId}`
        + (chosen.length > 1 ? ` + Stimme ${chosen[1].id}` : '')
        + (fb > 1 ? ` • Takte ${fb}–${fb + nb - 1}` : ''),
      voice: selId,
      voice2: chosen.length > 1 ? chosen[1].id : null,
      twoVoices: chosen.length > 1,
    };
    return { score: normalizeScore({ meta, voices: irVoices }), info };
  }

  // --- Zwei Stimmen auf einem Blatt (Optional, voice2): gemeinsame
  // Zeitachse über t (Onset in Schlägen ab Ausschnitt-Anfang), voice = 0|1;
  // wie beim ABC-Parser. Takt-Ausschnitt gilt für beide Stimmen.
  const voice2Id = voice2 !== null && voice2 !== undefined && voice2 !== '' ? String(voice2) : null;
  if (voice2Id && voice2Id !== selId) {
    const st2 = states.get(voice2Id);
    if (!st2) throw new Error(`Stimme ${voice2Id} gibt es nicht`);
    if (!st2.events.length) throw new Error(`Stimme ${voice2Id}: keine Noten`);

    const bySort = (a, b) => a[0] - b[0] || (a[1] ?? 0) - (b[1] ?? 0) || (a[2] ? 1 : 0) - (b[2] ? 1 : 0);
    const perVoice = [st, st2].map((stV) => stV.events
      .filter((e) => e[0] >= t0 - 1e-9 && e[0] < t1 - 1e-9)
      .sort(bySort));

    const allPitches = [];
    const fitKeys = [];
    perVoice.forEach((evs, vi) => {
      evs.forEach((e, i) => {
        if (e[1] !== null) { fitKeys.push(`${vi}:${i}`); allPitches.push(e[1]); }
      });
    });
    const fit = fitPitchesToRange(allPitches, { shift, min, max });
    const fitAt = new Map();
    const outSet = new Set(fit.out);
    fitKeys.forEach((key, k) => fitAt.set(key, { p2: fit.pitches[k], out: outSet.has(k) }));

    const melody = [];
    let transposed = 0;
    perVoice.forEach((evs, vi) => {
      for (let i = 0; i < evs.length; i++) {
        const [tt, p, isChord] = evs[i];
        if (p === null) continue; // Pausen trägt die Zeitachse über t
        let j = i + 1;
        while (j < evs.length && evs[j][2]) j++;
        const nxt = j < evs.length ? evs[j][0] : t1;
        let beats = isChord ? 0 : round6(nxt - tt);
        if (beats < 1e-9) beats = 0.0;
        const { p2, out } = fitAt.get(`${vi}:${i}`);
        if (p2 !== p) transposed += 1;
        melody.push({
          note: out ? 'PAUSE' : midiPitchToVeeh(p2),
          beats,
          lyric: '',
          t: round6(tt - t0),
          voice: vi,
          outOfRange: out ? midiNoteName(p) : null,
        });
      }
    });
    melody.sort((a, b) => a.t - b.t || a.voice - b.voice);

    const sliceBars = st.barBeats
      .filter((b) => b > t0 + 1e-9 && b <= t1 + 1e-9)
      .map((b) => round6(b - t0));
    const info = {
      kind: 'lilypond',
      note: `LilyPond ${titleM ? `„${titleM[1]}“ • ` : ''}`
        + `Stimme ${selId} + Stimme ${voice2Id}`
        + (fb > 1 || sliceBars.length < fileMeasures
          ? ` • Takte ${fb}–${fb + sliceBars.length - 1}` : ''),
      voice: selId,
      voice2: voice2Id,
      twoVoices: true,
      voices: [...states.values()].map((v) => ({
        id: v.id,
        name: `Stimme ${v.id}`,
        notes: v.events.filter((e) => e[1] !== null).length,
      })),
      totalOnsets: allPitches.length,
      // Zeit-Modus: Länge = Spanne bis zum letzten Onset+Dauer
      totalBeats: round6(melody.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), 0)),
      measures: sliceBars.length,
      fileMeasures,
      firstBar: fb,
      barsUsed: sliceBars.length,
      meters: (st.meters.length ? st.meters : cfg.meters).slice(),
      barBeats: [0, ...sliceBars],
      range: allPitches.length ? [Math.min(...allPitches), Math.max(...allPitches)] : null,
      transposed,
      octaveShift: fit.shift,
      autoShift: fit.autoShift,
      outOfRange: melody.filter((m) => m.outOfRange).map((m) => m.outOfRange),
    };
    return { melody, info };
  }

  // --- Wie ABC/MusicXML: Dauer = Abstand zum nächsten Nicht-Akkord-Onset ---
  events.sort((a, b) => a[0] - b[0] || (a[1] ?? 0) - (b[1] ?? 0) || (a[2] ? 1 : 0) - (b[2] ? 1 : 0));
  const realIdx = [];
  const pitches = [];
  events.forEach((e, i) => {
    if (e[1] !== null) { realIdx.push(i); pitches.push(e[1]); }
  });
  const fit = fitPitchesToRange(pitches, { shift, min, max });
  const fitAt = new Map();
  const outSet = new Set(fit.out);
  realIdx.forEach((ei, k) => fitAt.set(ei, { p2: fit.pitches[k], out: outSet.has(k) }));

  const totalTarget = t1;
  const melody = [];
  let transposed = 0;
  for (let i = 0; i < events.length; i++) {
    const [tt, p, isChord] = events[i];
    let j = i + 1;
    while (j < events.length && events[j][2]) j++;
    const nxt = j < events.length ? events[j][0] : totalTarget;
    let beats = isChord ? 0 : round6(nxt - tt);
    if (beats < 1e-9) beats = 0.0;
    if (p === null) {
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

  const voiceMeta = { id: selId, name: `Stimme ${selId}` };
  const meters = (st.meters.length ? st.meters : cfg.meters).slice();
  // Taktbogen des Ausschnitts, relativ zum ersten Takt des Ausschnitts
  const sliceBars = st.barBeats
    .filter((b) => b > t0 + 1e-9 && b <= t1 + 1e-9)
    .map((b) => round6(b - t0));
  const info = {
    kind: 'lilypond',
    note: `LilyPond ${titleM ? `„${titleM[1]}“ • ` : ''}Stimme ${selId}`
      + (voiceMeta.name ? ` (${voiceMeta.name})` : '')
      + (fb > 1 || sliceBars.length < fileMeasures
        ? ` • Takte ${fb}–${fb + sliceBars.length - 1}` : ''),
    voice: selId,
    voices: [...states.values()].map((v) => ({
      id: v.id,
      name: `Stimme ${v.id}`,
      notes: v.events.filter((e) => e[1] !== null).length,
    })),
    totalOnsets: pitches.length,
    totalBeats: round6(melody.reduce((s, m) => s + m.beats, 0)),
    measures: sliceBars.length,
    fileMeasures, // Gesamttakte der Datei (Max-Grenze für „Ab Takt")
    firstBar: fb,
    barsUsed: sliceBars.length,
    meters: meters.length ? meters : ['4/4'],
    barBeats: [0, ...sliceBars],
    range: pitches.length ? [Math.min(...pitches), Math.max(...pitches)] : null,
    transposed,
    octaveShift: fit.shift,
    autoShift: fit.autoShift,
    outOfRange: melody.filter((m) => m.outOfRange).map((m) => m.outOfRange),
  };
  return { melody, info };
}