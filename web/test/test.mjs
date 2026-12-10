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
    [jsSvg.includes('Kalibrierlinie · Saite 1 (g)'), 'Kalibrier-Label'],
  ];
  let ok = true;
  for (const [pass, what] of checks) {
    if (!pass) { console.log('FAIL Hänschen-SVG:', what); ok = false; process.exitCode = 1; }
  }
  if (ok) {
    console.log(`PASS Hänschen: SVG-Struktur (Kopf, 25 Saiten, ${noteCount} Noten, Kalibrierlinie)`);
  }
}

// 1b) Minimal-Kopf (Bildschirm-Blatt der App): nur Titel + Einlege-Hinweis,
//     keine Info-Zeilen (Untertitel/Legende/Spiel-Anleitung entfallen)
const minSvg = generateVeehSvg('Test-Titel', '', [{ note: 'g', beats: 1 }],
  { minimalHeader: true });
if (minSvg.includes('Blatt so einlegen, dass Saite 1 links auf Linie 1 liegt.')
  && !minSvg.includes('class="sub"') && !minSvg.includes('Von oben nach unten spielen')) {
  console.log('PASS Minimal-Kopf: nur Titel + Einlege-Hinweis');
} else {
  console.log('FAIL Minimal-Kopf: Kopfzeilen unvollständig');
  process.exitCode = 1;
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
  // A4: 30 Takte bleiben innerhalb der Zielhöhe; kurze Stücke nicht komprimiert
  const A4 = Math.round(1100 * 297 / 210);
  const seq = ["g'", 'a', 'b', 'h', "c'", "d'", "e'", "f'"];
  const long = [];
  for (let bar = 0; bar < 30; bar++)
    for (let i = 0; i < 8; i++) long.push({ note: seq[(bar + i) % 8], beats: 0.5, lyric: '' });
  const svg = generateVeehSvg('30-Takt-Test', 'Test', long, { dyQuarter: 30, fitHeight: A4 });
  const h = +svg.match(/height="(\d+)"/)[1];
  if (h <= A4) console.log(`PASS A4: Höhe ${h} ≤ ${A4}`);
  else { console.log('FAIL A4: zu hoch', h); process.exitCode = 1; }
  const short = generateVeehSvg('Kurz', '', [{ note: 'g', beats: 1 }, { note: "g'", beats: 1 }],
    { dyQuarter: 30, fitHeight: A4 });
  if (short.includes('r="11"')) console.log('PASS A4: kurzer Song unkomprimiert');
  else { console.log('FAIL A4: kurz komprimiert'); process.exitCode = 1; }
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
  if (svg.includes('>T1<')) { console.log('FAIL Druck: T-Label sichtbar trotz barLabels=false'); process.exitCode = 1; }
  else console.log('PASS Druck: barLabels=false');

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

  // Tonart K:G → F gilt als F#; explizites ^ wie üblich
  const k = abcToMelody('X:1\nL:1/4\nM:4/4\nK:G\nF G A B | c2 ^c2 |\n');
  if (s(k) !== "f#'/1 g'/1 a'/1 h'/1 c''/2 PAUSE/2" || JSON.stringify(k.info.range) !== '[66,72]') {
    console.log('FAIL ABC: Tonart K:G', s(k), JSON.stringify(k.info.range)); ok = false;
  } else console.log('PASS ABC: Tonart K:G (F#) + explizites Vorzeichen');

  // Bindung: gebundener Tonfall wächst der Haltezeit zu (kein eigener Onset)
  const t = abcToMelody('X:1\nL:1/4\nM:4/4\nK:C\nC2- C2 | D2 E2 | z4 |\n');
  if (s(t) !== "c'/4 d'/2 e'/2 PAUSE/4" || JSON.stringify(t.info.barBeats) !== '[0,4,8,12]') {
    console.log('FAIL ABC: Bindung', s(t), JSON.stringify(t.info.barBeats)); ok = false;
  } else console.log('PASS ABC: Bindung (Haltezeit 4 Schläge bei einem Onset)');

  // Akkorde [ce]: erster Ton trägt die Dauer, weitere = beats 0
  const ch = abcToMelody('X:1\nL:1/4\nM:4/4\nK:C\n[ce]2 [df]2 | c4 |\n');
  if (s(ch) !== "c''/2 e''/0 d''/2 f''/0 c''/4" || ch.info.totalOnsets !== 5) {
    console.log('FAIL ABC: Akkorde', s(ch), ch.info.totalOnsets); ok = false;
  } else console.log('PASS ABC: Akkorde (Akkordtöne beats=0)');

  // L:1/8 + M:6/8: Achtel = 0.5 Schläge, Takt = 3 Schläge
  const e = abcToMelody('X:1\nL:1/8\nM:6/8\nK:C\nccc z3 |\n');
  if (s(e) !== "c''/0.5 c''/0.5 c''/0.5 PAUSE/1.5"
    || JSON.stringify(e.info.barBeats) !== '[0,3]' || e.info.totalBeats !== 3
    || JSON.stringify(e.info.meters) !== '["6/8"]') {
    console.log('FAIL ABC: L:1/8 M:6/8', s(e), JSON.stringify(e.info)); ok = false;
  } else console.log('PASS ABC: L:1/8 + M:6/8 (Achtel, 3-Schläge-Takt)');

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
    'V:Trp name="Trp."', 'z4 | z4 |',
    'V:Cl name="Cl."', 'z8 |',
    'V:Tb name="Tb."', 'C, D, E, F, | G,2 A,2 |',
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
    'V:RH', 'ABcd | [ce]2 [ce]2 | [df]2 [df]2 | [ce]4:|]',
    'V:LH', 'C4 | C4 | C4 | C4:|]',
  ].join('\n');
  const akk = abcToMelody(akkText);
  const akkUp = abcToMelody(akkText, { voice: 'RH↑' });
  const akkLo = abcToMelody(akkText, { voice: 'RH↓' });
  const akkTwo = abcToMelody(akkText, { voice: 'RH↑', voice2: 'RH↓' });
  if (JSON.stringify(akk.info.voices.map((v) => v.id)) !== '["RH","RH↑","RH↓","LH"]'
    || s(akkUp) !== "a'/1 h'/1 c''/1 d''/1 c''/2 c''/2 d''/2 d''/2 c''/4"
    || s(akkLo) !== "e''/2 e''/2 f''/2 f''/2 e''/4"
    || !akkTwo.info.twoVoices) {
    console.log('FAIL ABC: Akkord-Stimmen (↑/↓)',
      JSON.stringify(akk.info.voices.map((v) => v.id)), s(akkUp), s(akkLo)); ok = false;
  } else console.log('PASS ABC: Akkorde als Ober-/Unterstimme (↑/↓ wählbar)');

  // Wiederholungszeichen: |: … :| wird als info.repeats erfasst (Schläge
  // relativ zum Ausschnitt); der Renderer zeichnet den Bezier-Bogen vom
  // Ende zurück zum Anfang – Farbe je Stimme (Stimme 1 rot, Stimme 2 blau).
  // Die Seite behält ihr A4-Seitenformat (Breite 1100): der Bogen läuft im
  // Rand um das Notelfeld. arcClear() tastet jede Bogenkurve ab (auch über
  // mehrere Kubik-Abschnitte, z.B. den Rechts-Umlauf) und misst den
  // Abstand zu allen Notenköpfen (die zwei Endnoten des Bogens sind
  // ausgenommen) – er muss ≥ 12 bleiben, der Bogen darf keine Note streifen.
  const arcClear = (svg) => {
    const arcs = [...svg.matchAll(/<path d="(M [^"]+)"/g)];
    if (!arcs.length) return null;
    const circles = [...svg.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)"/g)]
      .map((c) => [+c[1], +c[2]]);
    let min = Infinity;
    for (const m of arcs) {
      // Zahlenfolge der Pfad-Def: M x y C c1x c1y c2x c2y x1 y1 [C …]
      const n = m[1].match(/-?[\d.]+/g).map(Number);
      const xe = n[0], ye = n[1];           // Start = Ende des Wiederholteils
      const xs = n[n.length - 2], ys = n[n.length - 1]; // Ziel = Anfangsnote
      const isEnd = (x, y) => Math.hypot(x - xs, y - ys) < 1 || Math.hypot(x - xe, y - ye) < 1;
      // Kubik-Abschnitte: je 6 Zahlen (c1x c1y c2x c2y px py), Startpunkt
      // des ersten Abschnitts ist M.
      let px = xe, py = ye;
      for (let i = 2; i + 5 < n.length; i += 6) {
        const [c1x, c1y, c2x, c2y, qx, qy] = n.slice(i, i + 6);
        for (let j = 0; j <= 48; j++) {
          const t = j / 48, mt = 1 - t;
          const x = mt ** 3 * px + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t ** 3 * qx;
          const y = mt ** 3 * py + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t ** 3 * qy;
          for (const [cx, cy] of circles) {
            if (isEnd(cx, cy)) continue;
            min = Math.min(min, Math.hypot(x - cx, y - cy));
          }
        }
        px = qx; py = qy;
      }
    }
    return min;
  };
  const repSvg = generateVeehSvg('t', '', akk.melody, { repeats: akk.info.repeats });
  const repSvg2 = generateVeehSvg('t', '', akkTwo.melody, { repeats: akkTwo.info.repeats });
  const repClear = arcClear(repSvg), repClear2 = arcClear(repSvg2);
  if (JSON.stringify(akk.info.repeats) !== '[{"start":0,"end":16}]'
    || JSON.stringify(akkTwo.info.repeats)
      !== '[{"start":0,"end":16,"voice":0},{"start":0,"end":16,"voice":1}]'
    || !repSvg.includes('<path') || !repSvg.includes('#c1272d')
    || !repSvg2.includes('#2c60c1')
    // Wiederholungs-Bögen: weiche Wölbung 5px, Umlauf/Eckige Klammer 2px
    // (dünner als die Verbindungslinie mit 3px) – nie däuser.
    || [...(repSvg + repSvg2).matchAll(/<path [^>]*stroke-width="(\d+)"/g)]
      .some((m) => !['2', '5'].includes(m[1]))
    || !/ width="1100"/.test(repSvg) || !/ width="1100"/.test(repSvg2)
    || !(repClear >= 12) || !(repClear2 >= 12)) {
    console.log('FAIL ABC: Wiederholung (repeats/Bogen)',
      JSON.stringify(akk.info.repeats), JSON.stringify(akkTwo.info.repeats),
      'clear', repClear, repClear2); ok = false;
  } else console.log('PASS ABC: Wiederholungs-Bogen (:| → Bezierkurve, rot/blau, freier Lauf)');

  // Bogen nach innen:Melodie pendelt am rechten Seitenrand (Quere durch
  // das Notentext-Netz ist verbochen, rechts ist kein Platz bis zum
  // Seitenrand), muss der Wiederholungs-Bogen in die freie Mitte (nach
  // links) laufen – niemals über den Seitenrand hinaus.
  const hi = abcToMelody(['X:1', 'L:1/4', 'M:4/4', 'K:C', 'V:RH', "e'' f'' g'' e'' g''4:|"].join('\n'));
  const hiSvg = generateVeehSvg('t', '', hi.melody, { repeats: hi.info.repeats });
  const hiArc = /<path d="(M [^"]+)"/.exec(hiSvg);
  const hiN = hiArc ? hiArc[1].match(/-?[\d.]+/g).map(Number) : [];
  let hiMinX = Infinity, hiMaxX = -Infinity;
  {
    let px = hiN[0], py = hiN[1];
    for (let i = 2; i + 5 < hiN.length; i += 6) {
      const [c1x, c1y, c2x, c2y, qx, qy] = hiN.slice(i, i + 6);
      for (let j = 0; j <= 48; j++) {
        const t = j / 48, mt = 1 - t;
        const x = mt ** 3 * px + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t ** 3 * qx;
        hiMinX = Math.min(hiMinX, x);
        hiMaxX = Math.max(hiMaxX, x);
      }
      px = qx; py = qy;
    }
  }
  const hiFirstX = Math.min(...[...hiSvg.matchAll(/<circle cx="([\d.-]+)"/g)].map((c) => +c[1]));
  const hiClear = arcClear(hiSvg);
  if (!hiArc || !(hiClear >= 12) || !(hiMaxX <= 1086) || !(hiMinX <= hiFirstX - 30)) {
    console.log('FAIL ABC: Wiederholung nach innen (kein Platz rechts)',
      'clear', hiClear, 'minX', hiMinX, 'maxX', hiMaxX, 'firstX', hiFirstX); ok = false;
  } else console.log('PASS ABC: Wiederholungs-Bogen nach innen (läuft links um, wenn rechts kein Platz)');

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

  // Absolute Lage: c = C4 (MIDI 60); Taktgrenzen aus 4/4 + | -Strich
  const abs = lilypondToMelody('\\version "2.24.0"\n{ c4 d e f g2 a2 | }\n');
  if (s(abs) !== "c'/1 d'/1 e'/1 f'/1 g'/2 a'/2"
    || JSON.stringify(abs.info.barBeats) !== '[0,4,8]' || abs.info.totalBeats !== 8
    || abs.info.autoShift !== 0 || JSON.stringify(abs.info.range) !== '[60,69]'
    || JSON.stringify(abs.info.meters) !== '["4/4"]' || abs.info.totalOnsets !== 6
    || abs.info.measures !== 2 || abs.info.kind !== 'lilypond') {
    console.log('FAIL LilyPond: absolut', s(abs), JSON.stringify(abs.info)); ok = false;
  } else console.log('PASS LilyPond: absolute Lage (c = C4), Taktgrenzen, range');

  // Takt-Auswahl (wie bei ABC): „Ab Takt" schneidet den Ausschnitt,
  // barBeats relativ zum ersten Takt des Ausschnitts
  const lcut = lilypondToMelody('\\version "2.24.0"\n{ c4 d e f | g2 a2 | }\n',
    { firstBar: 2 });
  if (s(lcut) !== "g'/2 a'/2" || lcut.info.measures !== 1
    || lcut.info.fileMeasures !== 2
    || JSON.stringify(lcut.info.barBeats) !== '[0,4]') {
    console.log('FAIL LilyPond: Takt-Auswahl', s(lcut),
      JSON.stringify(lcut.info.barBeats)); ok = false;
  } else console.log('PASS LilyPond: Takt-Auswahl (Ab Takt, Ausschnitt relativ)');

  // \relative: Verkettung vom Vorgänger; ~ verlängert die Haltezeit
  const rel = lilypondToMelody("\\relative c' { c4 d e f | g2 ~ g2 | }\n");
  if (s(rel) !== "c''/1 d''/1 e''/1 f''/1 g''/4"
    || JSON.stringify(rel.info.barBeats) !== '[0,4,8]' || rel.info.totalBeats !== 8
    || JSON.stringify(rel.info.range) !== '[72,79]' || rel.info.autoShift !== 0) {
    console.log('FAIL LilyPond: relativ', s(rel), JSON.stringify(rel.info)); ok = false;
  } else console.log('PASS LilyPond: \\relative (Kette vom Vorgänger) + Bindung');

  // \key f \major: b erhält das Vorzeichen (B♭4 = 70, Notation „b")
  const key = lilypondToMelody('\\key f \\major { f g a b | }\n');
  if (s(key) !== "f'/1 g'/1 a'/1 b'/1" || JSON.stringify(key.info.range) !== '[65,70]') {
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

  // Explizite Oktavmarken werden übernommen; passt die Lage nicht, Oktavierung
  const relLow = lilypondToMelody('\\relative c { c, d e f | }\n');
  if (JSON.stringify(relLow.info.range) !== '[48,53]' || relLow.info.autoShift !== 12
    || relLow.info.octaveShift !== 12) {
    console.log('FAIL LilyPond: Oktavmarken', JSON.stringify(relLow.info.range),
      relLow.info.autoShift, relLow.info.octaveShift); ok = false;
  } else console.log('PASS LilyPond: Oktavmarken (c, = C3) + automatische Oktavierung +12');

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
    { dx: solo.dx, dyQuarter: 30, fitHeight: solo.pageHeight, barLabels: false,
      stringNames: solo.stringNames, noteToString: solo.noteToString,
      printStringMm: solo.printStringMm, left: solo.left });
  const labels = (svgSolo.match(/class="str"/g) || []).length;
  if (labels !== 37) { console.log('FAIL Profile: SVG Saite-Labels', labels); ok = false; }
  if (!svgSolo.includes('Linie 1→37 = 41,4 cm (36 × 11,50 mm)')) {
    console.log('FAIL Profile: SVG Druckangabe', (svgSolo.match(/Druckbreite[^<]*/) || [])[0]); ok = false;
  }
  if (!svgSolo.includes('Kalibrierlinie · Saite 1 (g,)')) {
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
