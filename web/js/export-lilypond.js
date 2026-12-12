/**
 * export-lilypond.js – LilyPond-Exporter für die neutrale Score-IR (score.js).
 *
 * Teil des „Dolmetschens": jedes IR-Stimme wird als LilyPond-Stimme
 * geschrieben (eine Stimme = `{ … }`, zwei Stimmen = `<< { … } \\ { … } >>`).
 * Der eigene LilyPond-Parser (lilypond.js) ist die Referenz – Round-Trip
 * garantiert:
 *
 *   - Absolute Lage wie echtes LilyPond: c = C3 (MIDI 48), c' = C4 (MIDI
 *     60);-markiert mit ' (Oktave höher) bzw. , (Oktave tiefer), Anzahl =
 *     wissenschaftliche Oktave − 3.
 *   - Vorzeichen-Suffixe: is (+1), es (−1), en (natürlich), wiederholbar
 *     (isis = +2). Nur wenn nötig: das Vorzeichen-Gedächtnis des Parsers
 *     (pro Takt, Schlüssel = Buchstabe + Oktave, Tonart-Schema als Default)
 *     wird nachgestellt.
 *   - Dauern: explizite Notenwerte (1–64, 4 = Viertel) × Punkte (0–2).
 *     Nicht darstellbare Dauern werden zerlegt: erst durch mehrere aneinander
 *     gebundene Noten (`~`), dann durch \tuplet a/b { … } (Faktor b/a).
 *   - Noten über dem Taktstrich: Zerschnitt + Bindung `~` (der Parser
 *     verschluckt den Taktstrich und vereinigt die Hälften wieder).
 *   - Akkorde: <c e g>4 (Dauer hinter >, gilt für alle Töne); keine
 *     punktierten Akkorde (der Tokenizer verwirft Punkte hinter der
 *     Akkorddauer).
 *   - Pausen: r + Dauer; Lücken werden aufgefüllt, alle Stimmen teilen die
 *     Taktstruktur.
 *   - Taktart: \time je Stimme am Taktanfang (und bei Wechsel) – da der
 *     Parser cfg.curBpb global teilt, setzt jede Stimme ihren Anfang
 *     explizit (keine Übertragung aus der Vorgänger-Stimme).
 *   - \key (nur wenn keyFifths gesetzt; Moll geht in der IR verloren →
 *     \major), \tempo 4 = <bpm> (nur wenn tempoBpm gesetzt; auf ganze
 *     Zahlen gerundet – der Tokenizer kennt keine Dezimalzahlen).
 *
 * Rückgabe: LilyPond-Text (string).
 */
import { normalizeScore, measuresOf, midiToSpelling, fifthsAlterMap } from './score.js';

/** Quintenzirkel-Zahl → LilyPond-Tonart-Token (Kleinbuchstabe, wie NOTE_RE
 *  ihn liest: c, g, d, a, e, b, fis, cis, f, bes, ees, aes, des, ges, ces). */
const KEY_TOKENS = {
  '-7': 'ces', '-6': 'ges', '-5': 'des', '-4': 'aes', '-3': 'ees', '-2': 'bes', '-1': 'f',
  '0': 'c', '1': 'g', '2': 'd', '3': 'a', '4': 'e', '5': 'b', '6': 'fis', '7': 'cis',
};

const round6 = (x) => Math.round(x * 1e6) / 1e6;
const EPS = 1e-6;

/** Darstellbare Dauer-Schemata: Notenwert N (4 = Viertel) × Punkte (0–2). */
const REP = [];
for (const N of [1, 2, 4, 8, 16, 32, 64]) {
  for (const dots of [0, 1, 2]) {
    REP.push({ v: (4 / N) * (2 - Math.pow(2, -dots)), N, dots });
  }
}
REP.sort((a, b) => b.v - a.v); // absteigend (greedy zuerst)

// Akkorde: nur ungepunktete Schemata – der Tokenizer verwirft Punkte
// hinter der Akkorddauer (<c e>4. → der Punkt geht verloren).
const REP_NODOTS = REP.filter((r) => r.dots === 0);

/** Exaktes Schema für Schläge d aus einer Schema-Liste finden (oder null). */
function findDirectIn(d, rep) {
  for (const r of rep) if (Math.abs(r.v - d) < EPS) return r;
  return null;
}

/**
 * Zerlegung von d in mehrere aneinander gebundene Noten (Bindung `~`).
 * Tiefensuche mit Rückfall (größterwert zuerst), Budget gegen Pathologien.
 * Rückgabe: [{ v, N, dots }, …] oder null.
 */
function tiePartsIn(d, rep) {
  let budget = 20000;
  const rec = (rem, depth) => {
    if (budget-- <= 0) return null;
    if (Math.abs(rem) < EPS) return [];
    if (rem < 0.0625 - EPS || depth > 6) return null;
    for (const r of rep) {
      if (r.v > rem + EPS) continue;
      const sub = rec(rem - r.v, depth + 1);
      if (sub) return [r, ...sub];
    }
    return null;
  };
  return rec(d, 0);
}

/**
 * Tuplet-Lösung für d: d = (4/N) · (b/a), N eine Zweierpotenz (1–64).
 * kleine a/b zuerst (aufsteigende Summe); Rückgabe { a, b, N } oder null.
 */
function tupletFor(d) {
  const POW2 = new Set([1, 2, 4, 8, 16, 32, 64]);
  for (let sum = 5; sum <= 18; sum++) {
    for (let a = 2; a <= 9; a++) {
      const b = sum - a;
      if (b < 2 || b > 9) continue;
      const N = (4 * b) / (d * a);
      const Nr = Math.round(N);
      if (Math.abs(N - Nr) < 1e-3 && POW2.has(Nr)) return { a, b, N: Nr };
    }
  }
  return null;
}

/**
 * Ereignisse einer Stimme zu Onset-Gruppen zusammenfassen (wie im
 * ABC-Exporter): [{ t, dur, main, tones }].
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
      : (i + 1 < groups.length ? round6(groups[i + 1].t - g.t) : 0);
  }
  return groups;
}

/**
 * Score-IR → LilyPond-Text.
 *
 * @param {object} score neutrale IR (siehe score.js)
 * @param {object} [opts] (reserviert)
 * @returns {string}
 */
export function exportLilypond(score, opts = {}) {
  const s = normalizeScore(score);
  if (!s.voices.length) throw new Error('Score hat keine Stimmen');
  const meta = s.meta;
  const keyFifths = meta.keyFifths !== undefined && meta.keyFifths !== null ? meta.keyFifths : null;
  const keyMap = keyFifths !== null ? fifthsAlterMap(keyFifths) : {};
  const measures = measuresOf(s);
  if (!measures.length) throw new Error('Score hat keine Noten (leere Zeitleiste)');

  const lines = [];
  lines.push('\\version "2.24.0"');
  if (meta.title) {
    lines.push(`\\header { title = "${String(meta.title).replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim()}" }`);
  }
  if (keyFifths !== null && KEY_TOKENS[String(keyFifths)]) {
    lines.push(`\\key ${KEY_TOKENS[String(keyFifths)]} \\major`);
  }
  if (meta.tempoBpm) lines.push(`\\tempo 4 = ${Math.round(meta.tempoBpm)}`);

  const twoVoices = s.voices.length > 1;
  if (twoVoices) lines.push('<<');

  s.voices.forEach((voice, vi) => {
    if (twoVoices && vi > 0) lines.push('\\\\'); // Stimmen-Separator
    lines.push('{');
    const groups = groupsOf(voice);
    let mem = {}; // Vorzeichen-Gedächtnis (endet mit jedem Takt)

    // Ein Notenkopf (Buchstabe + Vorzeichen + Oktavmarken) inkl. Gedächtnis.
    const renderHead = (tone) => {
      const sp = tone.step !== undefined && tone.octave !== undefined
        ? { step: tone.step, alter: tone.alter || 0, octave: tone.octave }
        : midiToSpelling(tone.midi, keyFifths);
      const step = String(sp.step).toLowerCase();
      const marks = sp.octave - 3;
      const markStr = marks > 0 ? "'".repeat(marks) : ','.repeat(-marks);
      const memKey = step + sp.octave; // wie der Parser: Buchstabe + Oktave
      // was der Parser ohne Suffix ableiten würde (Gedächtnis → Tonart → 0)
      const inferred = mem[memKey] ?? keyMap[step.toUpperCase()] ?? 0;
      let acc = '';
      if (sp.alter !== inferred) {
        if (sp.alter > 2 || sp.alter < -2) throw new Error(`Vorzeichen nicht darstellbar: ${sp.alter}`);
        acc = sp.alter > 0 ? 'is'.repeat(sp.alter) : 'es'.repeat(-sp.alter);
        if (sp.alter === 0) acc = 'en';
        mem[memKey] = sp.alter; // Gedächtnis nur bei explizitem Vorzeichen
      }
      return step + acc + markStr;
    };

    // Dauer-Token-Pläne für einen Taktteil. rep: erlaubte Schemata (Akkorde
    // nur ungepunktet). Noten: Bindung `~` zwischen den Teilen erlaubt;
    // Pausen: nicht – der Parser hält `~` bei Pausen nicht für sich –
    // stattdessen mehrere r-Tokens (getrennte Pause-Ereignisse).
    const plansFor = (d, isRest, isChord) => {
      const rep = isChord ? REP_NODOTS : REP;
      const direct = findDirectIn(d, rep);
      if (direct) return [{ parts: [direct], tuplet: null }];
      // Zerlegung/Bindung vor Tuplet: „r1 r2" ist schöner als
      // „\tuplet 2/3 { r2 }" – Tuplet nur, was sonst nicht geht (irkonale
      // Dauer, z. B. Terzenviertel = 1/3 Schläge).
      const tie = tiePartsIn(d, rep);
      if (tie) {
        return isRest
          ? tie.map((r) => ({ parts: [r], tuplet: null }))
          : [{ parts: tie, tuplet: null }];
      }
      const tup = tupletFor(d);
      if (tup) return [{ parts: [{ v: 4 / tup.N, N: tup.N, dots: 0 }], tuplet: tup }];
      throw new Error(`Dauer nicht darstellbar in LilyPond: ${d} Schläge`);
    };

    // Pausen-Token(s) für eine Dauer (nie gebunden; ggf. mehrere r-Tokens).
    const restToks = (d) => plansFor(d, true, false).map((plan) => {
      const r = plan.parts[0];
      return plan.tuplet
        ? `\\tuplet ${plan.tuplet.a}/${plan.tuplet.b} { r${r.N} }`
        : `r${r.N}${'.'.repeat(r.dots)}`;
    });

    // Ein Taktteil einer Note/Akkordes als Token-String (ohne Taktstrich).
    // crosses: der Ton läuft in den nächsten Takt (Bindung `~` als Suffix).
    // Jedes Teilbisende bekommt `~`, außer dem allerletzten – sonst wäre
    // die Bindungskette zwischen den Zerlegungs-Teilen unterbrochen.
    const renderNotePiece = (tones, d, crosses) => {
      const isChord = tones.length > 1;
      const plans = plansFor(d, false, isChord);
      const heads = tones.map(renderHead);
      const out = [];
      plans.forEach((plan, pi) => {
        plan.parts.forEach((r, ri) => {
          const overallLast = pi === plans.length - 1 && ri === plan.parts.length - 1;
          const tie = crosses || !overallLast ? '~' : '';
          // Akkord: Köpfe ohne eigene Dauer, die Dauer steht hinter >
          // (<d' e'>2); Einzelnote: Kopf + Dauer (c'4). Akkorde nie
          // punktiert (REP_NODOTS).
          const durStr = isChord ? `${r.N}` : `${r.N}${'.'.repeat(r.dots)}`;
          const core = isChord ? `<${heads.join(' ')}>${durStr}` : `${heads[0]}${durStr}`;
          const tok = plan.tuplet ? `\\tuplet ${plan.tuplet.a}/${plan.tuplet.b} { ${core} }` : core;
          out.push(tok + tie);
        });
      });
      return out.join(' ');
    };

    for (let mi = 0; mi < measures.length; mi++) {
      const m = measures[mi];
      const label = `${m.beats}/${m.beatType}`;
      // \time je Stimme am Taktanfang (Pflicht: cfg.curBpb ist global und
      // die Vorgänger-Stimme kann eine andere letzte Taktart hinterlassen
      // haben) und bei jedem Wechsel innerhalb der Stimme.
      const prevLabel = mi === 0 ? null : `${measures[mi - 1].beats}/${measures[mi - 1].beatType}`;
      const toks = [];
      if (prevLabel === null || label !== prevLabel) toks.push(`\\time ${label}`);
      mem = {}; // Vorzeichen-Gedächtnis endet mit dem Takt

      let cur = m.start;
      for (const g of groups) {
        if (g.t >= m.end - EPS) break; // jenseits dieses Taktes
        if (g.t + g.dur <= m.start + EPS) continue; // vorheriger Takt
        if (g.t > cur + EPS) { // Lücke → Pausen auffüllen
          toks.push(...restToks(round6(Math.min(g.t, m.end) - cur)));
          cur = Math.min(g.t, m.end);
        }
        const end = Math.min(g.t + g.dur, m.end);
        const d = round6(end - Math.max(g.t, cur));
        const crosses = g.t + g.dur > m.end + EPS;
        if (g.main.midi === null) {
          toks.push(...restToks(d));
        } else {
          const tones = [g.main, ...g.tones.filter((e) => e !== g.main)];
          toks.push(renderNotePiece(tones, d, crosses));
        }
        cur = end;
      }
      if (cur < m.end - EPS) toks.push(...restToks(round6(m.end - cur))); // Taktende
      lines.push(toks.join(' ') + ' |');
    }
    lines.push('}');
  });

  if (twoVoices) lines.push('>>');
  return lines.join('\n') + '\n';
}