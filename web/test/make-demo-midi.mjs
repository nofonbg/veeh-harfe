// Erzeugt die eingebettete Demo-MIDI („Hänschen klein") aus HAENSCHEN_KLEIN
// (js/veeh.js) für js/app.js (Konstante HAENSCHEN_MIDI_B64).
// Aufruf: node test/make-demo-midi.mjs  → Base64-Ausgabe in app.js einfügen.
// Tonlagen wie Standard 25: Saite 1 (g) = MIDI 55, chromatisch aufsteigend.
import { HAENSCHEN_KLEIN, NOTE_TO_STRING_25 } from '../js/veeh.js';

const BASE_MIDI = 55; // Standard 25: g
const DIV = 480;      // Ticks pro Viertel

const vlq = (n) => { const b = [n & 127]; n >>= 7; while (n) { b.unshift((n & 127) | 128); n >>= 7; } return Buffer.from(b); };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };

const ev = [];
let t = 0;
for (const [name, beats] of HAENSCHEN_KLEIN) {
  const dur = Math.round(beats * DIV);
  if (name !== 'PAUSE') {
    const midi = BASE_MIDI + NOTE_TO_STRING_25[name] - 1;
    ev.push([t, Buffer.from([0x90, midi, 90])]);      // Note On, Kanal 1
    ev.push([t + dur, Buffer.from([0x80, midi, 0])]); // Note Off
  }
  t += dur;
}
// Stabile Sortierung: bei gleichem Tick bleibt die Einfüge-Reihenfolge
// (Note-Off vor nächstem Note-On) → monophon über einen Kanal.
ev.sort((a, b) => a[0] - b[0]);
let body = Buffer.alloc(0), last = 0;
for (const [tt, d] of ev) { body = Buffer.concat([body, vlq(tt - last), d]); last = tt; }
body = Buffer.concat([body, vlq(0), Buffer.from([0xFF, 0x2F, 0x00])]);
const track = Buffer.concat([Buffer.from('MTrk'), u32(body.length), body]);
const header = Buffer.concat([Buffer.from('MThd'), u32(6), u16(1), u16(1), u16(DIV)]);
const midi = Buffer.concat([header, track]);
console.log('bytes:', midi.length);
console.log(midi.toString('base64'));
