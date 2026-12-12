/**
 * ABC-Notation-Parser → Veeh-Melodie (ES-Modul, keine Abhängigkeiten).
 *
 * Praktischer Teilmenge-Parser (ABCN 2.1):
 *   - Kopfzeilen: X (Referenz), T (Titel), L (Standardnote, Default 1/8),
 *     M (Taktart), K (Tonart), Q (Tempo), V (Stimme) – sowie Inline-Angaben
 *     [K:..], [M:..], [L:..] im Notentext.
 *   - Töne: Großbuchstaben C..B = C4–B4 (MIDI 60–71), Kleinbuchstaben
 *     c..g = C5–G5 (72–79), a/b = A5/B5 (81/83); Kommas senken, Apostrophe
 *     erheben eine Oktave (C' = c). Vorzeichen: ^ sharp, _ flat, = natural,
 *     ^^ / __ Doppelt-Vorzeichen (Gültigkeit bis zum Taktende).
 *   - Pausen: z (Normal), Z (ganzer Takt), x (still), y (unsichtbar).
 *   - Dauern (ABC-Standard): Ganzzahl N vervielfacht die Standardnote
 *     (C2 = doppelt so lang, mit L:1/4 eine Halbe), „/N" teilt sie
 *     (C/2 = halb so lang, mit L:1/4 eine Achtel), Bruchform "N/M" ist
 *     das Verhältnis (C3/2 = Punktnote; auch Legacy-Schreibweise früherer
 *     App-Dateien).
 *   - Akkorde [ce] bzw. [ce]2: erster Ton trägt die Dauer, weitere = 0.
 *     Eine Stimme mit Akkorden erscheint zusätzlich als abgeleitete
 *     Stimmen „<id>↑“ (Oberstimme: einfache Töne + erster Akkordton) und
 *     „<id>↓“ (Unterstimme: weitere Akkordtöne, mit Klangerdauer) – beide
 *     einzeln als 1./2. Stimme wählbar.
 *   - Bindung `-`: der gebundene zweite Tonfall wird übersprungen – seine
 *     Zeit wächst der Haltezeit des ersten Tones zu (Dauer = Abstand zum
 *     nächsten Nicht-Akkord-Onset).
 *   - Taktstriche | || |] [: :| |1 |2 werden als Taktgrenzen gezählt;
 *     |: und :| werden zusätzlich als Wiederholungs-Bereich erfasst
 *     (info.repeats, Schläge relativ zum Ausschnitt – der Renderer zeich-
 *     net den Bogen vom Ende zurück zum Anfang); kurze Takte werden wie
 *     bei MusicXML bis zur Taktlänge aufgefüllt.
 *   - Tonarten-Vorzeichen aus K: greifen vorschriftsmäßig; ein explizites
 *     Vorzeichen gilt für diese Tonhöhe bis zum Taktende.
 *   - Der Notentext endet an der ersten leeren Zeile (absatzierte
 *     Zusatzblöcke wie %%%%-Konfigurationen werden ignoriert).
 *   - Mehrstimmigkeit: jede V:-Nummer ergibt eine eigene Stimme (eigener
 *     Stream, eigene Taktgrenzen); der Notentext wechselt die Stimme bei
 *     jeder V:-Zeile.
 *
 * Ergebnis wie musicXmlToMelody: { melody, info } mit
 * melody = [{note, beats, lyric, outOfRange}] (note = Saite oder PAUSE)
 * und info mit autoShift/octaveShift/range/meters/barBeats/voices …
 */

import { fitPitchesToRange, midiPitchToVeeh, midiNoteName } from './midi.js';
import { metersFromLabels, normalizeScore } from './score.js';

// Grundtonhöhen (MIDI): Großbuchstaben = Oktave 4, Kleinbuchstaben = 5/6.
const LETTER_MIDI = {
  C: 60, D: 62, E: 64, F: 65, G: 67, A: 69, B: 71,
  c: 72, d: 74, e: 76, f: 77, g: 79, a: 81, b: 83,
};

// Freundliche Namen für ABC-Clef-Felder (clef=… in V:-Zeilen): werden in
// der Stimmen-Anzeige und Info-Zeile gezeigt, wenn eine Stimme keinen eigenen
// Titel hat (z. B. „V:RH clef=treble" → „Stimme RH (Höhe)"). Unbekannte
// Werte → '' (dann bleibt nur „Stimme <id>" übrig).
const CLEF_NAMES = {
  treble: 'Höhe', p: 'Höhe', g: 'Höhe',
  bass: 'Baß', f: 'Baß',
  c: 'Alt-Stimme', alto: 'Alt-Stimme',
  t: 'Tenor-Stimme', tenor: 'Tenor-Stimme',
  perc: 'Schlagzeug', percussion: 'Schlagzeug',
};

/** Clef-Wert (wie in V:-Zeilen) → freundlicher Anzeigename ('' = keiner). */
export function clefDisplayName(clef) {
  return CLEF_NAMES[String(clef || '').toLowerCase()] || '';
}

/** Anzeigesuffix einer Stimme: „ ( Titel)" – Titel aus nm=".."/name=".."
 *  bzw. freiem Wort, sonst der clef-Name; '' wenn beides fehlt. */
export function voiceSuffix(meta) {
  const nm = (meta && meta.name) || (meta && clefDisplayName(meta.clef)) || '';
  return nm ? ` (${nm})` : '';
}

// Vorzeichen-Reihenfolgen für die Tonart-Auflösung (K:-Feld)
const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

// Tonart-Vorzeichen nach Quintenzirkel: Groß-Dur / natürlich Moll
const KEY_FIFTHS_MAJOR = {
  C: 0, G: 1, D: 2, A: 3, E: 4, B: 5,
  'F#': 6, 'C#': 7,
  F: -1, 'Bb': -2, 'Eb': -3, 'Ab': -4, 'Db': -5, 'Gb': -6, 'Cb': -7,
};
const KEY_FIFTHS_MINOR = {
  A: 0, E: 1, B: 2, 'F#': 3, 'C#': 4, 'G#': 5, 'D#': 6, 'A#': 7,
  D: -1, G: -2, C: -3, F: -4, 'Bb': -5, 'Eb': -6, 'Ab': -7,
};

/** Tonart-Angabe ("G", "Bb", "Am", "F#m", "D major" …) → Anzahl Vorzeichen (+/-). */
export function keyFifths(spec) {
  const tok = String(spec).trim().split(/\s+/)[0] || '';
  const m = /^([A-Ga-g])([#b]*)(m(?:ajor|in)?|maj|minor|min)?$/i.exec(tok);
  if (!m) return 0;
  const letter = m[1].toUpperCase();
  const alter = (m[2].match(/#/g) || []).length - (m[2].match(/b/g) || []).length;
  const keyName = letter + (alter > 0 ? '#'.repeat(alter) : 'b'.repeat(-alter));
  const table = /^m/i.test(m[3] || '') ? KEY_FIFTHS_MINOR : KEY_FIFTHS_MAJOR;
  return keyName in table ? table[keyName] : 0;
}

/** Vorzeichenanzahl → Map Buchstabe → +1/-1 (Vorzeichenschema). */
export function keyAlterMap(fifths) {
  const map = {};
  if (fifths > 0) for (let i = 0; i < Math.min(fifths, 7); i++) map[SHARP_ORDER[i]] = 1;
  if (fifths < 0) for (let i = 0; i < Math.min(-fifths, 7); i++) map[FLAT_ORDER[i]] = -1;
  return map;
}

/** L:-Wert ("1/4", "1/8" …) → Schläge (Viertel) einer Standardnote. */
function lengthUnitBeats(spec) {
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(String(spec).trim());
  if (!m) return 0.5; // ABC-Standard ohne L:-Feld: Achtel (1/8)
  const num = Number(m[1]), den = Number(m[2]);
  if (!(num > 0 && den > 0)) return 0.5;
  return (num / den) * 4;
}

/** M:-Wert ("4/4", "6/8", "C" …) → Schläge (Viertel) pro Takt. */
function meterBeats(spec) {
  const s = String(spec).trim();
  if (s === 'C') return 4;
  if (s === 'C|' || s === '2/2') return 2;
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(s);
  if (!m) return 4;
  const bn = Number(m[1]), bt = Number(m[2]);
  if (!(bn > 0 && bt > 0)) return 4;
  return (bn * 4) / bt;
}

/**
 * Dauer-Angabe → Multiplikator der Standardnote (L:-Wert). ABC-Standard
 * (ABCN 2.1, abcjs):
 *   - Ganzzahl N vervielfacht die Länge: "2" → 2 (C2 = doppelt so lang,
 *     mit L:1/4 eine Halbe), "4" → 4 (C4) …
 *   - Slash-Form "/N" teilt die Länge: "/2" → 1/2 (C/2 = halb so lang,
 *     mit L:1/4 eine Achtel); der Zahl kann fehlen: "/" ≡ "/2"
 *   - Bruch-Form "N/M" (ohne führenden Slash) → N/M (C3/2 = Punktnote;
 *     deckt sich mit der Legacy-Schreibweise früherer App-Dateien).
 */
function durationMult(spec) {
  const s = String(spec).trim();
  let m = /^\/\s*(\d*)$/.exec(s); // "/N" (oder "/") → Länge / N (ABC-Standard)
  if (m) return m[1] ? 1 / Number(m[1]) : 0.5;
  m = /^(\d+)\s*\/\s*(\d+)$/.exec(s); // "N/M" → Verhältnis (Punkt/Legacy)
  if (m) return Number(m[1]) / Number(m[2]);
  m = /^(\d+)$/.exec(s); // "N" → ABC-Standard: Länge × N
  if (m) return Number(m[1]);
  return 1;
}

const round6 = (x) => Math.round(x * 1e6) / 1e6;

/**
 * Parst einen ABC-Text zu Veeh-Ereignissen.
 *
 * @param {string} text ABC-Dateiinhalt
 * @param {object} [opts]
 * @param {number|string} [opts.voice] Stimmenummer (z. B. 1); leer = erste
 *   Stimme mit Noten.
 * @param {number} [opts.shift] Manueller Versatz in Halbtönen (null = auto).
 * @returns {{ melody: object[], info: object }}
 */
export function abcToMelody(text, opts = {}) {
  const { voice = null, voice2 = null, shift = null, min = null, max = null,
    firstBar = 1, bars = null, raw = false } = opts;
  const lines = String(text).split(/\r?\n/);

  // Notentext endet an der ersten leeren Zeile (Zusatzblöcke ignorieren)
  let bodyEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '') { bodyEnd = i; break; }
  }

  // Globaler Zustand (alle Stimmen gemeinsam): Tempo-Definitionen
  const cfg = { unitBeats: 0.5, keyMap: {}, curBpb: 4, meters: [], fifths: null, tempoBpm: null };
  const title = [];
  const voices = new Map(); // id → { id, name }

  /** Stimmen-Zustand: eigener Zeitlauf, eigene Taktgrenzen, eigene Vorzeichen. */
  const makeState = (id) => ({
    id,
    events: [],
    t: 0,
    measureStart: 0,
    barBeats: [0],
    meters: [],
    accidental: {}, // "Buchstabe+Oktavmarken" → +1/-1/0, Gültigkeit bis Taktende
    factor: 1,      // Triolen-Faktor
    tiePending: false,
    repeats: [],    // Wiederholungs-Bereiche {start, end} (absolute Schläge)
    repeatStart: null, // offenes |: (Anfang des laufenden Wiederholteils)
  });
  const states = new Map(); // id → state
  const getState = (id) => {
    if (!states.has(id)) states.set(id, makeState(id));
    return states.get(id);
  };
  let currentVoice = '1';
  // Die implizite Stimme „1" (Datei ohne V:-Direktive) entsteht erst
  // lazy, wenn Notentext folgt – sonst taucht sie bei Dateien, die
  // eigene Stimmen deklarieren, als leere Phantom-Auswahl auf
  // („Stimme 1 – 0 Töne"; ihre Wahl werfen dann „keine Noten").

  // Ein Notentoken zerlegen: Vorzeichen + Buchstabe + Oktavmarken + Dauer.
  // noDuration: für Akkord-Teilnamen (Dauer steht außerhalb der Klammer);
  // end = verbrauchte Zeichenlänge (Cordename-Sequenzen abarbeiten).
  const parseNoteToken = (tok, st, noDuration = false) => {
    let i = 0;
    let alter = null;
    while (i < tok.length && '=^_'.includes(tok[i])) {
      const ch = tok[i]; i++;
      let step = ch === '=' ? 0 : (ch === '^' ? 1 : -1);
      if (tok[i] === ch) { i++; step *= 2; } // ^^ / __ / ==
      alter = step;
    }
    const letter = tok[i];
    if (!letter || !(letter in LETTER_MIDI)) return null;
    i++;
    let oct = 0;
    while (i < tok.length && (tok[i] === ',' || tok[i] === "'")) {
      oct += tok[i] === "'" ? 1 : -1; i++;
    }
    let mult = 1;
    if (!noDuration) {
      // "N" (vervielfacht, Standard), "/N" bzw. "/" (teilt, Standard) oder
      // "N/M" (Verhältnis – Punkt-/Legacy-Schreibweise)
      const dm = /^(?:\/\s*\d*|\d+(?:\s*\/\s*\d+)?)/.exec(tok.slice(i));
      if (dm) { mult = durationMult(dm[0]); i += dm[0].length; }
    }
    const key = letter + (oct > 0 ? "'".repeat(oct) : ','.repeat(-oct));
    const eff = alter !== null ? alter
      : (st.accidental[key] ?? cfg.keyMap[letter] ?? cfg.keyMap[letter.toUpperCase()] ?? 0);
    if (alter !== null) st.accidental[key] = alter;
    // Notations-Schreibweise für den Roh-Pfad (IR): Buchstabe + Oktavmarken
    // + effektives Vorzeichen. Oktavzahl wie MusicXML: Großbuchstaben C–B =
    // Oktave 4 (MIDI 60–71), Kleinbuchstaben c–b = Oktave 5 (MIDI 72–83).
    const baseOct = (letter >= 'A' && letter <= 'Z') ? 4 : 5;
    const spell = { step: letter.toLowerCase(), alter: eff, octave: baseOct + oct };
    return { midi: LETTER_MIDI[letter] + oct * 12 + eff, mult, end: i, spell };
  };

  const pushNote = (parsed, isChord, st) => {
    const beats = parsed.mult * cfg.unitBeats * st.factor;
    st.events.push([round6(st.t), parsed.midi, isChord, parsed.spell]);
    if (!isChord) st.t = round6(st.t + beats);
  };

  // Notennamen-Sequenzen ohne Leerzeichen ("ABcd" = vier Noten, "^c2def" …)
  // in Einzel-Tokens zerlegen: jeweils (Vorzeichen) Buchstabe Oktavmarken
  // Dauer. Tritt kein Buchstabe mehr auf, endet die Sequenz.
  const splitNoteRun = (tok) => {
    const out = [];
    let i = 0;
    while (i < tok.length) {
      let j = i;
      while (j < tok.length && '=^_'.includes(tok[j])) j++;
      if (j >= tok.length || !(tok[j] in LETTER_MIDI)) break;
      j++;
      while (j < tok.length && (tok[j] === ',' || tok[j] === "'")) j++;
      const dm = /^(?:\/\s*\d*|\d+(?:\s*\/\s*\d+)?)/.exec(tok.slice(j));
      if (dm) j += dm[0].length;
      out.push(tok.slice(i, j));
      i = j;
    }
    if (i < tok.length) out.push(tok.slice(i)); // Rest (sollte nicht vorkommen)
    return out;
  };

  const applyBar = (st) => {
    // Gebundener Ton über den Taktstrich: kein Auffüllen, keine Grenze –
    // der Strich wird verschluckt und der gebundene Ton läuft in den
    // nächsten Takt weiter (sein Onset zählt bis zum Ende). Das Vorzeichen-
    // Gedächtnis endet wie sonst mit dem (geschluckten) Takt.
    if (st.tiePending) {
      st.accidental = {};
      return;
    }
    // Taktende: kurzen Takt bis zur Taktlänge auffüllen (wie MusicXML)
    if (st.t < st.measureStart + cfg.curBpb - 1e-9) {
      st.events.push([round6(st.t), null, false]);
      st.t = round6(st.measureStart + cfg.curBpb);
    }
    st.t = round6(st.t);
    st.barBeats.push(st.t);
    st.measureStart = st.t;
    st.accidental = {}; // Vorzeichen-Gedächtnis endet mit dem Takt
  };

  const parseBodyLine = (line, st) => {
    // Inline-Kommentare, Dekorationen (!pp!), Verzierer (Verzierer-Graces) entfernen
    let s = line.replace(/%.*$/, '');
    s = s.replace(/![^!]*!/g, '');
    s = s.replace(/\{[^}]*\}/g, '');
    s = s.replace(/\\\s*$/, ''); // Zeilenwechsel-Marke
    // Wiederholungs-Marker zuerst markieren (|: / :| dürfen nicht in
    // Einzel-Striche zerfallen), dann Taktstriche/Wiederholungszeichen von
    // Notenwerten trennen, die direkt davor kleben ([ce]4:|] → [ce]4 : | ]):
    // sonst ginge die Dauer verloren.
    s = s.replace(/:\|/g, ' \u0001 ').replace(/\|\:/g, ' \u0002 ');
    s = s.replace(/:/g, ' : ').replace(/\|/g, ' | ');
    const tokens = s.match(/\[[^\]]*\]|[^[\s]+/g) || [];
    for (let ti = 0; ti < tokens.length; ti++) {
      const raw = tokens[ti];
      // Inline-Felder [K:..] [M:..] [L:..] – zwischen Feldbuchstabe und
      // Doppelpunkt kann Leerzeichen stehen, weil der Zeilen-Tokenizer jeden
      // ":" zu " : " expandiert (auch innerhalb der Klammern).
      if (raw.startsWith('[') && raw.endsWith(']')) {
        const inner = raw.slice(1, -1);
        const km = /^\s*[Kk]\s*:\s*(.+)$/.exec(inner);
        if (km) { cfg.keyMap = keyAlterMap(keyFifths(km[1])); cfg.fifths = keyFifths(km[1]); continue; }
        const mm = /^\s*[Mm]\s*:\s*(.+)$/.exec(inner);
        if (mm) {
          cfg.curBpb = meterBeats(mm[1]);
          const label = mm[1].trim();
          if (label && !cfg.meters.includes(label)) cfg.meters.push(label);
          if (label && !st.meters.includes(label)) st.meters.push(label);
          continue;
        }
        const lm = /^\s*[Ll]\s*:\s*(.+)$/.exec(inner);
        if (lm) { cfg.unitBeats = lengthUnitBeats(lm[1]); continue; }
        if (/^\s*[A-Za-z]\s*:/.test(inner)) continue; // unbekanntes Inline-Feld
        // Akkord: Notennamen ohne Leerzeichen direkt hintereinander
        // ([ce] = c+e, [^c_e] …); der erste Ton trägt die Dauer (auch
        // außerhalb der Klammer: [ce]2), weitere = Akkordtöne (beats 0).
        // Ein Bindungs-Suffix hinter der Dauer ([ce]2- bzw. [ce]2~) gilt
        // für den ganzen Akkord.
        let mult = null;
        let tieSuffix = false;
        const nxt = tokens[ti + 1];
        const dmatch = nxt && /^(?:\/\s*\d+|\d+(?:\s*\/\s*\d+)?)([~-]?)$/.exec(nxt);
        if (dmatch) {
          mult = durationMult(dmatch[0].replace(/[~-]$/, ''));
          tieSuffix = !!dmatch[1];
          ti++;
        }
        const onset = round6(st.t); // alle Akkordtöne teilen den Onset des ersten
        // Gebundener Akkord: der ganze Akkord ist Fortsetzung des Vorgängers
        // – kein eigener Onset, die Haltezeit wächst um seine Dauer. (Der
        // Bindungs-Suffix eines VORGÄNGERS setzt tiePending; das eigene
        // Suffix wirkt erst NACH diesem Akkord – s. unten.)
        if (st.tiePending) {
          st.tiePending = false;
          let beats = 0;
          let pos2 = 0;
          while (pos2 < inner.length && !beats) {
            const r2 = parseNoteToken(inner.slice(pos2), st, true);
            if (!r2) { pos2++; continue; }
            pos2 += r2.end;
            if (mult !== null) r2.mult *= mult;
            beats = r2.mult * cfg.unitBeats * st.factor;
          }
          st.t = round6(st.t + beats);
          continue;
        }
        let pos = 0;
        let ni = 0;
        while (pos < inner.length) {
          const r = parseNoteToken(inner.slice(pos), st, true);
          if (!r) { pos++; continue; } // Unerwartetes Zeichen überspringen
          pos += r.end; // end ist relativ zum slices-Anfang
          if (mult !== null) r.mult *= mult;
          if (ni === 0) pushNote(r, false, st);
          else st.events.push([onset, r.midi, true, r.spell]);
          ni++;
        }
        if (tieSuffix) st.tiePending = true; // [-|~] hinter der Dauer: Bindung
        continue;
      }
      // Triolen-Gruppe: (3 … ) – Faktor 2/3 für enthaltene Noten
      if (raw === '(3') { st.factor = 2 / 3; continue; }
      if (raw === ')') { st.factor = 1; continue; }
      // Wiederholungs-Marker (|: Anfang, :| Ende): schließen wie ein
      // Taktstrich und begrenzen zusätzlich den Wiederholungs-Bereich auf
      // der eigenen Zeitachse der Stimme; :| ohne vorheriges |: = Anfang
      // des Stückanfangs (start 0).
      if (raw === '\u0002') { applyBar(st); st.repeatStart = st.t; continue; }
      if (raw === '\u0001') {
        applyBar(st);
        st.repeats.push({ start: st.repeatStart ?? 0, end: st.t });
        st.repeatStart = null;
        continue;
      }
      if (raw === ':') continue;
      // Taktstriche: | || |] [: :| |1 |2 … (Endings nur als Grenze)
      if (/^\|/.test(raw) || /^:\|/.test(raw)) { applyBar(st); continue; }
      // Pausen
      // Pausen: eigener PAUSE-Event (wie MusicXML), damit die Dauer der
      // vorherigen Note nicht die Pause verschluckt
      if (/^[zZxYy]/.test(raw)) {
        if (raw[0] === 'Z') {
          st.events.push([round6(st.t), null, false]);
          st.t = round6(st.measureStart + cfg.curBpb);
          continue;
        }
        const m = /^([zZxYy])(?:\/\s*\d+|\d+(?:\s*\/\s*\d+)?|\d*)/.exec(raw);
        const mult = m ? durationMult(m[0].slice(1)) : 1;
        st.events.push([round6(st.t), null, false]);
        st.t = round6(st.t + mult * cfg.unitBeats * st.factor);
        continue;
      }
      // Bindung: gebundenen zweiten Tonfall überspringen (Zeit wächst der
      // Haltezeit des ersten Tones zu)
      if (raw === '-' || raw === '~') { st.tiePending = true; continue; }
      // Normaler Ton; Bindung kann als Suffix oder mitten im Token stehen
      // ("c2-", "c-c"): nach dem gebundenen Tonfall beginnt der nächste –
      // sein Onset entfällt, die Haltezeit des ersten Tones wächst.
      // Namen ohne Leerzeichen ("ABcd") werden vorab als Einzelnoten
      // zerlegt; die Bindung gilt nur für die Gruppen-Grenzen.
      // Vorangestelltes Vorzeichen (=^_) gehört zum Ton ("^c2" = Cis) –
      // ohne diese Option fielen solche Tokens hier still durch.
      if (/^[=^_A-Ga-g]/.test(raw) || raw.includes('-')) {
        const groups = raw.split('-');
        groups.forEach((group, gi) => {
          const runs = group ? splitNoteRun(group) : [];
          runs.forEach((part) => {
            const parsed = parseNoteToken(part, st);
            if (!parsed) return;
            if (st.tiePending) {
              // gebundener Tonfall: kein eigener Onset, seine Zeit wächst der
              // Haltezeit des vorherigen Tones zu
              st.tiePending = false;
              st.t = round6(st.t + parsed.mult * cfg.unitBeats * st.factor);
              return;
            }
            pushNote(parsed, false, st);
          });
          if (gi < groups.length - 1) st.tiePending = true;
        });
        continue;
      }
      // Übriges (Deko-Reste etc.) überlesen
    }
  };

  // --- Zeilen durchlaufen: Kopf-/Stimmdirektiven und Notentext ---
  const fieldRe = /^([A-Za-z]):\s*(.*)$/;
  for (let li = 0; li < bodyEnd; li++) {
    const trimmed = lines[li].trim();
    if (!trimmed || trimmed.startsWith('%')) continue;
    const vm = /^V:\s*(\S+)\s*(.*)$/.exec(trimmed);
    if (vm) {
      const id = vm[1];
      let name = '';
      let clef = '';
      // Stimmentitel: nm=".." (ABC-Standard) oder name=".." (MuseScore-
      // Export u. a.); sonst erstes Wort hinter der Stimmen-Id
      const nm = /(?:nm|name)\s*=\s*"([^"]*)"/.exec(vm[2]);
      if (nm) name = nm[1];
      else {
        // ABC-Felder (clef=…, octave=…, transpose=…) sind Schlüssel=Wert-
        // Paare, keine Namensteile – werden sie entfernt, bleibt das freie
        // Wort hinter den Feldern als Titel übrig (z. B. „V:RH clef=treble
        // Melodie" → Titel „Melodie"; „V:RH clef=treble" → kein Titel,
        // dafür unten die Clef merken)
        const rest = vm[2]
          .replace(/(?:nm|name)\s*=\s*"[^"]*"/, '')
          .replace(/[A-Za-z]\w*\s*=\s*[^\s]+/g, ' ')
          .trim()
          .split(/\s+/)[0];
        if (rest && !/^\d+$/.test(rest)) name = rest;
      }
      // Clef-Feld separat merken (für den freundlichen Anzeigenamen
      // „Höhe"/„Baß" im Stimmen-Dropdown und in der Info-Zeile)
      const cm = /\b(?:clef|clef_position)\s*=\s*([A-Za-z]+)/i.exec(vm[2]);
      if (cm) clef = cm[1].toLowerCase();
      // Stimme registrieren; Name aus nm=".."/name=".." oder erstem Wort
      // (auch wenn die Stimme schon existiert – z. B. doppelte V:-Zeile)
      const meta = voices.get(id) || { id, name: '', clef: '' };
      if (name) meta.name = name;
      if (clef) meta.clef = clef;
      voices.set(id, meta);
      currentVoice = id;
      getState(id);
      continue;
    }
    const fm = fieldRe.exec(trimmed);
    if (fm) {
      const key = fm[1][0].toUpperCase();
      const val = fm[2];
      if (key === 'T') title.push(val);
      else if (key === 'L') cfg.unitBeats = lengthUnitBeats(val);
      else if (key === 'M') {
        cfg.curBpb = meterBeats(val);
        const label = val.trim();
        if (label && !cfg.meters.includes(label)) cfg.meters.push(label);
      } else if (key === 'K') { cfg.keyMap = keyAlterMap(keyFifths(val)); cfg.fifths = keyFifths(val); }
      else if (key === 'Q') {
        // Tempo für den Roh-Pfad: „Q:1/4=120", „Q:C=60" oder „Q:120" –
        // die Zahl hinter "=" (sonst die erste Zahl im Feld)
        const tm = /=\s*(\d+(?:\.\d+)?)/.exec(val) || /^\s*(\d+(?:\.\d+)?)/.exec(val);
        if (tm) cfg.tempoBpm = Number(tm[1]);
      }
      // X (Referenz), R/U/W/S …: für die Melodie ohne Bedeutung
      continue;
    }
    parseBodyLine(lines[li], getState(currentVoice));
  }

  // Datei ohne jeden Notentext (nur Kopf-/Stimmdirektiven): implizite
  // Stimme „1" anlegen, damit die Meldung „keine Noten" lautet statt
  // „gibt es nicht".
  if (!states.size) getState('1');

  // Akkorde als eigene (wählbare) Stimmen: eine Stimme mit Akkorden
  // erscheint zusätzlich als Oberstimme „<id>↑“ (einfache Töne + erster
  // Akkordton) und Unterstimme „<id>↓“ (weitere Akkordtöne) – jede
  // einzeln als 1./2. Stimme wählbar. Die Unterstimme trägt die
  // Klangerdauer (isChord entfällt), damit sie allein mit echten Dauern
  // läuft; die abgeleiteten Stimmen reihen sich direkt hinter ihrer
  // Mutter-Stimme ein (Dropdown-Gruppierung je Hand).
  const derivedOf = new Map();
  for (const [id, vst] of [...states]) {
    const lower = vst.events.filter((e) => e[2]);
    if (!lower.length) continue;
    const upId = `${id}↑`;
    const loId = `${id}↓`;
    const mk = (eid, evs) => ({
      id: eid,
      events: evs,
      t: 0,
      measureStart: 0,
      barBeats: vst.barBeats, // Taktstruktur der Mutter-Stimme (gemeinsam)
      meters: vst.meters,
      accidental: {},
      factor: 1,
      tiePending: false,
      repeats: vst.repeats,
      repeatStart: null,
    });
    states.set(upId, mk(upId, vst.events.filter((e) => !e[2])));
    states.set(loId, mk(loId, lower.map((e) => [e[0], e[1], false])));
    voices.set(upId, { id: upId, name: 'Oberstimme' });
    voices.set(loId, { id: loId, name: 'Unterstimme' });
    derivedOf.set(id, [upId, loId]);
  }
  if (derivedOf.size) {
    const ordered = new Map();
    for (const [id, vst] of states) {
      ordered.set(id, vst);
      for (const kid of derivedOf.get(id) || []) ordered.set(kid, states.get(kid));
    }
    states.clear();
    for (const [id, vst] of ordered) states.set(id, vst);
  }

  // Stimme wählen: explizit oder die, deren erster Ton am frühesten
  // klingt – ein Stück beginnt dort, wo die Musik einsetzt (bei mehr-
  // mehrstimmigen Werken startet deklarierte Stimme 1 oft erst nach vielen
  // Takten Pausen; die Deklarationsreihenfolge entscheidet bei
  // Gleichstand). Nicht stimmenreichste Wahl: Basslines haben oft mehr
  // Töne als die melodische Oberstimme.
  let selId = voice !== null && voice !== undefined && voice !== '' ? String(voice) : null;
  if (selId === null) {
    let bestOnset = Infinity;
    for (const [id, vst] of states) {
      const first = vst.events.find((e) => e[1] !== null);
      if (first && first[0] < bestOnset) { bestOnset = first[0]; selId = id; }
    }
    if (selId === null) selId = currentVoice;
  }
  const st = states.get(selId);
  if (!st) {
    throw new Error(`Stimme ${selId} gibt es nicht (im Notentext: ${[...states.keys()].join(', ')})`);
  }
  if (!st.events.length) throw new Error(`Stimme ${selId}: keine Noten`);

  // --- Takt-Auswahl (gleiche Regel wie MSCZ): „Ab Takt"–„Ab Takt + Takte
  // – 1"; ohne „Takte" gilt das ganze Stück. Der Ausschnitt wird relativ
  // zu seinem ersten Takt gemessen (barBeats beginnt bei 0); Takte, die
  // die Grenze überspannen, werden an der Grenze gekappt.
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
  // Score-Modell (score.js). Pausen bleiben midi:null-Events (die Zeit-
  // achse trägt ihre Länge), Akkordtöne tragen dur=0 + chord. meta führt
  // Titel, Tonart, Taktarten und Tempo aus den Kopfzeilen.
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
    const nameOf = (id) => {
      const vm = voices.get(id);
      return (vm && vm.name) || '';
    };
    const irVoices = chosen.map(({ id, stv }, vi) => ({
      id: String(vi),
      name: nameOf(id),
      events: toEvents(stv),
    }));
    const meta = { meters: metersFromLabels(cfg.meters) };
    if (cfg.fifths !== null) meta.keyFifths = cfg.fifths;
    if (cfg.tempoBpm !== null) meta.tempoBpm = cfg.tempoBpm;
    if (title[0]) meta.title = title[0];
    const info = {
      kind: 'abc',
      note: `ABC ${title[0] ? `„${title[0]}“ • ` : ''}Stimme ${selId}`
        + (chosen.length > 1 ? ` + Stimme ${chosen[1].id}` : '')
        + (fb > 1 ? ` • Takte ${fb}–${fb + nb - 1}` : ''),
      voice: selId,
      voice2: chosen.length > 1 ? chosen[1].id : null,
      twoVoices: chosen.length > 1,
    };
    return { score: normalizeScore({ meta, voices: irVoices }), info };
  }

  // --- Zwei Stimmen auf einem Blatt (Optional, voice2): beide Stimmen
  // laufen auf einer gemeinsamen Zeitachse – jeder Eintrag trägt t =
  // absoluter Onset in Schlägen ab Ausschnitt-Anfang und voice = 0|1;
  // gleichzeitig klingende Töne teilen sich dieselbe Zeile. Der Takt-
  // Ausschnitt gilt für beide Stimmen (gemeinsame Taktstruktur).
  const voice2Id = voice2 !== null && voice2 !== undefined && voice2 !== '' ? String(voice2) : null;
  if (voice2Id && voice2Id !== selId) {
    const st2 = states.get(voice2Id);
    if (!st2) {
      throw new Error(`Stimme ${voice2Id} gibt es nicht (im Notentext: ${[...states.keys()].join(', ')})`);
    }
    if (!st2.events.length) throw new Error(`Stimme ${voice2Id}: keine Noten`);

    // Ereignisse beider Stimmen slicen und sortieren (wie einzimmig)
    const bySort = (a, b) => a[0] - b[0] || (a[1] ?? 0) - (b[1] ?? 0) || (a[2] ? 1 : 0) - (b[2] ? 1 : 0);
    const perVoice = [st, st2].map((stV) => stV.events
      .filter((e) => e[0] >= t0 - 1e-9 && e[0] < t1 - 1e-9)
      .sort(bySort));

    // Alle Töne beider Stimmen gemeinsam in den Harfen-Umfang passen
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

    // Melodie: je Stimme Onset + Dauer (Dauer = Abstand zum nächsten
    // Nicht-Akkord-Onset der eigenen Stimme). Pausen entfallen – die
    // Zeitachse trägt die Position über t, Lücken entstehen von selbst.
    const melody = [];
    let transposed = 0;
    perVoice.forEach((evs, vi) => {
      for (let i = 0; i < evs.length; i++) {
        const [tt, p, isChord] = evs[i];
        if (p === null) continue;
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
    // Wiederholungs-Bögen je Stimme (voice-Flag), Schläge relativ zum
    // Ausschnitt – der Renderer zeichnet den Bogen in dieser Stimme-Farbe.
    const repSlice = (stv) => stv.repeats
      .filter((r) => r.end > t0 + 1e-9 && r.start < t1 - 1e-9)
      .map((r) => ({
        start: round6(Math.max(r.start, t0) - t0),
        end: round6(Math.min(r.end, t1) - t0),
      }));
    const nameOf = (id) => voiceSuffix(voices.get(id));
    const info = {
      kind: 'abc',
      note: `ABC ${title[0] ? `„${title[0]}“ • ` : ''}`
        + `Stimme ${selId}${nameOf(selId)} + Stimme ${voice2Id}${nameOf(voice2Id)}`
        + (fb > 1 || sliceBars.length < fileMeasures
          ? ` • Takte ${fb}–${fb + sliceBars.length - 1}` : ''),
      voice: selId,
      voice2: voice2Id,
      twoVoices: true,
      voices: [...states.values()].map((v) => ({
        id: v.id,
        name: (voices.get(v.id) || {}).name || '',
        clef: (voices.get(v.id) || {}).clef || '',
        notes: v.events.filter((e) => e[1] !== null).length,
      })),
      totalOnsets: allPitches.length,
      // Zeit-Modus: Länge = Spanne bis zum letzten Onset+Dauer (nicht die
      // Summe beider Stimmen – die würden sich doppeln)
      totalBeats: round6(melody.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), 0)),
      measures: sliceBars.length,
      fileMeasures,
      firstBar: fb,
      barsUsed: sliceBars.length,
      meters: (st.meters.length ? st.meters : cfg.meters).slice(),
      barBeats: [0, ...sliceBars],
      repeats: [...repSlice(st).map((r) => ({ ...r, voice: 0 })),
        ...repSlice(st2).map((r) => ({ ...r, voice: 1 }))],
      range: allPitches.length ? [Math.min(...allPitches), Math.max(...allPitches)] : null,
      transposed,
      octaveShift: fit.shift,
      autoShift: fit.autoShift,
      outOfRange: melody.filter((m) => m.outOfRange).map((m) => m.outOfRange),
    };
    return { melody, info };
  }

  // --- Wie MusicXML: Dauer = Abstand zum nächsten Nicht-Akkord-Onset ---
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

  const voiceMeta = voices.get(selId) || { id: selId, name: '' };
  const meters = (st.meters.length ? st.meters : cfg.meters).slice();
  // Taktbogen des Ausschnitts, relativ zum ersten Takt des Ausschnitts
  const sliceBars = st.barBeats
    .filter((b) => b > t0 + 1e-9 && b <= t1 + 1e-9)
    .map((b) => round6(b - t0));
  // Wiederholungs-Bögen des Ausschnitts (Schläge relativ zum Ausschnitt)
  const sliceRepeats = st.repeats
    .filter((r) => r.end > t0 + 1e-9 && r.start < t1 - 1e-9)
    .map((r) => ({
      start: round6(Math.max(r.start, t0) - t0),
      end: round6(Math.min(r.end, t1) - t0),
    }));
  const info = {
    kind: 'abc',
    note: `ABC ${title[0] ? `„${title[0]}“ • ` : ''}Stimme ${selId}`
      + voiceSuffix(voiceMeta)
      + (fb > 1 || sliceBars.length < fileMeasures
        ? ` • Takte ${fb}–${fb + sliceBars.length - 1}` : ''),
    voice: selId,
    voices: [...states.values()].map((v) => ({
      id: v.id,
      // leer = kein deklarierter Stimmentitel; die Anzeige ergänzt dann
      // nur „Stimme <id>" (kein doppeltes „Stimme 1 (Stimme 1)")
      name: (voices.get(v.id) || {}).name || '',
      clef: (voices.get(v.id) || {}).clef || '',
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
    repeats: sliceRepeats,
    range: pitches.length ? [Math.min(...pitches), Math.max(...pitches)] : null,
    transposed,
    octaveShift: fit.shift,
    autoShift: fit.autoShift,
    outOfRange: melody.filter((m) => m.outOfRange).map((m) => m.outOfRange),
  };
  return { melody, info };
}