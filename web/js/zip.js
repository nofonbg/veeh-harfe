/**
 * Minimaler ZIP-Reader (nur für .mscz: STORED + DEFLATE).
 * Nutzt die browsernative DecompressionStream('deflate-raw') –
 * keine externe Library (Chrome 80+, Firefox 113+, Safari 16.4+, Node 18+).
 */

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

function u16(dv, off) { return dv.getUint16(off, true); }
function u32(dv, off) { return dv.getUint32(off, true); }

/**
 * Listet Einträge: [{ name, method, compSize, uncompSize, offset }]
 */
export function listEntries(bytes) {
  const dv = new DataView(bytes);
  // EOCD von Ende her suchen (Comment-limited Scan)
  let eocd = -1;
  const start = Math.max(0, bytes.byteLength - 22 - 65535);
  for (let i = bytes.byteLength - 22; i >= start; i--) {
    if (u32(dv, i) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('kein ZIP (EOCD nicht gefunden)');
  const count = u16(dv, eocd + 10);
  let p = u32(dv, eocd + 16); // Central Directory Offset
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (u32(dv, p) !== SIG_CENTRAL) throw new Error('ZIP-Central-Directory beschädigt');
    const method = u16(dv, p + 10);
    const compSize = u32(dv, p + 20);
    const uncompSize = u32(dv, p + 24);
    const nameLen = u16(dv, p + 28);
    const extraLen = u16(dv, p + 30);
    const commentLen = u16(dv, p + 32);
    const localOff = u32(dv, p + 42);
    const name = new TextDecoder().decode(new Uint8Array(bytes, p + 46, nameLen));
    entries.push({ name, method, compSize, uncompSize, offset: localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Entpackt einen Eintrag → Uint8Array.
 */
export async function extractEntry(bytes, entry) {
  const dv = new DataView(bytes);
  // Local File Header parsen, um Datenanfang zu bestimmen
  if (u32(dv, entry.offset) !== SIG_LOCAL) throw new Error('Local File Header beschädigt');
  const nameLen = u16(dv, entry.offset + 26);
  const extraLen = u16(dv, entry.offset + 28);
  const dataStart = entry.offset + 30 + nameLen + extraLen;
  const comp = new Uint8Array(bytes, dataStart, entry.compSize);
  if (entry.method === 0) return comp;
  if (entry.method === 8) return inflateRaw(comp);
  throw new Error(`ZIP-Methode ${entry.method} nicht unterstützt (nur 0/8)`);
}

/**
 * Findet den ersten Eintrag mit Endung `ext` und liefert dessen Bytes.
 */
export async function extractByExtension(bytes, ext) {
  const entries = listEntries(bytes);
  const hit = entries.find((e) => e.name.endsWith(ext));
  if (!hit) throw new Error(`kein *.${ext}-Eintrag im ZIP`);
  return extractEntry(bytes, hit);
}
