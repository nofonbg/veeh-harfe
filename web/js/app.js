/**
 * App-Orchestrierung: Upload → Typkennung → Parser → SVG-Vorschau.
 * MIDI, mscz, MusicXML, ABC-Notation und LilyPond werden automatisch
 * konvertiert; Bild/PDF durchläuft OMR (lokaler Audiveris-Helfer, sonst
 * Browser-Minimalerkennung für Bilder). Die Vorschau zeigt nie die
 * Originaldatei (Urheberrecht) – beim OMR nur das Platzblatt, bei
 * Fehlern bleibt das vorherige Blatt stehen.
 */

import { generateVeehSvg, splitMelody, shortLabel } from './veeh.js?v=44';
import {
  midiToMelody, parseOnsets, channelInfo, suggestHands, midiNoteName,
} from './midi.js?v=46';
import { parseScoreInfo, msczToMelody, readMscx } from './mscz.js';
import { readMusicXml, musicXmlToMelody, parseMusicXmlInfo, distributeBars } from './musicxml.js';
import { abcToMelody, clefDisplayName } from './abc.js?v=48';
import { lilypondToMelody } from './lilypond.js';
import { analyzePixels } from './omr.js';
import { createPlayer } from './player.js';
import { HARP_PROFILES, DEFAULT_PROFILE, paperOptions, withPaperSize } from './harp.js?v=45';
import { detectKind } from './filekind.js';
import { buildPrintHtml } from './print.js?v=46';

// Lokaler OMR-Helfer (tools/start-omr-helper.sh); optional – ohne ihn
// greift die Browser-Minimalerkennung für Bilder.
const OMR_HELPER = 'http://127.0.0.1:8766';

const $ = (sel) => document.querySelector(sel);

const player = createPlayer();
let highlighted = null; // aktuell markiertes SVG-Element

function setHighlight(melodyIndex) {
  if (highlighted) { highlighted.classList.remove('playing'); highlighted = null; }
  if (melodyIndex !== null && melodyIndex !== undefined) {
    const el = document.getElementById(`vn${melodyIndex}`);
    if (el) { el.classList.add('playing'); highlighted = el; }
  }
}

function updatePlayUI() {
  const btn = $('#playBtn');
  btn.textContent = player.isPlaying() ? '■ Stopp' : '▶ Abspielen';
}

const state = {
  fileName: '',
  buf: null,
  melody: null,
  info: null,
  warnings: [],
  kind: '', // erkannten Dateityp merken (für Versatz-Rekonvertierung)
  pageCount: 1, // Entscheidung des Nutzers: 1 = alles auf einer (gequetschten) Seite
  sourceUrl: null, // Blob-URL der Quellvorschau (Bild/PDF) – wird revoked
  omrPages: null, // OMR-/MusicXML-Seiten ({name, musicxml}) für Takte-Nachbearbeitung
  omrSourceLabel: '',
  shiftOverride: null, // manuelle Versatz-Wahl (Halbtöne); null = automatisch bester
  profile: DEFAULT_PROFILE, // Harfen-Profile: Saitenumfang + Layout (hoch/quer)
  paperSize: 'a4', // Papierformat-Wahl (a4/a3); Solo 37 erzwingt a3
  lastGood: null, // letztes gutes Blatt (Melodie+Info) – kommt bei fehl-
    // geschlagener OMR zurück, damit nicht das Platzblatt steht
  sourceIsDemo: false, // aktuelles Blatt stammt aus dem eingebauten Beispiel
    // statt aus einer eigenen Datei (Datei-Box behält dann die Ameisen)
};

/** Aktives Harfen-Profile inkl. gewähltem Papierformat: dx ist auf die
 *  Seitenbreite umgerechnet (physikalisch exakter Maßstab auf jedem Format;
 *  die Auswahl wird gegen die zulässigen Formate des Profils abgesichert –
 *  Solo 37 passt nur auf A3). */
const currentProfile = () => {
  const p = HARP_PROFILES[state.profile];
  const size = paperOptions(p).includes(state.paperSize)
    ? state.paperSize : p.pageSize;
  return withPaperSize(p, size);
};

/** Papierformat-Wahl zum aktiven Profil: A4/A3-Dropdown. Passt nur EIN
 *  Format (Solo 37: 414 mm Saitenraum ⇒ nur A3 quer), ist die Wahl
 *  deaktiviert und ein Hinweis erklärt den Zwang; sonst bleibt A4 default
 *  (nicht jeder Nutzer hat einen A3-Drucker), A3 ist wählbar. */
function syncPaperUI() {
  const p = HARP_PROFILES[state.profile];
  const allowed = paperOptions(p);
  const active = allowed.includes(state.paperSize) ? state.paperSize : p.pageSize;
  const sel = $('#paper');
  sel.innerHTML = '';
  for (const size of ['a4', 'a3']) {
    const opt = document.createElement('option');
    opt.value = size;
    opt.textContent = `DIN ${size.toUpperCase()}`;
    opt.disabled = !allowed.includes(size);
    if (size === active) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.disabled = allowed.length === 1;
  $('#paperHint').textContent = allowed.length === 1
    ? `${p.name}: ${Math.round((p.strings - 1) * p.printStringMm)} mm Saitenraum `
      + '⇒ nur DIN A3 möglich'
    : '';
}

/** Lokalen OMR-Helfer anfragen. Ergebnis: {up, pages};
 *  up=false = Helper nicht erreichbar (dann greift der Browser-Fallback),
 *  Server-Fehler des Helpers werden als Exception weitergereicht. */
async function fetchHelperOmr(file, pageSel = null) {
  try {
    const ping = await fetch(`${OMR_HELPER}/ping`, { signal: AbortSignal.timeout(1500) });
    if (!ping.ok) return { up: false, pages: null };
  } catch { return { up: false, pages: null }; }
  const pagesParam = pageSel && pageSel.length ? `&pages=${pageSel.join(',')}` : '';
  const res = await fetch(`${OMR_HELPER}/omr?name=${encodeURIComponent(file.name)}${pagesParam}`, {
    method: 'POST', body: file, signal: AbortSignal.timeout(600000),
  });
  const j = await res.json();
  if (!j.ok) throw new Error(j.error || 'OMR-Helfer: unbekannter Fehler');
  return { up: true, pages: j.pages };
}

/** Seitenanzahl eines PDF vom Helper (pdfinfo); wirft bei Fehler */
async function fetchHelperPdfPages(file) {
  const res = await fetch(`${OMR_HELPER}/pdfpages?name=${encodeURIComponent(file.name)}`, {
    method: 'POST', body: file, signal: AbortSignal.timeout(10000),
  });
  const j = await res.json();
  if (!j.ok) throw new Error(j.error || 'pdfpages: unbekannter Fehler');
  return j.pages;
}

/**
 * Seiten-Auswahl für mehrseitige PDFs: Checkboxen + Bestätigung.
 * Löst mit Array der 1-basierten Seitenzahlen auf (leer = alle Seiten).
 */
function askPdfPages(fileName, total) {
  return new Promise((resolve) => {
    const boxes = [];
    for (let i = 1; i <= total; i++) {
      boxes.push(`<label class="pgsel"><input type="checkbox" value="${i}" checked> Seite ${i}</label>`);
    }
    setPreview(`<div class="source-preview page-select">
      <p><strong>${escHtml(fileName)}</strong> hat ${total} Seiten.
        Bitte die Seiten auswählen, die für die Vorlage gebraucht werden:</p>
      <div class="pgsel-list">${boxes.join('')}</div>
      <p class="hint">Ohne Auswahl (alle Häkchen) wird jede Seite einzeln ausgewertet
        und aneinandergereiht.</p>
      <p>
        <button id="pgselGo" type="button">▶ OMR mit Auswahl starten</button>
        <button id="pgselToggle" type="button">Alle abwählen</button>
      </p>
    </div>`);
    $('#pgselGo').addEventListener('click', () => {
      const sel = [...document.querySelectorAll('.pgsel-list input:checked')].map((c) => Number(c.value));
      resolve(sel); // leer = alles abwählen → Helper macht alle Seiten
    });
    $('#pgselToggle').addEventListener('click', (ev) => {
      const inputs = [...document.querySelectorAll('.pgsel-list input')];
      const anyChecked = inputs.some((c) => c.checked);
      inputs.forEach((c) => { c.checked = !anyChecked; });
      ev.target.textContent = anyChecked ? 'Alle auswählen' : 'Alle abwählen';
    });
  });
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/**
 * Versatz-Dropdown: 11 Halbtön-Stufen um den automatisch besten Versatz,
 * dieser vorausgewählt (der beste Versatz ist damit immer enthalten).
 * Hinweis zeigt die Original-Tonlage (Roh-Tonhöhen vor der Transposition).
 * Bei Neu-Konvertierung bleibt eine vorherige Nutzer-Wahl erhalten
 * (auf den neuen Bereich geklemmt, z. B. beim Staff-Wechsel bei mscz).
 */
function setupShiftControls(info) {
  const best = info.autoShift ?? info.octaveShift ?? 0;
  const sel = $('#shift');
  sel.innerHTML = '';
  for (let k = best - 5; k <= best + 5; k += 1) {
    const opt = document.createElement('option');
    opt.value = String(k);
    opt.textContent = `${k > 0 ? '+' : ''}${k} Halbtöne`;
    sel.appendChild(opt);
  }
  let chosen = best;
  if (state.shiftOverride !== null && state.shiftOverride !== undefined) {
    chosen = Math.min(best + 5, Math.max(best - 5, state.shiftOverride));
  }
  sel.value = String(chosen);
  state.shiftOverride = chosen === best ? null : chosen;
  const r = info.range;
  $('#shiftHint').textContent = r
    ? `Original-Tonlage: ${midiNoteName(r[0])}–${midiNoteName(r[1])} (vor dem Versatz)`
    : '';
}

/** Aktuelle Quelle mit den aktuellen Steuereinstellungen neu konvertieren
 *  (Versatz-Wahl, Harfen-Wechsel, Takte-Feld …). */
function runConversion() {
  if (state.omrPages) {
    applyOmrPages(state.omrPages, state.omrSourceLabel,
      Math.max(1, Number($('#omrBars').value) || 1), state.shiftOverride);
  } else if (state.kind === 'midi') {
    convertMidi();
  } else if (state.kind === 'mscz') {
    convertMscz();
  } else if (state.kind === 'abc') {
    convertAbc();
  } else if (state.kind === 'lilypond') {
    convertLily();
  }
}

/** Versatz-Dropdown-Wahl: Quelle mit manueller Versatz-Stufe neu konvertieren. */
function reconvertWithShift() {
  if (!state.melody) return;
  const raw = $('#shift').value;
  if (raw === '') return; // Sicherheitsnetz: keine (gültige) Wahl
  state.shiftOverride = Number(raw);
  try {
    runConversion();
  } catch (err) {
    setInfo(`Versatz-Anpassung: ${err.message}`, true);
  }
}

/**
 * OMR-/MusicXML-Seiten ({name, musicxml}) als Melodie übernehmen.
 * Part 1; Seiten werden aneinandergereiht (jede Seite wird einzeln
 * oktaviert – bei mehreren Seiten mit Hinweis).
 * barsTotal: vom Nutzer eingestellte Taktzahl (Takte-Feld); null = alle
 * erkannten Takte. Die Seiten werdenanteilig begrenzt. Die erkannte
 * Taktzahl wird ins Takte-Feld eingetragen (Bearbeitung möglich).
 * shift: manueller Versatz (Halbtöne); null = automatisch bester.
 */
function applyOmrPages(pages, sourceLabel, barsTotal = null, shift = null) {
  const prof = currentProfile();
  const infos = pages.map((p) => parseMusicXmlInfo(p.musicxml));
  for (const info0 of infos) {
    if (!info0.parts) throw new Error('MusicXML ohne Parts');
  }
  // Takte pro Seite: Nutzerzahl anteilig verteilt, sonst alles erkennen
  const perPage = barsTotal === null
    ? infos.map((i) => Math.min(i.measures, 200))
    : distributeBars(infos.map((i) => i.measures), barsTotal);

  const melody = [];
  const warnings = [];
  const outOfRange = [];
  const meters = [];   // Taktarten über alle Seiten (eindeutig)
  const barBeats = [0]; // Taktgrenzen über alle Seiten (absolute Schläge)
  let transposed = 0, octaveShift = 0, autoShift = 0, barsUsed = 0;
  let origRange = null; // Roh-Tonhöhen über alle Seiten (Original-Tonlage)
  let pageBeatOffset = 0; // Summe der Schläge vorheriger Seiten
  pages.forEach((p, k) => {
    const bars = perPage[k];
    if (bars < 1) {
      warnings.push(`Seite „${p.name}”: keine Takte (durch Takte-Feld ausgeschlossen).`);
      return;
    }
    const { melody: m, info } = musicXmlToMelody(
      p.musicxml, {
        part: 1, bars, firstBar: 1, beatsPerBar: 4, shift,
        min: prof.min, max: prof.max, // Umfang des aktiven Harfen-Profils
      });
    melody.push(...m);
    barsUsed += info.barsUsed;
    transposed += info.transposed;
    // Meldung: erster nicht-Null-Versatz (Seiten können einzeln transponiert
    // sein; eine Zahl repräsentiert die Seite im Wesentlichen)
    if (!octaveShift) octaveShift = info.octaveShift;
    if (!autoShift) autoShift = info.autoShift ?? info.octaveShift;
    if (info.range) {
      origRange = origRange
        ? [Math.min(origRange[0], info.range[0]), Math.max(origRange[1], info.range[1])]
        : info.range.slice();
    }
    outOfRange.push(...info.outOfRange);
    for (const label of info.meters || []) {
      if (!meters.includes(label)) meters.push(label);
    }
    // Taktgrenzen dieser Seite in Gesamt-Bezüge übersetzen (index 0 entfällt,
    // da bereits abgedeckt)
    const bb = info.barBeats || [];
    for (let i = 1; i < bb.length; i++) barBeats.push(bb[i] + pageBeatOffset);
    pageBeatOffset += m.reduce((s, x) => s + x.beats, 0);
    if (pages.length > 1) {
      warnings.push(`Seite „${p.name}”: ${info.barsUsed} Takte`
        + (info.octaveShift ? `, Versatz ${info.octaveShift > 0 ? '+' : ''}${info.octaveShift} Halbtöne` : '') + '.');
    }
  });
  if (!melody.length) throw new Error('keine Takte – Takte-Feld erhöhen');

  // Für Nachbearbeitung merken (Takte-Feld) und Feld befüllen
  state.omrPages = pages;
  state.omrSourceLabel = sourceLabel;
  const detected = infos.reduce((s, i) => s + i.measures, 0);
  const maxBars = Math.max(1, Math.min(detected, 200 * pages.length));
  const barsInput = $('#omrBars');
  barsInput.max = String(maxBars);
  barsInput.value = String(barsTotal === null ? Math.min(detected, maxBars) : barsTotal);

  state.melody = melody;
  state.warnings = warnings;
  state.info = {
    note: sourceLabel,
    totalOnsets: melody.length,
    totalBeats: melody.reduce((s, m) => s + m.beats, 0),
    measures: barsUsed,
    meters,
    barBeats,
    transposed, octaveShift, autoShift, outOfRange,
    range: origRange,
  };
  setupShiftControls(state.info);
  render();
}

/** Bild → Pixel → Browser-Minimal-OMR (Fallback ohne Helper) */
async function browserOmr(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / bmp.width); // Performance-Grenze
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const r = analyzePixels(data, w, h);
  if (!r.melody.length) throw new Error(r.warnings.join(' ') || 'keine Noten erkannt');
  state.melody = r.melody;
  state.warnings = r.warnings;
  state.info = {
    note: 'Browser-Minimal-OMR',
    totalOnsets: r.melody.length,
    totalBeats: r.melody.reduce((s, m) => s + m.beats, 0),
    transposed: 0, octaveShift: 0, outOfRange: [],
  };
  render();
}

/**
 * Letztes gutes Blatt (Melodie + Info + Optionen) wiederherstellen – nach
 * fehlgeschlagener Bild/PDF-OMR oder beim Harfen-Wechsel im Platzblatt-
 * Zustand. render() baut das Blatt mit dem aktiven Harfen-Profil neu und
 * aktiviert Wiedergabe-/Seiten-Optionen; die Fehlermeldung bleibt sichtbar.
 */
function restoreLastGood(errorMessage) {
  const g = state.lastGood;
  state.fileName = g.fileName;
  state.buf = g.buf;
  state.kind = g.kind;
  state.melody = g.melody;
  state.info = g.info;
  state.warnings = g.warnings;
  state.sourceIsDemo = !!g.sourceIsDemo; // Ameisen-Zustand zurückholen
  if (g.kind === 'midi') {
    // Kanäle + MIDI-Optionen (Takte/Kanal/Oberstimme/Versatz) kommen zurück
    const { ons, division } = parseOnsets(state.buf);
    updateChannelControls({ channels: channelInfo(ons), division });
    syncMidiModeUI();
    setupShiftControls(g.info);
  }
  render();
  updateAnts();
  if (errorMessage) setInfo(errorMessage, true); // Fehlermeldung bleibt stehen
}

/**
 * Nach fehlgeschlagener Bild/PDF-OMR: das vorherige Blatt zurückholen
 * (die Originaldatei wird nicht gezeigt – Urheberrecht); das Platzblatt
 * „Vorschau" gibt es nur während des OMR. Ohne vorheriges Blatt (Edge
 * Case) bleibt das neutrale Platzblatt stehen.
 */
function clearFailedPreview(errorMessage) {
  if (state.sourceUrl) { URL.revokeObjectURL(state.sourceUrl); state.sourceUrl = null; }
  if (state.lastGood) {
    restoreLastGood(errorMessage); // letztes Blatt inkl. Optionen zurück
  } else {
    setPreview(''); // neutrales Platzblatt
    if (errorMessage) setInfo(errorMessage, true);
  }
}

/** Bild/PDF: OMR – Helper bevorzugt, für Bilder Browser-Fallback */
async function convertSource(file) {
  const isImage = detectKind(file.name, state.buf, file.type) === 'image';

  // Mehrseitige PDFs: erst nach den genutzten Seiten fragen (Helper nötig)
  let pageSel = null;
  if (!isImage) {
    try {
      const total = await fetchHelperPdfPages(file);
      if (total > 1) {
        pageSel = await askPdfPages(file.name, total);
        if (!pageSel.length) pageSel = null; // nichts gewählt → alle Seiten
      }
    } catch { /* Helper down oder Fehler → alter Pfad (alle Seiten) */ }
  }

  setBusy(true, 'OMR läuft…');
  // Platzblatt statt der Originaldatei (Urheberrecht); bei Fehlern holt
  // clearFailedPreview() das letzte gute Blatt zurück (state.lastGood).
  showBusyPreview(file.name);
  try {
    let helper = { up: false, pages: null };
    try {
      helper = await fetchHelperOmr(file, pageSel);
      if (helper.up && helper.pages && helper.pages.length) {
        applyOmrPages(helper.pages, `OMR via Audiveris (${helper.pages.length} Seite${helper.pages.length > 1 ? 'n' : ''}`
          + (pageSel ? `, Auswahl: ${pageSel.join(', ')}` : '') + ')');
        return;
      }
    } catch (err) {
      setInfo(`OMR-Helfer-Fehler: ${err.message}`, true);
    }
    if (isImage) {
      try {
        await browserOmr(file);
        return;
      } catch (err) {
        // Läuft der Helper nicht: kurzer Hinweis (Details in der Readme.md);
        // die Browser-Meldung erscheint nur, wenn der Helper lief.
        clearFailedPreview(helper.up
          ? `Noten-Erkennung im Browser (Minimal-Variante) scheiterte: ${err.message}`
          : 'Der OMR-Helfer (Audiveris) läuft nicht – bitte erst starten, siehe Readme.md');
      }
    } else {
      clearFailedPreview('Der OMR-Helfer (Audiveris) läuft nicht – bitte erst starten, siehe Readme.md');
    }
  } finally {
    setBusy(false); // jeder Pfad (Erfolg/Fehler) räumt den Busy-Zustand ab
  }
}

const DY_FULL = 30; // px pro Schlag ohne Kompression

/** Seiten-Maße je Harfen-Profile: SVG-Seitenhöhe (DIN A4/A3 bei Breite
 *  1100: hoch 1556 / quer 778 Einheiten – beide Formate haben dasselbe
 *  Seitenverhältnis) + Kapazität einer unkomprimierten Seite (Kopf 180 +
 *  Fuß 160; Minimal-Kopf der App). Standard 25 (276 mm Saitenraum) und
 *  Solo 37 (414 mm) drucken im Querformat, Basis 18 im Hochformat. */
function pageMetrics(profile) {
  const pageH = profile.pageHeight;
  return { pageH, beatsPerPage: Math.max(1, Math.floor((pageH - 340) / DY_FULL)) };
}

// Platzhalter-Blatt („Vorschau"): leere Seite im Seitenformat des aktiven
// Profils (wie DIN A4) mit Kalibrierlinie und Saiten-Labels (Buchstabe +
// Nummer), darüber das diagonale Wasserzeichen „Vorschau". Wird nur noch
// während des OMR gezeigt (Busy-Untersleger); sonst steht immer ein echtes
// Blatt im Ergebnis (Hänschen klein geladen oder letzte Konvertierung).
// placeholderHtml() ist auch der Leer-Zustand von setPreview('').
function placeholderHtml(subtitle = 'Sobald eine Datei geladen ist, erscheint hier das Veeh-Blatt') {
  const profile = currentProfile();
  const { pageH, beatsPerPage } = pageMetrics(profile);
  const melody = Array.from({ length: beatsPerPage },
    () => ({ note: 'PAUSE', beats: 1, lyric: '' }));
  const svg = generateVeehSvg(
    'Vorschau',
    subtitle,
    melody,
    {
      dx: profile.dx, dyQuarter: DY_FULL, fontAdd: 2, fitHeight: pageH,
      pagePad: 160, // untere Label-Reihe am Seitenfuß (gleichbleibendes Layout)
      minimalHeader: true, // wie echte Blätter; Hinweis folgt als Untertitel
      barLabels: false, stringNames: profile.stringNames,
      noteToString: profile.noteToString, printStringMm: profile.printStringMm,
      left: profile.left,
    },
  );
  return `<div class="preview-empty">${svg}`
    + '<div class="watermark" aria-hidden="true">Vorschau</div></div>';
}

/**
 * Laufende Ameisen um die Datei-Box: an, solange kein eigenes Blatt steht
 * (nichts geladen oder das Beispiel „Hänschen klein" angezeigt wird).
 */
function updateAnts() {
  $('#dropzone').classList.toggle('ants-on', !state.melody || state.sourceIsDemo);
}

function setPreview(html) {
  const el = $('#preview');
  const empty = html === '';
  el.innerHTML = empty ? placeholderHtml() : html;
  el.classList.toggle('preview-empty', empty);
  if (noteTip) noteTip.hidden = true; // Hover-Info zum alten Blatt verwerfen
}

// „Hänschen klein" als MIDI (base64; erzeugt mit test/make-demo-midi.mjs
// aus HAENSCHEN_KLEIN in veeh.js, Tonlagen Standard 25: g = MIDI 55,
// Kanal 1). Beim Start automatisch geladen, damit alle Optionen (Takte,
// Kanal, Oberstimme, Versatz, Wiedergabe/Export) sofort aktiv sind.
const HAENSCHEN_MIDI_B64 =
  'TVRoZAAAAAYAAQABAeBNVHJrAAABvgCQQ1qBcIBDAACQQFqBcIBAAACQQFqDYIBAAACQQVqBcIBBAACQPlqBcIA+AACQPlqDYIA+AACQPFqBcIA8AACQPlqBcIA+AACQQFqBcIBAAACQQVqBcIBBAACQQ1qBcIBDAACQQ1qBcIBDAACQQ1qDYIBDAACQQ1qBcIBDAACQQFqBcIBAAACQQFqDYIBAAACQQVqBcIBBAACQPlqBcIA+AACQPlqDYIA+AACQPFqBcIA8AACQQFqBcIBAAACQQ1qBcIBDAACQQ1qBcIBDAACQPFqDYIA8AINgkD5agXCAPgAAkD5agXCAPgAAkD5agXCAPgAAkD5agXCAPgAAkD5agXCAPgAAkEBagXCAQAAAkEFag2CAQQAAkEBagXCAQAAAkEBagXCAQAAAkEBagXCAQAAAkEBagXCAQAAAkEBagXCAQAAAkEFagXCAQQAAkENag2CAQwAAkENagXCAQwAAkEBagXCAQAAAkEBag2CAQAAAkEFagXCAQQAAkD5agXCAPgAAkD5ag2CAPgAAkDxagXCAPAAAkEBagXCAQAAAkENagXCAQwAAkENagXCAQwAAkDxag2CAPAAA/y8A';

// Laden des Beispiels markieren (loadFile merkt sich das für die Ameisen)
let demoPending = false;

/** Beispiel laden: Hänschen klein als echte MIDI-Quelle (alle Optionen aktiv). */
function loadDemo() {
  const bytes = Uint8Array.from(atob(HAENSCHEN_MIDI_B64), (c) => c.charCodeAt(0));
  // 8 Takte × 4/4 = 32 Schläge: Hänschen (31 Noten-Schläge) passt vollständig
  // hinein; das Konvertierungsende hält die letzte Note auf 2 Schläge.
  $('#bars').value = '8';
  demoPending = true;
  return loadFile(new File([bytes], 'Hänschen klein.mid', { type: 'audio/midi' }));
}

function setInfo(text, isError = false) {
  const el = $('#info');
  el.textContent = text;
  el.className = isError ? 'info error' : 'info';
}

// Busy-Zustand für langlaufende Arbeit (OMR, PDF-Export): Spinner +
// Fortschrittsbalken + Wartecursor + Sekunden-Zähler. Die Animationen sind
// reines CSS (laufen auf dem Compositor-Thread); während busy läuft nur ein
// einziger 1-Hz-Timer. busyText hat bewusst kein aria-live (1-Hz-Ansagen
// wären Spam): der Zustand wird über aria-busy auf #preview gemeldet, das
// Resultat über #info (role=status).
let busyTimer = null;
let busyStartedAt = 0;
let busyLabel = '';

function formatElapsed(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
}

function setBusy(on, label = '') {
  const el = $('#busy');
  if (busyTimer) { clearInterval(busyTimer); busyTimer = null; }
  if (on) {
    busyLabel = label;
    busyStartedAt = Date.now();
    $('#busyText').textContent = label;
    el.hidden = false;
    document.body.classList.add('busy');
    $('#preview').setAttribute('aria-busy', 'true');
    busyTimer = setInterval(() => {
      $('#busyText').textContent =
        `${busyLabel} (${formatElapsed(Date.now() - busyStartedAt)})`;
    }, 1000);
  } else {
    el.hidden = true;
    document.body.classList.remove('busy');
    $('#preview').removeAttribute('aria-busy');
  }
}



/**
 * Vorschau während des OMR: neutrales Platzblatt mit Spinner-Overlay – die
 * Originaldatei wird bewusst NICHT gezeigt (Quellmaterial kann urheber-
 * rechtlich geschützt sein); der Dateiname im Overlay macht sichtbar, WAS
 * gerade verarbeitet wird.
 */
function showBusyPreview(fileName) {
  setPreview('<div class="busy-preview">' + placeholderHtml('Bitte warten – OMR läuft.')
    + '<div class="busy-overlay">'
    + '<span class="spinner" aria-hidden="true"></span>'
    + `<p>OMR läuft – ${escHtml(fileName)}</p>`
    + '</div></div>');
}

/**
 * Baut die angezeigten/expertierten Seiten-SVGs – eine einzige Quelle für
 * Bildschirm-Vorschau und PDF-Export (WYSIWYG: der Export ist exakt das,
 * was die App zeigt; Seitenzahl = Nutzer-Wahl im UI).
 */
function buildPageSvgs() {
  const profile = currentProfile();
  // Titel = Dateiname ohne Endung; das Beispiel trägt den Zusatz
  // „(Beispiel)" (unterscheidet es von eigenen Dateien, auch im PDF-Dateinamen).
  const title = state.fileName.replace(
    /\.(mid|midi|mscz|mscx|musicxml|mxl|xml|png|jpg|jpeg|gif|webp|pdf)$/i, '')
    + (state.sourceIsDemo ? ' (Beispiel)' : '');
  const totalBeats = state.info.totalBeats;
  const { pageH, beatsPerPage } = pageMetrics(profile);
  // Kompression-Meldung/Seitenwahl nur bei SPÜRBAR verkleinertem Abstand
  // (< 90 % des Normalabstands): leichte Überhöhung der nutzbaren Höhe
  // bleibt unauffällig auf einer Seite (veeh.js verkleinert dann nur knapp,
  // um den Inhalt nicht über den Seitenrand zu legen).
  const usableH = pageH - 340; // Seite minus Kopf 180 minus Fuß 160
  const fitScale = usableH / Math.max(1, totalBeats * DY_FULL);
  const compressed = fitScale < 0.9;

  // Seitenverteilung: Entscheidung des Nutzers (state.pageCount);
  // ohne Kompression gibt es nur eine Seite.
  const maxPages = Math.max(1, Math.ceil(totalBeats / beatsPerPage));
  const pages = compressed ? Math.min(Math.max(1, state.pageCount), maxPages) : 1;
  const parts = splitMelody(state.melody, pages);

  const svgs = parts.map((part, k) => {
    const suffix = pages > 1 ? ` – Seite ${k + 1}/${pages}` : '';
    return generateVeehSvg(
      title + suffix,
      '', // kein Info-Untertitel im Blatt: Details stehen im UI (Ergebnis)
      part.events,
      {
        dx: profile.dx, dyQuarter: DY_FULL, fontAdd: 2, fitHeight: pageH,
        pagePad: 160, // untere Label-Reihe am Seitenfuß (gleichbleibendes Layout)
        minimalHeader: true, // nur Titel + Einlege-Hinweis (siehe veeh.js)
        barLabels: false, // T-Nummern links passen bei echtem Druckmaßstab nicht auf den Rand
        stringNames: profile.stringNames, // Harfen-Profile: eigener Saizensatz
        noteToString: profile.noteToString,
        printStringMm: profile.printStringMm,
        left: profile.left,
        idOffset: part.start, // Fallback ohne idMap (Soll-Fall: idMap unten)
        idMap: part.idx, // Note-IDs = echte Melodie-Indizes (Editor/Highlight)
        timeOffset: part.timeOffset, // Zeit-Modus: Onset-Nullpunkt der Seite
        ...pageBarLines(state.info, state.melody, part),
        ...pageRepeats(state.info, state.melody, part),
      },
    );
  });
  return { svgs, pages, title, compressed, maxPages };
}

/**
 * Taktstriche für eine Seite: echte Taktgrenzen (info.barBeats, z. B. bei
 * 3/4/2/4-Mix) in Seiten-Bezüge übersetzt. Ohne Taktart-Info (MIDI) {} →
 * veeh.js fällt auf das beatsPerBar-Raster zurück.
 */
function pageBarLines(info, melody, part) {
  const bb = info.barBeats;
  if (!bb || !bb.length) return {};
  let startBeat;
  let endBeat;
  if (part.timeOffset !== undefined && part.timeOffset !== null) {
    // Zeit-Modus (zwei Stimmen): Seitenanfang = Onset der ersten Note der
    // Seite; Ende = letzter Onset + Dauer (Zeilen beider Stimmen können
    // sich überlappen).
    startBeat = part.timeOffset;
    endBeat = part.events.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), startBeat);
  } else {
    startBeat = 0;
    for (let i = 0; i < part.start && i < melody.length; i++) startBeat += melody[i].beats;
    endBeat = startBeat + part.events.reduce((s, m) => s + m.beats, 0);
  }
  // Takt, der den Seitenanfang enthält → T-Nummer oben
  let first = 0;
  for (let i = 0; i < bb.length; i++) if (bb[i] <= startBeat + 1e-9) first = i;
  const lines = bb
    .map((b, i) => ({ beat: b - startBeat, bar: i + 1 }))
    .filter((e) => e.beat >= -1e-9 && e.beat <= endBeat - startBeat + 1e-9);
  if (!lines.length || lines[0].beat > 1e-9) {
    // Kein Strich am Seitenanfang: den Takt, der den Anfang enthält, nur
    // als T-Nummer oben liefern (Strichzeichnung überspringt veeh.js).
    lines.unshift({ beat: bb[first] - startBeat, bar: first + 1 });
  }
  return { barLines: lines, barStartNo: lines[0].bar };
}

/**
 * Wiederholungs-Bögen für eine Seite: Slice-Bezüge (info.repeats, relativ
 * zum Ausschnitt-Anfang) in Seiten-Bezüge übersetzt (wie pageBarLines:
 * Zeit-Modus über timeOffset, sonst kumulative Schläge). Bögen, deren
 * Anfang/Ende außerhalb der Seite liegen, entfallen (Mehrseiten).
 */
function pageRepeats(info, melody, part) {
  const reps = info && info.repeats;
  if (!reps || !reps.length) return {};
  let startBeat;
  if (part.timeOffset !== undefined && part.timeOffset !== null) {
    startBeat = part.timeOffset;
  } else {
    startBeat = 0;
    for (let i = 0; i < part.start && i < melody.length; i++) startBeat += melody[i].beats;
  }
  let endBeat;
  if (part.timeOffset !== undefined && part.timeOffset !== null) {
    endBeat = part.events.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), startBeat);
  } else {
    endBeat = startBeat + part.events.reduce((s, m) => s + m.beats, 0);
  }
  const out = reps
    .map((r) => ({ ...r, start: r.start - startBeat, end: r.end - startBeat }))
    .filter((r) => r.start >= -1e-9 && r.end <= endBeat - startBeat + 1e-9);
  return out.length ? { repeats: out } : {};
}

function render() {
  if (!state.melody) return;
  const totalBeats = state.info.totalBeats;
  const { svgs, pages, compressed, maxPages } = buildPageSvgs();

  let html = '';
  for (const svg of svgs) html += `<div class="page">${svg}</div>`;
  setPreview(html);
  setHighlight(null);
  updatePlayUI();

  // Kompressions-Hinweis: separat + hervorgehoben, mit Angebot zur
  // Seitenteilung (Auswahl bleibt dem Nutzer überlassen).
  // Seiten-Gruppe ist immer aktiv: bei compressed Inhalt gibt es die
  // Seitenzahl zur Wahl, sonst passt alles auf eine Seite (Dropdown
  // bleibt sichtbar und erklärte den Zustand im Hinweis).
  const hint = $('#pageHint');
  const sel = $('#pages');
  sel.innerHTML = '';
  for (let n = 1; n <= (compressed ? maxPages : 1); n++) {
    const opt = document.createElement('option');
    opt.value = String(n);
    opt.textContent = compressed
      ? (n === 1 ? '1 Seite (Abstand verkleinert)' : `${n} Seiten (normaler Abstand)`)
      : '1 Seite (passt vollständig)';
    if (n === pages) opt.selected = true;
    sel.appendChild(opt);
  }
  hint.textContent = compressed
    ? (pages === 1
      ? 'Notenabstand für das Seitenformat verkleinert – soll der Inhalt auf mehrere Seiten verteilt werden?'
      : `${pages} Seiten aktiv (≈${Math.round(totalBeats / pages)} Schläge pro Seite, normaler Notenabstand).`)
    : 'Inhalt passt vollständig auf eine Seite – keine Seitenteilung nötig.';

  const oor = state.info.outOfRange || [];
  const warns = state.warnings || [];
  // Umfangs-Name aus dem aktiven Profil (Standard: g–gʼʼ)
  const prof = currentProfile();
  const veehName = (n) => n.replace(/'/g, 'ʼ');
  const rangeLabel = `${veehName(prof.stringNames[0])}–${veehName(prof.stringNames[prof.stringNames.length - 1])}`;
  setInfo(`${state.fileName}: ${state.info.totalOnsets ?? state.melody.length} Note-Ons → `
    + `${state.melody.length} Ereignisse, ${totalBeats} Schläge, `
    + `${state.info.transposed} Töne transponiert`
    + (state.info.octaveShift
      ? ` (${state.info.octaveShift % 12 === 0 ? 'ganze Oktave(n) ' : ''}`
        + `${state.info.octaveShift > 0 ? '+' : ''}${state.info.octaveShift} Halbtöne versetzt`
        + (state.shiftOverride !== null ? ', manuell gewählt' : '') + ')'
      : '')
    + '.' + (oor.length
      ? ` ⚠ ${oor.length} Töne außerhalb des Umfangs (${rangeLabel}): ${oor.slice(0, 8).join(', ')}${oor.length > 8 ? ' …' : ''} → als Lücken dargestellt.`
      : '')
    + (warns.length ? ' ⚠ ' + warns.join(' ') : ''));
}

/**
 * PDF-Export: direkt als .pdf-Datei speichern (kein Druckdialog).
 * WYSIWYG: Der Export nimmt genau die SVG-Seiten der App-Anzeige
 * (DIN A4 oder A3 – hoch/quer gemäß Profil + gewähltem Papierformat,
 * Seitenzahl = Auswahl im UI) und bettet sie bei 300 dpi ein.
 * Fallback (Lib nicht geladen o. ä.): altes Druckfenster mit window.print().
 */
async function saveSheetPdf() {
  if (!state.melody) {
    setInfo('Zuerst eine Datei laden.', true);
    return;
  }
  const profile = currentProfile();
  const { svgs, pages, title } = buildPageSvgs();
  setBusy(true, 'PDF wird erstellt…');
  try {
    const { buildScreenPdf } = await import('./pdf.js');
    const doc = await buildScreenPdf(svgs, undefined,
      { orientation: profile.orientation, pageSize: profile.pageSize });
    doc.save(`${title}.pdf`);
    setInfo(`${title}.pdf gespeichert – ${pages} Seite(n) DIN ${profile.pageSize.toUpperCase()} `
      + `${profile.orientation === 'landscape' ? 'quer' : 'hoch'}, `
      + 'genau wie in der App angezeigt (300 dpi). Drucken mit „Tatsächliche Größe".');
  } catch (err) {
    setInfo(`PDF-Export fehlgeschlagen (${err.message}) – Druckfenster als Fallback.`
      + (profile.id === 'standard25' && profile.pageSize === 'a4' ? ''
        : ` ACHTUNG: Der Fallback-Druck ist nur für Standard 25 auf DIN A4`
          + ` maßhaltig (A4 quer), nicht für ${profile.name}`
          + (profile.pageSize === 'a3' ? ' auf A3' : '') + '.'), true);
    printSheetsDialog({
      title,
      melody: state.melody, pages,
    });
  } finally {
    setBusy(false);
  }
}

/** Fallback: separates Druckfenster (Kalibrierseite + Blätter, window.print) */
function printSheetsDialog(opts) {
  const html = buildPrintHtml(opts);
  const w = window.open('', '_blank', 'width=1024,height=768');
  if (!w) {
    setInfo('Druckfenster wurde blockiert – bitte Popups für diese Seite erlauben.', true);
    return;
  }
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.addEventListener('load', () => { w.focus(); w.print(); });
  setInfo('Druckfenster geöffnet: im Dialog „Als PDF speichern“ wählen; '
    + 'Skalierung 100 % / „Tatsächliche Größe“ – zuerst die Kalibrierseite mit dem Lineal prüfen.');
}

/**
 * MIDI-Kanal-Wahl: rechte Hand (Melodie) + linke Hand (Begleitung). Beide
 * Dropdowns führen alle Kanäle mit Note-Anzahl und Tonumfang; vorgewählt ist
 * der von suggestHands geschätzte Default (höchste Lage = Melodie, niedrigste
 * = Begleitung). Der Nutzer kann die Wahl danach frei ändern.
 */
function updateChannelControls(info) {
  const sel1 = $('#midiVoice');
  const sel2 = $('#midiVoice2');
  sel1.innerHTML = '';
  sel2.innerHTML = '<option value="">– (leer lassen)</option>';
  const sug = suggestHands(info.channels);
  for (const { channel, notes, min, max } of info.channels) {
    const label = `Kanal ${channel} (${notes} Töne, ${midiNoteName(min)}–${midiNoteName(max)})`;
    const opt1 = document.createElement('option');
    opt1.value = String(channel);
    opt1.textContent = label;
    if (channel === sug.melody) opt1.selected = true;
    sel1.appendChild(opt1);
    const opt2 = document.createElement('option');
    opt2.value = String(channel);
    opt2.textContent = label;
    if (channel === sug.bass) opt2.selected = true;
    sel2.appendChild(opt2);
  }
}

/** Oberstimme (top) = eine Stimme über alle Kanäle → beide Kanal-Wahlen sind
 *  deaktiviert. Ohne Oberstimme ist der Zwei-Hand-Modus (rechts/links) aktiv. */
function syncMidiModeUI() {
  const top = $('#top').checked;
  $('#midiVoice').disabled = top;
  $('#midiVoice2').disabled = top;
}

function convertMidi() {
  if (!state.buf) return;
  // Alle Optionsgruppen sind immer aktiv; passt eine Gruppe nicht zum
  // Dateityp, erklärt sie das mit einem Hinweis (statt still zu bleiben).
  if (state.kind !== 'midi') {
    setInfo(`Takte-, Kanal- und Oberstimme-Optionen gibt es nur bei MIDI-Dateien – geladen ist: ${state.fileName}.`);
    return;
  }
  try {
    const top = $('#top').checked;
    const opts = {
      bars: Number($('#bars').value) || 10,
      top,
      beatsPerBar: 4,
      shift: state.shiftOverride,
      min: currentProfile().min, max: currentProfile().max,
    };
    if (!top) {
      // Rechte Hand = Melodie-Kanal; linke Hand = Begleitungs-Kanal (leer =
      // nur eine Stimme). Zwei verschiedene Kanäle → Zwei-Stimmen-Modus.
      opts.channel = Number($('#midiVoice').value);
      const v2 = $('#midiVoice2').value;
      opts.channel2 = v2 === '' ? null : Number(v2);
    }
    const { melody, info } = midiToMelody(state.buf, opts);
    state.melody = melody;
    state.info = info;
    setupShiftControls(info);
    render();
  } catch (err) {
    setInfo(`Fehler: ${err.message}`, true);
  }
}

function convertMscz() {
  if (!state.buf) return;
  if (state.kind !== 'mscz') {
    setInfo(`Staff-/Takt-Optionen gibt es nur bei MuseScore-Dateien (mscz/mscx) – geladen ist: ${state.fileName}.`);
    return;
  }
  try {
    // async: ErgebnisPromise an hängende Stelle
    convertMsczAsync().catch((err) => setInfo(`Fehler: ${err.message}`, true));
  } catch (err) {
    setInfo(`Fehler: ${err.message}`, true);
  }
}

async function convertMsczAsync() {
  const { melody, info } = await msczToMelody(state.buf, {
    staff: Number($('#staff').value) || 1,
    bars: Number($('#msczBars').value) || 4,
    firstBar: Number($('#firstBar').value) || 1,
    beatsPerBar: 4,
    shift: state.shiftOverride,
    min: currentProfile().min, max: currentProfile().max,
  });
  state.melody = melody;
  state.info = {
    ...info,
    note: `MuseScore Staff ${info.staff}, Takte ${info.firstBar}–${info.firstBar + info.barsUsed - 1}`,
  };
  setupShiftControls(state.info);
  render();
}

function updateMsczControls(info) {
  const sel = $('#staff');
  sel.innerHTML = '';
  // Vorwahl: erster Staff mit Noten (sonst Staff 1)
  const withNotes = (info.notesPerStaff || []).findIndex((n) => n > 0);
  const preferred = withNotes >= 0 ? withNotes + 1 : 1;
  for (let s = 1; s <= info.staves; s++) {
    const opt = document.createElement('option');
    opt.value = String(s);
    const count = info.notesPerStaff ? info.notesPerStaff[s - 1] : null;
    opt.textContent = `Staff ${s}${count !== null ? ` (${count} Noten)` : ''}`;
    if (s === preferred) opt.selected = true;
    sel.appendChild(opt);
  }
  $('#firstBar').max = String(info.measures);
}

/** ABC/LilyPond: Stimmen-Dropdowns befüllen (bei einer Stimme eine Option;
 *  das zweite Dropdown erlaubt, eine zweite Stimme gemeinsam aufs Blatt zu
 *  legen – z. B. Ob + Tb bei vierstimmigem Material). */
function setupVoiceControls(info) {
  // Label: „Stimme <id> ( Titel) – N Töne". Titel kommt aus nm=".."/name=".."
  // bzw. dem freien Wort hinter den V:-Feldern; ohne Titel zeigt stattdessen
  // der clef-Name den Anzeigenamen (clef=treble → „Höhe", clef=bass → „Baß").
  const voiceLabel = (v) => {
    const hint = v.name || clefDisplayName(v.clef) || '';
    return `Stimme ${v.id}${hint ? ` (${hint})` : ''} – ${v.notes} Töne`;
  };
  const sel = $('#scoreVoice');
  sel.innerHTML = '';
  const voices = info.voices || [];
  if (voices.length === 1) {
    // Genau eine Stimme: keine echte Auswahlmöglichkeit – das Dropdown sagt
    // es direkt („nur eine Stimme") statt einen einzelnen Eintrag aufzulisten.
    // Der Wert bleibt die Stimulentität, die Umrechnung läuft unverändert.
    const opt = document.createElement('option');
    opt.value = String(voices[0].id);
    opt.textContent = 'nur eine Stimme';
    opt.selected = true;
    sel.appendChild(opt);
  } else {
    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = String(v.id);
      opt.textContent = voiceLabel(v);
      if (String(v.id) === String(info.voice)) opt.selected = true;
      sel.appendChild(opt);
    }
  }
  // Zweite Stimme: „leer lassen" = nur eine Stimme; sonst dieselbe Liste,
  // die aktuelle Wahl (info.voice2) bleibt vorausgewählt.
  const sel2 = $('#scoreVoice2');
  sel2.innerHTML = '<option value="">– (leer lassen)</option>';
  for (const v of voices) {
    const opt = document.createElement('option');
    opt.value = String(v.id);
    opt.textContent = voiceLabel(v);
    if (info.voice2 && String(v.id) === String(info.voice2)) opt.selected = true;
    sel2.appendChild(opt);
  }
  // Takt-Ausschnitt („Umfang"): Max-Grenze aus der Gesamttaktzahl der
  // Datei; bestehende Werte bleiben (Stimm-/Harfen-Wechsel behält den
  // Ausschnitt), leer = ganzes Stück.
  const fb = $('#scoreFirstBar');
  const nb = $('#scoreBars');
  fb.max = String(info.fileMeasures || info.measures);
  nb.max = fb.max;
  if (!fb.value || Number(fb.value) > Number(fb.max)) fb.value = '1';
  if (nb.value && Number(nb.value) > Number(nb.max)) nb.value = '';
}

/** ABC-Notation: Text parsen und als Veeh-Blatt anzeigen. */
function convertAbc() {
  if (!state.buf) return;
  if (state.kind !== 'abc') {
    setInfo(`Stimmen-/Takt-Optionen gibt es nur bei ABC-Dateien – geladen ist: ${state.fileName}.`);
    return;
  }
  try {
    const text = new TextDecoder().decode(state.buf);
    const { melody, info } = abcToMelody(text, {
      voice: $('#scoreVoice').value || null,
      voice2: $('#scoreVoice2').value || null,
      firstBar: Number($('#scoreFirstBar').value) || 1,
      bars: Number($('#scoreBars').value) || null,
      shift: state.shiftOverride,
      min: currentProfile().min, max: currentProfile().max,
    });
    state.melody = melody;
    state.info = info;
    setupVoiceControls(info);
    setupShiftControls(info);
    render();
  } catch (err) {
    setInfo(`Fehler: ${err.message}`, true);
  }
}

/** LilyPond-Datei (.ly/.ily): Text parsen und als Veeh-Blatt anzeigen. */
function convertLily() {
  if (!state.buf) return;
  if (state.kind !== 'lilypond') {
    setInfo(`Stimmen-/Takt-Optionen gibt es nur bei LilyPond-Dateien – geladen ist: ${state.fileName}.`);
    return;
  }
  try {
    const text = new TextDecoder().decode(state.buf);
    const { melody, info } = lilypondToMelody(text, {
      voice: $('#scoreVoice').value || null,
      voice2: $('#scoreVoice2').value || null,
      firstBar: Number($('#scoreFirstBar').value) || 1,
      bars: Number($('#scoreBars').value) || null,
      shift: state.shiftOverride,
      min: currentProfile().min, max: currentProfile().max,
    });
    state.melody = melody;
    state.info = info;
    setupVoiceControls(info);
    setupShiftControls(info);
    render();
  } catch (err) {
    setInfo(`Fehler: ${err.message}`, true);
  }
}

async function loadFile(file) {
  player.stop(); // laufende Wiedergabe beenden beim neuen Upload
  // Gutes Blatt merken: scheitert die OMR einer neuen Bild/PDF-Datei,
  // kommt das vorherige Ergebnis (inkl. Optionen) zurück.
  if (state.melody && state.info) {
    state.lastGood = {
      melody: state.melody, info: state.info,
      warnings: state.warnings.slice(), fileName: state.fileName,
      kind: state.kind, buf: state.buf, // für Neu-Konvertierung (z. B. Harfen-Wechsel)
      sourceIsDemo: state.sourceIsDemo, // Ameisen-Zustand mitretten
    };
  }
  state.fileName = file.name;
  state.buf = await file.arrayBuffer();
  state.melody = null;
  state.sourceIsDemo = demoPending; // Beispiel ≠ eigene Datei (Ameisen-Regel)
  demoPending = false;
  state.info = null;
  state.warnings = [];
  state.pageCount = 1; // neue Datei → Seitenentscheidung neu fällen
  state.shiftOverride = null; // Versatz-Wahl pro Quelle neu fällen
  state.omrPages = null; // alte OMR-Seiten dürfen nicht weiterversucht werden
  state.omrSourceLabel = '';
  setBusy(false); // alten Busy-Zustand abräumen (falls noch einer läuft)
  // Dropdowns der Quellentypen neu setzen: was die neue Datei nicht
  // anbietet, zeigt „–". Alte Wahlen dürfen NICHT in die neue Datei
  // wandern (sonst konvertiert sie mit einer Stimme/einem Staff, die die
  // neue Datei nicht kennt); alle Sektionen bleiben trotzdem aktiv –
  // passt eine Gruppe zum Typ, erklärt sie das mit einem Hinweis.
  $('#scoreVoice').innerHTML = '<option value="" disabled>–</option>';
  $('#scoreVoice2').innerHTML = '<option value="">– (leer lassen)</option>';
  $('#staff').innerHTML = '<option value="" disabled>–</option>';
  $('#midiVoice').innerHTML = '<option value="" disabled>–</option>';
  $('#midiVoice2').innerHTML = '<option value="" disabled>–</option>';
  $('#scoreFirstBar').value = '1'; // Takt-Ausschnitt pro Quelle neu wählen
  $('#scoreBars').value = ''; // leer = ganzes Stück
  if (state.sourceUrl) { URL.revokeObjectURL(state.sourceUrl); state.sourceUrl = null; }
  const kind = detectKind(file.name, state.buf, file.type);
  state.kind = kind;
  // Staff-Auswahl nur bei MuseScore-Dateien nötig – bei allen anderen
  // Dateitypen ausgegraut (disabled), damit die inaktive Gruppe als
  // solche erkennbar ist (Label-Grau via CSS :has-Regel).
  $('#staff').disabled = kind !== 'mscz';

  try {
    if (kind === 'midi') {
      // Kanäle für rechte/linke Hand anzeigen, dann mit Standard konvertieren
      const { ons, division } = parseOnsets(state.buf);
      const chans = channelInfo(ons);
      updateChannelControls({ channels: chans, division });
      // „1. Stimme"-Dropdown als Stimmen-Anzeige befüllen: bei genau einem
      // Kanal (z. B. Demostück Hänschen klein) steht dort „nur eine Stimme"
      // statt einer leeren Box. Bei mehreren Kanälen regelt die
      // Kanal-Gruppe die Hand-Wahl; dort bleibt das Dropdown „–".
      if (chans.length === 1) {
        $('#scoreVoice').innerHTML =
          '<option value="" selected>nur eine Stimme</option>';
      }
      // Takte-Vorschlag = eigene Stücklänge (Takt der letzten Note, auf die
      // nächste Taktlinie aufgerundet): kurze Stücke werden nicht mehr mit
      // leeren Padding-Takte bis zum Feld-Default (10) gestreckt. Das Feld
      // bleibt wie bisher für Ausschnitte längerer Stücke frei editierbar.
      const lastBeat = ons.reduce((s, [tick]) => Math.max(s, tick), 0) / division;
      $('#bars').value = String(
        Math.min(200, Math.max(1, Math.floor(lastBeat / 4) + 1)));
      syncMidiModeUI();
      convertMidi();
    } else if (kind === 'mscz') {
      let text;
      if (file.name.toLowerCase().endsWith('.mscx')) {
        text = new TextDecoder().decode(state.buf);
      } else {
        text = await readMscx(state.buf);
      }
      const info = parseScoreInfo(text);
      updateMsczControls(info);
      convertMscz(); // direkt mit Vorwahl (erster Staff mit Noten) anzeigen
    } else if (kind === 'musicxml') {
      // Direktes MusicXML (.musicxml/.xml-Text oder .mxl-ZIP) – z. B. von
      // MuseScore/Audiveris-Export ohne Umweg über die Bild-Erkennung
      const text = await readMusicXml(state.buf);
      applyOmrPages([{ name: file.name, musicxml: text }], `${file.name} (MusicXML)`);
    } else if (kind === 'abc') {
      // ABC-Notation (.abc/.abh): direkt parsen, Stimmen wahlweise umschaltbar
      convertAbc();
    } else if (kind === 'lilypond') {
      // LilyPond (.ly/.ily): Subset-Parser, Stimmen wahlweise umschaltbar
      convertLily();
    } else if (kind === 'image' || kind === 'pdf') {
      await convertSource(file);
      // Bei Fehlschlag bleibt das neutrale Platzblatt stehen (kl. clearFailedPreview);
      // die Originaldatei wird im Fehlerfall bewusst nicht gezeigt.
    } else {
      setPreview('<p class="placeholder">Unbekannter Dateityp.</p>');
      setInfo(`${file.name}: nicht unterstützt (erwartet: mid, mscz, musicxml, mxl, abc, ly, png, jpg, pdf).`, true);
    }
  } catch (err) {
    setPreview('<p class="placeholder error">Fehler bei der Analyse.</p>');
    setInfo(`${file.name}: ${err.message}`, true);
  }
  updateAnts();
}

/**
 * Mini-Editor für Korrekturen – permanent verfügbar:
 *   - Schwebt die Maus in der Vorschau über eine Note, wird Tonhöhe und
 *     Tonlänge eingeblendet (z. B. „f♯ʼ, 1/2“).
 *   - Klick auf eine Note öffnet den Dialog zum Ändern von beidem
 *     (Schreibweise wie im Blatt; Länge als Bruch, z. B. 1/2).
 * Änderungen wirken sofort auf Vorschau, Wiedergabe und exportiertes Blatt.
 */
let noteTip = null;
let noteDialogIdx = null;

/** Schläge als Bruch-Anzeige: 0.5 → „1/2“, 1.5 → „3/2“, 2 → „2“. */
function beatsToFraction(beats) {
  if (!isFinite(beats)) return String(beats);
  for (let den = 1; den <= 128; den++) {
    const num = beats * den;
    if (Math.abs(num - Math.round(num)) < 1e-6) {
      const n = Math.round(num);
      return den === 1 ? String(n) : `${n}/${den}`;
    }
  }
  return String(+beats.toFixed(3));
}

/** Längeneingabe parsen: „1“, „1/2“, „3/4“, „1,5“ → Schläge; sonst null. */
function parseBeats(text) {
  const t = String(text).trim().replace(',', '.');
  const frac = t.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  let v;
  if (frac) {
    const den = parseFloat(frac[2]);
    if (den === 0) return null;
    v = parseFloat(frac[1]) / den;
  } else if (/^\d+(?:\.\d+)?$/.test(t)) {
    v = parseFloat(t);
  } else {
    return null;
  }
  return v >= 0 ? v : null;
}

/** Eingabe → kanonischer Saite-Name aus n2s (case-insensitiv, ♯♭ʼ-Toleranz,
 *  deutsche Varianten wie „fisʼ“ = f♯ / „esʼ“ = e♭). null = unbekannt. */
function normalizeNoteName(text, n2s) {
  if (!text) return null;
  const base = String(text).trim()
    .replace(/♯/g, '#').replace(/♭/g, 'b')
    .replace(/[’ʼ']/g, "'").replace(/\s+/g, '')
    .toLowerCase();
  if (!base) return null;
  const lower = {};
  for (const k of Object.keys(n2s)) lower[k.toLowerCase()] = k;
  const hit = (s) => (s in lower ? lower[s] : null);
  // Deutsche Hilfs-Variante: „fisʼ“ (i + s = ♯) und „esʼ“ (s = ♭, also E♭)
  const deSharp = base.replace(/([a-h])is/g, '$1#');
  const deFlat = deSharp.replace(/([a-h])s/g, '$1b');
  return hit(base) || hit(deSharp) || hit(deFlat);
}

function openNoteDialog(idx) {
  const m = state.melody && state.melody[idx];
  if (!m || m.note === 'PAUSE') return;
  noteDialogIdx = idx;
  $('#noteDialogTitle').textContent = `Note ${idx + 1} von ${state.melody.length} bearbeiten`;
  $('#noteDialogSub').textContent =
    `Aktuell: ${shortLabel(m.note)}, ${beatsToFraction(m.beats)} Schläge`;
  $('#noteNameInput').value = shortLabel(m.note);
  $('#noteBeatsInput').value = beatsToFraction(m.beats);
  $('#noteDialogError').hidden = true;
  $('#noteDialog').hidden = false;
  $('#noteNameInput').focus();
  $('#noteNameInput').select();
}

function closeNoteDialog() {
  $('#noteDialog').hidden = true;
  noteDialogIdx = null;
}

function saveNoteDialog() {
  if (noteDialogIdx === null || !state.melody) return;
  const errEl = $('#noteDialogError');
  const canon = normalizeNoteName($('#noteNameInput').value,
    currentProfile().noteToString);
  if (!canon) {
    errEl.textContent = 'Unbekannte Saite – gültig sind z. B. g, f♯ʼ, e♭ʼ, hʼʼ.';
    errEl.hidden = false;
    return;
  }
  const beats = parseBeats($('#noteBeatsInput').value);
  if (beats === null) {
    errEl.textContent = 'Ungültige Länge – Beispiele: 1, 1/2, 3/4, 2.';
    errEl.hidden = false;
    return;
  }
  state.melody[noteDialogIdx].note = canon;
  state.melody[noteDialogIdx].beats = beats;
  // Schläge-Gesamt neu berechnen (Seiten-/Kompressionsentscheidung hängt daran)
  state.info.totalBeats = state.melody.reduce((s, m) => s + m.beats, 0);
  closeNoteDialog();
  render();
}

/** Einmalige Verdrahtung bei init(): Tooltip, Klick-Dialog, Tastatur. */
function setupNoteEditor() {
  noteTip = document.createElement('div');
  noteTip.className = 'note-tip';
  noteTip.hidden = true;
  document.body.appendChild(noteTip);

  const preview = $('#preview');
  preview.addEventListener('mousemove', (e) => {
    const g = e.target.closest && e.target.closest('g.note');
    const m = g && state.melody ? state.melody[Number(g.id.slice(2))] : null;
    if (!m) { noteTip.hidden = true; return; }
    noteTip.textContent = `${shortLabel(m.note)}, ${beatsToFraction(m.beats)}`;
    noteTip.hidden = false;
    noteTip.style.left = `${e.clientX + 14}px`;
    noteTip.style.top = `${e.clientY + 16}px`;
  });
  preview.addEventListener('mouseleave', () => { noteTip.hidden = true; });
  preview.addEventListener('click', (e) => {
    const g = e.target.closest && e.target.closest('g.note');
    if (!g || !state.melody) return;
    openNoteDialog(Number(g.id.slice(2)));
  });

  $('#noteSaveBtn').addEventListener('click', saveNoteDialog);
  $('#noteCancelBtn').addEventListener('click', closeNoteDialog);
  $('#noteDialog').addEventListener('click', (e) => {
    if (e.target === $('#noteDialog')) closeNoteDialog(); // backdrop
  });
  for (const id of ['#noteNameInput', '#noteBeatsInput']) {
    $(id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); saveNoteDialog(); }
      if (e.key === 'Escape') closeNoteDialog();
    });
  }
}

function init() {
  const input = $('#file');
  const zone = $('#dropzone');

  // Startzustand: „Hänschen klein" automatisch laden (echte MIDI-Quelle →
  // alle Optionen sind sofort aktiv; es gibt keinen Beispiel-Knopf mehr –
  // das Beispiel kommt von selbst, solange keine eigene Datei geladen ist).
  // Das Platzblatt „Vorschau" gibt es nur noch während des OMR.
  loadDemo();
  setupNoteEditor(); // Mini-Editor ist permanent verfügbar

  zone.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    if (input.files.length) loadFile(input.files[0]);
  });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    if (e.dataTransfer.files.length) loadFile(e.dataTransfer.files[0]);
  });

  // Ein einziger „Aktualisieren"-Knopf für alle Optionsgruppen: wandelt
  // je nach geladenem Typ mit den aktuellen Feldern neu (runConversion
  // kennt MIDI/MSCZ/ABC/LilyPond/OMR-Seiten).
  $('#applyBtn').addEventListener('click', () => {
    if (!state.buf) {
      setInfo('Zuerst eine Datei laden.', true);
      return;
    }
    if (!state.omrPages && state.kind !== 'midi' && state.kind !== 'mscz'
      && state.kind !== 'abc' && state.kind !== 'lilypond') {
      setInfo(`Aktualisieren: für ${state.fileName} gibt es (noch) keine Options-Änderungen`
        + ' – Bilder/PDF werden per OMR erkannt, danach begrenzt das Takte-Feld den Inhalt.');
      return;
    }
    try {
      runConversion();
    } catch (err) {
      setInfo(`Aktualisieren: ${err.message}`, true);
    }
  });

  // Dialog „Stimmen, Kanäle & Takte": die Wahlgruppen für die Hände
  // (Kanäle bzw. Stimmen) und den Taktbereich liegen im Dialog. Die
  // Änderung-Listener unten bounden über die IDs – der Dialog bleibt
  // offen, während die Vorschau im Hintergrund sofort neu rechnet.
  const convDlg = $('#convertDialog');
  $('#convertBtn').addEventListener('click', () => {
    convDlg.hidden = false;
    const first = convDlg.querySelector('select:not([disabled]), input:not([disabled])');
    if (first) first.focus();
  });
  $('#convertCloseBtn').addEventListener('click', () => { convDlg.hidden = true; });
  convDlg.addEventListener('click', (e) => {
    if (e.target === convDlg) convDlg.hidden = true; // Klick auf backdrop
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !convDlg.hidden) convDlg.hidden = true;
  });

  // MIDI-Gruppe: Feld-Änderungen wie bei den anderen Gruppen sofort neu
  // konvertieren (der Knopf bleibt als expliziter Weg bestehen).
  $('#bars').addEventListener('change', convertMidi);
  $('#midiVoice').addEventListener('change', convertMidi);
  $('#midiVoice2').addEventListener('change', convertMidi);
  $('#top').addEventListener('change', () => { syncMidiModeUI(); convertMidi(); });
  $('#staff').addEventListener('change', convertMscz);
  $('#msczBars').addEventListener('change', convertMscz);
  $('#firstBar').addEventListener('change', convertMscz);

  // OMR: Takte-Feld – Änderung begrenzt den Inhalt neu
  const reapplyOmr = () => {
    if (!state.omrPages) {
      setInfo(`Das Takte-Feld gilt nur für erkannte Seiten (Bild/PDF/MusicXML) – geladen ist: ${state.fileName}.`);
      return;
    }
    try {
      applyOmrPages(state.omrPages, state.omrSourceLabel,
        Math.max(1, Number($('#omrBars').value) || 1), state.shiftOverride);
    } catch (err) {
      setInfo(`Takte-Anpassung: ${err.message}`, true);
    }
  };
  $('#omrBars').addEventListener('change', reapplyOmr);

  // Versatz-Dropdown: Wahl mit manueller Versatz-Stufe neu konvertieren
  $('#shift').addEventListener('change', reconvertWithShift);

  // Seitenverteilung: Entscheidung des Nutzers
  $('#pages').addEventListener('change', () => {
    state.pageCount = Number($('#pages').value) || 1;
    render();
  });

  $('#playBtn').addEventListener('click', () => {
    if (player.isPlaying()) {
      player.stop();
      setHighlight(null);
    } else if (state.melody) {
      const prof = currentProfile();
      player.play(state.melody, {
        bpm: Number($('#bpm').value) || 120,
        // Wiedergabe nach dem aktiven Harfen-Profile (Saite = baseMidi + n − 1)
        noteToMidi: (note) => {
          const s = prof.noteToString[note];
          return s ? prof.baseMidi + s - 1 : null;
        },
        onNote: setHighlight,
        onEnd: () => { setHighlight(null); updatePlayUI(); },
      });
    }
    updatePlayUI();
  });
  $('#printBtn').addEventListener('click', saveSheetPdf);

  // Harfen-Auswahl: drei mögliche Veeh-Harfen (Saitenabstand 11,5 mm bei
  // allen drei). Beim Wechsel wird der Tonumfang neu angesetzt –
  // erkannte Noten werden automatisch angepasst – und das Papierformat auf
  // das Default-Format des Profils zurückgesetzt (A4, sonst A3).
  const harpSel = $('#harp');
  for (const p of Object.values(HARP_PROFILES)) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name + (p.placeholder ? ' – Platzhalter' : '');
    if (p.id === state.profile) opt.selected = true;
    harpSel.appendChild(opt);
  }
  harpSel.addEventListener('change', () => {
    state.profile = harpSel.value;
    state.shiftOverride = null; // manuelle Versatz-Wahl galt für den alten Umfang
    state.paperSize = HARP_PROFILES[state.profile].pageSize; // Default-Format
    syncPaperUI();
    player.stop();
    setHighlight(null);
    if (state.melody) {
      try {
        runConversion(); // erkannte Noten → an neuen Umfang anpassen
      } catch (err) {
        setInfo(`Harfen-Wechsel: ${err.message}`, true);
      }
      return;
    }
    // Kein Blatt vorliegen (Platzblatt): letztes gutes Blatt zurückholen,
    // falls vorhanden – MIDI-Quellen werden an den neuen Umfang neu gesetzt.
    if (state.lastGood) {
      restoreLastGood();
      if (state.lastGood.kind === 'midi') {
        try {
          runConversion();
        } catch (err) {
          setInfo(`Harfen-Wechsel: ${err.message}`, true);
        }
      }
      return;
    }
    setPreview(''); // Platzhalter-Blatt mit neuem Profil neu zeichnen
  });

  // Papierformat-Wahl (A4/A3): ändert nur Geometrie/Maßstab des Blatts
  // (dx-Umrechnung auf die Seitenbreite) – die Noten bleiben unverändert.
  // Solo 37 erzwingt A3 (Dropdown deaktiviert, siehe syncPaperUI).
  $('#paper').addEventListener('change', () => {
    state.paperSize = $('#paper').value;
    if (state.melody) render(); else setPreview('');
  });
  syncPaperUI();

  // ABC/LilyPond: Stimmen-Wahl (der gemeinsame Knopf oben sieht scoreConvert)
  const scoreConvert = () => (state.kind === 'lilypond' ? convertLily() : convertAbc());
  $('#scoreVoice').addEventListener('change', scoreConvert);
  $('#scoreVoice2').addEventListener('change', scoreConvert);
  $('#scoreFirstBar').addEventListener('change', scoreConvert);
  $('#scoreBars').addEventListener('change', scoreConvert);
}

document.addEventListener('DOMContentLoaded', init);