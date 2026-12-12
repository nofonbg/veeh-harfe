/**
 * Testfolge: Kombinationsmatrix der Dolmetscher-Pipeline
 * (cd web && node test/kombinationen.mjs)
 *
 * Prüft alle geforderten Kombinationen headless (ohne DOM/Browser):
 *   A) unterstützte Dateitypen (MIDI, MuseScore, ABC, LilyPond, MusicXML,
 *      Bild/PDF über melodyToScore) je mit individuellen Taktangaben
 *   B) Transpositionen (Versatz in Halbtönen, je Quelle)
 *   C) zweiter Kanal (MIDI: rechte/linke Hand aus einer Datei)
 *   D) zweite Stimme aus der GLEICHEN Datei (ABC-Stimme 2, LilyPond-Stimme 2,
 *      MusicXML-Part 2, MuseScore-Staff 2)
 *   E) zweite Stimme aus ZWEI VERSCHIEDENEN Dateitypen/Dateien
 *      (Seiten-Wahl desselben Ergebnisses, Part-Wahl, Zweit-Dokument als
 *      MIDI/ABC/LilyPond/MSCZ/MusicXML – Raster-Matching über merge.js)
 *   F) Export-/Notationstext-Round-Trips mit zwei Stimmen (ABC, LilyPond,
 *      MusicXML, MIDI) + Regression für den Notationstext-Editor in der
 *      Vorschau (app.js: buildExportScore → pagesToRawScore, kein Throw
 *      mehr bei zweiter Stimme)
 *
 * Gemeinsames Raster der Fixtures: 3/4, Viertel-Notes, Onsets 0–5
 * (zwei Takte) – wie ein OMR-Blatt; doc-Fixtures tragen dasselbe Gerüst.
 *
 * Hinweis MIDI: midiToMelody zählt in beatsPerBar-Schritten (Default 4/4,
 * wie der app.js-Export-Pfad); die 3/4-Fixtures hier bekommen deshalb
 * beatsPerBar: 3, damit Takt- und Schläge-Zählung zusammenpassen.
 */
import { readFileSync } from 'node:fs';
import { midiToMelody, fitPitchesToRange } from '../js/midi.js';
import { abcToMelody } from '../js/abc.js';
import { lilypondToMelody } from '../js/lilypond.js';
import { musicXmlToMelody, pagesToRawScore } from '../js/musicxml.js';
import { msczToMelody, parseScoreInfo } from '../js/mscz.js';
import { mergeVoices, onsetSignature, matchDocPages } from '../js/merge.js';
import { melodyToScore, normalizeScore, scoreTotalBeats } from '../js/score.js';
import { exportAbc } from '../js/export-abc.js';
import { exportLilypond } from '../js/export-lilypond.js';
import { exportMusicXml } from '../js/export-musicxml.js';
import { exportMidi } from '../js/export-midi.js';

let pass = 0;
let fail = 0;
const check = (id, name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${id} ${name}`); } else {
    fail += 1; console.log(`FAIL ${id} ${name}${detail ? ` – ${detail}` : ''}`);
  }
};
const group = (t) => console.log(`\n── ${t} ──`);
const notes = (v) => v.events.filter((e) => e.midi !== null && !e.chord).length;
const onsets = (v) => v.events.filter((e) => !e.chord).map((e) => e.t).join(',');
const midis = (v) => v.events.filter((e) => !e.chord).map((e) => e.midi);

// ── Fixtures ────────────────────────────────────────────────────────────────
// Gemeines Raster 3/4 mit Viertel-Notes (Onsets 0–5). MusicXML schreibt
// <step> groß; B♭ über <alter>-1.
const noteXml = (n) => (n.length === 2
  ? `<note><rest/><duration>${n[1]}</duration></note>`
  : `<note><pitch><step>${n[0]}</step><alter>${n[2]}</alter><octave>${n[1]}</octave></pitch>`
    + `<duration>${n[3]}</duration><type>quarter</type></note>`);
const mxPage = (parts) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>${parts.map((_, i) => `<score-part id="P${i + 1}"><part-name>Stimme ${i + 1}</part-name></score-part>`).join('')}</part-list>
${parts.map((bars, pi) => `<part id="P${pi + 1}">${bars.map((bar, mi) => `<measure number="${mi + 1}">${pi === 0 && mi === 0 ? '<attributes><divisions>1</divisions><key><fifths>-2</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time></attributes>' : ''}${bar.map(noteXml).join('')}</measure>`).join('')}</part>`).join('')}
</score-partwise>`;
const q = (step, oct, alter = 0, dur = 1) => [step, oct, alter, dur];
const BAR_A = [q('C', 4), q('D', 4), q('E', 4)];
const BAR_B = [q('F', 4), q('G', 4), q('A', 4)];
const mx = (parts) => ({ name: 'fixture', musicxml: mxPage(parts) });
const MAIN = mx([[BAR_A, BAR_B]]);                      // 1. Stimme, 3/4
const ALT = mx([[[q('G', 4), q('F', 4), q('E', 4)],
  [q('D', 4), q('C', 4), q('B', 4, -1)]]]);            // gleiche Taktstruktur
const TWOPART_V2 = [[q('G', 3), q('A', 3), q('B', 3, -1)],
  [q('C', 4), q('B', 3, -1), q('A', 3)]];
const TWOPART = mx([[BAR_A, BAR_B], TWOPART_V2]);

// MIDI-Zweikanal-Fixture über den eigenen Exporter (IR → Bytes → Parser)
const midiIR = (voices) => normalizeScore({
  meta: { meters: [{ beats: 3, beatType: 4 }], tempoBpm: 120 }, voices,
});
const v0ev = [0, 1, 2, 3, 4, 5].map((t) => ({ t, dur: 1, midi: 72 + t }));
const v1ev = [0, 1, 2, 3, 4, 5].map((t) => ({ t, dur: 1, midi: 60 - t }));
const MIDI_BYTES = exportMidi(midiIR([
  { id: '0', name: '', events: v0ev }, { id: '1', name: '', events: v1ev },
]));
const midiRaw = (opts) => midiToMelody(MIDI_BYTES,
  { raw: true, bars: 2, beatsPerBar: 3, ...opts }).score;

const ABC_1V = 'X:1\nT:Test\nM:3/4\nL:1/4\nK:C\nC D E | F G A |\n';
const ABC_2V = 'X:1\nT:Test\nM:3/4\nL:1/4\nK:C\n'
  + 'V:1\nC D E | F G A |\nV:2\nG, G, G, | C C C |\n';
// LilyPond: c = C3 (Absolute Tonhöhen); Takte mit Taktart + Strich explizit
const LILY_1V = '\\version "2.24.0"\n{ \\time 3/4 c4 d e | f g a | }\n';
const LILY_2V = '\\version "2.24.0"\n{ \\time 3/4 << { c4 d e | f g a } \\\\ '
  + '{ g,4 g g, | c c c } >> }\n';
// MuseScore-Text (.mscx): Noten liegen in <voice>-Elementen je Takt
const mscx = (staves) => `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.00">
  <Score>
${staves.map((bars, si) => `    <Staff id="${si + 1}">
${bars.map((bar, mi) => `      <Measure>
        <voice>${mi === 0 && si === 0 ? '<TimeSig><sigN>3</sigN><sigD>4</sigD></TimeSig>' : ''}${bar.map((p) => `<Chord><durationType>quarter</durationType><Note><pitch>${p}</pitch></Note></Chord>`).join('')}</voice>
      </Measure>`).join('\n')}
    </Staff>`).join('\n')}
  </Score>
</museScore>`;
const MSCZ_2 = mscx([
  [[60, 62, 64], [65, 67, 69]],   // Staff 1: Onsets 0–5
  [[48, 50, 52], [53, 55, 57]],   // Staff 2
]);
const msczBuf = () => {
  const enc = new TextEncoder().encode(MSCZ_2);
  return enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength);
};
const msczRaw = (staff) => msczToMelody(msczBuf(),
  { raw: true, staff, bars: 2, firstBar: 1 });

// ── A) Dateitypen × individuelle Taktangaben ────────────────────────────────
group('A) Dateitypen × Taktangaben');
{
  const m8 = midiRaw({ channel: 0, channel2: null });
  check('K1', 'MIDI 1. Kanal, Takte=2 (3/4) → 6 Schläge, 6 Töne',
    m8.voices.length === 1 && notes(m8.voices[0]) === 6 && scoreTotalBeats(m8) === 6);
  const m2 = midiRaw({ channel: 0, channel2: null, bars: 1 });
  check('K2', 'MIDI Takte=1 → Schnitt auf 3 Schläge (3 Töne)',
    notes(m2.voices[0]) === 3 && scoreTotalBeats(m2) === 3);
  const a1 = abcToMelody(ABC_1V, { raw: true, firstBar: 1, bars: 1 });
  check('K3', 'ABC ab Takt 1, Takte=1 → 3 Töne', notes(a1.score.voices[0]) === 3);
  const a2 = abcToMelody(ABC_1V, { raw: true, firstBar: 2, bars: 1 });
  check('K4', 'ABC ab Takt 2 → zweiter Takt (F G A = 65,67,69)',
    midis(a2.score.voices[0]).join(',') === '65,67,69');
  const l1 = lilypondToMelody(LILY_1V, { raw: true, bars: 1 });
  check('K5', 'LilyPond Takte=1 → Schnitt auf 3 Töne (c d e)',
    notes(l1.score.voices[0]) === 3 && midis(l1.score.voices[0]).join(',') === '48,50,52');
  const x1 = musicXmlToMelody(MAIN.musicxml, { raw: true, part: 1, bars: 1, firstBar: 1 });
  check('K6', 'MusicXML Takte=1 → 3 Töne', notes(x1.score.voices[0]) === 3);
  const img = melodyToScore([
    { note: 'c', beats: 1 }, { note: 'd', beats: 1 }, { note: 'e', beats: 1 },
  ], { baseMidi: 55, noteToString: { c: 1, d: 3, e: 5 } });
  check('K7', 'Bild/PDF (erkannte Melodie) → 1 Stimme, 3 Töne',
    img.voices.length === 1 && notes(img.voices[0]) === 3);
  const s1 = (await msczRaw(1)).score;
  check('K8', 'MuseScore Staff 1, Takte=2 (3/4) → 6 Töne',
    notes(s1.voices[0]) === 6 && scoreTotalBeats(s1) === 6);
  const info = parseScoreInfo(MSCZ_2);
  check('K9', 'MuseScore parseScoreInfo: 2 Stäbe à 6 Noten',
    JSON.stringify(info.notesPerStaff) === JSON.stringify([6, 6]));
}

// ── B) Transpositionen ──────────────────────────────────────────────────────
// Versatz (shift) gilt im Veeh-Blatt (Vorschau) und beim Merge – der Roh-
// Export (Dolmetscher-Ziele) bleibt bewusst untransponiert („roh"): die
// raw-Pfade von MIDI/ABC/LilyPond/MuseScore/MusicXML ignorieren shift.
group('B) Transpositionen (Versatz in Halbtönen)');
{
  const f1 = fitPitchesToRange([60, 62, 64], { shift: 2 });
  const f2 = fitPitchesToRange([60, 62, 64], { shift: -3 });
  check('K10', 'fitPitchesToRange Versatz +2 → Tonhöhen +2',
    f1.pitches.join(',') === '62,64,66' && f1.shift === 2);
  check('K11', 'fitPitchesToRange Versatz −3 → Tonhöhen −3',
    f2.pitches.join(',') === '57,59,61' && f2.shift === -3);
  const veeh = midiToMelody(MIDI_BYTES,
    { bars: 2, beatsPerBar: 3, channel: 0, channel2: 1, shift: 2 });
  check('K12', 'MIDI Veeh-Pfad (2. Kanal) Versatz +2 → alle 12 Töne transposed',
    veeh.info.transposed === 12 && veeh.info.octaveShift === 2);
  const merged = mergeVoices(v0ev, v1ev, { shift: 12 });
  check('K13', 'Merge (zwei Stimmen) Versatz → je 6 transposed (gesamt 12)',
    merged.info.twoVoices && merged.info.transposed === 12
    && merged.info.transposed1 === 6 && merged.info.transposed2 === 6);
  const rawShifted = midiRaw({ channel: 0, channel2: null, shift: 2 });
  const xmlShifted = musicXmlToMelody(MAIN.musicxml,
    { raw: true, part: 1, bars: 2, firstBar: 1, shift: -2 });
  check('K14', 'Roh-Vertrag: raw-Export ignoriert Versatz (MIDI + MusicXML unverändert)',
    midis(rawShifted.voices[0]).join(',') === v0ev.map((e) => e.midi).join(',')
    && xmlShifted.score.voices[0].events[0].midi === 60);
}

// ── C) zweiter Kanal ────────────────────────────────────────────────────────
group('C) zweiter Kanal (MIDI aus einer Datei)');
{
  const two = midiRaw({ channel: 0, channel2: 1 });
  check('K15', 'MIDI Kanäle 0+1 → zwei IR-Stimmen (6+6 Töne)',
    two.voices.length === 2 && notes(two.voices[0]) === 6 && notes(two.voices[1]) === 6);
  const same = midiRaw({ channel: 0, channel2: 0 });
  check('K16', 'gleicher Kanal für beide Hände → eine Stimme',
    same.voices.length === 1 && notes(same.voices[0]) === 6);
}

// ── D) zweite Stimme aus derselben Datei ───────────────────────────────────
group('D) zweite Stimme aus derselben Datei');
{
  const ab = abcToMelody(ABC_2V, { raw: true, voice: '1', voice2: '2' });
  check('K17', 'ABC Stimme 1+2 → zwei IR-Stimmen (je 6 Töne)',
    ab.score.voices.length === 2 && notes(ab.score.voices[0]) === 6
    && notes(ab.score.voices[1]) === 6);
  const ly = lilypondToMelody(LILY_2V, { raw: true, voice: '1', voice2: '2' });
  check('K18', 'LilyPond Stimme 1+2 → zwei IR-Stimmen (je 6 Töne)',
    ly.score.voices.length === 2 && notes(ly.score.voices[0]) === 6
    && notes(ly.score.voices[1]) === 6);
  const mxp = musicXmlToMelody(TWOPART.musicxml,
    { raw: true, part: 2, bars: 2, firstBar: 1 });
  check('K19', 'MusicXML Part 2 → 6 Töne, eigener Tonhöhen-Katalog (erster G3=55)',
    notes(mxp.score.voices[0]) === 6 && mxp.score.voices[0].events[0].midi === 55);
  const ms = (await msczRaw(2)).score;
  check('K20', 'MuseScore Staff 2 → 6 Töne', notes(ms.voices[0]) === 6);
}

// ── E) zweite Stimme aus anderen Seiten/Dateien ─────────────────────────────
group('E) zweite Stimme aus anderen Seiten und Dateien');
{
  // Seiten-Wahl desselben Ergebnisses (Phase 2a) – gleiches Raster
  const s2 = pagesToRawScore([MAIN, ALT], { v2Sel: [1] });
  check('K21', 'Seiten-Wahl (gleiches Raster) → zwei Stimmen, bündige Onsets',
    s2.voices.length === 2 && onsets(s2.voices[0]) === onsets(s2.voices[1])
    && onsets(s2.voices[0]) === '0,1,2,3,4,5');
  const s3 = pagesToRawScore([MAIN, mx([[[q('G', 4, 0, 2), q('F', 4)],
    [q('E', 4), q('D', 4), q('C', 4)]]])], { v2Sel: [1] });
  check('K22', 'Seiten-Wahl (fremdes Raster) → keine zweite Stimme',
    s3.voices.length === 1);
  const sp = pagesToRawScore([TWOPART], { voice2Part: 2 });
  check('K23', 'Part-Wahl derselben Seite → zwei Stimmen',
    sp.voices.length === 2 && notes(sp.voices[1]) === 6);

  // Zweit-Dokument: dieselben Roh-Events aus allen unterstützten Typen
  const docFrom = (name, events) => [{ name, events }];
  const docMidi = docFrom('doc.mid',
    midiRaw({ channel: 0, channel2: null }).voices[0].events);
  const docAbc = docFrom('doc.abc',
    abcToMelody(ABC_1V, { raw: true }).score.voices[0].events);
  const docLily = docFrom('doc.ly',
    lilypondToMelody(LILY_1V, { raw: true }).score.voices[0].events);
  const docMscz = docFrom('doc.mscz', (await msczRaw(1)).score.voices[0].events);
  const docMxl = [mx([[BAR_A, BAR_B]])];
  const docBad = docFrom('doc.fremd.mid', [
    { t: 0, dur: 2, midi: 67 }, { t: 2, dur: 1, midi: 66 }, { t: 3, dur: 1, midi: 65 },
  ]);
  const pairs = [
    ['K24', 'Zweit-Dokument MIDI', docMidi], ['K25', 'Zweit-Dokument ABC', docAbc],
    ['K26', 'Zweit-Dokument LilyPond', docLily], ['K27', 'Zweit-Dokument MuseScore', docMscz],
  ];
  for (const [id, name, docPages] of pairs) {
    const s = pagesToRawScore([MAIN], { docPages, docSel: [0] });
    check(id, `${name} (gleiches Raster) → zwei Stimmen, bündig`,
      s.voices.length === 2 && onsets(s.voices[1]) === '0,1,2,3,4,5');
  }
  const sm = pagesToRawScore([MAIN], { docPages: docMxl, docSel: [0] });
  check('K28', 'Zweit-Dokument MusicXML → zwei Stimmen', sm.voices.length === 2);
  const sb = pagesToRawScore([MAIN], { docPages: docBad, docSel: [0] });
  const mainSig = onsetSignature(musicXmlToMelody(MAIN.musicxml,
    { raw: true, part: 1, bars: 2, firstBar: 1 }).score.voices[0].events);
  const dm = matchDocPages([mainSig], [onsetSignature(docBad[0].events)], [0]);
  check('K29', 'Zweit-Dokument (fremdes Raster) → unzugeordnet, eine Stimme',
    sb.voices.length === 1 && dm.unmatched.length === 1);
  // Veeh-Pfad (Merge für das Blatt): beide Stimmen als Zeit-Modus-Melodie
  const mv = mergeVoices(
    musicXmlToMelody(MAIN.musicxml, { raw: true, part: 1, bars: 2, firstBar: 1 }).score.voices[0].events,
    musicXmlToMelody(ALT.musicxml, { raw: true, part: 1, bars: 2, firstBar: 1 }).score.voices[0].events,
    { shift: null, min: 40, max: 90 });
  check('K30', 'Blatt-Merge (zwei Seiten) → Zeit-Modus-Melodie mit voice 0/1',
    mv.info.twoVoices && mv.melody.some((m) => m.voice === 1) && mv.melody.length === 12);
}

// ── F) Export-/Notationstext-Round-Trips mit zwei Stimmen ──────────────────
group('F) Export-Round-Trips (Notationstext / MIDI) mit zwei Stimmen');
{
  const two = pagesToRawScore([MAIN, ALT], { v2Sel: [1] });
  const abcTxt = exportAbc(two);
  const abcBack = abcToMelody(abcTxt, { raw: true, voice: '1', voice2: '2' });
  check('K31', 'ABC-Export → Parser: beide Stimmen mit gleichen Onsets',
    abcBack.score.voices.length === 2
    && onsets(abcBack.score.voices[0]) === onsets(two.voices[0])
    && onsets(abcBack.score.voices[1]) === onsets(two.voices[1]));
  const lyTxt = exportLilypond(two);
  const lyBack = lilypondToMelody(lyTxt, { raw: true, voice: '1', voice2: '2' });
  check('K32', 'LilyPond-Export → Parser: beide Stimmen mit gleichen Onsets',
    lyBack.score.voices.length === 2
    && onsets(lyBack.score.voices[0]) === onsets(two.voices[0])
    && onsets(lyBack.score.voices[1]) === onsets(two.voices[1]));
  const mxTxt = exportMusicXml(two);
  const mxBack = musicXmlToMelody(mxTxt, { raw: true, part: 2, bars: 99, firstBar: 1 });
  check('K33', 'MusicXML-Export → Parser: zweite Stimme mit gleichen Onsets',
    onsets(mxBack.score.voices[0]) === onsets(two.voices[1]));
  const midiTxt = exportMidi(two);
  const midiBack = midiToMelody(midiTxt,
    { raw: true, channel: 0, channel2: 1, bars: 2, beatsPerBar: 3 });
  check('K34', 'MIDI-Export → Parser: zwei Kanäle mit gleichen Onsets',
    midiBack.score.voices.length === 2
    && onsets(midiBack.score.voices[0]) === onsets(two.voices[0])
    && onsets(midiBack.score.voices[1]) === onsets(two.voices[1]));

  // Regression für den gemeldeten Bug: OMR aus zwei Seiten → Umschalten auf
  // ABC/LilyPond in der Vorschau. buildExportScore (app.js) darf bei
  // zweiter Stimme nicht mehr werfen, sondern liefert pagesToRawScore-IR.
  const appSrc = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  check('K35', 'app.js: buildExportScore nutzt pagesToRawScore, kein Throw bei zweiter Stimme',
    appSrc.includes('pagesToRawScore(pages,') && !appSrc.includes('noch nicht exportierbar'));
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
if (fail) process.exitCode = 1;