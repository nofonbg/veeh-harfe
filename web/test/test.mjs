/**
 * Test: JS-Module (Konverter, SVG-Erzeugung, Druck/PDF, OMR, Profile).
 * Aufruf: cd web && node test/test.mjs
 * Läuft ohne Abhängigkeiten: keine externen Dateien, kein Python.
 * Beispielmaterial ist „Hänschen klein" (gemeinfrei) – eingebaut als
 * Notendaten (HAENSCHEN_KLEIN) und als Demo-MIDI (Konstante in app.js).
 */
import { readFileSync } from 'node:fs';
import { generateVeehSvg, HAENSCHEN_KLEIN } from '../js/veeh.js';
import { midiToMelody, fitPitchesToRange, channelInfo, suggestHands, parseOnsets } from '../js/midi.js';

// Horizontale Linie = alter Taktstrich (x1 ≠ x2 bei gleichem y): das Blatt
// hat keine Taktstriche mehr (Vorlagen-Design) – es bleiben nur vertikale
// Linien (Saitenraster, Kalibrierlinie).
const hasHorizLine = (svg) => [...svg.matchAll(/<line [^>]+/g)].some((m) => {
  const x1 = +/x1="([\d.-]+)"/.exec(m[0])[1];
  const x2 = +/x2="([\d.-]+)"/.exec(m[0])[1];
  return Math.abs(x1 - x2) > 1e-9;
});

// 1) Hänschen (gemeinfrei): Struktur-Invarianten des Standard-Kopfs
const jsSvg = generateVeehSvg('Hänschen klein, ging allein',
  'Volkslied (gemeinfrei) • C-Dur • 2/4 • für Veeh-Harfe® Standard, 25 Saiten (g – gʼʼ)',
  HAENSCHEN_KLEIN, { dyQuarter: 40, stringLines: true });
{
  const noteCount = HAENSCHEN_KLEIN.filter(([n]) => n !== 'PAUSE').length;
  const checks = [
    [jsSvg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), 'SVG-Wurzel'],
    [/ width="1100"/.test(jsSvg) && / height="\d+"/.test(jsSvg), 'Maße'],
    [jsSvg.includes('class="title"') && jsSvg.includes('Hänschen klein, ging allein'), 'Überschrift'],
    [jsSvg.includes('class="sub"') && jsSvg.includes('Volkslied (gemeinfrei)'), 'Untertitel'],
    [jsSvg.includes('Von oben nach unten spielen'), 'Spiel-Anleitung'],
    [(jsSvg.match(/class="str"/g) || []).length === 25, '25 Saiten-Labels'],
    [(jsSvg.match(/<g id="vn\d+" class="note">/g) || []).length === noteCount,
      `${noteCount} Noten-Gruppen`],
    [jsSvg.includes('<polyline points='), 'Noten-Polyline'],
    [jsSvg.includes('stroke="#c1272d" stroke-width="4"'), 'Kalibrierlinie (Balken)'],
    [jsSvg.includes('>Saite 1</text>'), 'Kalibrier-Label'],
    [!jsSvg.includes('Blatt so einlegen'), 'kein Einlege-Hinweis'],
    [!hasHorizLine(jsSvg), 'keine Taktstriche (nur vertikale Linien)'],
  ];
  let ok = true;
  for (const [pass, what] of checks) {
    if (!pass) { console.log('FAIL Hänschen-SVG:', what); ok = false; process.exitCode = 1; }
  }
  if (ok) {
    console.log(`PASS Hänschen: SVG-Struktur (Kopf, 25 Saiten, ${noteCount} Noten, Kalibrierlinie)`);
  }
}

// 1b) Minimal-Kopf (Bildschirm-Blatt der App): nur Titel + Kalibrier-Label
//     „Saite 1“ – Einlege-Hinweis und Info-Zeilen entfallen (Platz für die
//     Noten)
const minSvg = generateVeehSvg('Test-Titel', '', [{ note: 'g', beats: 1 }],
  { minimalHeader: true });
if (!minSvg.includes('Blatt so einlegen') && minSvg.includes('>Saite 1</text>')
  && !minSvg.includes('class="sub"') && !minSvg.includes('Von oben nach unten spielen')) {
  console.log('PASS Minimal-Kopf: nur Titel + Kalibrier-Label „Saite 1“');
} else {
  console.log('FAIL Minimal-Kopf: Kopfzeilen unvollständig');
  process.exitCode = 1;
}

// 1c) Noten-Glyphen: drei Formen – kurze Töne (< 0.5 Schlag) kleine
//     Gefüllte (r 10), mittlere (0.5 – < 1) normal große Gefüllte
//     (r 13,5), lange (≥ 1) Hohlkreise (r 16,5, dicke Linie, KEIN Punkt
//     in der Mitte). Punktierte Töne (1,5 × 2^k: 0.75, 1.5, 3, 6 …)
//     bekommen den Punkt rechts neben dem Kopf – der Liedtext rückt
//     entsprechend weiter rechts. Einfache Werte (2^k) und Tripolen haben
//     keinen Punkt.
{
  const svg = generateVeehSvg('Glyphen', '', [
    { note: 'g', beats: 1, lyric: 'lang' },
    { note: 'a', beats: 0.5, lyric: 'kurz' },
    { note: 'b', beats: 1.5, lyric: 'punktiert' },
    { note: 'h', beats: 2, lyric: '' },        // einfach (2^1): kein Punkt
    { note: "c'", beats: 2 / 3, lyric: '' },   // Tripel: kein Punkt
    { note: 'h', beats: 0.25, lyric: '' },     // kurze Form: kleines Gefülltes
  ], { dyQuarter: 40 });
  const groups = [...svg.matchAll(/<g id="vn(\d+)" class="note">([\s\S]*?)<\/g>/g)]
    .map((m) => ({ id: +m[1], body: m[2] }));
  const circles = (body) => [...body.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.-]+)"([^>]*)>/g)]
    .map((c) => ({ cx: +c[1], cy: +c[2], r: +c[3], attrs: c[4] }));
  const lyricX = (body) => {
    const m = /<text x="([\d.-]+)"[^>]*class="lyr"/.exec(body);
    return m ? +m[1] : null;
  };
  const [g0, g1, g2, g3, g4, g5] = groups.map((g) => g.body);
  const c0 = circles(g0), c1 = circles(g1), c2 = circles(g2), c5 = circles(g5);
  const checks = [
    [groups.length === 6, '6 Noten-Gruppen'],
    // Langer Ton: Hohlkreis r=16,5, dicke Linie 3,8 – genau EIN Kreis
    // (kein Punkt in der Mitte); Liedtext direkt dahinter (+22,5).
    [c0.length === 1 && c0[0].r === 16.5 && /fill="white"/.test(c0[0].attrs)
      && /stroke-width="3\.8"/.test(c0[0].attrs), 'langer Ton: Hohlkreis r=16,5 ohne Mittel-Punkt'],
    [lyricX(g0) === c0[0].cx + 22.5, 'Liedtext hinter langem Ton'],
    // Kurzer Ton: Gefüllter r=13,5, weiße Kontur, Linie 2,3.
    [c1.length === 1 && c1[0].r === 13.5 && /fill="black"/.test(c1[0].attrs)
      && /stroke="white"/.test(c1[0].attrs) && /stroke-width="2\.3"/.test(c1[0].attrs),
      'kurzer Ton: Gefüllter r=13,5'],
    [lyricX(g1) === c1[0].cx + 19.5, 'Liedtext hinter kurzem Ton'],
    // Punktierte Note (1,5): zweiter Kreis r=3,5 RECHTS vom Kopf (+24);
    // Liedtext wandert hinter den Punkt (+32,5).
    [c2.length === 2 && c2[1].r === 3.5 && c2[1].cx === c2[0].cx + 24
      && c2[1].cy === c2[0].cy, 'punktierte Note: Punkt rechts neben dem Kopf'],
    [lyricX(g2) === c2[0].cx + 32.5, 'Liedtext hinter punktiertem Ton'],
    // Einfacher Wert (2 Schläge) und Tripel (2/3): kein Punkt.
    [circles(g3).length === 1, '2 Schläge: kein Punkt'],
    [circles(g4).length === 1, 'Tripel 2/3: kein Punkt'],
    // Kurze Form (< 0.5 Schlag): kleines Gefülltes r=10, Linie 1,8.
    [c5.length === 1 && c5[0].r === 10 && /fill="black"/.test(c5[0].attrs)
      && /stroke-width="1\.8"/.test(c5[0].attrs), 'kurzer Ton: kleines Gefülltes r=10'],
  ];
  let ok = true;
  for (const [pass, what] of checks) {
    if (!pass) { console.log('FAIL Glyphen:', what); ok = false; process.exitCode = 1; }
  }
  if (ok) console.log('PASS Glyphen: drei Formen (klein/mittler/Hohl), Punkt nur bei punktierten Tönen (rechts)');
}

// 1c2) Kopf-Überlappung: zwei Töne gleicher Saite im engen Abstand
//      überschneiden sich (dy 20 < Ø 27 der mittleren Köpfe); der
//      gemeinsame Seiten-Faktor verkleinert beide Köpfe, bis 0,11 Luft
//      bleibt (rundungssicher → r 9,9 statt exakter Berührung bei 10),
//      Linie skaliert mit. Weite Abstände bleiben in der Grundgröße.
{
  const close = generateVeehSvg('Überlapp', '', [
    { note: 'g', beats: 0.5 }, { note: 'g', beats: 0.5 },
  ], { dyQuarter: 40 });
  const rs = [...close.matchAll(/<circle cx="[\d.-]+" cy="[\d.-]+" r="([\d.-]+)"[^>]*fill="black"/g)]
    .map((m) => +m[1]);
  const strokes = [...close.matchAll(/<circle cx="[\d.-]+" cy="[\d.-]+" r="([\d.-]+)"[^>]*stroke-width="([\d.-]+)"/g)]
    .map((m) => +m[2]);
  const wide = generateVeehSvg('Weit', '', [
    { note: 'g', beats: 1 }, { note: 'g', beats: 4 },
  ], { dyQuarter: 40 });
  const wrs = [...wide.matchAll(/<circle cx="[\d.-]+" cy="[\d.-]+" r="([\d.-]+)"[^>]*fill="white"/g)]
    .map((m) => +m[1]);
  const checks = [
    [rs.length === 2 && rs[0] === 9.9 && rs[1] === 9.9, 'enge Töne: Köpfe verkleinert mit 0,11 Luft (r=9,9)'],
    [strokes.length === 2 && Math.abs(strokes[0] - 1.7) < 0.05, 'Linienstärke skaliert mit der Verkleinerung'],
    [wrs.length === 2 && wrs[0] === 16.5 && wrs[1] === 16.5, 'weite Abstände: Grundgröße r=16,5'],
  ];
  let ok = true;
  for (const [pass, what] of checks) {
    if (!pass) { console.log('FAIL Überlappung:', what, JSON.stringify({ rs, strokes, wrs })); ok = false; process.exitCode = 1; }
  }
  if (ok) console.log('PASS Überlappung: Köpfe schrumpfen mit Luft-Puffer, weite Abstände unverändert');
}

// 1d) Blatt-Bearbeitung – Overlays werden ins SVG gerendert: Textblöcke
//     als <text data-ov="text:…"> (je Zeile ein tspan mit ABSOLUTEM y –
//     Leerzeilen bleiben so als Abstand erhalten), Linien als
//     polyline mit data-ov="line:…"; Geister-Linie (laufende Zeichnung)
//     gestrichelt. Der PDF-Export rasterisiert die SVG-Seiten → Overlays
//     landen automatisch im PDF. Ohne Option: keine Overlay-Elemente.
{
  const base = [{ note: 'g', beats: 1 }];
  const svg = generateVeehSvg('Ov', '', base, {
    overlays: {
      texts: [{ id: 'ov1', x: 120, y: 300, lines: ['beim 1. Mal', '', 'II.'] }],
      lines: [
        { id: 'ov2', points: [[60, 40], [60, 80], [84, 80]] },
        { id: 'ov3', points: [[10, 10], [20, 20]], ghost: true },
      ],
    },
  });
  const checks = [
    [svg.includes('data-ov="text:ov1"') && svg.includes('class="ovtext"'), 'Text-Overlay'],
    [svg.includes('>beim 1. Mal</tspan>') && svg.includes('>II.</tspan>'), 'Textzeilen als tspans'],
    [svg.includes('<tspan x="120" y="322"></tspan>'), 'Leerzeile mit absoltem y'],
    [svg.includes('<tspan x="120" y="344">II.</tspan>'), 'Zeile nach Leerzeile versetzt'],
    [svg.includes('points="60,40 60,80 84,80"') && svg.includes('data-ov="line:ov2"'), 'Linien-Overlay'],
    [svg.includes('data-ov="line:ov3"') && svg.includes('stroke-dasharray="8,6"'), 'Geister-Linie gestrichelt'],
    [!generateVeehSvg('Ohne', '', base).includes('data-ov'), 'ohne Option: keine Overlays'],
  ];
  let ok = true;
  for (const [pass, what] of checks) {
    if (!pass) { console.log('FAIL Overlays:', what); ok = false; process.exitCode = 1; }
  }
  if (ok) console.log('PASS Overlays: Textblöcke (inkl. Leerzeilen) + Linien im SVG (data-ov, Ghost gestrichelt)');
}

// 2) MIDI: Demo „Hänschen klein" (Base64-Konstante aus app.js – gleiche
//    Quelle wie das eingebettete Beispiel) → Melodie + Takt-Info
const appSrc = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const haenschenB64 = /HAENSCHEN_MIDI_B64\s*=\s*\n?\s*'([A-Za-z0-9+/=]+)'/.exec(appSrc)[1];
const midBytes = Buffer.from(haenschenB64, 'base64');
const ab = midBytes.buffer.slice(midBytes.byteOffset, midBytes.byteOffset + midBytes.byteLength);
const { melody, info } = midiToMelody(ab, { bars: 8, channel: 0, beatsPerBar: 4 });
console.log(`INFO MIDI: ${info.totalOnsets} Onsets, ${melody.length} Ereignisse, `
  + `${info.totalBeats} Schläge, ${info.transposed} transponiert`);
// 8 Takte × 4/4 = 32 Schläge: die Demo-MIDI hält die Pausen von
// HAENSCHEN_KLEIN als Zeitlücken frei (keine Event-Spuren); midiToMelody
// misst die Dauer je Note bis zum nächsten Onset und schlägt die Lücke
// der vorherigen Note zu (monophone Melodie ohne Pausen-Erkennung).
const wantMel = [];
for (const [n, b] of HAENSCHEN_KLEIN) {
  if (n === 'PAUSE') { wantMel[wantMel.length - 1][1] += b; continue; }
  wantMel.push([n, b]);
}
const gotMel = melody.map((m) => [m.note, m.beats]);
if (JSON.stringify(gotMel) !== JSON.stringify(wantMel)
  || Math.abs(info.totalBeats - 32) > 1e-9) {
  console.log('FAIL MIDI: Melodie ≠ Hänschen (mit Pausen-Zuschlag) oder Schläge ≠ 32');
  process.exitCode = 1;
} else {
  console.log('PASS MIDI: Hänschen-Melodie (Pausen als Zeitlücken) + 32 Schläge (8 Takte 4/4)');
}
// Alle Töne müssen gültige Veeh-Namen sein
import { NOTE_TO_STRING_25 } from '../js/veeh.js';
const bad = melody.filter((m) => m.note !== 'PAUSE' && !(m.note in NOTE_TO_STRING_25));
if (bad.length) { console.log('FAIL MIDI: ungültige Töne', bad.slice(0, 3)); process.exitCode = 1; }
else console.log('PASS MIDI: alle Töne gültig');

// 3b) MIDI Zwei-Stimmen-Modus (rechte + linke Hand): zwei Kanäle auf
//     gemeinsamer Zeitachse (t = Onset in Schlägen, voice = 0|1). Eigene
//     Mini-MIDI mit 2 Kanälen, da die Demo „Hänschen" nur einen Kanal hat.
{
  const vlq = (n) => { const b = [n & 127]; n >>= 7; while (n) { b.unshift((n & 127) | 128); n >>= 7; } return Buffer.from(b); };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
  const DIV = 480; // Ticks pro Viertel
  // Kanal 0 (Melodie): Viertel auf Ticks 0/480/960/1440; Kanal 1 (Bass):
  // Halbe auf Ticks 0/960. Ein Track, beide Kanäle.
  const ev = [];
  [[0, 67], [480, 69], [960, 71], [1440, 72]].forEach(([t, p]) => {
    ev.push([t, Buffer.from([0x90, p, 90])], [t + 480, Buffer.from([0x80, p, 0])]);
  });
  [[0, 48], [960, 43]].forEach(([t, p]) => {
    ev.push([t, Buffer.from([0x91, p, 90])], [t + 960, Buffer.from([0x81, p, 0])]);
  });
  ev.sort((a, b) => a[0] - b[0]);
  let body = Buffer.alloc(0), last = 0;
  for (const [tt, d] of ev) { body = Buffer.concat([body, vlq(tt - last), d]); last = tt; }
  body = Buffer.concat([body, vlq(0), Buffer.from([0xFF, 0x2F, 0x00])]);
  const trk = Buffer.concat([Buffer.from('MTrk'), u32(body.length), body]);
  const hdr = Buffer.concat([Buffer.from('MThd'), u32(6), u16(1), u16(1), u16(DIV)]);
  const mb = Buffer.concat([hdr, trk]);
  const ab2 = mb.buffer.slice(mb.byteOffset, mb.byteOffset + mb.byteLength);

  let ok = true;
  const fail = (msg) => { console.log('FAIL MIDI Zwei-Stimmen:', msg); ok = false; process.exitCode = 1; };

  // channelInfo: Tonumfang (min/max/avg) pro Kanal
  const chans = channelInfo(parseOnsets(ab2).ons);
  if (chans.length !== 2 || chans[0].channel !== 0 || chans[0].notes !== 4
    || chans[0].min !== 67 || chans[0].max !== 72
    || chans[1].channel !== 1 || chans[1].notes !== 2 || chans[1].min !== 43 || chans[1].max !== 48) {
    fail('channelInfo min/max/notes ' + JSON.stringify(chans));
  } else if (!(chans[0].avg > chans[1].avg)) {
    fail('channelInfo avg-Reihenfolge');
  } else {
    console.log('PASS MIDI: channelInfo liefert Tonumfang je Kanal');
  }

  // suggestHands: höchste Lage = Melodie, niedrigste = Begleitung
  const sug = suggestHands(chans);
  if (sug.melody !== 0 || sug.bass !== 1) fail('suggestHands ' + JSON.stringify(sug));
  else console.log('PASS MIDI: suggestHands (Melodie=höchste Lage, Begleitung=niedrigste)');

  // Zwei-Stimmen-Modus: Kanal 0 + Kanal 1, 2 Takte 4/4
  const r = midiToMelody(ab2, { bars: 2, channel: 0, channel2: 1, beatsPerBar: 4 });
  if (!r.info.twoVoices || r.info.voice !== 0 || r.info.voice2 !== 1) fail('info.twoVoices/voice/voice2');
  // Zeit-Modus: jeder Eintrag trägt t + voice; Reihenfolge (t, voice)
  const pairs = r.melody.map((m) => `${m.voice}:${m.t}`);
  const want = ['0:0', '0:1', '0:2', '0:3', '1:0', '1:2'];
  if (JSON.stringify([...pairs].sort()) !== JSON.stringify([...want].sort())) {
    fail('Onset/voice-Paare ' + JSON.stringify(pairs));
  }
  let sortedOk = true;
  for (let i = 1; i < r.melody.length; i++) {
    const a = r.melody[i - 1], b = r.melody[i];
    if (b.t < a.t || (b.t === a.t && b.voice < a.voice)) sortedOk = false;
  }
  if (!sortedOk) fail('Melodie nicht nach (t, voice) sortiert');
  // gleichzeitig klingend: bei t=0 beide Stimmen
  if (!r.melody.some((m) => m.t === 0 && m.voice === 0) || !r.melody.some((m) => m.t === 0 && m.voice === 1)) {
    fail('t=0 nicht in beiden Stimmen');
  }
  // alle Töne gültig (oder PAUSE)
  const bad2 = r.melody.filter((m) => m.note !== 'PAUSE' && !(m.note in NOTE_TO_STRING_25));
  if (bad2.length) fail('ungültige Töne ' + JSON.stringify(bad2.slice(0, 3)));
  if (!(r.info.totalBeats > 0)) fail('totalBeats ' + r.info.totalBeats);
  if (ok) {
    console.log(`PASS MIDI Zwei-Stimmen: Zeitachse t+voice, ${r.melody.length} Anschläge, `
      + `beide Stimmen bei t=0, totalBeats=${r.info.totalBeats}`);
  }

  // Zwei-Stimmen-Melodie rendert (Nachrichten-Pipeline akzeptiert Zeit-Modus)
  try {
    const svg = generateVeehSvg('Zwei-Stimmen-Test', '', r.melody, { dyQuarter: 40 });
    if (!svg.startsWith('<svg') || !svg.includes('polyline')) fail('SVG-Render Zwei-Stimmen');
    else console.log('PASS MIDI Zwei-Stimmen: SVG-Render (gemeinsame Zeitachse)');
  } catch (e) { fail('SVG-Render warf: ' + e.message); }

  // Einzel-Stimme (nur Kanal 0) bleibt kumulativ – kein t-Feld
  const r1 = midiToMelody(ab2, { bars: 2, channel: 0, beatsPerBar: 4 });
  if (r1.melody.some((m) => m.t !== undefined && m.t !== null)) fail('Einzel-Stimme trägt t (sollte kumulativ sein)');
  else if (r1.melody.length !== 4) fail('Einzel-Stimme Anschlag-Zahl ' + r1.melody.length);
  else console.log('PASS MIDI: Einzel-Stimme bleibt kumulativ (kein t)');

  // channel2 === channel → keine Zwei-Stimmen (eine Stimme)
  const rs = midiToMelody(ab2, { bars: 2, channel: 0, channel2: 0, beatsPerBar: 4 });
  if (rs.info.twoVoices) fail('channel2===channel sollte Einzel-Stimme sein');
  else console.log('PASS MIDI: gleicher Kanal für beide Hände → Einzel-Stimme');

  // Roh-Modus (Dolmetscher-IR): kein Harfen-Fit, keine Veeh-Namen.
  // Einzel-Kanal: 4 Viertel 67/69/71/72. Die ersten drei behalten Dauer 1;
  // der letzte Ton wird wie im Veeh-Pfad bis zum Ausschnitt-Ende geschlossen
  // (2 Takte × 4 Schläge = 8 Schläge → letzte Note bei t=3 erhält Dur 5).
  const rr1 = midiToMelody(ab2, { bars: 2, channel: 0, beatsPerBar: 4, raw: true });
  const v0 = rr1.score.voices[0].events;
  if (rr1.score.voices.length !== 1 || v0.length !== 4
    || v0.map((e) => e.midi).join(',') !== '67,69,71,72'
    || v0.slice(0, 3).some((e) => e.dur !== 1)
    || v0[3].dur !== 5
    || JSON.stringify(rr1.score.meta.meters) !== JSON.stringify([{ beats: 4, beatType: 4 }])) {
    fail('MIDI raw Einzel-Kanal ' + JSON.stringify(v0));
  } else {
    console.log('PASS MIDI raw: Einzel-Kanal → IR (4 Töne, kein Fit, Default 4/4, letzte Note bis Taktende)');
  }
  // Zwei Kanäle: zwei IR-Stimmen (Kanal 0 = 4 Töne, Kanal 1 = 2 Töne).
  const rr2 = midiToMelody(ab2, { bars: 2, channel: 0, channel2: 1, beatsPerBar: 4, raw: true });
  const iv = rr2.score.voices;
  if (iv.length !== 2 || iv[0].events.length !== 4 || iv[1].events.length !== 2
    || iv[1].events.map((e) => e.midi).join(',') !== '48,43') {
    fail('MIDI raw Zwei-Kanal ' + JSON.stringify(iv.map((v) => v.events.length)));
  } else {
    console.log('PASS MIDI raw: zwei Kanäle → zwei IR-Stimmen (4 + 2 Töne)');
  }
}

// 4) Player: reine Funktionen (ohne Web Audio)
import { noteToMidi, midiToFreq, planPlayback } from '../js/player.js';
// deutsche Notation (klein): b = B♭ (58), h = B natur (59)
if (noteToMidi('g') !== 55 || noteToMidi("g''") !== 79 || noteToMidi('PAUSE') !== null
  || noteToMidi('b') !== 58 || noteToMidi('h') !== 59 || noteToMidi("h'") !== 71
  || noteToMidi('Eb\'') !== 63) {
  console.log('FAIL Player: noteToMidi falsch'); process.exitCode = 1;
} else console.log('PASS Player: noteToMidi (g=55, b=58, h=59, hʼ=71, Ebʼ=63, gʼʼ=79, PAUSE=null)');
const plan = planPlayback([
  { note: 'g', beats: 0.5 }, { note: 'b', beats: 0 }, { note: 'PAUSE', beats: 1 },
  { note: "d'", beats: 1 },
]);
const okPlan = plan.events.length === 3
  && plan.events[0].t === 0 && plan.events[0].midi === 55
  && plan.events[1].t === 0.5 && plan.events[1].midi === 58 && plan.events[1].index === 1
  && plan.events[2].t === 1.5 && plan.events[2].index === 3
  && plan.totalBeats === 2.5;
if (!okPlan) { console.log('FAIL Player: planPlayback', JSON.stringify(plan)); process.exitCode = 1; }
else console.log('PASS Player: planPlayback (Akkord beats=0, PAUSE-Zeitversatz, Indizes)');
if (Math.abs(midiToFreq(69) - 440) > 1e-9) { console.log('FAIL Player: midiToFreq'); process.exitCode = 1; }
else console.log('PASS Player: midiToFreq (A4=440 Hz)');

// 5) Mehrseiten: splitMelody + A4-Kompression
import { splitMelody } from '../js/veeh.js';
{
  // 30 Takte 4/4 à 8 Achtel = 120 Schläge (Nutzer-Fall)
  const seq = ["g'", 'a', 'b', 'h', "c'", "d'", "e'", "f'"];
  const long = [];
  for (let bar = 0; bar < 30; bar++)
    for (let i = 0; i < 8; i++) long.push({ note: seq[(bar + i) % 8], beats: 0.5, lyric: '' });
  const total = long.reduce((s, m) => s + m.beats, 0);
  const parts = splitMelody(long, 4);
  const sumEvents = parts.reduce((s, p) => s + p.events.length, 0);
  const sumBeats = parts.reduce((s, p) => s + p.events.reduce((a, m) => a + m.beats, 0), 0);
  const okSplit = parts.length === 4 && sumEvents === long.length && Math.abs(sumBeats - total) < 1e-9;
  if (okSplit) console.log('PASS splitMelody: 4 Seiten, keine Notizen verloren/doppelt');
  else { console.log('FAIL splitMelody', parts.length, sumEvents, sumBeats); process.exitCode = 1; }
  // Seitenanfang darf nie mit Akkordton (beats=0) starten
  const startsOk = parts.every((p, k) => k === 0 || p.events[0].beats > 0);
  if (startsOk) console.log('PASS splitMelody: kein Akkordton am Seitenanfang');
  else { console.log('FAIL splitMelody: Akkordton am Seitenanfang'); process.exitCode = 1; }
  // Akkorde bleiben komplett zusammen (Test mit Akkordmixturen)
  const chords = [];
  for (let i = 0; i < 40; i++) {
    chords.push({ note: 'g', beats: 1, lyric: '' });
    chords.push({ note: 'b', beats: 0, lyric: '' }); // Akkordton
    chords.push({ note: "d'", beats: 1, lyric: '' });
  }
  const cParts = splitMelody(chords, 3);
  const chordOk = cParts.every((p) => p.events.every((m, j) => j === 0 || m.beats > 0 || p.events[j - 1].beats > 0));
  if (chordOk) console.log('PASS splitMelody: Akkorde bleiben zusammen');
  else { console.log('FAIL splitMelody: Akkord zerrissen'); process.exitCode = 1; }
  // Eine Seite = 1 Seite (ungeteilt)
  const one = splitMelody(long, 1);
  if (one.length === 1 && one[0].events.length === long.length) console.log('PASS splitMelody: pages=1 unverändert');
  else { console.log('FAIL splitMelody: pages=1'); process.exitCode = 1; }
}
{
  // A4: 30 Takte (120 Schläge) bleiben innerhalb der Zielhöhe – im Blatt-
  // Geometrie der App (Minimal-Kopf top 96, Fuß-Label 40 → avail 1420)
  // fasst 120 × minDy 9,9 = 1188 noch mit Reserve auf eine Seite.
  const A4 = Math.round(1100 * 297 / 210);
  const seq = ["g'", 'a', 'b', 'h', "c'", "d'", "e'", "f'"];
  const long = [];
  for (let bar = 0; bar < 30; bar++)
    for (let i = 0; i < 8; i++) long.push({ note: seq[(bar + i) % 8], beats: 0.5, lyric: '' });
  const svg = generateVeehSvg('30-Takt-Test', 'Test', long,
    { dyQuarter: 30, fitHeight: A4, pagePad: 160, minimalHeader: true });
  const h = +svg.match(/height="(\d+)"/)[1];
  if (h <= A4) console.log(`PASS A4: Höhe ${h} ≤ ${A4}`);
  else { console.log('FAIL A4: zu hoch', h); process.exitCode = 1; }
  const short = generateVeehSvg('Kurz', '', [{ note: 'g', beats: 1 }, { note: "g'", beats: 1 }],
    { dyQuarter: 30, fitHeight: A4 });
  if (short.includes('r="16.5"')) console.log('PASS A4: kurzer Song unkomprimiert');
  else { console.log('FAIL A4: kurz komprimiert'); process.exitCode = 1; }
}
{
  // Physische Untergrenze minDy = 9,9 (Ø der 1,5-fachen langen Notenköpfe
  // bei Notengröße 0,3): ein Stück, dessen dyFit zwischen 9,9 und 12
  // (0,3 × dyQuarter 40) liegt, muss auf EINE Seite passen – Köpfe in
  // minimaler Größe berühren sich gerade, kein Überlauf. app.js leitet
  // daraus die minimal nötige Seitenzahl ab (minPages).
  const A4 = Math.round(1100 * 297 / 210); // 1556 (wie oben)
  const dense = Array.from({ length: 105 }, (_, i) =>
    ({ note: i % 2 ? "g'" : 'g', beats: 1, lyric: '' }));
  // avail = 1556 − 230 (top) − 160 (bottomPad) = 1166 → dyFit = 11,1 ∈ (9,9; 12)
  const svg = generateVeehSvg('Dicht-Test', '', dense, { dyQuarter: 40, fitHeight: A4 });
  const h = +svg.match(/height="(\d+)"/)[1];
  if (h <= A4) console.log(`PASS minDy: 105 Schläge passen auf eine A4-Seite (Höhe ${h} ≤ ${A4})`);
  else { console.log('FAIL minDy: Überlauf auf einer Seite', h); process.exitCode = 1; }
  const rFloor = +(16.5 * 0.3).toFixed(1); // Kopf-Radius bei Größen-Untergrenze 0,3
  if (svg.includes(`r="${rFloor}"`)) console.log(`PASS minDy: Notenköpfe in minimaler Größe (r=${rFloor})`);
  else { console.log('FAIL minDy: Notenköpfe nicht minimal'); process.exitCode = 1; }
}

// 6) Dateityp-Erkennung (Magic Bytes + Endung)
import { detectKind } from '../js/filekind.js';
{
  const bytes = (...bs) => Uint8Array.from(bs).buffer;
  const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a); // volle PNG-Signatur
  const jpg = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0);
  const pdf = Uint8Array.from([...Buffer.from('%PDF-1.7'), 0, 0, 0]).buffer;
  const mthd = Uint8Array.from([...Buffer.from('MThd'), 0, 0, 0, 6]).buffer;
  // Text → echter ArrayBuffer (Buffer.from(...).buffer hat Pool-Offset!)
  const txt = (s) => { const b = new TextEncoder().encode(s); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  const cases = [
    ['veeh1.png', png, '', 'image'],
    ['photo.JPG', jpg, '', 'image'],           // Großschreibung Endung
    ['score.pdf', pdf, '', 'pdf'],
    ['song.mid', mthd, '', 'midi'],
    ['falsch.bin', png, '', 'image'],           // Magic Byte schlägt Endung
    ['unbekannt.xyz', bytes(1, 2, 3, 4), '', 'unknown'],
    // Endung-Fallback: echte XML-Bytes (Buffer.from(...).buffer läge am
    // Pool-Offset – dann läsen wir Fremdbestandteile der Node-Pool-Zeile)
    ['note.mscx', txt('<?xml version="1.0"?>'), '', 'mscz'],
    ['bild.dat', jpg, 'image/jpeg', 'image'],   // MIME-Fallback
    // MusicXML-Erkennung (echte ArrayBuffers, kein Buffer-Pool-Offset)
    ['song.mxl', bytes(0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0), '', 'musicxml'], // ZIP + Endung
    ['score.mscz', bytes(0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0), '', 'mscz'],   // ZIP + Endung
    ['partitur.musicxml', txt('<score-partwise version="4.0"><part/></score-partwise>'), '', 'musicxml'],
    ['alt.xml', txt('<Score><VirtualPlayback/></Score>'), '', 'mscz'], // <Score>-Wurzel schlägt Endung
    ['leer.musicxml', bytes(1, 2, 3, 4), '', 'musicxml'], // Endung-Fallback
    // ABC-Erkennung (Inhalt: Kopf-Feld X: eindeutig; Endung als Fallback)
    ['studie.abc', txt('X:1\nT:Test\nK:C\nC D |\n'), '', 'abc'],
    ['notizen.txt', txt('X:1\nK:C\nC D |\n'), '', 'abc'], // Inhalt schlägt Endung
    ['alt.abh', txt('hello world'), '', 'abc'],           // Endung-Fallback
    // LilyPond-Erkennung (Inhalt: \version-\header-\relative; Endung Fallback)
    ['weise.ly', txt('\\version "2.24.0"\n{ c4 d e f | }\n'), '', 'lilypond'],
    ['notizen.txt', txt('% Kommentar\n\\header { title = \"x\" }\n'), '', 'lilypond'], // Inhalt schlägt Endung
    ['alt.ily', txt('hello world'), '', 'lilypond'],      // Endung-Fallback
  ];
  let ok = true;
  for (const [name, buf, mime, want] of cases) {
    const got = detectKind(name, buf, mime);
    if (got !== want) { console.log(`FAIL detectKind(${name}): ${got} ≠ ${want}`); ok = false; process.exitCode = 1; }
  }
  // Echte MIDI-Datei: Demo „Hänschen klein" (Magic Bytes MThd…)
  if (detectKind('x.mid', ab.slice(0, 8)) !== 'midi') {
    console.log('FAIL detectKind: echte MIDI-Datei'); ok = false; process.exitCode = 1;
  }
  if (ok) console.log('PASS detectKind: Magic Bytes + Endung + MIME');
}

// 6b) MuseScore-Text-Pfad: .mscx ist reines XML (kein ZIP) und muss ohne
//     ZIP-Zugriff dekodiert und durchgerechnet werden; echte .mscz bleiben
//     ZIP-pflichtig (Fake-ZIP ohne EOCD wirft weiterhin einen Fehler).
import { readMscx, msczToMelody, parseScoreInfo } from '../js/mscz.js';
{
  const mscx = `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.00">
  <Score>
    <Staff id="1">
      <Measure>
        <voice>
          <TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig>
          <Chord><durationType>quarter</durationType><Note><pitch>60</pitch></Note></Chord>
          <Chord><durationType>quarter</durationType><Note><pitch>62</pitch></Note></Chord>
        </voice>
      </Measure>
    </Staff>
  </Score>
</museScore>`;
  const enc = new TextEncoder().encode(mscx);
  const buf = enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength);
  const fail = (w) => { console.log(`FAIL mscz-Text: ${w}`); process.exitCode = 1; };
  let ok = true;
  const text = await readMscx(buf);
  if (text !== mscx) { fail('readMscx dekodiert .mscx-Text nicht 1:1'); ok = false; }
  const info = parseScoreInfo(text);
  if (JSON.stringify(info.notesPerStaff) !== JSON.stringify([2])) {
    fail(`parseScoreInfo notesPerStaff = ${JSON.stringify(info.notesPerStaff)}`); ok = false;
  }
  const { melody } = await msczToMelody(buf, { staff: 1, bars: 1, min: 40, max: 90 });
  const events = melody.filter((e) => e.note !== 'PAUSE').length;
  if (events !== 2) { fail(`msczToMelody Events = ${events}`); ok = false; }
  // Fake-ZIP (nur PK-Signatur, kein EOCD): ZIP-Pfad muss weiterhin laufen
  let threw = '';
  try {
    await readMscx(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]).buffer);
  } catch (e) { threw = e.message; }
  if (!threw.includes('kein ZIP')) { fail(`Fake-ZIP-Fehler = „${threw}“`); ok = false; }
  if (ok) console.log('PASS mscz: .mscx-Text-Pfad (readMscx/parseScoreInfo/msczToMelody)');
}

// 7) MusicXML-Parser (score-partwise): Vorzeichen, Akkorde, Pausen, Dauer
import { readMusicXml, musicXmlToMelody, keySignatureAlter, parseMusicXmlInfo, distributeBars } from '../js/musicxml.js';
{
  // F-Dur (fifths=-1): B ohne <alter> gilt als B♭ (Notation „b")
  if (JSON.stringify(keySignatureAlter(-1)) !== JSON.stringify({ B: -1 })) {
    console.log('FAIL MusicXML: keySignatureAlter(-1)'); process.exitCode = 1;
  } else if (JSON.stringify(keySignatureAlter(2)) !== JSON.stringify({ F: 1, C: 1 })) {
    console.log('FAIL MusicXML: keySignatureAlter(+2)'); process.exitCode = 1;
  } else console.log('PASS MusicXML: Vorzeichen-Kreise (fifths)');

  const score = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions><key><fifths>-1</fifths></key>
        <clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><rest/><duration>2</duration></note>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration></note>
    </measure>
  </part>
</score-partwise>`;
  const info = parseMusicXmlInfo(score);
  if (info.parts !== 1 || info.measures !== 1 || info.notesPerPart[0] !== 5) {
    console.log('FAIL MusicXML: parseMusicXmlInfo', JSON.stringify(info)); process.exitCode = 1;
  } else console.log('PASS MusicXML: Struktur-Info (Parts/Takte/Noten)');

  const { melody, info: mi } = musicXmlToMelody(score, { bars: 1, beatsPerBar: 4 });
  // C-Dur-Klang: c' hält 2 Schläge (Akkord + Pause), e' = Akkordton (0),
  // B in F-Dur = B♭, Notation „b" (1), f' (1). Summe = 4 Schläge.
  const got = melody.map((m) => `${m.note}/${m.beats}`).join(' ');
  const want = "c'/2 e'/0 b'/1 f'/1";
  if (got !== want) { console.log(`FAIL MusicXML: Melodie "${got}" ≠ "${want}"`); process.exitCode = 1; }
  else console.log('PASS MusicXML: Tonhöhen (Vorzeichen), Akkord beats=0, Pause schiebt Zeit');
  if (Math.abs(mi.totalBeats - 4) > 1e-9) { console.log('FAIL MusicXML: Schläge', mi.totalBeats); process.exitCode = 1; }
  else console.log('PASS MusicXML: 4 Schläge (1 Takt 4/4)');

  // Gemischte Taktarten (3/4 + 2/4): Taktart je Takt wird geerbt und beachtet,
  // kurze Takte werden als PAUSE aufgefüllt (nicht in die letzte Noteherein)
  const mixed = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions>
        <time><beats>3</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>3</duration></note>
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration></note>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>2</duration></note>
    </measure>
    <measure number="2">
      <attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration></note>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration></note>
    </measure>
  </part>
</score-partwise>`;
  const mm = musicXmlToMelody(mixed, { bars: 2 });
  const mmGot = mm.melody.map((m) => `${m.note}/${m.beats}`).join(' ');
  // G4–D5 (67–74) liegt vollständig in 55–79 → Versatz 0 (Original-Lage
  // bleibt erhalten; erst wenn nichts passt, wird transponiert)
  const mmWant = "g'/1.5 a'/0.5 h'/1 c''/1 d''/1";
  if (mmGot !== mmWant) { console.log(`FAIL MusicXML: gemischte Taktart "${mmGot}" ≠ "${mmWant}"`); process.exitCode = 1; }
  else {
    const sum = mm.melody.reduce((s, m) => s + m.beats, 0);
    if (Math.abs(sum - 5) > 1e-9 || JSON.stringify(mm.info.meters) !== '["3/4","2/4"]'
      || JSON.stringify(mm.info.barBeats) !== '[0,3,5]') {
      console.log('FAIL MusicXML: gemischte Taktart Summe/Meter/barBeats',
        sum, JSON.stringify(mm.info.meters), JSON.stringify(mm.info.barBeats));
      process.exitCode = 1;
    } else {
      console.log('PASS MusicXML: gemischte Taktart (3/4+2/4 → 5 Schläge, Taktgrenzen [0,3,5])');
    }
  }

  // Auftakt (Auftakt-Takt als implicit="yes"/number="0", wie Audiveris und
  // MuseScore): der kurze erste Takt wird NICHT aufgefüllt – der nächste
  // Takt fließt direkt danach (keine erfundene Stille beim Abspielen).
  const pickupXml = (head) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
  <part id="P1">
    <measure ${head}>
      <attributes><divisions>2</divisions>
        <time><beats>3</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch><duration>1</duration></note>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>
    </measure>
    <measure number="1">
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration></note>
    </measure>
  </part>
</score-partwise>`;
  const pk = musicXmlToMelody(pickupXml('number="0" implicit="yes"'), { bars: 2 });
  const pkGot = pk.melody.map((m) => `${m.note}/${m.beats}`).join(' ');
  if (pkGot !== "b'/0.5 c'/0.5 d'/1 c'/1 d'/1"
    || JSON.stringify(pk.info.barBeats) !== '[0,1,4]') {
    console.log(`FAIL MusicXML: Auftakt "${pkGot}" barBeats ${JSON.stringify(pk.info.barBeats)}`);
    process.exitCode = 1;
  } else {
    console.log('PASS MusicXML: Auftakt (implicit/number=0 → ohne Pause, Taktgrenzen [0,1,4])');
  }
  // Ohne Auftakt-Markierung bleibt der kurze erste Takt aufgefüllt
  // (Bestandsverhalten: erfundene Zeit wird als Pause sichtbar)
  const pk2 = musicXmlToMelody(pickupXml('number="1"'), { bars: 2 });
  const pk2Got = pk2.melody.map((m) => `${m.note}/${m.beats}`).join(' ');
  if (pk2Got !== "b'/0.5 c'/0.5 PAUSE/2 d'/1 c'/1 d'/1"
    || JSON.stringify(pk2.info.barBeats) !== '[0,3,6]') {
    console.log(`FAIL MusicXML: kurzer Takt ohne Markierung "${pk2Got}"`);
    process.exitCode = 1;
  } else {
    console.log('PASS MusicXML: kurzer Takt ohne Auftakt-Markierung bleibt aufgefüllt');
  }

  // Transposition: Oktavung bevorzugt; passt keine Oktave, chromatisch
  // nur so weit wie nötig (nah an der besten Oktav-Lösung)
  {
    const f1 = fitPitchesToRange([60, 64, 67, 72]); // C-Dur-Akkord liegt in 55..79
    if (f1.shift !== 0 || f1.out.length) {
      console.log('FAIL Transposition: perfekte Oktave', f1.shift, f1.out); process.exitCode = 1;
    } else {
      const f2 = fitPitchesToRange([90]); // tonlos hoch → Oktave runter; bei
        // mehreren perfekten Oktaven die nächst bei 0 liegende (-12, nicht -24)
      const f3 = fitPitchesToRange([64, 70, 82]); // E4..b5: keine Oktave passt
      // beste Oktave = -12 (nur E4outside), chromatisch passend: -9..-3,
      // nächstgelegen an -12 → -9 (wie "Boxhamerisch": +3 Halbton zur Anzeige)
      if (f2.shift !== -12 || f3.shift !== -9 || f3.out.length) {
        console.log('FAIL Transposition: chromatisch', f2.shift, f3.shift, f3.out); process.exitCode = 1;
      } else {
        console.log('PASS Transposition: Oktave bevorzugt, sonst chromatisch nah an der Oktav-Lösung');
      }
    }
  }

  // Regressionsfall meins.abc (RH+LH auf einem Blatt): Spanne 27 > 25,
  // keine Lösung ohne Lücken. Früher verglich `key < best.key` Arrays als
  // Strings („100038,…" < „30004,…") und wählte -3 (10 Lücken) statt +3
  // (3 Lücken) – alle LH-Töne wurden zu unsichtbaren PAUSEn.
  {
    const rh = [69, 71, 72, 74, 72, 76, 72, 76, 74, 77, 74, 77, 72, 76];
    const lh = [57, 52, 57, 52, 50, 57, 57, 55, 53, 52];
    const f = fitPitchesToRange([...rh, ...lh]);
    if (f.shift !== 3 || f.out.length !== 3) {
      console.log('FAIL Transposition: Fewest-gaps (meins.abc)', f.shift, f.out.length); process.exitCode = 1;
    } else {
      console.log('PASS Transposition: wenige Lücken zählen (meins.abc: +3, 3 Lücken)');
    }
  }

  // Takte-Feld: Nutzerzahl wird anteilig auf OMR-Seiten verteilt (Rest = letzte Seite)
  const dist = distributeBars([8, 4, 4], 10); // 16 erkannt → 10 gewünscht
  if (JSON.stringify(dist) !== JSON.stringify([5, 3, 2])) {
    console.log('FAIL MusicXML: distributeBars', JSON.stringify(dist)); process.exitCode = 1;
  } else {
    console.log('PASS MusicXML: distributeBars anteilig (10 von 16 → [5,3,2])');
    if (distributeBars([3, 3], 5).reduce((s, n) => s + n, 0) !== 5) {
      console.log('FAIL MusicXML: distributeBars Summe'); process.exitCode = 1;
    } else if (JSON.stringify(distributeBars([2, 2], 9)) !== JSON.stringify([2, 2])) {
      console.log('FAIL MusicXML: distributeBars Deckel', JSON.stringify(distributeBars([2, 2], 9))); process.exitCode = 1;
    } else console.log('PASS MusicXML: distributeBars Summe + Deckel (nicht mehr als erkannt)');
  }

  // .mxl-Zip-Decode (ZIP mit innerer .musicxml) – nutzt zip.js wie im Browser
  {
    const { readFileSync: rf } = await import('node:fs');
    let mxlText = null;
    try {
      const raw = rf('/tmp/omr_test/Raus aus dem Herzen inC - 2stg - FJS.mxl');
      const arr = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
      mxlText = await readMusicXml(arr);
    } catch { /* Testdatei optional (Audiveris-Output) */ }
    if (mxlText) {
      const r = musicXmlToMelody(mxlText, { bars: 2, beatsPerBar: 4 });
      const first = r.melody[0];
      if (first && first.note === "f'" && r.info.events === 55) {
        console.log(`PASS MusicXML: echte .mxl (Audiveris) – ${r.info.events} Noten, Anfang f'`);
      } else { console.log('FAIL MusicXML: echte .mxl', first && first.note, r.info.events); process.exitCode = 1; }
    } else {
      console.log('INFO MusicXML: echte .mxl nicht vorhanden – übersprungen');
    }
  }
}

// 8) Druck-/PDF-Export: physikalischer Maßstab + Dokumentaufbau
import {
  MM_PER_UNIT, SPAN_UNITS, SPAN_MM, PRINT_SVG, PRINT_PAGE_MM,
  PRINT_BEATS_PER_PAGE, printPageCount, buildPrintHtml,
} from '../js/print.js';
{
  if (Math.abs(MM_PER_UNIT * SPAN_UNITS - SPAN_MM) > 1e-9 || Math.abs(SPAN_MM - 276) > 1e-9) {
    console.log('FAIL Druck: Saiten-Spanne', MM_PER_UNIT * SPAN_UNITS); process.exitCode = 1;
  } else console.log('PASS Druck: 720 Einheiten = 276 mm (24 × 11,5 mm)');
  if (PRINT_SVG.width * MM_PER_UNIT > PRINT_PAGE_MM.w) {
    console.log('FAIL Druck: SVG zu breit für A4 quer'); process.exitCode = 1;
  } else {
    console.log(`PASS Druck: SVG-Breite ${(PRINT_SVG.width * MM_PER_UNIT).toFixed(1)} mm ≤ ${PRINT_PAGE_MM.w} mm`);
  }
  if (PRINT_BEATS_PER_PAGE !== 12) { console.log('FAIL Druck: Beats/Seite', PRINT_BEATS_PER_PAGE); process.exitCode = 1; }
  else console.log('PASS Druck: 12 Schläge/Seite unkomprimiert (A4 quer)');

  // Kompakter Kopf: Höhe = top + Schläge×dy + bottomPad (exakt nachvollziehbar)
  const svg = generateVeehSvg('T', 'S',
    [{ note: 'g', beats: 1 }, { note: "g'", beats: 1 }, { note: 'a', beats: 1 }, { note: 'b', beats: 1 }],
    { ...PRINT_SVG, dyQuarter: 30 });
  const h = +svg.match(/height="(\d+)"/)[1];
  if (h === PRINT_SVG.top + 4 * 30 + PRINT_SVG.bottomPad) {
    console.log('PASS Druck: compactHeader/bottomPad – Höhe exakt', h);
  } else { console.log('FAIL Druck: Höhe', h); process.exitCode = 1; }
  if (svg.includes('>T1<') || hasHorizLine(svg)) {
    console.log('FAIL Druck: T-Label/Taktstrich sichtbar'); process.exitCode = 1;
  } else console.log('PASS Druck: keine T-Labels/Taktstriche (nur vertikale Linien)');

  // Dokument: Kalibrierseite + Seiten = ceil(Schläge/12), Akkorde bleiben zusammen
  const mel = [];
  for (let i = 0; i < 40; i++) mel.push({ note: ["g'", 'a', 'b', 'h'][i % 4], beats: 1, lyric: '' });
  if (printPageCount(40, 1) !== 4 || printPageCount(10, 3) !== 3) {
    console.log('FAIL Druck: printPageCount'); process.exitCode = 1;
  } else console.log('PASS Druck: printPageCount (40→4, Nutzerwahl 3 bleibt)');
  const doc = buildPrintHtml({ title: 'T', subtitle: 'S', melody: mel, pages: 1 });
  const pages = (doc.match(/class="page/g) || []).length;
  if (pages !== 5) { console.log('FAIL Druck: Seiten im Dokument', pages); process.exitCode = 1; }
  else console.log('PASS Druck: Dokument = Kalibrierseite + 4 Blattseiten');
  if (!doc.includes('100 mm') || !doc.includes('276,0 mm') || !doc.includes('@page { size: A4 landscape')) {
    console.log('FAIL Druck: Kalibrier-/Format-Inhalt fehlt'); process.exitCode = 1;
  } else console.log('PASS Druck: Lineal 100 mm + Spanne 276 mm + A4 quer');
}

// 8b) WYSIWYG-PDF-Export (jsPDF, ohne Druckdialog): A4 hoch, 1 Seite pro Anzeige-Seite
import { buildScreenPdf } from '../js/pdf.js';
{
  const { readFileSync: rf } = await import('node:fs');
  // UMD in Node 26 wird als .js i. d. R. als ESM geladen (self fehlt) →
  // bewusst als CJS ausführen (Wrapper nutzt dann exports/module).
  const src = rf(new URL('../js/vendor/jspdf.umd.min.js', import.meta.url), 'utf8');
  const mod = { exports: {} };
  new Function('exports', 'module', src).call(mod.exports, mod.exports, mod);
  globalThis.jspdf = mod.exports;
  // Fake-Rasterizer (kein Canvas in Node): 1×1-PNG als Bildplatzhalter
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const fakeRaster = async () => ({ dataUrl: PNG, wMm: 210, hMm: 297 });
  try {
    // 3 angezeigte Seiten (wie splitMelody sie liefert) → 3 PDF-Seiten
    const doc = await buildScreenPdf(['<svg/>', '<svg/>', '<svg/>'], fakeRaster);
    const bytes = Buffer.from(doc.output('arraybuffer'));
    const head = bytes.subarray(0, 5).toString('latin1');
    if (head !== '%PDF-') { console.log('FAIL PDF: Kopf', head); process.exitCode = 1; }
    else console.log('PASS PDF: gültiger PDF-Kopf (%PDF-)');
    const n = doc.internal.getNumberOfPages();
    if (n !== 3) { console.log('FAIL PDF: Seiten', n); process.exitCode = 1; }
    else console.log('PASS PDF: 1 PDF-Seite pro Anzeige-Seite (3)');
    // A4 hoch: MediaBox ≈ 595 × 842 pt
    const box = bytes.toString('latin1').match(/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
    if (box && Math.abs(+box[1] - 595.28) < 0.5 && Math.abs(+box[2] - 841.89) < 0.5) {
      console.log('PASS PDF: DIN A4 hoch (595 × 842 pt)');
    } else { console.log('FAIL PDF: MediaBox', box && box.slice(1)); process.exitCode = 1; }
  } catch (err) {
    console.log('FAIL PDF: buildScreenPdf', err.message); process.exitCode = 1;
  }
}

// 9) Browser-Minimal-OMR (synthetisches Bild: Notenköpfe auf Notensystem)
import { analyzePixels } from '../js/omr.js';
{
  function mkImage(heads, opts = {}) {
    const W = 240, H = 120;
    const dark = opts.darkBackground === true;
    const data = new Uint8ClampedArray(W * H * 4);
    const paper = dark ? 0 : 255, ink = dark ? 255 : 0;
    for (let p = 0; p < data.length; p += 4) { data[p] = data[p + 1] = data[p + 2] = paper; }
    for (const y of [20, 30, 40, 50, 60]) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4; data[i] = data[i + 1] = data[i + 2] = ink;
    }
    for (const [cx, cy] of heads) {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -6; dx <= 6; dx++) {
        if ((dx * dx) / 36 + (dy * dy) / 16 <= 1) {
          const i = ((cy + dy) * W + (cx + dx)) * 4;
          data[i] = data[i + 1] = data[i + 2] = ink;
        }
      }
    }
    return [data, W, H];
  }
  // Violinschlüssel: oberste Linie y=20 = F5. B4(y=40) → h', D5(y=30) → d'',
  // G4(y=50) → g', E5(y=25) → e'', A4(y=45) → a'
  let [data, W, H] = mkImage([[40, 40], [70, 30], [100, 50], [130, 25], [160, 45]]);
  let r = analyzePixels(data, W, H);
  const got = r.melody.map((m) => m.note);
  const want = ["h'", "d''", "g'", "e''", "a'"];
  if (JSON.stringify(got) === JSON.stringify(want) && r.melody.every((m) => m.beats === 1)) {
    console.log('PASS Minimal-OMR: Tonhöhen (Violinschlüssel) + Viertel');
  } else { console.log('FAIL Minimal-OMR Tonhöhen:', got.join(' '), 'erwartet', want.join(' ')); process.exitCode = 1; }

  // Akkord: zweiter Kopf unter erstem (gleiche x) → zweiter Ton beats=0
  [data, W, H] = mkImage([[40, 40], [40, 30], [100, 50]]);
  r = analyzePixels(data, W, H);
  if (r.melody.length === 3 && r.melody[0].beats === 1 && r.melody[1].beats === 0 && r.melody[2].beats === 1) {
    console.log('PASS Minimal-OMR: Akkord (2. Ton beats=0)');
  } else { console.log('FAIL Minimal-OMR Akkord', JSON.stringify(r.melody)); process.exitCode = 1; }

  // Balken (dicke horizontale Linie) darf keine zusätzlichen Noten liefern
  [data, W, H] = mkImage([[40, 40], [100, 40]]);
  for (let x = 40; x <= 100; x++) for (let y = 14; y <= 16; y++) {
    const i = (y * W + x) * 4; data[i] = data[i + 1] = data[i + 2] = 0;
  }
  r = analyzePixels(data, W, H);
  if (r.melody.length === 2 && r.melody.every((m) => m.note === "h'")) {
    console.log('PASS Minimal-OMR: Balken ignoriert');
  } else { console.log('FAIL Minimal-OMR Balken', r.melody.length); process.exitCode = 1; }

  // Dunkler Hintergrund wird automatisch invertiert
  [data, W, H] = mkImage([[40, 40]], { darkBackground: true });
  r = analyzePixels(data, W, H);
  if (r.melody.length === 1 && r.melody[0].note === "h'") {
    console.log('PASS Minimal-OMR: inversion (dunkler Hintergrund)');
  } else { console.log('FAIL Minimal-OMR Inversion', JSON.stringify(r.melody)); process.exitCode = 1; }

  // Leeres Bild (nur Notensystem) → Warnung statt Crash
  [data, W, H] = mkImage([]);
  r = analyzePixels(data, W, H);
  if (r.melody.length === 0 && r.warnings.length) {
    console.log('PASS Minimal-OMR: leeres System → Warnung');
  } else { console.log('FAIL Minimal-OMR leer', JSON.stringify(r)); process.exitCode = 1; }
}

// 10) Versatz-Dropdown: manueller Versatz-Override + autoShift (Mitte)
{
  // Automatik: autoShift === shift (bestimmer Wert)
  const fa = fitPitchesToRange([64, 70, 82]); // Boxhamerisch-Lage → -9
  if (fa.autoShift !== fa.shift || fa.shift !== -9) {
    console.log('FAIL Versatz: autoShift ≠ bester Versatz', fa.autoShift, fa.shift); process.exitCode = 1;
  } else console.log('PASS Versatz: autoShift = bester automatischer Versatz (-9)');

  // Manuell: Versatz wird 1:1 übernommen, autoShift bleibt der beste Wert
  const fm = fitPitchesToRange([64, 70, 82], { shift: -3 });
  const manualOk = fm.shift === -3 && fm.autoShift === -9 && fm.out.length === 0
    && JSON.stringify(fm.pitches) === JSON.stringify([61, 67, 79]);
  if (!manualOk) {
    console.log('FAIL Versatz: manueller Override', fm.shift, fm.autoShift, fm.out, fm.pitches);
    process.exitCode = 1;
  } else console.log('PASS Versatz: manueller Override (-3), autoShift bleibt -9');

  // Konverter reichen shift durch: MusicXML mit Override
  const score = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions>
        <time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration></note>
      <note><pitch><step>A</step><octave>5</octave></pitch><duration>2</duration></note>
    </measure>
  </part>
</score-partwise>`;
  // C5(72)..A5(81): beste Oktave = -12 (perfekt); manuell 0 → A5 außerhalb
  const r0 = musicXmlToMelody(score, { bars: 1, shift: 0 });
  const rAuto = musicXmlToMelody(score, { bars: 1 });
  const rM12 = musicXmlToMelody(score, { bars: 1, shift: -12 });
  if (rAuto.info.octaveShift !== -12 || rAuto.info.autoShift !== -12
    || r0.info.octaveShift !== 0 || r0.info.autoShift !== -12
    || r0.melody[1].note !== 'PAUSE' || r0.melody[1].outOfRange !== 'A5'
    || rM12.melody[1].note !== "a'" || JSON.stringify(r0.info.range) !== '[72,81]') {
    console.log('FAIL Versatz: MusicXML-Override',
      rAuto.info.octaveShift, r0.info.octaveShift, r0.info.autoShift,
      r0.melody.map((m) => m.note).join(' '), JSON.stringify(r0.info.range));
    process.exitCode = 1;
  } else {
    console.log('PASS Versatz: MusicXML mit manuellem Versatz (Override + Lücke + range-Info)');
  }

  // MIDI: range-Info (Original-Tonlage) + Override (Demo „Hänschen klein")
  const m0 = midiToMelody(ab, { bars: 8, channel: 0, beatsPerBar: 4, shift: 0 });
  const mAuto = midiToMelody(ab, { bars: 8, channel: 0, beatsPerBar: 4 });
  if (!m0.info.range || m0.info.octaveShift !== 0 || m0.info.autoShift !== mAuto.info.octaveShift
    || JSON.stringify(m0.info.range) !== '[60,67]' || m0.melody[0].note !== "g'") {
    console.log('FAIL Versatz: MIDI range/Override', JSON.stringify(m0.info.range),
      m0.info.octaveShift, m0.info.autoShift, mAuto.info.octaveShift);
    process.exitCode = 1;
  } else {
    console.log(`PASS Versatz: MIDI range (${m0.info.range.join('–')}) + Override`);
  }
}

// 9) ABC-Parser: Töne/Oktaven, Tonart-Vorzeichen, Dauern, Akkorde, Bindung,
//    Pausen, Taktarten, Stimmen-Wahl, Versatz, Fehlerfälle
import { abcToMelody, clefDisplayName } from '../js/abc.js';
{
  const s = (r) => r.melody.map((m) => `${m.note}/${m.beats}`).join(' ');
  let ok = true;

  // Grundtöne: C4–h4 groß, c–g klein; B, = h3 (59) liegt in 55–79 → Versatz 0
  const b = abcToMelody('X:1\nT:AbcTest\nL:1/4\nM:4/4\nK:C\nC D E F | G2 A2 | z B, C2 |\n');
  if (s(b) !== "c'/1 d'/1 e'/1 f'/1 g'/2 a'/2 PAUSE/1 h/1 c'/2"
    || JSON.stringify(b.info.barBeats) !== '[0,4,8,12]' || b.info.totalBeats !== 12
    || b.info.autoShift !== 0 || JSON.stringify(b.info.range) !== '[59,69]'
    || JSON.stringify(b.info.meters) !== '["4/4"]' || b.info.totalOnsets !== 8) {
    console.log('FAIL ABC: Grundtöne/Takte', s(b), JSON.stringify(b.info)); ok = false;
  } else console.log('PASS ABC: Töne, Oktaven (B, = h3), Taktgrenzen, range');

  // Tonart K:G → F gilt als F#; explizites ^c (ABC-Standard: Vorzeichen
  // direkt vor der Note) ergibt Cis – und wird als eigener Ton gelesen
  const k = abcToMelody('X:1\nL:1/4\nM:4/4\nK:G\nF G A B | c2 ^c2 |\n');
  if (s(k) !== "f#'/1 g'/1 a'/1 h'/1 c''/2 c#''/2" || JSON.stringify(k.info.range) !== '[66,73]') {
    console.log('FAIL ABC: Tonart K:G', s(k), JSON.stringify(k.info.range)); ok = false;
  } else console.log('PASS ABC: Tonart K:G (F#) + explizites Vorzeichen');

  // Bindung: gebundener Tonfall wächst der Haltezeit zu (kein eigener Onset)
  const t = abcToMelody('X:1\nL:1/4\nM:4/4\nK:C\nC2- C2 | D2 E2 | Z |\n');
  if (s(t) !== "c'/4 d'/2 e'/2 PAUSE/4" || JSON.stringify(t.info.barBeats) !== '[0,4,8,12]') {
    console.log('FAIL ABC: Bindung', s(t), JSON.stringify(t.info.barBeats)); ok = false;
  } else console.log('PASS ABC: Bindung (Haltezeit 4 Schläge bei einem Onset)');

  // Akkorde [ce]: erster Ton trägt die Dauer, weitere = beats 0
  const ch = abcToMelody('X:1\nL:1/4\nM:4/4\nK:C\n[ce]2 [df]2 | c2 c2 |\n');
  if (s(ch) !== "c''/2 e''/0 d''/2 f''/0 c''/2 c''/2" || ch.info.totalOnsets !== 6) {
    console.log('FAIL ABC: Akkorde', s(ch), ch.info.totalOnsets); ok = false;
  } else console.log('PASS ABC: Akkorde (Akkordtöne beats=0)');

  // L:1/8 + M:6/8: Achtel = 0.5 Schläge, Takt = 3 Schläge; z3 = dreifache
  // Achtelpause (1,5 Schläge) – ABC-Standard: Ganzzahl vervielfacht die Länge
  const e = abcToMelody('X:1\nL:1/8\nM:6/8\nK:C\nccc z3 |\n');
  if (s(e) !== "c''/0.5 c''/0.5 c''/0.5 PAUSE/1.5"
    || JSON.stringify(e.info.barBeats) !== '[0,3]' || e.info.totalBeats !== 3
    || JSON.stringify(e.info.meters) !== '["6/8"]') {
    console.log('FAIL ABC: L:1/8 M:6/8', s(e), JSON.stringify(e.info)); ok = false;
  } else console.log('PASS ABC: L:1/8 + M:6/8 (Achtel, 3-Schläge-Takt)');

  // Dauer-Schreibweise (ABC-Standard): Ganzzahl N vervielfacht die
  // Standardnote (G2 = 2 Schläge, G4 = 4), „/N“ teilt sie (G/2 = 0,5,
  // G/4 = 0,25), Bruchform "N/M" ist das Verhältnis (G3/2 = 1,5);
  // kurze Takte werden bis zur Taktlänge aufgefüllt (PAUSE)
  const dur = abcToMelody('X:1\nL:1/4\nM:4/4\nK:C\nG/2 G/4 G2 | G3/2 z/2 |\n');
  if (s(dur) !== "g'/0.5 g'/0.25 g'/2 PAUSE/1.25 g'/1.5 PAUSE/0.5 PAUSE/2"
    || JSON.stringify(dur.info.barBeats) !== '[0,4,8]') {
    console.log('FAIL ABC: Dauer-Schreibweise', s(dur), JSON.stringify(dur.info.barBeats)); ok = false;
  } else console.log('PASS ABC: Dauer-Schreibweise (G2=2, G/2=0,5, G3/2=1,5, Takt-Auffüllung)');

  // Ohne L:-Feld gilt der ABC-Standard-Default L:1/8 (Achtel = 0,5 Schläge)
  const noL = abcToMelody('X:1\nM:6/8\nK:C\nccc z3 |\n');
  if (s(noL) !== "c''/0.5 c''/0.5 c''/0.5 PAUSE/1.5"
    || JSON.stringify(noL.info.barBeats) !== '[0,3]') {
    console.log('FAIL ABC: L:-Default', s(noL), JSON.stringify(noL.info)); ok = false;
  } else console.log('PASS ABC: L:-Default 1/8 ohne L:-Feld');

  // Notennamen ohne Leerzeichen: "ABcd" = vier Einzelnoten
  const run = abcToMelody('X:1\nL:1/4\nM:4/4\nK:C\nABcd |\n');
  if (s(run) !== "a'/1 h'/1 c''/1 d''/1") {
    console.log('FAIL ABC: Notenlauf ohne Leerzeichen', s(run)); ok = false;
  } else console.log('PASS ABC: Notenlauf ohne Leerzeichen (ABcd)');

  // Mehrstimmige Datei inline: 4 Stimmen mit Namen; hinter einer leeren
  // Zeile endet der Notentext – ein danach folgender Konfig-Block (hier:
  // Stimme 9) muss ignoriert werden.
  const vierst = [
    'X:1', 'T:Vierstimmig', 'L:1/4', 'M:4/4', 'K:C',
    'V:1 nm="Sopran"', 'C D E F | G2 A2 |',
    'V:2 nm="Alt"', 'E F G A | B2 A2 |',
    'V:3 nm="Tenor"', 'C E G E | C2 E2 |',
    'V:4 nm="Bass"', 'C, D, E, F, | G,2 A,2 |',
    '', // leere Zeile → hier endet der Notentext
    'V:9 nm="Nicht im Notentext"', 'C D E F |',
  ].join('\n');
  const v1 = abcToMelody(vierst);
  if (v1.info.voice !== '1'
    || v1.info.note !== 'ABC „Vierstimmig“ • Stimme 1 (Sopran)'
    || v1.info.totalBeats !== 8
    || JSON.stringify(v1.info.barBeats) !== '[0,4,8]'
    || v1.info.voices.length !== 4
    || JSON.stringify(v1.info.voices.map((v) => v.name)) !== '["Sopran","Alt","Tenor","Bass"]'
    || v1.info.autoShift !== 0
    || JSON.stringify(v1.info.range) !== '[60,69]') {
    console.log('FAIL ABC: Vierstimmig V1', v1.info.note, v1.info.totalBeats,
      JSON.stringify(v1.info.barBeats), JSON.stringify(v1.info.voices),
      JSON.stringify(v1.info.range)); ok = false;
  } else console.log('PASS ABC: Vierstimmig (4 Stimmen, Sopran=V1, Konfig-Block ignoriert)');

  // K:G gilt für alle Oktaven – auch klein geschriebene Notes erhalten das
  // Vorzeichen (f → F#5 = 78), wie im ABC-Standard vorgesehen
  const kg = abcToMelody('X:1\nL:1/4\nM:4/4\nK:G\nf g a b |\n');
  if (s(kg) !== "f#'/1 g'/1 a'/1 h'/1" || JSON.stringify(kg.info.range) !== '[78,83]') {
    console.log('FAIL ABC: K:G klein', s(kg), JSON.stringify(kg.info.range)); ok = false;
  } else console.log('PASS ABC: Tonart-Vorzeichen gelten für alle Oktaven (f → F#)');

  // Stimme 4 wählen (Bass-Linie: C3–A3 → passt erst mit +12 Oktave)
  const v4 = abcToMelody(vierst, { voice: '4' });
  if (s(v4) !== "c'/1 d'/1 e'/1 f'/1 g'/2 a'/2"
    || v4.info.autoShift !== 12 || v4.info.octaveShift !== 12
    || JSON.stringify(v4.info.range) !== '[48,57]') {
    console.log('FAIL ABC: Vierstimmig V4', s(v4), v4.info.autoShift,
      JSON.stringify(v4.info.range)); ok = false;
  } else console.log('PASS ABC: Vierstimmig Stimme 4 (Bass, Oktavung +12)');

  // Manueller Versatz: 1:1 übernommen, autoShift bleibt der beste Automatikwert
  const vShift = abcToMelody(vierst, { shift: -12 });
  if (vShift.info.octaveShift !== -12 || vShift.info.autoShift !== 0) {
    console.log('FAIL ABC: Vierstimmig Versatz-Override',
      vShift.info.octaveShift, vShift.info.autoShift); ok = false;
  } else console.log('PASS ABC: manueller Versatz (Override + autoShift unverändert)');

  // MuseScore-artiger Export: Stimmentitel via name=".." (nicht nur
  // nm=".."); keine Phantom-Stimme, wenn die Datei eigene Stimmen
  // deklariert; Default-Stimme = frühester Erston – hier Stimme 3 (Tb),
  // weil Trp/Cl mit Pausen beginnen (Tourdion-Fall: ein Stück beginnt
  // dort, wo die Musik einsetzt, nicht in Deklarationsreihenfolge).
  const msStyle = [
    'X:1', 'T:MsStyle', 'L:1/4', 'M:4/4', 'K:C',
    'V:Trp name="Trp."', 'z/4 | z/4 |',
    'V:Cl name="Cl."', 'z |',
    'V:Tb name="Tb."', 'C, D, E, F, | G,/2 A,/2 |',
  ].join('\n');
  const m = abcToMelody(msStyle);
  const mCl = abcToMelody(msStyle, { voice: 'Cl' });
  if (m.info.voice !== 'Tb' || mCl.info.voice !== 'Cl'
    || m.info.voices.length !== 3
    || JSON.stringify(m.info.voices.map((v) => v.name)) !== '["Trp.","Cl.","Tb."]') {
    console.log('FAIL ABC: name=".." / Phantom / frühester Onset',
      m.info.voice, mCl.info.voice, JSON.stringify(m.info.voices)); ok = false;
  } else {
    console.log('PASS ABC: Stimmentitel name="..", kein Phantom, Default = frühester Onset');
  }

  // V:-Kopfzeilen mit Feldern (meins.abc-Muster): clef=… ist ein
  // Schlüssel=Wert-Feld, kein Namensteil – die Stimme merkt sich die Clef
  // für den freundlichen Anzeigenamen (Höhe/Baß) statt „(clef=treble)".
  // Ein freies Wort HINTER den Feldern bleibt der Titel.
  const clef = abcToMelody([
    'X:1', 'T:ClefTest', 'L:1/4', 'M:4/4', 'K:C',
    'V:RH clef=treble', 'C D | E F |',
    'V:LH clef=bass', 'C, D, | E, F, |',
  ].join('\n'));
  const cv = clef.info.voices;
  if (cv.length !== 2 || cv[0].id !== 'RH' || cv[0].name !== '' || cv[0].clef !== 'treble'
    || cv[1].id !== 'LH' || cv[1].name !== '' || cv[1].clef !== 'bass'
    || clef.info.note !== 'ABC „ClefTest“ • Stimme RH (Höhe)') {
    console.log('FAIL ABC: clef=-Feld', JSON.stringify(cv), clef.info.note); ok = false;
  } else {
    console.log('PASS ABC: V:-Feld clef= kein Name; Clef als Höhe/Baß gemerkt');
  }

  const clefName = abcToMelody('X:1\nL:1/4\nM:4/4\nK:C\nV:RH clef=treble Melodie\nC D |\n');
  const cn = clefName.info.voices[0];
  if (cn.name !== 'Melodie' || cn.clef !== 'treble'
    || clefName.info.note !== 'ABC Stimme RH (Melodie)') {
    console.log('FAIL ABC: freies Wort hinter Feld', JSON.stringify(cn), clefName.info.note); ok = false;
  } else {
    console.log('PASS ABC: freies Wort hinter clef=-Feld bleibt Stimmentitel');
  }

  // clefDisplayName: bekannte Werte → freundlicher Name, Unbekanntes → ''
  if (clefDisplayName('treble') !== 'Höhe' || clefDisplayName('bass') !== 'Baß'
    || clefDisplayName('F') !== 'Baß' || clefDisplayName('P') !== 'Höhe'
    || clefDisplayName('unbekannt') !== '' || clefDisplayName('') !== '') {
    console.log('FAIL ABC: clefDisplayName'); ok = false;
  } else {
    console.log('PASS ABC: clefDisplayName (treble→Höhe, bass/F→Baß, sonst leer)');
  }

  // Takt-Auswahl („Ab Takt"/„Takte"): Ausschnitt relativ zum ersten
  // Takt, barBeats ab 0, ohne „Takte" das ganze Stück; hinter das
  // letzte Ende wirft sie (gleiche Regel wie MSCZ).
  const cut = abcToMelody(vierst, { voice: '1', firstBar: 2 });
  const cut1 = abcToMelody(vierst, { voice: '1', firstBar: 1, bars: 1 });
  if (s(cut) !== "g'/2 a'/2" || cut.info.measures !== 1
    || JSON.stringify(cut.info.barBeats) !== '[0,4]'
    || cut.info.fileMeasures !== 2
    || s(cut1) !== "c'/1 d'/1 e'/1 f'/1" || cut1.info.measures !== 1) {
    console.log('FAIL ABC: Takt-Auswahl', s(cut), s(cut1),
      JSON.stringify(cut.info.barBeats), cut.info.fileMeasures); ok = false;
  } else {
    let threw = false;
    try { abcToMelody(vierst, { voice: '1', firstBar: 5 }); }
    catch (e) { threw = /keine Takte ab 5/.test(e.message); }
    if (!threw) { console.log('FAIL ABC: Takt-Auswahl außerhalb'); ok = false; }
    else console.log('PASS ABC: Takt-Auswahl (Ab Takt/Takte, Ausschnitt, Fehlerfall)');
  }

  // Zwei Stimmen auf einem Blatt (voice2): gemeinsame Zeitachse über
  // t (Onset ab Ausschnitt-Anfang), voice-Flag je Stimme, Pausen entfallen
  // (Lücken trägt die Zeitachse), Umfangs-Fitting über beide Stimmen
  // gemeinsam, totalBeats = Spanne (nicht die Summe).
  const dv = abcToMelody(vierst, { voice: '1', voice2: '2' });
  const dvByT = dv.melody.map((mm) => `${mm.voice}:${mm.note}@${mm.t}`).join(' ');
  if (!dv.info.twoVoices || dv.info.voice !== '1' || dv.info.voice2 !== '2'
    || dv.info.totalBeats !== 8 || dv.info.totalOnsets !== 12
    || JSON.stringify(dv.info.barBeats) !== '[0,4,8]'
    || JSON.stringify(dv.info.range) !== '[60,71]'
    || dvByT !== "0:c'@0 1:e'@0 0:d'@1 1:f'@1 0:e'@2 1:g'@2 "
      + "0:f'@3 1:a'@3 0:g'@4 1:h'@4 0:a'@6 1:a'@6"
    || dv.info.note !== 'ABC „Vierstimmig“ • Stimme 1 (Sopran) + Stimme 2 (Alt)') {
    console.log('FAIL ABC: Zwei Stimmen', dvByT, dv.info.totalBeats,
      JSON.stringify(dv.info.range), dv.info.note); ok = false;
  } else console.log('PASS ABC: Zwei Stimmen (Zeitachse t, voice-Flags, gemeinsame Spanne)');

  // Zwei Stimmen + Takt-Ausschnitt: Ausschnitt gilt für beide Stimmen
  // (Takte ab 2 → je Stimme die zweite Hälfte, t relativ zum Ausschnitt)
  const dvCut = abcToMelody(vierst, { voice: '1', voice2: '2', firstBar: 2 });
  const dvCutByT = dvCut.melody.map((mm) => `${mm.voice}:${mm.note}@${mm.t}`).join(' ');
  if (dvCutByT !== "0:g'@0 1:h'@0 0:a'@2 1:a'@2"
    || JSON.stringify(dvCut.info.barBeats) !== '[0,4]' || dvCut.info.totalBeats !== 4) {
    console.log('FAIL ABC: Zwei Stimmen + Takt-Ausschnitt', dvCutByT, dvCut.info.totalBeats); ok = false;
  } else console.log('PASS ABC: Zwei Stimmen + Takt-Ausschnitt (gemeinsamer Ausschnitt)');

  // Unbekannte zweite Stimme wirft wie die erste
  try {
    abcToMelody(vierst, { voice: '1', voice2: '9' });
    console.log('FAIL ABC: voice2 9 sollte werfen'); ok = false;
  } catch (err) {
    if (!/gibt es nicht/.test(err.message)) { console.log('FAIL ABC: voice2-Fehlermeldung', err.message); ok = false; }
  }

  // Mehrseiten im Zeit-Modus: splitMelody bricht bei echten Onsets und
  // liefert den Seiten-Nullpunkt (timeOffset); planPlayback nutzt t als
  // Anschlagzeit (beide Stimmen klingen zeitgleich).
  const dvParts = splitMelody(dv.melody, 2);
  const dvPlan = planPlayback(dv.melody, noteToMidi);
  if (dvParts.length !== 2 || dvParts[1].timeOffset !== 4
    || dvPlan.events.some((ev) => ev.t !== dv.melody[ev.index].t)
    || dvPlan.totalBeats !== 8) {
    console.log('FAIL ABC: Zwei-Stimmen-Seiten/Playback', dvParts.length,
      dvParts[1] && dvParts[1].timeOffset, dvPlan.totalBeats); ok = false;
  } else console.log('PASS ABC: Zwei-Stimmen-Seitenteilung (timeOffset) + zeitgleiches Abspielen');

  // Akkorde als eigene Stimmen: eine Stimme mit [ce]-Akkorden erscheint
  // zusätzlich als Oberstimme (↑: einfache Töne + erster Akkordton) und
  // Unterstimme (↓: weitere Akkordtöne, echte Dauern) – beide einzeln als
  // 1./2. Stimme wählbar, direkt hinter der Mutter-Stimme einsortiert.
  const akkText = [
    'X:1', 'T:Akk', 'L:1/4', 'M:4/4', 'K:C',
    'V:RH', 'ABcd | [ce]2 [ce]2 | [df]2 [df]2 | [ce]2 [ce]2:|]',
    'V:LH', 'C4 | C4 | C4 | C4:|]',
  ].join('\n');
  const akk = abcToMelody(akkText);
  const akkUp = abcToMelody(akkText, { voice: 'RH↑' });
  const akkLo = abcToMelody(akkText, { voice: 'RH↓' });
  const akkTwo = abcToMelody(akkText, { voice: 'RH↑', voice2: 'RH↓' });
  if (JSON.stringify(akk.info.voices.map((v) => v.id)) !== '["RH","RH↑","RH↓","LH"]'
    || s(akkUp) !== "a'/1 h'/1 c''/1 d''/1 c''/2 c''/2 d''/2 d''/2 c''/2 c''/2"
    || s(akkLo) !== "e''/2 e''/2 f''/2 f''/2 e''/2 e''/2"
    || !akkTwo.info.twoVoices) {
    console.log('FAIL ABC: Akkord-Stimmen (↑/↓)',
      JSON.stringify(akk.info.voices.map((v) => v.id)), s(akkUp), s(akkLo)); ok = false;
  } else console.log('PASS ABC: Akkorde als Ober-/Unterstimme (↑/↓ wählbar)');

  // Wiederholungszeichen: |: … :| wird als info.repeats erfasst (Schläge
  // relativ zum Ausschnitt) – das Blatt zeichnet aber KEINE Wiederholungs-
  // Bögen mehr (taktloses Design wie in der Vorlage): Wiederholungen/
  // Klammern zeichnet der Nutzer als Linien-Overlays (Blatt-Bearbeitung).
  // Der Renderer kennt keine Wiederhol-Option; das SVG enthält keine
  // Bogen-Pfade.
  if (JSON.stringify(akk.info.repeats) !== '[{"start":0,"end":16}]'
    || JSON.stringify(akkTwo.info.repeats)
      !== '[{"start":0,"end":16,"voice":0},{"start":0,"end":16,"voice":1}]') {
    console.log('FAIL ABC: Wiederholung (info.repeats)',
      JSON.stringify(akk.info.repeats), JSON.stringify(akkTwo.info.repeats)); ok = false;
  } else {
    const repSvg = generateVeehSvg('t', '', akk.melody);
    if (repSvg.includes('<path')) {
      console.log('FAIL ABC: Wiederholungs-Bogen im SVG (sollte entfallen)'); ok = false;
    } else console.log('PASS ABC: info.repeats erfasst; Blatt ohne Wiederholungs-Bogen');
  }

  // Fehlerfälle: leere Datei und unbekannte Stimme
  try {
    abcToMelody('X:1\nK:C\n');
    console.log('FAIL ABC: leere Datei sollte werfen'); ok = false;
  } catch (err) {
    if (!/keine Noten/.test(err.message)) { console.log('FAIL ABC: Fehlermeldung leer', err.message); ok = false; }
  }
  try {
    abcToMelody('X:1\nL:1/4\nM:4/4\nK:C\nC D |\n', { voice: '9' });
    console.log('FAIL ABC: Stimme 9 sollte werfen'); ok = false;
  } catch (err) {
    if (!/gibt es nicht/.test(err.message)) { console.log('FAIL ABC: Fehlermeldung Stimme', err.message); ok = false; }
  }
  if (ok) console.log('PASS ABC: Fehlerfälle (leer / unbekannte Stimme)');
}

// 11) LilyPond-Subset-Parser: absolute/relative Lage, Tonart, Dauern,
//     Akkorde, Bindung, Pausen, Taktarten, Tuplets, Stimmen, Fehlerfälle
import { lilypondToMelody } from '../js/lilypond.js';
{
  const s = (r) => r.melody.map((m) => `${m.note}/${m.beats}`).join(' ');
  let ok = true;

  // Absolute Lage wie in echtem LilyPond: c = C3 (MIDI 48), c' = C4 (MIDI 60);
  // Taktgrenzen aus 4/4 + | -Strich. c–a liegen unter dem Harfen-Umfang →
  // autoShift +12, die Veeh-Namen bleiben daher c'…a'.
  const abs = lilypondToMelody('\\version "2.24.0"\n{ c4 d e f g2 a2 | }\n');
  if (s(abs) !== "c'/1 d'/1 e'/1 f'/1 g'/2 a'/2"
    || JSON.stringify(abs.info.barBeats) !== '[0,4,8]' || abs.info.totalBeats !== 8
    || abs.info.autoShift !== 12 || JSON.stringify(abs.info.range) !== '[48,57]'
    || JSON.stringify(abs.info.meters) !== '["4/4"]' || abs.info.totalOnsets !== 6
    || abs.info.measures !== 2 || abs.info.kind !== 'lilypond') {
    console.log('FAIL LilyPond: absolut', s(abs), JSON.stringify(abs.info)); ok = false;
  } else console.log('PASS LilyPond: absolute Lage (c = C3, c\' = C4), Taktgrenzen, range');

  // Takt-Auswahl (wie bei ABC): „Ab Takt" schneidet den Ausschnitt,
  // barBeats relativ zum ersten Takt des Ausschnitts. g2/a2 liegen in der
  // c = C3-Lage im Harfen-Umfang → keine Oktavierung (Namen g/a)
  const lcut = lilypondToMelody('\\version "2.24.0"\n{ c4 d e f | g2 a2 | }\n',
    { firstBar: 2 });
  if (s(lcut) !== "g/2 a/2" || lcut.info.measures !== 1
    || lcut.info.fileMeasures !== 2
    || JSON.stringify(lcut.info.barBeats) !== '[0,4]') {
    console.log('FAIL LilyPond: Takt-Auswahl', s(lcut),
      JSON.stringify(lcut.info.barBeats)); ok = false;
  } else console.log('PASS LilyPond: Takt-Auswahl (Ab Takt, Ausschnitt relativ)');

  // \relative: Verkettung vom Vorgänger; ~ verlängert die Haltezeit.
  // Anker c' = C4 (MIDI 60) → Kette 60–67, im Harfen-Umfang (autoShift 0)
  const rel = lilypondToMelody("\\relative c' { c4 d e f | g2 ~ g2 | }\n");
  if (s(rel) !== "c'/1 d'/1 e'/1 f'/1 g'/4"
    || JSON.stringify(rel.info.barBeats) !== '[0,4,8]' || rel.info.totalBeats !== 8
    || JSON.stringify(rel.info.range) !== '[60,67]' || rel.info.autoShift !== 0) {
    console.log('FAIL LilyPond: relativ', s(rel), JSON.stringify(rel.info)); ok = false;
  } else console.log('PASS LilyPond: \\relative (Kette vom Vorgänger) + Bindung');

  // \key f \major: b erhält das Vorzeichen (B♭3 = 58, Notation „b");
  // c-Lage (f = 53) → autoShift +12, die Namen bleiben f'…b'
  const key = lilypondToMelody('\\key f \\major { f g a b | }\n');
  if (s(key) !== "f'/1 g'/1 a'/1 b'/1" || JSON.stringify(key.info.range) !== '[53,58]'
    || key.info.autoShift !== 12) {
    console.log('FAIL LilyPond: \\key f \\major', s(key), JSON.stringify(key.info.range)); ok = false;
  } else console.log('PASS LilyPond: \\key f \\major (b → b)');

  // Akkorde <c e g>2: erste Note trägt die Dauer, weitere = 0; kurzer Takt
  // vor | wird mit PAUSE aufgefüllt
  const chord = lilypondToMelody('{ <c e g>2 c4 | }\n');
  if (s(chord) !== "c'/2 e'/0 g'/0 c'/1 PAUSE/1" || chord.info.totalOnsets !== 4) {
    console.log('FAIL LilyPond: Akkorde', s(chord), chord.info.totalOnsets); ok = false;
  } else console.log('PASS LilyPond: Akkorde (Akkordtöne beats=0) + Takt-Auffüllung');

  // Bindung ~: gebundener Tonfall ohne eigenen Onset (Haltezeit 2 Schläge)
  const tie = lilypondToMelody('{ c4 ~ c4 | }\n');
  if (s(tie) !== 'c\'/2 PAUSE/2' || tie.info.totalOnsets !== 1) {
    console.log('FAIL LilyPond: Bindung', s(tie), tie.info.totalOnsets); ok = false;
  } else console.log('PASS LilyPond: Bindung (Haltezeit 2 Schläge bei einem Onset)');

  // Pausen r/s → eigene PAUSE-Events
  const rest = lilypondToMelody('{ c4 r4 e4 f4 | }\n');
  if (s(rest) !== "c'/1 PAUSE/1 e'/1 f'/1") {
    console.log('FAIL LilyPond: Pausen', s(rest)); ok = false;
  } else console.log('PASS LilyPond: Pausen (r → PAUSE-Event)');

  // \tuplet 3/2: drei Achtel in der Zeit von zwei → je 1/3 Schlag
  const tup = lilypondToMelody('\\tuplet 3/2 { c8 d e } c4\n');
  const t3 = tup.melody.slice(0, 3).map((m) => m.beats);
  if (!(t3.every((b) => Math.abs(b - 1 / 3) < 1e-4) && tup.info.totalBeats === 4)) {
    console.log('FAIL LilyPond: Tuplet', JSON.stringify(t3), tup.info.totalBeats); ok = false;
  } else console.log('PASS LilyPond: \\tuplet 3/2 (Dauer × 2/3)');

  // Mehrstimmigkeit << … \\ … >>: je Seite eine Stimme, Wahl über voice
  const vs = lilypondToMelody('{ << { c4 d } \\\\ { e4 f } >> }\n');
  const v2 = lilypondToMelody('{ << { c4 d } \\\\ { e4 f } >> }\n', { voice: '2' });
  if (vs.info.voices.length !== 2 || s(vs) !== "c'/1 d'/1 PAUSE/2"
    || s(v2) !== "e'/1 f'/1 PAUSE/2" || v2.info.voice !== '2') {
    console.log('FAIL LilyPond: Stimmen', JSON.stringify(vs.info.voices), s(vs), s(v2)); ok = false;
  } else console.log('PASS LilyPond: << \\\\ >> Mehrstimmigkeit (Stimmenwahl)');

  // \time 3/4: Taktgrenzen alle 3 Schläge
  const t34 = lilypondToMelody('\\time 3/4 { c4 d e f g a | }\n');
  if (JSON.stringify(t34.info.barBeats) !== '[0,3,6]' || t34.info.totalBeats !== 6
    || JSON.stringify(t34.info.meters) !== '["3/4"]') {
    console.log('FAIL LilyPond: \\time 3/4', JSON.stringify(t34.info)); ok = false;
  } else console.log('PASS LilyPond: \\time 3/4 (3-Schläge-Takte)');

  // Explizite Oktavmarken werden übernommen; passt die Lage nicht, Oktavierung.
  // Anker c = C3 → c, = C2 (36); Harfen-Umfang erst ab 55 → Oktavierung +24
  const relLow = lilypondToMelody('\\relative c { c, d e f | }\n');
  if (JSON.stringify(relLow.info.range) !== '[36,41]' || relLow.info.autoShift !== 24
    || relLow.info.octaveShift !== 24) {
    console.log('FAIL LilyPond: Oktavmarken', JSON.stringify(relLow.info.range),
      relLow.info.autoShift, relLow.info.octaveShift); ok = false;
  } else console.log('PASS LilyPond: Oktavmarken (c, = C2) + automatische Oktavierung +24');

  // Kopfzeile/Titel aus \header + Fehlerfälle
  const head = lilypondToMelody('\\header { title = "Test" }\\score { { c4 d4 | } }\n');
  if (head.info.note !== 'LilyPond „Test“ • Stimme 1 (Stimme 1)') {
    console.log('FAIL LilyPond: Titel', head.info.note); ok = false;
  }
  try {
    lilypondToMelody('');
    console.log('FAIL LilyPond: leere Datei sollte werfen'); ok = false;
  } catch (err) {
    if (!/keine Noten/.test(err.message)) { console.log('FAIL LilyPond: Fehlermeldung leer', err.message); ok = false; }
  }
  try {
    lilypondToMelody('{ c4 d4 | }\n', { voice: '9' });
    console.log('FAIL LilyPond: Stimme 9 sollte werfen'); ok = false;
  } catch (err) {
    if (!/gibt es nicht/.test(err.message)) { console.log('FAIL LilyPond: Fehlermeldung Stimme', err.message); ok = false; }
  }
  if (ok) console.log('PASS LilyPond: Titel aus \\header + Fehlerfälle (leer / unbekannte Stimme)');
}

// 12) Harfen-Profile: drei Saitensätze, Umfang-Filter, 11,5 mm,
//     Papierformat-Wahl (Solo 37: A3 quer erzwungen)
import {
  HARP_PROFILES, DEFAULT_PROFILE, paperOptions, withPaperSize, pageWidthMm,
} from '../js/harp.js';
{
  let ok = true;
  const std = HARP_PROFILES.standard25;
  const basis = HARP_PROFILES.basis18;
  const solo = HARP_PROFILES.solo37;

  // Standard 25: Saiten-Mappe identical zu NOTE_TO_STRING_25 (Parität)
  if (JSON.stringify(std.noteToString) !== JSON.stringify(NOTE_TO_STRING_25)) {
    console.log('FAIL Profile: standard25 noteToString ≠ NOTE_TO_STRING_25'); ok = false;
  }
  // 11,5 mm ⇒ 276 mm Saitenraum ⇒ A4 QUER (Hochformat 210 mm zu eng)
  if (std.stringNames.length !== 25 || std.min !== 55 || std.max !== 79
    || std.pageHeight !== 778 || std.orientation !== 'landscape'
    || std.printStringMm !== 11.5) {
    console.log('FAIL Profile: standard25 Geometrie', std.stringNames.length, std.min, std.max, std.pageHeight, std.orientation, std.printStringMm); ok = false;
  }
  // dx: 11,5 mm bei 1100 E ↔ 297 mm (A4 quer)
  if (Math.abs(std.dx - 11.5 * 1100 / 297) > 1e-9) {
    console.log('FAIL Profile: standard25 dx', std.dx); ok = false;
  }
  if (!ok) console.log('FAIL Profile: Standard 25'); else console.log('PASS Profile: Standard 25 = NOTE_TO_STRING_25 (25 Saiten, 55–79, 11,5 mm, A4 quer)');

  // Basis 18 (h–e″): 11,5 mm; eigene Messung 195 mm/17 bestätigt
  // (17 × 11,5 = 195,5 mm innerhalb der Messgenauigkeit). A4 hoch.
  if (basis.strings !== 18 || basis.min !== 59 || basis.max !== 76
    || basis.placeholder || basis.pageHeight !== 1556
    || basis.orientation !== 'portrait' || basis.printStringMm !== 11.5) {
    console.log('FAIL Profile: Basis 18', basis.strings, basis.min, basis.max, basis.pageHeight); ok = false;
  }
  // Exakte Maße: dx = 11,5 × 1100/210; physikalisch dx × 210/1100 = 11,5 mm
  if (Math.abs(basis.dx - 11.5 * (1100 / 210)) > 1e-9
    || Math.abs(basis.dx * 210 / 1100 - 11.5) > 1e-9) {
    console.log('FAIL Profile: Basis 18 Maße', basis.printStringMm, basis.dx); ok = false;
  }
  // Solo 37 (G–g″): 414 mm Saitenraum ⇒ nur A3 quer (erzwungen)
  if (solo.strings !== 37 || solo.min !== 43 || solo.max !== 79
    || solo.orientation !== 'landscape' || solo.pageSize !== 'a3'
    || solo.pageHeight !== 778 || solo.printStringMm !== 11.5) {
    console.log('FAIL Profile: Solo 37', solo.strings, solo.min, solo.max, solo.orientation, solo.pageSize, solo.pageHeight); ok = false;
  }
  // dx: 11,5 mm bei 1100 E ↔ 420 mm (A3 quer)
  if (Math.abs(solo.dx - 11.5 * 1100 / 420) > 1e-9) {
    console.log('FAIL Profile: Solo 37 dx', solo.dx); ok = false;
  }
  if (basis.stringNames[0] !== 'h' || basis.stringNames[17] !== "e''"
    || solo.stringNames[0] !== 'g,' || solo.stringNames[36] !== "g''") {
    console.log('FAIL Profile: Saite-Namen', basis.stringNames[0], basis.stringNames[17], solo.stringNames[0], solo.stringNames[36]); ok = false;
  }
  if (ok) console.log('PASS Profile: 11,5 mm – Standard 25 (A4 quer), Basis 18 (A4 hoch, Messung bestätigt), Solo 37 (A3 quer)');

  // Papierformat-Wahl: Standard/Basis → A4+A3 (Default A4); Solo → nur A3
  if (JSON.stringify(paperOptions(std)) !== '["a4","a3"]'
    || JSON.stringify(paperOptions(basis)) !== '["a4","a3"]'
    || JSON.stringify(paperOptions(solo)) !== '["a3"]') {
    console.log('FAIL Profile: paperOptions', JSON.stringify(paperOptions(std)),
      JSON.stringify(paperOptions(basis)), JSON.stringify(paperOptions(solo))); ok = false;
  }
  // withPaperSize: dx skaliert mit der Seitenbreite – physikalischer
  // Saitenabstand bleibt 11,5 mm; Seitenhöhe (√2-Verhältnis) bleibt gleich
  const stdA3 = withPaperSize(std, 'a3');
  const basisA3 = withPaperSize(basis, 'a3');
  if (stdA3.pageSize !== 'a3' || stdA3.pageHeight !== 778
    || Math.abs(stdA3.dx - 11.5 * 1100 / 420) > 1e-9
    || Math.abs(24 * stdA3.dx * 420 / 1100 - 276) > 1e-9) {
    console.log('FAIL Profile: withPaperSize Standard/A3', stdA3.dx); ok = false;
  }
  if (basisA3.pageSize !== 'a3' || basisA3.pageHeight !== 1556
    || Math.abs(basisA3.dx - 11.5 * 1100 / 297) > 1e-9
    || Math.abs(17 * basisA3.dx * 297 / 1100 - 195.5) > 1e-9) {
    console.log('FAIL Profile: withPaperSize Basis/A3', basisA3.dx); ok = false;
  }
  // Seitenbreiten-Helper: Quer = lange Kante, Hoch = kurze Kante
  if (pageWidthMm('a4', 'landscape') !== 297 || pageWidthMm('a3', 'landscape') !== 420
    || pageWidthMm('a4', 'portrait') !== 210 || pageWidthMm('a3', 'portrait') !== 297) {
    console.log('FAIL Profile: pageWidthMm'); ok = false;
  }
  if (ok) console.log('PASS Profile: Papierformat – paperOptions (Solo: nur A3) + withPaperSize (dx skaliert, 11,5 mm physikalisch exakt)');

  // fitPitchesToRange mit eigenem Umfang (Harfen-Wechsel): ein Ton mit 31
  // Halbtönen Spanne passt in keinen 25-HalbtTon-Umfang → im engen Bereich
  // bleiben Lücken, im weiten (40–96) nicht.
  const pair = [50, 81];
  const wide = fitPitchesToRange(pair, { min: 40, max: 96 });
  const narrow = fitPitchesToRange(pair); // Standard 55–79
  if (wide.out.length !== 0 || narrow.out.length < 1) {
    console.log('FAIL Profile: fitPitchesToRange min/max', JSON.stringify(wide), JSON.stringify(narrow)); ok = false;
  } else if (ok) console.log('PASS Profile: fitPitchesToRange respektiert min/max (Spanne 31 E: in 40–96 vollständig, in 55–79 Lücken)');

  // SVG mit Solo-37-Saizensatz: 37 Labels, Kopfzeilen-Druckangabe, Querformat
  const svgSolo = generateVeehSvg('T', 'U',
    HAENSCHEN_KLEIN.map(([n, b, l]) => (n === 'PAUSE' ? ['PAUSE', b, l] : [solo.noteToString[n] ? n : 'PAUSE', b, l])),
    { dx: solo.dx, dyQuarter: 30, fitHeight: solo.pageHeight,
      stringNames: solo.stringNames, noteToString: solo.noteToString,
      printStringMm: solo.printStringMm, left: solo.left });
  const labels = (svgSolo.match(/class="str"/g) || []).length;
  if (labels !== 37) { console.log('FAIL Profile: SVG Saite-Labels', labels); ok = false; }
  if (!svgSolo.includes('Linie 1→37 = 41,4 cm (36 × 11,50 mm)')) {
    console.log('FAIL Profile: SVG Druckangabe', (svgSolo.match(/Druckbreite[^<]*/) || [])[0]); ok = false;
  }
  if (!svgSolo.includes('>Saite 1</text>')) {
    console.log('FAIL Profile: SVG Kalibrierlinie'); ok = false;
  }
  if (!svgSolo.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="1100"')) {
    console.log('FAIL Profile: SVG Breite'); ok = false;
  }
  if (ok) console.log('PASS Profile: Solo-37-SVG (37 Labels, „41,4 cm (36 × 11,50 mm)“, Kalibrierlinie g,)');

  // PDF-Export quer: A4 → 842 × 595 pt, A3 → 1191 × 842 pt
  {
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const docA4 = await buildScreenPdf(['<svg/>'], async () => ({ dataUrl: PNG, wMm: 297, hMm: 210 }),
      { orientation: 'landscape' });
    const boxA4 = Buffer.from(docA4.output('arraybuffer')).toString('latin1')
      .match(/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
    if (boxA4 && Math.abs(+boxA4[1] - 841.89) < 0.5 && Math.abs(+boxA4[2] - 595.28) < 0.5) {
      console.log('PASS Profile: PDF-Export A4 quer (842 × 595 pt)');
    } else { console.log('FAIL Profile: PDF MediaBox A4 quer', boxA4 && boxA4.slice(1)); ok = false; }

    const docA3 = await buildScreenPdf(['<svg/>'], async () => ({ dataUrl: PNG, wMm: 420, hMm: 297 }),
      { orientation: 'landscape', pageSize: 'a3' });
    const boxA3 = Buffer.from(docA3.output('arraybuffer')).toString('latin1')
      .match(/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
    if (boxA3 && Math.abs(+boxA3[1] - 1190.55) < 0.5 && Math.abs(+boxA3[2] - 841.89) < 0.5) {
      console.log('PASS Profile: PDF-Export A3 quer (1191 × 842 pt)');
    } else { console.log('FAIL Profile: PDF MediaBox A3 quer', boxA3 && boxA3.slice(1)); ok = false; }
  }

  // Wiedergabe: eigene noteToMidi-Funktion (Profil-Umfang)
  const plan = planPlayback([["c", 1, '']], (n) => (n === 'c' ? 48 : null));
  if (plan.events.length !== 1 || plan.events[0].midi !== 48) {
    console.log('FAIL Profile: planPlayback noteToMidi', JSON.stringify(plan.events)); ok = false;
  } else if (ok) console.log('PASS Profile: planPlayback mit profil-eigener noteToMidi');

  if (ok) console.log('PASS Profile: Harfen-Profile komplett (3 Saitensätze, 11,5 mm, Umfangs-Filter, Papierformat-Wahl)');
}

// 13) Dolmetscher – Phase 1: neutrale Score-IR (score.js) + Roh-Modus
//     (opts.raw) aller Parser. Kein Harfen-Fit, keine Veeh-Namen; die
//     events gehen 1:1 ins Score-Modell. Fixtures sind inline (keine
//     externen Dateien), damit die Suite ohne Abhängigkeiten läuft.
import { midiToSpelling, spellingToMidi, parseMeterLabel, normalizeScore, measuresOf, scoreTotalBeats, melodyToScore } from '../js/score.js';
{
  let ok = true;
  const fail = (w) => { console.log(`FAIL Dolmetscher-IR: ${w}`); ok = false; process.exitCode = 1; };

  // --- score.js: Schreibweise ↔ MIDI (wissenschaftliche Oktave: C4 = 60) ---
  if (JSON.stringify(midiToSpelling(60)) !== JSON.stringify({ step: 'c', alter: 0, octave: 4 })) {
    fail('midiToSpelling(60) ≠ c/0/4');
  }
  if (JSON.stringify(midiToSpelling(70, -2)) !== JSON.stringify({ step: 'b', alter: -1, octave: 4 })) {
    fail('midiToSpelling(70, −2) ≠ b/−1/4 (B in B-Dur)');
  }
  if (spellingToMidi('c', 0, 4) !== 60 || spellingToMidi('b', -1, 4) !== 70) {
    fail('spellingToMidi-Kehrwert');
  }
  let rtOk = true;
  for (let m = 40; m <= 96; m++) {
    const sp = midiToSpelling(m);
    if (spellingToMidi(sp.step, sp.alter, sp.octave) !== m) { rtOk = false; break; }
  }
  if (!rtOk) fail('Kehrwert midiToSpelling↔spellingToMidi (40–96)');

  // --- score.js: Taktart + normalizeScore/measuresOf ---
  if (JSON.stringify(parseMeterLabel('6/8')) !== JSON.stringify({ beats: 6, beatType: 8 })) {
    fail('parseMeterLabel(6/8)');
  }
  const nSorted = normalizeScore({ voices: [{ events: [{ t: 2, dur: 1, midi: 60 }, { t: 0, dur: 1, midi: 62 }] }] });
  if (nSorted.voices[0].events[0].t !== 0 || nSorted.voices[0].events[0].midi !== 62) {
    fail('normalizeScore sortiert Events');
  }
  if (JSON.stringify(nSorted.meta.meters) !== JSON.stringify([{ beats: 4, beatType: 4 }])) {
    fail('normalizeScore Default-Taktart 4/4');
  }
  const nMeas = normalizeScore({ meta: { meters: [{ beats: 4, beatType: 4 }] },
    voices: [{ id: '0', events: [{ t: 0, dur: 4, midi: 60 }, { t: 4, dur: 2, midi: 62 }] }] });
  if (measuresOf(nMeas).length !== 2 || scoreTotalBeats(nMeas) !== 6) {
    fail('measuresOf/scoreTotalBeats (6 Schläge in 4/4 → 2 Takte)');
  }

  // --- ABC raw: eine Stimme, Tonart F (keyFifths −1), b → B♭ (82) ---
  const abcR = abcToMelody('X:1\nT:IR-Test\nL:1/4\nM:4/4\nQ:1/4=108\nK:F\nf g a b | c2 d2 | e2- e2 | Z |\n', { raw: true });
  const abcEv = abcR.score.voices[0].events;
  if (abcR.score.voices.length !== 1
    || abcR.score.meta.keyFifths !== -1
    || abcR.score.meta.title !== 'IR-Test'
    || abcR.score.meta.tempoBpm !== 108
    || JSON.stringify(abcR.score.meta.meters) !== JSON.stringify([{ beats: 4, beatType: 4 }])
    || abcEv.map((e) => e.midi).join(',') !== '77,79,81,82,72,74,76,'
    || abcEv[3].step !== 'b' || abcEv[3].alter !== -1 || abcEv[3].octave !== 5
    || abcEv[7].midi !== null || abcEv[7].dur !== 4) {
    fail('ABC raw ' + JSON.stringify(abcEv));
  } else {
    // Kehrwert: jede Notation muss auf ihre midi-Tonhöhe zurückführen
    const rtAbc = abcEv.filter((e) => e.midi !== null)
      .every((e) => spellingToMidi(e.step, e.alter, e.octave) === e.midi);
    if (!rtAbc) fail('ABC raw: Notation→MIDI-Kehrwert');
    else console.log('PASS Dolmetscher-IR: ABC raw (Tonart F, B♭=82, Q-Tempo, Pause midi:null)');
  }

  // --- ABC raw: zwei Stimmen (voice + voice2) → zwei IR-Stimmen ---
  const twoV = 'X:1\nT:Zwei\nL:1/4\nM:4/4\nK:C\nV:1 nm="RH"\nC D E F | G2 A2 |\nV:2 nm="LH"\nG,2 A,2 |\n';
  const abcR2 = abcToMelody(twoV, { voice: '1', voice2: '2', raw: true });
  const v0 = abcR2.score.voices[0], v1 = abcR2.score.voices[1];
  if (abcR2.score.voices.length !== 2
    || v0.name !== 'RH' || v1.name !== 'LH'
    || v0.events.map((e) => e.midi).join(',') !== '60,62,64,65,67,69'
    || v1.events.map((e) => e.midi).join(',') !== '55,57'
    || !abcR2.info.twoVoices || abcR2.info.voice !== '1' || abcR2.info.voice2 !== '2') {
    fail('ABC raw zwei Stimmen ' + JSON.stringify(abcR2.score.voices.map((v) => v.events.map((e) => e.midi))));
  } else {
    console.log('PASS Dolmetscher-IR: ABC raw zwei Stimmen (RH/LH-Namen, getrennte events)');
  }

  // --- MusicXML raw: B-Dur (fifths −2), B4 → 70 (b/−1), Pause als Zeitachse ---
  const mxR = musicXmlToMelody(`<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>IR</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>-2</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><type>quarter</type></note>
      <note><rest/><duration>2</duration><type>half</type></note>
    </measure>
  </part>
</score-partwise>`, { raw: true });
  const mxEv = mxR.score.voices[0].events;
  if (mxR.score.meta.keyFifths !== -2
    || JSON.stringify(mxR.score.meta.meters) !== JSON.stringify([{ beats: 4, beatType: 4 }])
    || mxEv[0].midi !== 70 || mxEv[0].step !== 'b' || mxEv[0].alter !== -1 || mxEv[0].octave !== 4
    || mxEv[0].dur !== 1
    || mxEv[1].midi !== 72 || mxEv[1].t !== 1) {
    fail('MusicXML raw ' + JSON.stringify(mxEv));
  } else {
    console.log('PASS Dolmetscher-IR: MusicXML raw (B-Dur, B♭4=70, keyFifths −2)');
  }

  // --- LilyPond raw: \key g \major (fifths 1), \time 3/4, \tempo, Titel ---
  const lilyR = lilypondToMelody('\\header { title = "IR" }\n{ \\key g \\major \\time 3/4 \\tempo 4 = 96 g8 a b c4 d e | f2. | }', { raw: true });
  const lilyEv = lilyR.score.voices[0].events;
  const lilyNotes = lilyEv.filter((e) => e.midi !== null);
  if (lilyR.score.meta.keyFifths !== 1
    || lilyR.score.meta.title !== 'IR'
    || lilyR.score.meta.tempoBpm !== 96
    || JSON.stringify(lilyR.score.meta.meters) !== JSON.stringify([{ beats: 3, beatType: 4 }])
    || lilyNotes.slice(0, 3).map((e) => e.midi).join(',') !== '55,57,59') {
    fail('LilyPond raw ' + JSON.stringify(lilyR.score.meta) + ' ' + JSON.stringify(lilyNotes.slice(0, 3).map((e) => e.midi)));
  } else {
    const rtLily = lilyNotes.every((e) => spellingToMidi(e.step, e.alter, e.octave) === e.midi);
    if (!rtLily) fail('LilyPond raw: Notation→MIDI-Kehrwert');
    else console.log('PASS Dolmetscher-IR: LilyPond raw (\\key g, \\time 3/4, \\tempo 96, Titel)');
  }

  // --- mscz raw: nur numerische Tonhöhen (keine Notation), Taktart aus TimeSig ---
  const mscx = `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.00">
  <Score>
    <Staff id="1">
      <Measure>
        <voice>
          <TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig>
          <Chord><durationType>quarter</durationType><Note><pitch>60</pitch></Note></Chord>
          <Chord><durationType>quarter</durationType><Note><pitch>62</pitch></Note></Chord>
        </voice>
      </Measure>
    </Staff>
  </Score>
</museScore>`;
  const mscxEnc = new TextEncoder().encode(mscx);
  const msczR = await msczToMelody(
    mscxEnc.buffer.slice(mscxEnc.byteOffset, mscxEnc.byteOffset + mscxEnc.byteLength),
    { staff: 1, bars: 1, raw: true });
  const mscEv = msczR.score.voices[0].events;
  if (msczR.score.voices.length !== 1
    || mscEv.map((e) => e.midi).join(',') !== '60,62'
    || mscEv.some((e) => e.step !== undefined) // mscz liefert keine Notation
    || JSON.stringify(msczR.score.meta.meters) !== JSON.stringify([{ beats: 4, beatType: 4 }])) {
    fail('mscz raw ' + JSON.stringify(mscEv));
  } else {
    console.log('PASS Dolmetscher-IR: mscz raw (numerische Tonhöhen, keine Notation, TimeSig 4/4)');
  }

  if (ok) console.log('PASS Dolmetscher-IR: score.js-Helfer + Roh-Modus aller Parser');
}

// 14) Dolmetscher – Phase 2: Round-Trip-Tests (neutrale IR → Exporter →
//     Referenz-Parser). ABC und LilyPond verschlucken Bindungen über den
//     Taktstrich und vereinigen sie wieder (ein Ereignis); MusicXML ignoriert
//     <tie> (gebundene Noten bleiben zwei Events – der Vergleich fasst auf
//     beiden Seiten zusammenhängende gleichhohe Noten zusammen); MIDI wird
//     über Note-On/Off-Paare geprüft. Fixtures inline (keine externen
//     Dateien), damit die Suite ohne Abhängigkeiten läuft.
import { exportAbc } from '../js/export-abc.js';
import { exportLilypond } from '../js/export-lilypond.js';
import { exportMusicXml } from '../js/export-musicxml.js';
import { exportMidi } from '../js/export-midi.js';
{
  let ok = true;
  const fail = (w) => { console.log(`FAIL Round-Trip: ${w}`); ok = false; process.exitCode = 1; };

  // --- Vergleichswerkzeuge -------------------------------------------------
  // t/dur auf 1e-5 gerundet: die Parser akkumulieren round6-Werte, Tuplet-
  // Onsets driften um ~1e-6. Pausen = explizite midi:null-Events + Lücken
  // vor/zwischen/nach den Noten bis zum Zeilenende; zusammenhängende
  // Intervalle werden verschmolzen. Auffüll-Reste unter 1e-4 Schlägen
  // verwerfen wir – das ist Parser-Drift bei Tuplets, keine echte Pause
  // (echte Pausen sind mindestens 1/256 ≈ 0,0039 Schläge).
  const round5 = (x) => Math.round(x * 1e5) / 1e5;
  const canon = (events, withSpelling, totalEnd) => {
    const notes = [];
    const rests = [];
    for (const e of events) {
      if (e.midi === null) rests.push([round5(e.t), round5(e.t + e.dur)]);
      else notes.push({
        t: round5(e.t), dur: round5(e.dur), midi: e.midi, chord: !!e.chord,
        ...(withSpelling ? { step: e.step, alter: e.alter || 0, octave: e.octave } : {}),
      });
    }
    notes.sort((a, b) => a.t - b.t || a.dur - b.dur || a.midi - b.midi);
    if (notes.length) {
      if (notes[0].t > 1e-6) rests.push([0, round5(notes[0].t)]);
      for (let i = 1; i < notes.length; i++) {
        const prevEnd = notes[i - 1].t + notes[i - 1].dur;
        if (notes[i].t > prevEnd + 1e-6) rests.push([round5(prevEnd), round5(notes[i].t)]);
      }
      const lastEnd = notes[notes.length - 1].t + notes[notes.length - 1].dur;
      if (lastEnd < totalEnd - 1e-6) rests.push([round5(lastEnd), round5(totalEnd)]);
    }
    rests.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const iv of rests) {
      if (iv[1] - iv[0] < 1e-4) continue; // Drift-Auffüllung, keine echte Pause
      const last = merged[merged.length - 1];
      if (last && iv[0] <= last[1] + 1e-5) last[1] = Math.max(last[1], iv[1]);
      else merged.push([iv[0], iv[1]]);
    }
    return JSON.stringify({ notes, rests: merged });
  };
  const checkCanon = (name, orig, re, withSpelling, totalEnd) => {
    const a = canon(orig, withSpelling, totalEnd), b = canon(re, withSpelling, totalEnd);
    if (a !== b) { fail(name); console.log(`  orig: ${a}\n  re  : ${b}`); }
    else console.log(`PASS Round-Trip: ${name}`);
  };
  const checkMeta = (name, orig, re) => {
    const f = (m) => JSON.stringify({ t: m.title ?? null, k: m.keyFifths ?? null, m: m.meters, q: m.tempoBpm ?? null });
    if (f(orig) !== f(re)) fail(`meta ${name}: ${f(orig)} ≠ ${f(re)}`);
    else console.log(`PASS Round-Trip: meta ${name}`);
  };

  // MusicXML-Variante: der Parser ignoriert <tie> – gebundene Noten bleiben
  // zwei Events. Auf beiden Seiten werden zusammenhängende gleichhohe
  // Hauptnoten verschmolzen und Akkordtöne nach Tonhöhe dedupliziert (ein
  // gebundener Akkord erscheint in jedem Bindungs-Fragment).
  const canonMxl = (events, withSpelling, totalEnd) => {
    const groups = [];
    for (const e of events) {
      const last = groups[groups.length - 1];
      if (last && Math.abs(e.t - last.t) < 1e-6) last.tones.push(e);
      else groups.push({ t: e.t, tones: [e] });
    }
    const rests = [];
    for (const g of groups) for (const e of g.tones) {
      if (e.midi === null) rests.push([round5(e.t), round5(e.t + e.dur)]);
    }
    const mains = [];
    for (const g of groups) {
      const real = g.tones.filter((e) => e.midi !== null);
      if (!real.length) continue;
      const main = real.find((e) => e.dur > 0) || real[0];
      mains.push({ t: g.t, dur: main.dur, midi: main.midi,
        chords: real.filter((e) => e !== main), spelling: main });
    }
    mains.sort((a, b) => a.t - b.t);
    const merged = [];
    for (const m of mains) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.t + last.dur - m.t) < 1e-6 && last.midi === m.midi) {
        last.dur += m.dur;
        for (const c of m.chords) {
          if (!last.chords.some((x) => x.midi === c.midi)) last.chords.push(c);
        }
      } else merged.push({ ...m });
    }
    const notes = [];
    for (const m of merged) {
      const sp = withSpelling ? { step: m.spelling.step, alter: m.spelling.alter || 0, octave: m.spelling.octave } : null;
      notes.push({ t: round5(m.t), dur: round5(m.dur), midi: m.midi, chord: false, ...(sp || {}) });
      for (const c of m.chords) {
        const csp = withSpelling ? { step: c.step, alter: c.alter || 0, octave: c.octave } : null;
        notes.push({ t: round5(m.t), dur: 0, midi: c.midi, chord: true, ...(csp || {}) });
      }
    }
    notes.sort((a, b) => a.t - b.t || a.dur - b.dur || a.midi - b.midi);
    if (notes.length) {
      if (notes[0].t > 1e-6) rests.push([0, round5(notes[0].t)]);
      for (let i = 1; i < notes.length; i++) {
        const prevEnd = notes[i - 1].t + notes[i - 1].dur;
        if (notes[i].t > prevEnd + 1e-6) rests.push([round5(prevEnd), round5(notes[i].t)]);
      }
      const lastEnd = notes[notes.length - 1].t + notes[notes.length - 1].dur;
      if (lastEnd < totalEnd - 1e-6) rests.push([round5(lastEnd), round5(totalEnd)]);
    }
    rests.sort((a, b) => a[0] - b[0]);
    const mergedR = [];
    for (const iv of rests) {
      if (iv[1] - iv[0] < 1e-4) continue; // Drift-Auffüllung, keine echte Pause
      const last = mergedR[mergedR.length - 1];
      if (last && iv[0] <= last[1] + 1e-5) last[1] = Math.max(last[1], iv[1]);
      else mergedR.push([iv[0], iv[1]]);
    }
    return JSON.stringify({ notes, rests: mergedR });
  };
  const checkMxl = (name, orig, re, withSpelling, totalEnd) => {
    const a = canonMxl(orig, withSpelling, totalEnd), b = canonMxl(re, withSpelling, totalEnd);
    if (a !== b) { fail(name); console.log(`  orig: ${a}\n  re  : ${b}`); }
    else console.log(`PASS Round-Trip: ${name}`);
  };

  // MIDI: Note-On/Off-Paare lesen (parseOnsets liefert nur Note-Ons). Unser
  // Exporter schreibt keine anderen Kanäle als Note-Events + Meta.
  const readPairs = (bytes) => {
    const b = new Uint8Array(bytes);
    const td = new TextDecoder('ascii');
    if (td.decode(b.slice(0, 4)) !== 'MThd') throw new Error('kein MIDI (MThd fehlt)');
    const fmt = (b[8] << 8) | b[9];
    const ntrk = (b[10] << 8) | b[11];
    const div = (b[12] << 8) | b[13];
    let i = 14;
    const pairs = [];
    for (let t = 0; t < ntrk; t++) {
      if (td.decode(b.slice(i, i + 4)) !== 'MTrk') throw new Error(`MTrk-Erwartung (Spur ${t})`);
      const len = (b[i + 4] << 24) | (b[i + 5] << 16) | (b[i + 6] << 8) | b[i + 7];
      i += 8;
      const end = i + len;
      let tick = 0;
      let status = 0;
      const open = new Map();
      while (i < end) {
        let dl = 0;
        for (;;) { const x = b[i++]; dl = (dl << 7) | (x & 0x7F); if (!(x & 0x80)) break; }
        tick += dl;
        let ev = b[i++];
        if (ev & 0x80) {
          status = ev;
          if (ev === 0xFF) { // Meta-Event überspringen
            b[i++]; // Meta-Typ
            let mlen = 0;
            for (;;) { const x = b[i++]; mlen = (mlen << 7) | (x & 0x7F); if (!(x & 0x80)) break; }
            i += mlen;
            continue;
          }
          ev = b[i++];
        }
        const type = status & 0xF0;
        const ch = status & 0x0F;
        if (type === 0x90 && ev > 0) {
          const vel = b[i++];
          open.set(ch + ':' + ev, { tick, vel });
        } else if (type === 0x80 || (type === 0x90 && ev === 0)) {
          b[i++]; // Velozybyte (note-off) bzw. 0 (note-on vel 0)
          const key = ch + ':' + ev;
          const st = open.get(key);
          if (st) { pairs.push({ ch, pitch: ev, on: st.tick, off: tick, vel: st.vel }); open.delete(key); }
        } else {
          throw new Error(`unerwarteter Event-Typ 0x${type.toString(16)} bei Tick ${tick}`);
        }
      }
      if (open.size) throw new Error(`Spur ${t}: ${open.size} offene Noten`);
    }
    return { fmt, ntrk, div, pairs };
  };
  // Original-Seite: IR → erwartete Paare (Tick = Schläge × 480). Onset-
  // Gruppen: der Hauptton (dur > 0) trägt die Zeit, Akkordtöne teilen Onset
  // und Ende. Velocity-Default des Exporters: 80.
  const expectedPairs = (score, TPQ = 480) => {
    const out = [];
    score.voices.forEach((v, vi) => {
      const ch = vi & 0x0F;
      const groups = [];
      for (const e of v.events) {
        const last = groups[groups.length - 1];
        if (last && Math.abs(e.t - last.t) < 1e-6) last.tones.push(e);
        else groups.push({ t: e.t, tones: [e] });
      }
      for (const g of groups) {
        const main = g.tones.find((e) => e.midi !== null && e.dur > 0)
          || g.tones.find((e) => e.midi !== null);
        if (!main || main.midi === null) continue; // Pause
        const on = Math.round(g.t * TPQ);
        const off = Math.max(on + 1, Math.round((g.t + main.dur) * TPQ));
        for (const tone of g.tones) {
          if (tone.midi === null) continue;
          out.push({ ch, pitch: tone.midi, on, off, vel: 80 });
        }
      }
    });
    return out;
  };
  const checkPairs = (name, exp, got) => {
    const key = (p) => `${p.ch}:${p.pitch}:${p.on}:${p.off}:${p.vel}`;
    const a = exp.map(key).sort().join('\n');
    const b = got.map(key).sort().join('\n');
    if (a !== b) { fail(name); console.log(`  exp: ${a}\n  got: ${b}`); }
    else console.log(`PASS Round-Trip: ${name}`);
  };

  // --- ABC: zwei benannte Stimmen; Bindung über den Taktstrich, Akkord,
  //     Pause + Lücke (Stimme 1), Terzenviertel (Stimme 2); Kopf: Titel,
  //     C-Dur, 4/4, Tempo 120 ---
  const rtAbc = {
    meta: { title: 'Round-Trip', keyFifths: 0, meters: [{ beats: 4, beatType: 4 }], tempoBpm: 120 },
    voices: [
      { id: '0', name: 'Rechte Hand', events: [
        { t: 0, dur: 1, midi: 60, step: 'c', alter: 0, octave: 4 },
        { t: 1, dur: 0.5, midi: 62, step: 'd', alter: 0, octave: 4 },
        { t: 1.5, dur: 0.5, midi: 64, step: 'e', alter: 0, octave: 4 },
        { t: 2, dur: 1, midi: 65, step: 'f', alter: 0, octave: 4 },
        { t: 2, dur: 0, midi: 69, chord: true, step: 'a', alter: 0, octave: 4 },
        { t: 3, dur: 2, midi: 67, step: 'g', alter: 0, octave: 4 }, // über Taktstrich
        { t: 5, dur: 1, midi: null },
        { t: 6, dur: 0.5, midi: 72, step: 'c', alter: 0, octave: 5 },
        { t: 7, dur: 1, midi: 74, step: 'd', alter: 0, octave: 5 }, // Lücke 6,5–7
      ] },
      { id: '1', name: 'Linke Hand', events: [
        { t: 0, dur: 4, midi: 48, step: 'c', alter: 0, octave: 3 },
        { t: 4, dur: 1 / 3, midi: 52, step: 'e', alter: 0, octave: 3 },
        { t: 4 + 1 / 3, dur: 1 / 3, midi: 55, step: 'g', alter: 0, octave: 3 },
        { t: 4 + 2 / 3, dur: 1 / 3, midi: 59, step: 'b', alter: 0, octave: 3 },
        { t: 5, dur: 3, midi: 60, step: 'c', alter: 0, octave: 4 },
      ] },
    ],
  };
  const abcRt = abcToMelody(exportAbc(rtAbc), { raw: true, voice: '1', voice2: '2' });
  if (!abcRt.info.twoVoices || abcRt.info.voice !== '1' || abcRt.info.voice2 !== '2'
    || abcRt.score.voices[0].name !== 'Rechte Hand' || abcRt.score.voices[1].name !== 'Linke Hand') {
    fail('ABC: zwei Stimmen/Namen (' + abcRt.score.voices.map((v) => v.name).join(',') + ')');
  } else {
    checkCanon('ABC v1 (Bindung, Akkord, Pause, Lücke)', rtAbc.voices[0].events, abcRt.score.voices[0].events, true, 8);
    checkCanon('ABC v2 (Terzenviertel)', rtAbc.voices[1].events, abcRt.score.voices[1].events, true, 8);
    checkMeta('ABC', rtAbc.meta, abcRt.score.meta);
  }

  // --- LilyPond A: Taktartenwechsel 4/4 → 3/4 → 4/4, zwei Stimmen
  //     (midi-only; die Roh-Namen sind „Stimme <id>“ – nicht prüfen) ---
  const rtLyA = {
    meta: { keyFifths: 0, meters: [{ beats: 4, beatType: 4 }, { beats: 3, beatType: 4 }] },
    voices: [
      { id: '0', events: [
        { t: 0, dur: 4, midi: 60 }, { t: 4, dur: 3, midi: 62 }, { t: 7, dur: 4, midi: 64 },
      ] },
      { id: '1', events: [
        { t: 0, dur: 2, midi: 48 }, { t: 2, dur: 2, midi: 55 },
        { t: 4, dur: 3, midi: 50 },
        { t: 7, dur: 2, midi: 52 }, { t: 9, dur: 2, midi: 55 },
      ] },
    ],
  };
  const lyRtA = lilypondToMelody(exportLilypond(rtLyA), { raw: true, voice: '1', voice2: '2' });
  checkCanon('LilyPond A v1 (Taktartenwechsel)', rtLyA.voices[0].events, lyRtA.score.voices[0].events, false, 11);
  checkCanon('LilyPond A v2', rtLyA.voices[1].events, lyRtA.score.voices[1].events, false, 11);
  checkMeta('LilyPond A', rtLyA.meta, lyRtA.score.meta);

  // --- LilyPond B: Bindung über Taktstrich + Akkord + Pause + Lücke ---
  const rtLyB = {
    meta: { keyFifths: 0, meters: [{ beats: 4, beatType: 4 }] },
    voices: [
      { id: '0', events: [
        { t: 0, dur: 2, midi: 60, step: 'c', alter: 0, octave: 4 },
        { t: 2, dur: 4, midi: 62, step: 'd', alter: 0, octave: 4 }, // über Taktstrich
        { t: 2, dur: 0, midi: 64, chord: true, step: 'e', alter: 0, octave: 4 },
        { t: 6, dur: 1, midi: null },
        { t: 7, dur: 1, midi: 67, step: 'g', alter: 0, octave: 4 },
      ] },
    ],
  };
  const lyRtB = lilypondToMelody(exportLilypond(rtLyB), { raw: true });
  checkCanon('LilyPond B (Bindung, Akkord, Pause, Lücke)', rtLyB.voices[0].events, lyRtB.score.voices[0].events, true, 8);

  // --- LilyPond C: G-Dur – F# (Tonart), F natur (explizit), F# wieder ---
  const rtLyC = {
    meta: { keyFifths: 1, meters: [{ beats: 4, beatType: 4 }] },
    voices: [
      { id: '0', events: [
        { t: 0, dur: 1, midi: 66, step: 'f', alter: 1, octave: 4 },
        { t: 1, dur: 1, midi: 65, step: 'f', alter: 0, octave: 4 },
        { t: 2, dur: 1, midi: 66, step: 'f', alter: 1, octave: 4 },
        { t: 3, dur: 1, midi: 67, step: 'g', alter: 0, octave: 4 },
      ] },
    ],
  };
  const lyRtC = lilypondToMelody(exportLilypond(rtLyC), { raw: true });
  checkCanon('LilyPond C (G-Dur, Vorzeichen-Gedächtnis)', rtLyC.voices[0].events, lyRtC.score.voices[0].events, true, 4);

  // --- MusicXML A: zwei Parts (Namen), Titel + Tempo; bars:100 (Default
  //     wäre 4 – immer angeben!) ---
  const rtMxA = {
    meta: { title: 'Test', keyFifths: 0, meters: [{ beats: 4, beatType: 4 }], tempoBpm: 120 },
    voices: [
      { id: '0', name: 'Rechte Hand', events: [
        { t: 0, dur: 1, midi: 60, step: 'c', alter: 0, octave: 4 },
        { t: 1, dur: 1, midi: 62, step: 'd', alter: 0, octave: 4 },
        { t: 2, dur: 2, midi: 64, step: 'e', alter: 0, octave: 4 },
      ] },
      { id: '1', name: 'Linke Hand', events: [
        { t: 0, dur: 2, midi: 48, step: 'c', alter: 0, octave: 3 },
        { t: 2, dur: 2, midi: 55, step: 'g', alter: 0, octave: 3 },
      ] },
    ],
  };
  const mxTextA = exportMusicXml(rtMxA);
  const mxPart1 = musicXmlToMelody(mxTextA, { raw: true, part: 1, bars: 100 });
  const mxPart2 = musicXmlToMelody(mxTextA, { raw: true, part: 2, bars: 100 });
  if (mxPart1.score.voices[0].name !== 'Rechte Hand' || mxPart2.score.voices[0].name !== 'Linke Hand') {
    fail('MusicXML: Part-Namen (' + mxPart1.score.voices[0].name + '/' + mxPart2.score.voices[0].name + ')');
  } else {
    checkMxl('MusicXML v1', rtMxA.voices[0].events, mxPart1.score.voices[0].events, true, 4);
    checkMxl('MusicXML v2', rtMxA.voices[1].events, mxPart2.score.voices[0].events, true, 4);
    checkMeta('MusicXML A', rtMxA.meta, mxPart1.score.meta);
  }

  // --- MusicXML B: Terzenviertel + punktierte Akkorddauer + Bindungs-
  //     Zerlegung über den Taktstrich; endet auf Taktgrenze (8 Schläge) ---
  const rtMxB = {
    meta: { keyFifths: 0, meters: [{ beats: 4, beatType: 4 }] },
    voices: [
      { id: '0', events: [
        { t: 0, dur: 1 / 3, midi: 60, step: 'c', alter: 0, octave: 4 },
        { t: 1 / 3, dur: 1 / 3, midi: 62, step: 'd', alter: 0, octave: 4 },
        { t: 2 / 3, dur: 1 / 3, midi: 64, step: 'e', alter: 0, octave: 4 },
        { t: 1, dur: 1.5, midi: 67, step: 'g', alter: 0, octave: 4 },
        { t: 1, dur: 0, midi: 71, chord: true, step: 'b', alter: 0, octave: 4 },
        { t: 2.5, dur: 1.75, midi: 72, step: 'c', alter: 0, octave: 5 }, // 1,5 + 0,25
        { t: 4.25, dur: 0.75, midi: 74, step: 'd', alter: 0, octave: 5 },
        { t: 5, dur: 1, midi: 76, step: 'e', alter: 0, octave: 5 },
        { t: 6, dur: 1, midi: 77, step: 'f', alter: 0, octave: 5 },
        { t: 7, dur: 1, midi: 79, step: 'g', alter: 0, octave: 5 },
      ] },
    ],
  };
  const mxRtB = musicXmlToMelody(exportMusicXml(rtMxB), { raw: true, bars: 100 });
  checkMxl('MusicXML B (Tuplet, Bindung, Akkord)', rtMxB.voices[0].events, mxRtB.score.voices[0].events, true, 8);

  // --- MusicXML C: Taktartenwechsel (midi-only) ---
  const rtMxC = {
    meta: { keyFifths: 0, meters: [{ beats: 4, beatType: 4 }, { beats: 3, beatType: 4 }] },
    voices: [
      { id: '0', events: [
        { t: 0, dur: 4, midi: 60 }, { t: 4, dur: 3, midi: 62 }, { t: 7, dur: 4, midi: 64 },
      ] },
    ],
  };
  const mxRtC = musicXmlToMelody(exportMusicXml(rtMxC), { raw: true, bars: 100 });
  checkMxl('MusicXML C (Taktartenwechsel)', rtMxC.voices[0].events, mxRtC.score.voices[0].events, false, 11);
  checkMeta('MusicXML C', rtMxC.meta, mxRtC.score.meta);

  // --- MIDI A: zwei Stimmen → zwei Kanäle, Tempo; Dirigenten-Spur (Format 1,
  //     3 Spuren, Division 480); parseOnsets liest die Datei fehlerfrei ---
  const midiBytesA = exportMidi(rtMxA);
  const midiRtA = readPairs(midiBytesA);
  checkPairs('MIDI A (2 Stimmen, Tempo)', expectedPairs(rtMxA), midiRtA.pairs);
  if (midiRtA.fmt === 1 && midiRtA.ntrk === 3 && midiRtA.div === 480) {
    console.log('PASS Round-Trip: MIDI A Header (format 1, 3 Spuren, Division 480)');
  } else {
    fail(`MIDI A Header (${midiRtA.fmt}/${midiRtA.ntrk}/${midiRtA.div})`);
  }
  const onsA = parseOnsets(midiBytesA);
  if (onsA.division === 480 && onsA.ons.length === 5) {
    console.log('PASS Round-Trip: MIDI A parseOnsets (5 Onsets, Division 480)');
  } else {
    fail(`MIDI A parseOnsets (${onsA.division}/${onsA.ons.length})`);
  }

  // --- MIDI B: Akkord (geteilte On/Off-Zeiten) + Terzenviertel + Pause ---
  const rtMidiB = {
    meta: { keyFifths: 0, meters: [{ beats: 4, beatType: 4 }] },
    voices: [
      { id: '0', events: [
        { t: 0, dur: 1, midi: 60, step: 'c', alter: 0, octave: 4 },
        { t: 0, dur: 0, midi: 64, chord: true, step: 'e', alter: 0, octave: 4 },
        { t: 1, dur: 1 / 3, midi: 62, step: 'd', alter: 0, octave: 4 },
        { t: 1 + 1 / 3, dur: 1 / 3, midi: 64, step: 'e', alter: 0, octave: 4 },
        { t: 2, dur: 2, midi: 67, step: 'g', alter: 0, octave: 4 },
        { t: 4.5, dur: 1, midi: null },
        { t: 5.5, dur: 1, midi: 72, step: 'c', alter: 0, octave: 5 },
      ] },
    ],
  };
  const midiRtB = readPairs(exportMidi(rtMidiB));
  checkPairs('MIDI B (Akkord, Tuplet, Pause)', expectedPairs(rtMidiB), midiRtB.pairs);
  const chordB = midiRtB.pairs.filter((p) => p.on === 0);
  if (chordB.length === 2 && chordB[0].off === chordB[1].off) {
    console.log('PASS Round-Trip: MIDI B Akkord (geteilte On/Off-Zeiten)');
  } else {
    fail('MIDI B Akkord ' + JSON.stringify(chordB));
  }

  // --- MIDI C: Taktartenwechsel (Dirigenten-Spur) + kein Tempo (Time-Sig-
  //     Meta-Event muss wohlgeformt sein – parseOnsets überspringt es) ---
  const rtMidiC = {
    meta: { meters: [{ beats: 4, beatType: 4 }, { beats: 3, beatType: 4 }] },
    voices: [
      { id: '0', events: [
        { t: 0, dur: 4, midi: 60 }, { t: 4, dur: 3, midi: 62 }, { t: 7, dur: 4, midi: 64 },
      ] },
    ],
  };
  const midiBytesC = exportMidi(rtMidiC);
  const midiRtC = readPairs(midiBytesC);
  checkPairs('MIDI C (Taktartenwechsel)', expectedPairs(rtMidiC), midiRtC.pairs);
  try {
    const onsC = parseOnsets(midiBytesC);
    if (onsC.ons.length === 3) {
      console.log('PASS Round-Trip: MIDI C Dirigenten-Spur (Time-Sig wohlgeformt)');
    } else {
      fail(`MIDI C parseOnsets (${onsC.ons.length} Onsets)`);
    }
  } catch (err) {
    fail('MIDI C parseOnsets: ' + err.message);
  }

  if (ok) console.log('PASS Round-Trip: IR → ABC/LilyPond/MusicXML/MIDI → Parser (alle Round-Trips)');
}

// 15) Dolmetscher – Phase 3: melodyToScore (Veeh-Melodie → neutrale IR).
//     Quelle ohne parsebaren Quelltext (Browser-Minimal-OMR) kennt nur die
//     erkannte Melodie; die Helper rechnen die Veeh-Namen über das Harfen-
//     Profil zurück in MIDI (Saite n = baseMidi + n − 1). Geprüft: Tonhöhen,
//     sequentielle Onsets, Pausen (midi:null), Akkordtöne (beats=0 → dur:0 +
//     chord), Fehler bei unbekannten Namen – plus Round-Trip IR → ABC → Roh-
//     Parser (Dauern/Onsets/Tonhöhen bleiben erhalten).
{
  let ok = true;
  const fail = (w) => { console.log(`FAIL melodyToScore: ${w}`); ok = false; process.exitCode = 1; };
  const prof = HARP_PROFILES.standard25;
  const nameOf = (midi) => Object.keys(prof.noteToString)
    .find((k) => prof.noteToString[k] === midi - prof.baseMidi + 1);
  const toMidi = (name) => prof.baseMidi + prof.noteToString[name] - 1;

  // Fixture: 4/4, genau 4 Schläge – Note + Akkordton, Pause, punktierte
  // Achtel-Gruppe, Viertel. C4/D4/E4/F4 liegen im Harfen-Umfang (55–79).
  const melody = [
    { note: nameOf(60), beats: 1 },
    { note: nameOf(62), beats: 0 },
    { note: 'PAUSE', beats: 0.5 },
    { note: nameOf(64), beats: 1.5 },
    { note: nameOf(65), beats: 1 },
  ];
  const score = melodyToScore(melody, {
    baseMidi: prof.baseMidi, noteToString: prof.noteToString,
  });
  const evs = score.voices[0].events;
  // Reihenfolge wie normalizeScore: gleicher Onset, erst der Akkordton
  // (dur 0), dann der Hauptton.
  const expect = [
    { t: 0, dur: 0, midi: 62, chord: true },
    { t: 0, dur: 1, midi: 60 },
    { t: 1, dur: 0.5, midi: null },
    { t: 1.5, dur: 1.5, midi: 64 },
    { t: 3, dur: 1, midi: 65 },
  ];
  if (evs.length !== expect.length) {
    fail(`Anzahl Events (${evs.length} statt ${expect.length})`);
  } else {
    for (let i = 0; i < expect.length; i++) {
      const got = evs[i], want = expect[i];
      if (got.t !== want.t || got.dur !== want.dur || got.midi !== want.midi
        || !!got.chord !== !!want.chord) {
        fail(`Event ${i}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
      }
    }
  }
  // Name→MIDI-Rückrechnung muss exakt sein (alle Saiten des Profils)
  let namesOk = true;
  for (const [name, s] of Object.entries(prof.noteToString)) {
    if (toMidi(name) !== prof.baseMidi + s - 1) namesOk = false;
  }
  if (!namesOk) fail('Name→MIDI-Rückrechnung');
  // Unbekannter Noten-Name → Fehler (nicht stillschweigend überspringen)
  try {
    melodyToScore([{ note: 'X9', beats: 1 }], {
      baseMidi: prof.baseMidi, noteToString: prof.noteToString,
    });
    fail('unbekannter Name hätte werfen sollen');
  } catch { /* erwartet */ }

  // Round-Trip: IR → ABC-Export → Roh-Parser (Onsets/Dauern/Tonhöhen)
  const abcText = exportAbc(score);
  const { score: reScore } = abcToMelody(abcText, { raw: true });
  const flat = (s) => s.voices[0].events
    .map((e) => [Math.round(e.t * 1e5) / 1e5, Math.round(e.dur * 1e5) / 1e5, e.midi])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const a = JSON.stringify(flat(score)), b = JSON.stringify(flat(reScore));
  if (a !== b) { fail(`ABC-Round-Trip:\n  orig: ${a}\n  re  : ${b}`); }

  if (ok) console.log('PASS melodyToScore: Veeh-Melodie → IR (Tonhöhen, Onsets, Pause, Akkord) + ABC-Round-Trip');
}

// --- Zweite Stimme: mergeVoices – zwei Roh-Stimmen → Zeit-Modus-Melodie
// mit gemeinsamem Versatz (Phase 1 „2. Stimme nachladen") ---------------
import { mergeVoices, onsetSignature, matchPagesByGrid, matchDocPages, cutEventsAt } from '../js/merge.js';
import { midiNoteName } from '../js/midi.js';

{
  let ok = true;
  const fail = (msg) => { console.log('FAIL mergeVoices:', msg); ok = false; process.exitCode = 1; };

  // Roh-Stimmen (IR-Events wie musicXmlToMelody({raw:true})):
  // Stimme 1: C-Dur-Melodie (c'-d'-e'), Stimme 2: Baß (c-g)
  const a = [
    { t: 0, dur: 1, midi: 60 },
    { t: 1, dur: 1, midi: 62 },
    { t: 2, dur: 2, midi: 64 },
  ];
  const b = [
    { t: 0, dur: 2, midi: 48 },
    { t: 2, dur: 2, midi: 43 },
  ];

  // 1) Gemeinsamer Fit über den Vereinigungs-Umfang (43–64): unterhalb des
  //    Default-Umfangs 55–79 → bester Oktav-Versatz +12, alle Töne spielbar
  const r = mergeVoices(a, b);
  if (r.info.autoShift !== 12 || r.info.octaveShift !== 12) {
    fail('autoShift/octaveShift ' + r.info.autoShift + '/' + r.info.octaveShift);
  } else if (r.info.transposed !== 5 || r.info.transposed1 !== 3 || r.info.transposed2 !== 2) {
    fail('transposed ' + JSON.stringify([r.info.transposed, r.info.transposed1, r.info.transposed2]));
  } else if (r.info.outOfRange.length !== 0) {
    fail('outOfRange ' + JSON.stringify(r.info.outOfRange));
  } else if (JSON.stringify(r.info.range) !== '[43,64]') {
    fail('range ' + JSON.stringify(r.info.range));
  } else {
    console.log('PASS mergeVoices: gemeinsamer Fit über Vereinigungs-Umfang (autoShift +12, 3+2 Töne transponiert)');
  }

  // 2) Zeit-Modus: jeder Eintrag trägt t + voice, sortiert nach (t, voice),
  //    beide Stimmen bei t=0
  const pairs = r.melody.map((m) => `${m.voice}:${m.t}`);
  if (r.melody.length !== 5) {
    fail('Melodie-Länge ' + r.melody.length);
  } else if (JSON.stringify([...pairs].sort()) !== JSON.stringify(['0:0', '0:1', '0:2', '1:0', '1:2'].sort())) {
    fail('voice:t-Paare ' + JSON.stringify(pairs));
  } else {
    let sortedOk = true;
    for (let i = 1; i < r.melody.length; i++) {
      const x = r.melody[i - 1], y = r.melody[i];
      if (y.t < x.t || (y.t === x.t && y.voice < x.voice)) sortedOk = false;
    }
    if (!sortedOk) fail('Melodie nicht nach (t, voice) sortiert');
    else if (!r.melody.some((m) => m.t === 0 && m.voice === 0)
      || !r.melody.some((m) => m.t === 0 && m.voice === 1)) fail('t=0 nicht in beiden Stimmen');
    else console.log('PASS mergeVoices: Zeit-Modus (t + voice, sortiert, beide Stimmen bei t=0)');
  }

  // 3) totalBeats = Spanne (nicht Summe – beide Stimmen würden sich doppeln)
  if (Math.abs(r.info.totalBeats - 4) > 1e-9) fail('totalBeats ' + r.info.totalBeats);
  else console.log('PASS mergeVoices: totalBeats = Spanne (4, nicht Summe 8)');

  // 4) offsetBeats: Stimme 2 startet 4 Schläge später → Spanne wächst auf 8
  const rOff = mergeVoices(a, b, { offsetBeats: 4 });
  if (Math.abs(rOff.info.totalBeats - 8) > 1e-9) fail('offsetBeats-Spanne ' + rOff.info.totalBeats);
  else if (!rOff.melody.some((m) => m.voice === 1 && m.t === 4)
    || !rOff.melody.some((m) => m.voice === 1 && m.t === 6)) fail('offsetBeats-Onsets');
  else console.log('PASS mergeVoices: offsetBeats verschiebt Onsets von Stimme 2 (Spanne 8)');

  // 5) Pausen (midi=null) lassen Zeit vergehen, ohne Note zu erzeugen
  const rRest = mergeVoices(
    [{ t: 0, dur: 1, midi: null }, { t: 1, dur: 1, midi: 60 }],
    [{ t: 0, dur: 2, midi: 48 }],
    { min: 40, max: 80 });
  if (rRest.melody.length !== 2) fail('Pause: Melodie-Länge ' + rRest.melody.length);
  else if (rRest.melody.some((m) => m.note === 'PAUSE')) fail('Pause: PAUSE-Eintrag');
  else if (!rRest.melody.some((m) => m.voice === 0 && m.t === 1)) fail('Pause: Ton nach Pause bei t=1');
  else console.log('PASS mergeVoices: Pause (midi=null) vergeht ohne Note');

  // 6) Akkordtöne (dur=0/chord) tragen beats=0 und teilen den Onset
  const rCh = mergeVoices(
    [{ t: 0, dur: 1, midi: 60 }, { t: 0, dur: 0, midi: 64, chord: true }],
    [{ t: 0, dur: 1, midi: 48 }],
    { min: 40, max: 80 });
  const zeros = rCh.melody.filter((m) => m.beats === 0);
  if (rCh.melody.length !== 3 || zeros.length !== 1 || zeros[0].voice !== 0) {
    fail('Akkord ' + JSON.stringify(rCh.melody));
  } else console.log('PASS mergeVoices: Akkordton beats=0 (geteilter Onset)');

  // 7) Außerhalb des Umfangs → PAUSE + Meldung mit Stimmen-Zuordnung
  const rOut = mergeVoices(
    [{ t: 0, dur: 2, midi: 60 }],
    [{ t: 0, dur: 1, midi: 48 }, { t: 1, dur: 1, midi: 100 }],
    { min: 55, max: 79 });
  const outEntry = rOut.melody.find((m) => m.note === 'PAUSE');
  if (!outEntry) fail('außerhalb: kein PAUSE-Eintrag');
  else if (outEntry.outOfRange !== midiNoteName(100)) fail('außerhalb: outOfRange ' + outEntry.outOfRange);
  else if (!rOut.info.outOfRange.some((s) => s.endsWith('(2. Stimme)'))) {
    fail('außerhalb: keine Stimmen-Zuordnung ' + JSON.stringify(rOut.info.outOfRange));
  } else console.log('PASS mergeVoices: außerhalb → PAUSE + Zuordnung „(2. Stimme)“');

  // 8) SVG-Render: zweifarbige Striche (Stimme 1 rot, Stimme 2 blau)
  try {
    const svg = generateVeehSvg('Zwei-Stimmen-Merge', '', r.melody, { dyQuarter: 40 });
    if (!svg.includes('stroke="#2c60c1"')) fail('SVG: Stimme 2 blau fehlt');
    else if (!svg.includes('stroke="#c1272d" stroke-width="3"')) fail('SVG: Stimme 1 rot fehlt');
    else console.log('PASS mergeVoices: SVG-Render (zweifarbig: #c1272d / #2c60c1)');
  } catch (e) { fail('SVG-Render warf: ' + e.message); }

  // 9) Ende-zu-Ende: 2-Part-MusicXML → roh × 2 → Merge (inkl. barBeats im
  //    Roh-Pfad, den die Taktgrenzen des Merges brauchen – Taktbereich,
  //    Schnitt an Taktwechseln). Part 2 bewusst
  //    OHNE <time>/<key> – MusikXML-Konvention: andere Parts erben die
  //    Attribute aus Part 1 (Erbteilung in musicxml.js); 2/4 → keine
  //    Auffüllung kurzer Takte, Taktgrenzen [0,2,4].
  const xml2 = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Sopran</part-name></score-part>
    <score-part id="P2"><part-name>Baß</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions><key><fifths>0</fifths></key>
        <time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration></note>
    </measure>
    <measure number="2">
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>2</divisions></attributes>
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration></note>
    </measure>
    <measure number="2">
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>
    </measure>
  </part>
</score-partwise>`;
  const inf2 = parseMusicXmlInfo(xml2);
  if (inf2.parts !== 2 || inf2.partNames[1] !== 'Baß'
    || inf2.notesPerPart[0] !== 3 || inf2.notesPerPart[1] !== 2) {
    fail('parseMusicXmlInfo (2 Parts) ' + JSON.stringify(inf2));
  } else console.log('PASS parseMusicXmlInfo: 2 Parts (Namen + Noten je Part)');
  const ra2 = musicXmlToMelody(xml2, { part: 1, bars: 2, raw: true });
  const rb2 = musicXmlToMelody(xml2, { part: 2, bars: 2, raw: true });
  if (!ra2.info.barBeats || JSON.stringify(ra2.info.barBeats) !== '[0,2,4]') {
    fail('roh barBeats ' + JSON.stringify(ra2.info.barBeats));
  } else console.log('PASS MusicXML roh: barBeats im Roh-Pfad (Taktgrenzen des Merges)');
  const rM = mergeVoices(ra2.score.voices[0].events, rb2.score.voices[0].events, { min: 55, max: 79 });
  // Vereinigung 55–64 liegt vollständig im Umfang → kein Versatz nötig
  if (rM.info.transposed !== 0 || rM.info.autoShift !== 0) {
    fail('e2e transposed/autoShift ' + rM.info.transposed + '/' + rM.info.autoShift);
  } else if (rM.melody.length !== 5) {
    fail('e2e Melodie-Länge ' + rM.melody.length);
  } else if (JSON.stringify(rM.info.range) !== '[55,64]') {
    fail('e2e range ' + JSON.stringify(rM.info.range));
  } else if (Math.abs(rM.info.totalBeats - 4) > 1e-9) {
    // Spanne, nicht Summe: beide Stimmen enden mit dem letzten Ton auf Schlag 4
    // (2/4 × 2 Takte) – die Summe (6) würde die gemeinsame Zeit doppeln.
    fail('e2e totalBeats ' + rM.info.totalBeats);
  } else console.log('PASS mergeVoices: Ende-zu-Ende 2-Part-MusicXML (roh → Merge, kein Versatz nötig)');

  if (!ok) console.log('FAIL mergeVoices: siehe Einzelmeldungen oben');
}

// --- Zweite Stimme aus anderer Seite: Raster-Signatur + Seiten-Zuordnung
// (Phase 2a „2. Stimme aus anderem Seite") --------------------------------
{
  let ok = true;
  const fail = (msg) => { console.log('FAIL matchPages:', msg); ok = false; process.exitCode = 1; };

  // 1) onsetSignature: doppelfreie, sortierte Onset-Liste als Signatur
  const sig = onsetSignature([
    { t: 2, dur: 1, midi: 60 }, { t: 0, dur: 1, midi: 62 },
    { t: 2, dur: 1, midi: 64 }, // gleicher Onset (Akkordton) – zählt einmal
    { t: 1, dur: 1, midi: 63 },
  ]);
  if (sig !== '0,1,2') fail('onsetSignature ' + JSON.stringify(sig));
  else console.log('PASS onsetSignature: doppelfrei + sortiert (0,1,2)');
  if (onsetSignature([]) !== '') fail('onsetSignature leer ' + JSON.stringify(onsetSignature([])));
  else console.log('PASS onsetSignature: ohne Noten → leere Signatur');

  // 2) Grundfall: eine Stimme-2-Seite findet ihre Gegen-Seite (gleiches
  //    Raster), die zugeordnete Seite verlässt die 1.-Stimme-Reihe.
  let m = matchPagesByGrid(['Raster A', 'Raster A'], [1]);
  if (m.pairs.length !== 1 || m.pairs[0].v2 !== 1 || m.pairs[0].flow !== 0
    || m.unmatched.length !== 0 || JSON.stringify(m.flow) !== '[0]') {
    fail('Grundfall ' + JSON.stringify(m));
  } else console.log('PASS matchPagesByGrid: Paar (v2=1 → flow=0), Rest-Reihe [0]');

  // 3) Mehrere Paare in Dokumentreihenfolge (Hausschlüsseltanz-Fall:
  //    Seite 2 → Seite 0, Seite 3 → Seite 1). Die Gegen-Seiten (0, 1)
  //    bleiben als Stimme-1-Seiten in der Reihe, nur die Wahl-Seiten
  //    (2, 3) verlassen sie.
  m = matchPagesByGrid(['A', 'B', 'A', 'B'], [2, 3]);
  if (m.pairs.length !== 2 || m.pairs[0].v2 !== 2 || m.pairs[0].flow !== 0
    || m.pairs[1].v2 !== 3 || m.pairs[1].flow !== 1
    || JSON.stringify(m.flow) !== '[0,1]') {
    fail('Mehrfachpaare ' + JSON.stringify(m));
  } else console.log('PASS matchPagesByGrid: zwei Paare (2→0, 3→1), Gegen-Seiten bleiben in Reihe');

  // 4) Eine Seite kann nicht ihr eigenes Gegenstück sein (wahl = einzige
  //    Seite → kein Paar, bleibt in der Reihe als Stimme 1 dran)
  m = matchPagesByGrid(['A'], [0]);
  if (m.pairs.length !== 0 || m.unmatched.length !== 1 || m.unmatched[0] !== 0
    || JSON.stringify(m.flow) !== '[0]') {
    fail('Selbst-Ausschluss ' + JSON.stringify(m));
  } else console.log('PASS matchPagesByGrid: eigene Seite schließt sich aus (unmatched, bleibt in Reihe)');

  // 5) Belegung in Dokumentreihenfolge: Seite 2 (Raster B) nimmt die erste
  //    freie Gegen-Seite mit Raster B → Seite 1. Seite 3 (Raster C) findet
  //    kein C in der Reihe → unmatched; Seite 1 bleibt als Stimme 1 dran.
  m = matchPagesByGrid(['A', 'B', 'B', 'C'], [2, 3]);
  if (m.pairs.length !== 1 || m.pairs[0].v2 !== 2 || m.pairs[0].flow !== 1
    || m.unmatched.length !== 1 || m.unmatched[0] !== 3
    || JSON.stringify(m.flow) !== '[0,1,3]') {
    fail('Belegung ' + JSON.stringify(m));
  } else console.log('PASS matchPagesByGrid: erste freie Gegen-Seite (2→1), C unmatched');

  // 6) Seite ohne Noten (leere Signatur) kann kein Paar bilden
  m = matchPagesByGrid(['', 'A'], [0]);
  if (m.pairs.length !== 0 || m.unmatched.length !== 1 || m.unmatched[0] !== 0) {
    fail('leere Signatur ' + JSON.stringify(m));
  } else console.log('PASS matchPagesByGrid: leere Signatur → unmatched');

  // 7) Ende-zu-Ende der Kette: zwei synthetische „Seiten" mit gleichem
  //    Raster, unterschiedlichen Tönen → Signatur gleich → Paar → Merge →
  //    Zeit-Modus mit beiden Stimmen (Kern des Hausschlüsseltanz-Falls:
  //    Stimme 1 von Seite 4, Stimme 2 von Seite 5 – gleiches Raster).
  const seite1 = [
    { t: 0, dur: 1, midi: 60 }, { t: 1, dur: 1, midi: 62 }, { t: 2, dur: 2, midi: 64 },
  ];
  const seite2 = [
    { t: 0, dur: 1, midi: 48 }, { t: 1, dur: 1, midi: 50 }, { t: 2, dur: 2, midi: 52 },
  ];
  const g1 = onsetSignature(seite1);
  const g2 = onsetSignature(seite2);
  if (g1 !== g2) fail('Raster der Testseiten stimmt nicht überein');
  else {
    const mm = matchPagesByGrid([g1, g2], [1]);
    if (mm.pairs.length !== 1 || mm.pairs[0].v2 !== 1 || mm.pairs[0].flow !== 0) {
      fail('E2E-Paar ' + JSON.stringify(mm));
    } else {
      const r = mergeVoices(seite1, seite2, { min: 43, max: 79 });
      const v0 = r.melody.filter((x) => x.voice === 0).length;
      const v1 = r.melody.filter((x) => x.voice === 1).length;
      if (v0 !== 3 || v1 !== 3) fail('E2E-Stimmen ' + v0 + '/' + v1);
      else if (!r.melody.every((x) => typeof x.t === 'number')) fail('E2E Zeit-Modus fehlt');
      else console.log('PASS E2E: Seiten mit gleichem Raster → Paar → Merge (3+3 Ereignisse, Zeit-Modus)');
    }
  }

  if (!ok) console.log('FAIL matchPages: siehe Einzelmeldungen oben');
}

// --- Zweite Stimme aus anderem Dokument: Dokument-übergreifendes
// Raster-Matching (Phase 2b „2. Stimme aus anderem Dokument") -------------
{
  let ok = true;
  const fail = (msg) => { console.log('FAIL matchDocPages:', msg); ok = false; process.exitCode = 1; };

  // 1) Grundfall: Dokument-Seite findet ihre Gegen-Seite in der Haupt-Reihe
  let dm = matchDocPages(['Raster A', 'Raster B'], ['Raster A'], [0]);
  if (dm.pairs.length !== 1 || dm.pairs[0].doc !== 0 || dm.pairs[0].flow !== 0
    || dm.unmatched.length !== 0) {
    fail('Grundfall ' + JSON.stringify(dm));
  } else console.log('PASS matchDocPages: Paar (Dokument 0 → Haupt 0)');

  // 2) First-Fit in Reihenfolge: zwei Dokument-Seiten (beides Raster A)
  //    belegen die erste und nächste freie Gegen-Seite (0 und 2, nicht 1).
  dm = matchDocPages(['A', 'B', 'A'], ['A', 'A'], [0, 1]);
  if (dm.pairs.length !== 2 || dm.pairs[0].doc !== 0 || dm.pairs[0].flow !== 0
    || dm.pairs[1].doc !== 1 || dm.pairs[1].flow !== 2 || dm.unmatched.length !== 0) {
    fail('First-Fit ' + JSON.stringify(dm));
  } else console.log('PASS matchDocPages: First-Fit (0→0, 1→2)');

  // 3) Keine Gegen-Seite mit gleichem Raster → unzugeordnet (der
  //    Orchestrator merget nicht und meldet es).
  dm = matchDocPages(['A'], ['C'], [0]);
  if (dm.pairs.length !== 0 || dm.unmatched.length !== 1 || dm.unmatched[0] !== 0) {
    fail('kein Gegenstück ' + JSON.stringify(dm));
  } else console.log('PASS matchDocPages: fremdes Raster → unmatched');

  // 4) Dokument-Seite ohne Noten (leere Signatur) → unmatched
  dm = matchDocPages(['A'], [''], [0]);
  if (dm.pairs.length !== 0 || dm.unmatched.length !== 1) {
    fail('Seite ohne Noten ' + JSON.stringify(dm));
  } else console.log('PASS matchDocPages: Seite ohne Noten → unmatched');

  // 5) Eine Haupt-Seite wird nur einmal gebraucht: zweites Paar → unmatched
  dm = matchDocPages(['A'], ['A', 'A'], [0, 1]);
  if (dm.pairs.length !== 1 || dm.pairs[0].doc !== 0 || dm.pairs[0].flow !== 0
    || dm.unmatched.length !== 1 || dm.unmatched[0] !== 1) {
    fail('Haupt-Seite doppelt ' + JSON.stringify(dm));
  } else console.log('PASS matchDocPages: Haupt-Seite nur einmal (1→unmatched)');

  // 6) Leere Auswahl → nichts zu tun (Dokument geladen, nichts angewählt)
  dm = matchDocPages(['A'], ['A'], []);
  if (dm.pairs.length !== 0 || dm.unmatched.length !== 0) {
    fail('leere Auswahl ' + JSON.stringify(dm));
  } else console.log('PASS matchDocPages: leere Auswahl → nichts');

  // 7) Ende-zu-Ende: Haupt- und Zweit-Dokument mit gleichem Raster,
  //    unterschiedlichen Tönen → Zuordnung → Merge → Zeit-Modus, beide
  //    Stimmen (Kern des Falls: zwei getrennte Einzel-Seiten-PDFs).
  const haupt = [
    { t: 0, dur: 1, midi: 60 }, { t: 1, dur: 1, midi: 62 }, { t: 2, dur: 2, midi: 64 },
  ];
  const zweit = [
    { t: 0, dur: 1, midi: 48 }, { t: 1, dur: 1, midi: 50 }, { t: 2, dur: 2, midi: 52 },
  ];
  const gh = onsetSignature(haupt);
  const gz = onsetSignature(zweit);
  if (gh !== gz) fail('Raster von Haupt/Zweit stimmt nicht überein');
  else {
    const md = matchDocPages([gh], [gz], [0]);
    if (md.pairs.length !== 1 || md.pairs[0].doc !== 0 || md.pairs[0].flow !== 0) {
      fail('E2E-Paar ' + JSON.stringify(md));
    } else {
      const r = mergeVoices(haupt, zweit, { min: 43, max: 79 });
      const v0 = r.melody.filter((x) => x.voice === 0).length;
      const v1 = r.melody.filter((x) => x.voice === 1).length;
      if (v0 !== 3 || v1 !== 3) fail('E2E-Stimmen ' + v0 + '/' + v1);
      else if (!r.melody.every((x) => typeof x.t === 'number')) fail('E2E Zeit-Modus fehlt');
      else console.log('PASS E2E: getrennte Dokumente, gleiches Raster → Zuordnung → Merge (3+3, Zeit-Modus)');
    }
  }

  if (!ok) console.log('FAIL matchDocPages: siehe Einzelmeldungen oben');
}

// --- Zweite Stimme aus anderem Dokument, weitere Dateitypen
// (Phase 2c): Signatur ohne Pausen + Schnitt von Roh-Events --------------
{
  let ok = true;
  const fail = (msg) => { console.log('FAIL voice2Types:', msg); ok = false; process.exitCode = 1; };

  // 1) onsetSignature: Pausen (midi = null) sind keine Angriffe – der MIDI-
  //    Parser kennt nur Note-Ons, das OMR-Blatt trägt Pausen-Onsets.
  const sig = onsetSignature([
    { t: 0, dur: 1, midi: 60 }, { t: 1, dur: 1, midi: null }, { t: 2, dur: 1, midi: 62 },
  ]);
  if (sig !== '0,2') fail('Signatur mit Pause ' + JSON.stringify(sig));
  else console.log('PASS onsetSignature: Pausen zählen nicht mit (0,2)');

  // 2) Quelltyp-übergreifend: OMR-Seite (mit Pausen-Onsets) vs. MIDI-Stimme
  //    (ohne Pausen) → gleiche Signatur → Paar (Kern des 2c-Falls).
  const ocr = [
    { t: 0, dur: 1, midi: 60 }, { t: 1, dur: 1, midi: null }, { t: 2, dur: 1, midi: 62 },
  ];
  const midi = [
    { t: 0, dur: 1, midi: 60 }, { t: 2, dur: 1, midi: 55 },
  ];
  if (onsetSignature(ocr) !== onsetSignature(midi)) fail('Quelltyp-übergreifende Signatur');
  else {
    const dm = matchDocPages([onsetSignature(ocr)], [onsetSignature(midi)], [0]);
    if (dm.pairs.length !== 1 || dm.pairs[0].doc !== 0 || dm.pairs[0].flow !== 0) {
      fail('Quelltyp-übergreifendes Paar ' + JSON.stringify(dm));
    } else console.log('PASS Quelltyp-übergreifend: OMR-Raster (mit Pausen) ≡ MIDI-Raster → Paar');
  }

  // 3) cutEventsAt: Onsets ab endBeat fallen raus, letzter Event wird gekappt
  const evs = [
    { t: 0, dur: 2, midi: 60 }, { t: 2, dur: 4, midi: 64 }, { t: 6, dur: 1, midi: 65 },
  ];
  const cut = cutEventsAt(evs, 3);
  if (cut.length !== 2 || cut[0].dur !== 2 || cut[1].dur !== 1) {
    fail('cutEventsAt Schnitt ' + JSON.stringify(cut));
  } else console.log('PASS cutEventsAt: Schnitt bei 3 (2 Events, Dauer gekappt)');
  const cutAll = cutEventsAt(evs, 100);
  if (cutAll.length !== 3) fail('cutEventsAt ganz ' + cutAll.length);
  else console.log('PASS cutEventsAt: Ende jenseits aller Events → nichts verloren');
  const cutEmpty = cutEventsAt(evs, 0);
  if (cutEmpty.length !== 0) fail('cutEventsAt leer ' + cutEmpty.length);
  else console.log('PASS cutEventsAt: Schnitt vor allen Events → leer');

  if (!ok) console.log('FAIL voice2Types: siehe Einzelmeldungen oben');
}

// --- pagesToRawScore: OMR-Seiten als Roh-IR inkl. zweiter Stimme ----------
// Regression für die Dolmetscher-Ziele (Notationstext/MIDI-Export) mit
// zweiter Stimme: buildExportScore (app.js) ruft musicxml.js
// pagesToRawScore – vorher warf der Export mit zweiter Stimme (Part-/
// Seiten-Wahl, Zweit-Dokument) und schloss so den Notationstext-Editor
// in der Vorschau aus (OMR aus zwei Seiten → ABC/LilyPond).
import { pagesToRawScore } from '../js/musicxml.js';
{
  const fail = (w) => { console.log(`FAIL pagesToRawScore: ${w}`); process.exitCode = 1; };
  // Minimal-MusicXML: 3/4, divisions=1, Viertel-Notes.
  // Note = [step, octave, alter, dur] oder Pause = [null, dur].
  const noteXml = (n) => (n.length === 2
    ? `<note><rest/><duration>${n[1]}</duration></note>`
    : `<note><pitch><step>${n[0]}</step><alter>${n[2]}</alter><octave>${n[1]}</octave></pitch>`
      + `<duration>${n[3]}</duration><type>quarter</type></note>`);
  const mxPage = (parts) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>${parts.map((_, i) => `<score-part id="P${i + 1}"><part-name>Stimme ${i + 1}</part-name></score-part>`).join('')}</part-list>
${parts.map((bars, pi) => `<part id="P${pi + 1}">${bars.map((bar, mi) => `<measure number="${mi + 1}">${pi === 0 && mi === 0 ? '<attributes><divisions>1</divisions><key><fifths>-2</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time></attributes>' : ''}${bar.map(noteXml).join('')}</measure>`).join('')}</part>`).join('')}
</score-partwise>`;
  // parts = [Stimme, …]; Stimme = [Takt, …]; Takt = [Note, …]
  // MusicXML schreibt <step> groß (STEP_SEMITONES); B♭/E♭ über <alter>-1.
  const page = (name, parts) => ({ name, musicxml: mxPage(parts) });
  const barA = [['C', 4, 0, 1], ['D', 4, 0, 1], ['E', 4, 0, 1]];
  const barB = [['F', 4, 0, 1], ['G', 4, 0, 1], ['A', 4, 0, 1]];
  const page1 = page('Seite 1', [[barA, barB]]);
  const voice2same = [[['G', 4, 0, 1], ['F', 4, 0, 1], ['E', 4, 0, 1]],
    [['D', 4, 0, 1], ['C', 4, 0, 1], ['B', 4, -1, 1]]];
  const page2same = page('Seite 2', [voice2same]);
  const voice2other = [[['G', 4, 0, 2], ['F', 4, 0, 1]],
    [['E', 4, 0, 1], ['D', 4, 0, 1], ['C', 4, 0, 1]]];
  const page2other = page('Seite 3', [voice2other]);
  const voiceP2 = [[['G', 3, 0, 1], ['A', 3, 0, 1], ['B', 3, -1, 1]],
    [['C', 4, 0, 1], ['B', 3, -1, 1], ['A', 3, 0, 1]]];
  const twoPart = page('Zwei Parts', [[barA, barB], voiceP2]);

  // 1) Eine Seite, keine Wahl → 1-Stimmen-IR, Meta der Seite
  const s1 = pagesToRawScore([page1]);
  if (s1.voices.length !== 1 || s1.voices[0].events.length !== 6) {
    fail(`eine Seite: ${s1.voices.length} Stimme(n), ${s1.voices[0].events.length} Events`);
  } else if (s1.meta.keyFifths !== -2 || s1.meta.meters[0].beats !== 3) {
    fail(`Meta: ${JSON.stringify(s1.meta)}`);
  } else console.log('PASS pagesToRawScore: eine Seite → 1 Stimme, 6 Events, Meta 3/4 + −2');

  // 2) Zweite Seite mit gleichem Raster (Seiten-Wahl) → 2 Stimmen,
  //    bündige Onsets (Versatz 0), eigene Tonhöhen
  const s2 = pagesToRawScore([page1, page2same], { v2Sel: [1] });
  const v0 = s2.voices[0].events;
  const v1 = s2.voices[1] ? s2.voices[1].events : [];
  if (s2.voices.length !== 2 || v0.length !== 6 || v1.length !== 6) {
    fail(`Seiten-Wahl: ${s2.voices.length} Stimme(n), ${v0.length}+${v1.length} Events`);
  } else if (v0.some((e, i) => e.t !== v1[i].t) || v0[0].t !== 0) {
    fail(`Seiten-Wahl Onsets: ${JSON.stringify(v0.map((e) => e.t))} vs ${JSON.stringify(v1.map((e) => e.t))}`);
  } else if (v0[0].midi === v1[0].midi) fail('Seiten-Wahl: gleiche Tonhöhen');
  else console.log('PASS pagesToRawScore: Seiten-Wahl (gleiches Raster) → 2 Stimmen, bündig');

  // 3) Zweite Seite mit fremdem Raster → keine Zuordnung → 1 Stimme
  const s3 = pagesToRawScore([page1, page2other], { v2Sel: [1] });
  // fremde Seite bleibt in der 1.-Stimme-Reihe: 6 + 5 Events (Seite 3 hat
  // 2+3 Viertel-Notes), keine zweite Stimme
  if (s3.voices.length !== 1 || s3.voices[0].events.length !== 11) {
    fail(`fremdes Raster: ${s3.voices.length} Stimme(n), ${s3.voices[0].events.length} Events`);
  } else console.log('PASS pagesToRawScore: fremdes Raster → keine 2. Stimme (1 Stimme, 11 Events)');

  // 4) voice2Part: anderer Part derselben Seite → 2 Stimmen
  const s4 = pagesToRawScore([twoPart], { voice2Part: 2 });
  if (s4.voices.length !== 2 || s4.voices[0].events.length !== 6
    || s4.voices[1].events.length !== 6) {
    fail(`voice2Part: ${s4.voices.length} Stimme(n)`);
  } else console.log('PASS pagesToRawScore: voice2Part → 2 Stimmen (je 6 Events)');

  // 5) Zweit-Dokument: Roh-Events mit gleichem Raster → Paar; fremd → none
  const docSame = [{ name: 'doc.mid', events: [
    { t: 0, dur: 1, midi: 67 }, { t: 1, dur: 1, midi: 66 }, { t: 2, dur: 1, midi: 65 },
    { t: 3, dur: 1, midi: 64 }, { t: 4, dur: 1, midi: 63 }, { t: 5, dur: 1, midi: 62 },
  ] }];
  const s5 = pagesToRawScore([page1], { docPages: docSame, docSel: [0] });
  if (s5.voices.length !== 2 || s5.voices[1].events.length !== 6) {
    fail(`doc gleiches Raster: ${s5.voices.length} Stimme(n)`);
  } else if (s5.voices[1].events[0].midi !== 67) fail('doc: Tonhöhen verloren');
  else console.log('PASS pagesToRawScore: Zweit-Dokument (gleiches Raster) → 2 Stimmen');
  const docOther = [{ name: 'doc.mid', events: [
    { t: 0, dur: 2, midi: 67 }, { t: 2, dur: 1, midi: 66 }, { t: 3, dur: 1, midi: 65 },
  ] }];
  const s6 = pagesToRawScore([page1], { docPages: docOther, docSel: [0] });
  if (s6.voices.length !== 1) fail(`doc fremdes Raster: ${s6.voices.length} Stimme(n)`);
  else console.log('PASS pagesToRawScore: Zweit-Dokument (fremdes Raster) → 1 Stimme');

  // 6) barsTotal = Takt-Zahl (wie im Dialog): 1 Takt → 3 Viertel-Events
  const s7 = pagesToRawScore([page1], { barsTotal: 1 });
  if (s7.voices[0].events.length !== 3 || s7.voices[0].events[2].t !== 2) {
    fail(`barsTotal: ${JSON.stringify(s7.voices[0].events.map((e) => e.t))}`);
  } else console.log('PASS pagesToRawScore: barsTotal=1 Takt → 3 Events');
}
