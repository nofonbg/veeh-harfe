/**
 * Dateityp-Erkennung: Endpointung + Magic Bytes (zuverlässiger als die
 * Endung allein). Ohne externe Abhängigkeiten.
 */

export const KINDS = ['midi', 'mscz', 'musicxml', 'abc', 'lilypond', 'image', 'pdf', 'unknown'];

/**
 * Erkennt den Dateityp aus Dateiendung und Dateiinhalt.
 * Reihenfolge: Magic Bytes (vertrauenswürdig) → Endung → MIME-Typ.
 *
 * @param {string} fileName Dateiname
 * @param {ArrayBuffer} buf Dateiinhalt (erste Bytes genügen)
 * @param {string} [mime] Dateityp aus dem Dateidialog (optional)
 * @returns {'midi'|'mscz'|'musicxml'|'abc'|'lilypond'|'image'|'pdf'|'unknown'}
 */
export function detectKind(fileName, buf, mime = '') {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const head = new Uint8Array(buf.slice(0, 8));
  const hex = (arr) => Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');

  // --- Magic Bytes (PNG/JPEG/GIF/WEBP: Bild, auch bei falscher Endung) ---
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (hex(head) === '89504e470d0a1a0a') return 'image';
  // JPEG: FF D8 FF
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image';
  // GIF: "GIF8"
  if (hex(head.slice(0, 4)) === '47494638') return 'image';
  // WEBP: "RIFF" .... "WEBP"
  if (hex(head.slice(0, 4)) === '52494646' && hex(head.slice(8, 12)) === '57454250') return 'image';
  // MIDI: "MThd"
  if (head[0] === 0x4d && head[1] === 0x54 && head[2] === 0x68 && head[3] === 0x64) return 'midi';
  // ZIP: mscz (MuseScore) oder mxl (MusicXML-ZIP) – Endung entscheidet
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    if (ext === 'mxl' || ext === 'musicxml') return 'musicxml';
    return 'mscz';
  }
  // Text-XML: Wurzel-Tag unterscheiden (<score-partwise> vs. <Score>)
  const headText = new TextDecoder().decode(new Uint8Array(buf.slice(0, 512)));
  if (headText.includes('<score-partwise')) return 'musicxml';
  if (headText.includes('<Score')) return 'mscz';
  // ABC-Notation: Datei beginnt (nach Leerzeilen/Kommentaren) mit dem
  // Kopf-Feld X: (Referenznummer) – eindeutig gegenüber XML/MIDI/Bild.
  const firstLine = headText
    .replace(/^(?:\s*(?:%[^\n]*\n|\r?\n))+/, '')
    .split(/\r?\n/)[0] || '';
  if (/^X:\s*\d/.test(firstLine.trim())) return 'abc';
  // LilyPond: Datei beginnt (nach Kommentarzeilen) mit \version, \header
  // oder \relative – eindeutig gegenüber XML/ABC/MIDI/Bild.
  if (/^\\(version|header|relative)\b/.test(firstLine.trim())) return 'lilypond';
  // PDF: "%PDF-"
  const pdf = '%PDF-';
  let isPdf = true;
  for (let i = 0; i < pdf.length; i++) {
    if (head[i] !== pdf.charCodeAt(i)) { isPdf = false; break; }
  }
  if (isPdf) return 'pdf';

  // --- Endung / MIME als Fallback ---
  if (['mid', 'midi'].includes(ext) || mime === 'audio/midi') return 'midi';
  if (['mscz', 'mscx'].includes(ext) || mime.includes('mscz')) return 'mscz';
  if (['musicxml', 'mxl', 'xml'].includes(ext)) return 'musicxml';
  if (['abc', 'abh'].includes(ext)) return 'abc';
  if (['ly', 'ily'].includes(ext)) return 'lilypond';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext) || mime.startsWith('image/')) return 'image';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';

  return 'unknown';
}
