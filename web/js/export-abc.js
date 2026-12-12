/**
 * export-abc.js – ABC-Exporter für die neutrale Score-IR (score.js).
 *
 * Teil des „Dolmetschens": jedes Stimmen-Objekt der IR (voices[]) wird als
 * ABC-Stimme (V:1, V:2 …) geschrieben. Der eigene ABC-Parser (abc.js) ist
 * die Referenz für die Schreibweise – Round-Trip-Tests garantiert:
 *
 *   - L:1/4 (Einheitsnote = Viertel); Dauer-Tokens nach ABC-Standard:
 *     bloßer Buchstabe = 1 Schlag, „N" = N-fach, „/N" = durch N geteilt,
 *     „N/M" = Verhältnis (z. B. 3/2 = punktierte Viertel).
 *   - Großbuchstaben C–B = Oktave 4 (C4 = „C", B3 = „B,"),
 *     Kleinbuchstaben c–b = Oktave 5 (C5 = „c", C6 = „c'").
 *   - Vorzeichen nur wenn nötig: das Vorzeichen-Gedächtnis des Parsers
 *     (pro Takt, Schlüssel = Buchstabe + Oktavmarken, Tonart-Schema als
 *     Default) wird hier nachgestellt; nötig nur bei Abweichung.
 *   - Noten über dem Taktstrich werden zerschnitten und mit „-" gebunden
 *     (der Parser verschluckt den Taktstrich und vereinigt beide Hälften
 *     wieder zu einem Ereignis).
 *   - Akkorde: [ce] – der erste Ton trägt die Dauer, weitere = Akkordtöne;
 *     Bindung hinter der Dauer ([ce]2-) gilt für den ganzen Akkord.
 *   - Pausen: z + Dauer; Lücken im Zeitverlauf werden aufgefüllt, damit
 *     alle Stimmen dieselbe Taktstruktur haben (gleichzeitige Taktstriche).
 *   - Taktarten: M: im Kopf; Wechsel zwischen den Takten als [M:x/y] am
 *     Taktanfang. Da der Parser cfg.curBpb global über alle Stimmen teilt,
 *     setzt jede Stimme ihren Taktanfang explizit, wenn die übergebene
 *     Taktart (aus der Vorgänger-Stimme) abweicht.
 *   - Tonalität: K: nur wenn keyFifths gesetzt ist (sonst bleibt sie
 *     ungesetzt); Q:1/4=<bpm> nur wenn tempoBpm gesetzt ist.
 *
 * Rückgabe: ABC-Text (string).
 */
import { normalizeScore, measuresOf, midiToSpelling, fifthsAlterMap } from './score.js';

/** Quintenzirkel-Zahl → ABC-Name für das K:-Feld (keyFifths() kehrt um). */
const KEY_NAMES = {
  '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F',
  '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#',
};

const round6 = (x) => Math.round(x * 1e6) / 1e6;

/**
 * Schläge als Bruch n/d annähern (kettenbruchalgorithmus, Nenner ≤ maxDen).
 * Abweichungen > 1e-6 sind unvermeidlich (irkonale Dauer) – so klein wie
 * möglich; die Legende (Legacy-Bruch) nimmt jeden Zähler/Nenner an.
 */
function rationalApprox(x, maxDen = 256) {
  let v = Math.abs(x);
  let p0 = 0, q0 = 1, p1 = 1, q1 = 0;
  for (let i = 0; i < 40; i++) {
    const a = Math.floor(v);
    const p2 = a * p1 + p0;
    const q2 = a * q1 + q0;
    if (q2 > maxDen) break;
    p0 = p1; q0 = q1; p1 = p2; q1 = q2;
    const frac = v - a;
    if (frac < 1e-9) break;
    v = 1 / frac;
  }
  if (q1 === 0) return { n: Math.max(1, Math.round(x)), d: 1 };
  return { n: p1, d: q1 };
}

/**
 * Dauer-Token für L:1/4 (ABC-Standard): Ganzzahl N = N-fache Länge,
 * „/N“ = Länge / N. 1 → '' (nichts), n/d → 'n' bzw. 'n/d' (Punkt/Legacy).
 */
function durToken(beats) {
  const { n, d } = rationalApprox(beats);
  if (n === 1 && d === 1) return '';
  if (d === 1) return `${n}`;
  if (n === 1) return `/${d}`;
  return `${n}/${d}`;
}

/** Notname aus Schreibweise: Buchstabe + Oktavmarken (Parser-Schema). */
function noteName(sp) {
  const upper = sp.octave <= 4;
  const letter = upper ? String(sp.step).toUpperCase() : String(sp.step).toLowerCase();
  const marks = upper ? sp.octave - 4 : sp.octave - 5;
  return letter + (marks > 0 ? "'".repeat(marks) : ','.repeat(-marks));
}

/** Vorzeichen-Präfix: ^=+, _=−, ==natürlich; doubling bei ±2 (Parser: ^^/__). */
function accPrefix(alter) {
  if (alter > 2 || alter < -2) throw new Error(`Vorzeichen nicht darstellbar: ${alter}`);
  if (alter === 0) return '=';
  return alter > 0 ? '^'.repeat(alter) : '_'.repeat(-alter);
}

/**
 * Ereignisse einer Stimme zu Onset-Gruppen zusammenfassen:
 * [{ t, dur, main, tones }] – main = der Ton mit Dauer > 0 (trägt den
 * Onset), tones = alle Töne (Akkordtöne zuerst sortiert, main dazwischen).
 */
function groupsOf(voice) {
  const groups = [];
  for (const e of voice.events) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(e.t - last.t) < 1e-9) {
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
      : (i + 1 < groups.length ? round6(groups[i + 1].t - g.t) : 0);
  }
  return groups;
}

/**
 * Score-IR → ABC-Text.
 *
 * @param {object} score neutrale IR (siehe score.js)
 * @param {object} [opts] (reserviert)
 * @returns {string}
 */
export function exportAbc(score, opts = {}) {
  const s = normalizeScore(score);
  if (!s.voices.length) throw new Error('Score hat keine Stimmen');
  const meta = s.meta;
  const keyFifths = meta.keyFifths !== undefined && meta.keyFifths !== null ? meta.keyFifths : null;
  const keyMap = keyFifths !== null ? fifthsAlterMap(keyFifths) : {};
  const measures = measuresOf(s);
  if (!measures.length) throw new Error('Score hat keine Noten (leere Zeitleiste)');

  const lines = [];
  lines.push('X:1');
  if (meta.title) lines.push(`T:${String(meta.title).replace(/[\r\n]+/g, ' ').trim()}`);
  lines.push('L:1/4');
  const m0 = meta.meters[0];
  const label0 = `${m0.beats}/${m0.beatType}`;
  lines.push(`M:${label0}`);
  if (keyFifths !== null && KEY_NAMES[String(keyFifths)]) lines.push(`K:${KEY_NAMES[String(keyFifths)]}`);
  if (meta.tempoBpm) lines.push(`Q:1/4=${meta.tempoBpm}`);

  // Taktarten-Simulation über alle Stimmen hinweg: der Parser teilt
  // cfg.curBpb globally – eine [M:]-Angabe in Stimme 1 wirkt sich auch auf
  // das Taktmaß von Stimme 2 aus, solange diese keine eigene schreibt.
  let simLabel = label0;

  s.voices.forEach((voice, vi) => {
    const nm = voice.name ? ` nm="${String(voice.name).replace(/"/g, "'")}"` : '';
    lines.push(`V:${vi + 1}${nm}`);
    const groups = groupsOf(voice);
    let mem = {}; // Vorzeichen-Gedächtnis (endet mit jedem Takt, wie beim Parser)

    const renderTone = (tone) => {
      const sp = tone.step !== undefined && tone.octave !== undefined
        ? { step: tone.step, alter: tone.alter || 0, octave: tone.octave }
        : midiToSpelling(tone.midi, keyFifths);
      const name = noteName(sp);
      // was der Parser ohne Präfix ableiten würde (Gedächtnis → Tonart → 0)
      const inferred = mem[name] ?? keyMap[String(sp.step).toUpperCase()] ?? 0;
      let prefix = '';
      if (sp.alter !== inferred) {
        prefix = accPrefix(sp.alter);
        mem[name] = sp.alter; // Gedächtnis nur bei explizitem Präfix (Parser)
      }
      return prefix + name;
    };

    for (let mi = 0; mi < measures.length; mi++) {
      const m = measures[mi];
      const label = `${m.beats}/${m.beatType}`;
      const toks = [];
      if (label !== simLabel) toks.push(`[M:${label}]`);
      simLabel = label;
      mem = {}; // Vorzeichen-Gedächtnis endet mit dem Takt

      let cur = m.start;
      for (const g of groups) {
        if (g.t >= m.end - 1e-9) break; // jenseits dieses Taktes
        if (g.t + g.dur <= m.start + 1e-9) continue; // vorheriger Takt
        if (g.t > cur + 1e-9) { // Lücke → Pause auffüllen
          toks.push(`z${durToken(round6(Math.min(g.t, m.end) - cur))}`);
          cur = Math.min(g.t, m.end);
        }
        const end = Math.min(g.t + g.dur, m.end);
        const dur = round6(end - Math.max(g.t, cur));
        const crosses = g.t + g.dur > m.end + 1e-9; // läuft in den nächsten Takt
        if (g.main.midi === null) {
          // Pause: keine Bindung möglich – jeder Taktteil ein eigenes z
          toks.push(`z${durToken(dur)}`);
        } else {
          const tones = [g.main, ...g.tones.filter((e) => e !== g.main)];
          const rendered = tones.map(renderTone);
          if (tones.length > 1) {
            toks.push(`[${rendered.join('')}]${durToken(dur)}${crosses ? '-' : ''}`);
          } else {
            toks.push(`${rendered[0]}${durToken(dur)}${crosses ? '-' : ''}`);
          }
        }
        cur = end;
      }
      if (cur < m.end - 1e-9) toks.push(`z${durToken(round6(m.end - cur))}`); // Taktende

      const isFinal = mi === measures.length - 1 && vi === s.voices.length - 1;
      lines.push(toks.join(' ') + (isFinal ? ' |]' : ' |'));
    }
  });

  return lines.join('\n') + '\n';
}