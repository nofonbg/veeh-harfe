// Kleiner Test: minimale MIDI-Datei (Hänschen klein, 7 Viertel) für Upload-Tests
const vlq = (n) => { const b = [n & 127]; n >>= 7; while (n) { b.unshift((n & 127) | 128); n >>= 7; } return Buffer.from(b); };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };

const midi = [67, 69, 69, 70, 71, 71, 69]; // g' e'' e'' f' g' g' e'' (Hänschen-Anfang)
const ev = [];
let t = 0;
midi.forEach((m, i) => {
  const dur = i === 6 ? 960 : 480;
  ev.push([t, Buffer.from([0x90, m, 90])]);
  ev.push([t + dur, Buffer.from([0x80, m, 0])]);
  t += dur;
});
let body = Buffer.alloc(0), last = 0;
ev.sort((a, b) => a[0] - b[0]).forEach(([tt, d]) => { body = Buffer.concat([body, vlq(tt - last), d]); last = tt; });
body = Buffer.concat([body, vlq(0), Buffer.from([0xFF, 0x2F, 0x00])]);
const track = Buffer.concat([Buffer.from('MTrk'), u32(body.length), body]);
const header = Buffer.concat([Buffer.from('MThd'), u32(6), u16(1), u16(1), u16(480)]);
require('fs').writeFileSync(__dirname + '/haenschen-test.mid', Buffer.concat([header, track]));
console.log('written', require('fs').statSync(__dirname + '/haenschen-test.mid').size, 'bytes');
