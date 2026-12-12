/**
 * App-Orchestrierung: Upload → Typkennung → Parser → SVG-Vorschau.
 * MIDI, mscz, MusicXML, ABC-Notation und LilyPond werden automatisch
 * konvertiert; Bild/PDF durchläuft OMR (lokaler Audiveris-Helfer, sonst
 * Browser-Minimalerkennung für Bilder). Die Vorschau zeigt nie die
 * Originaldatei (Urheberrecht) – beim OMR nur das Platzblatt, bei
 * Fehlern bleibt das vorherige Blatt stehen.
 */

import { generateVeehSvg, splitMelody, shortLabel, PAGE_LAYOUT } from './veeh.js?v=68';
import {
  midiToMelody, parseOnsets, channelInfo, suggestHands, midiNoteName,
} from './midi.js?v=46';
import { parseScoreInfo, msczToMelody, readMscx } from './mscz.js';
import { readMusicXml, musicXmlToMelody, parseMusicXmlInfo, distributeBars, pagesToRawScore } from './musicxml.js?v=60';
// Zweite Stimme: zwei Roh-Stimmen → Zeit-Modus-Melodie mit gemeinsamem
// Versatz (Merge aus demselben OMR-/MusicXML-Ergebnis, Phase 1).
import { mergeVoices, onsetSignature, matchPagesByGrid, matchDocPages, cutEventsAt } from './merge.js?v=66';
import { abcToMelody, clefDisplayName } from './abc.js?v=50';
import { lilypondToMelody } from './lilypond.js';
import { analyzePixels } from './omr.js';
import { createPlayer } from './player.js';
import { HARP_PROFILES, DEFAULT_PROFILE, paperOptions, withPaperSize } from './harp.js?v=45';
import { detectKind } from './filekind.js';
import { buildPrintHtml } from './print.js?v=48';
// Dolmetscher – Phase 3: Ziel-Auswahl am „Exportieren"-Knopf. Die IR
// (score.js) baut jede Quelle roh (opts.raw) mit den aktuellen Dialog-
// Wahlen; die Exporter schreiben sie in ABC/MusicXML/MIDI/LilyPond.
import { melodyToScore, normalizeScore, scoreTotalBeats } from './score.js';
import { exportAbc } from './export-abc.js';
import { exportLilypond } from './export-lilypond.js';
import { exportMusicXml } from './export-musicxml.js';
import { exportMidi } from './export-midi.js';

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
    if (el) {
      el.classList.add('playing');
      highlighted = el;
      followPlayback(el, lastPlayIndex === null);
    }
  }
  lastPlayIndex = melodyIndex ?? null;
}

// Wiedergabe-Anzeige folgt dem Cursor: bei Mehrseiten läuft der Cursor auf
// die Folgeseiten über – die Vorschau rückt nach, sobald etwas außer Sicht
// läuft: neue Seite (noch nicht sichtbar) oben an den Rand, eine Note im
// Seiteninneren zentriert. Ist die Seite/Ton bereits im Sichtbereich
// (hohes Fenster), wird nicht gesprungen. Beim Start rückt nur, was außer
// Sicht ist – nicht automatisch zur Seite 1.
let lastPlayIndex = null;
let followPage = null;
function followPlayback(el, first) {
  const box = $('#preview');
  const b = box.getBoundingClientRect();
  // tatsächlich sichtbarer Bereich: Fenster ∩ Vorschau
  const viewTop = Math.max(b.top, 0);
  const viewBottom = Math.min(b.bottom, window.innerHeight);
  const page = el.closest('.page');
  const pr = page ? page.getBoundingClientRect() : null;
  const r = el.getBoundingClientRect();
  const pageVisible = pr && pr.top >= viewTop - 2 && pr.bottom <= viewBottom + 2;
  const noteVisible = r.top >= viewTop - 2 && r.bottom <= viewBottom + 2;
  // Explicites window.scrollTo statt scrollIntoView: scrollIntoView wirkt
  // auf SVG-Kinder (Note-Gruppen) in diesem Browser unzuverlässig, und die
  // Zielwerte hier sind einfach exakt zu berechnen (begrenzt auf den
  // scrollbaren Bereich des Dokuments).
  const clamp = (y) => Math.max(0, Math.min(y, document.documentElement.scrollHeight - window.innerHeight));
  if (!first && page && page !== followPage && !pageVisible) {
    followPage = page;
    // neue Seite oben an den sichtbaren Bereich
    window.scrollTo({ top: clamp(window.scrollY + pr.top - viewTop), behavior: 'smooth' });
    return;
  }
  followPage = page;
  if (!noteVisible) {
    // Note in die Mitte des sichtbaren Bereichs rücken
    const center = (viewTop + viewBottom) / 2;
    window.scrollTo({ top: clamp(window.scrollY + r.top + r.height / 2 - center), behavior: 'smooth' });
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
  // Blatt-Bearbeitung: frei platzierte Overlays (Textblöcke/Linien) in
  // Seiten-Koordinaten – [{ id, kind: 'text'|'line', page, x, y, lines } |
  // { id, kind: 'line', page, points: [[x, y], …] }]. Neue Datei → leer.
  overlays: [],
  sourceUrl: null, // Blob-URL der Quellvorschau (Bild/PDF) – wird revoked
  omrPages: null, // OMR-/MusicXML-Seiten ({name, musicxml}) für Takte-Nachbearbeitung
  omrSourceLabel: '',
  // Zweite Stimme (Phase 1): Part-Nummer (1-basiert, ≥ 2) aus demselben
  // OMR-/MusicXML-Ergebnis; null = keine zweite Stimme. voice2Info cached
  // die Struktur-Infos (Parts/Namen/Noten je Part) für die Part-Wahl im
  // Dialog „Stimmen, Kanäle & Takte". Phase 2 erweitert das auf fremde
  // Quellen (MIDI/MuseScore/ABC/…); dann wird hier ein Objekt folgen.
  voice2Part: null,
  voice2Info: null,
  // Zweite Stimme aus anderer Seite (Phase 2a): Seiten-Indizes (0-basiert,
  // state.omrPages) der Seiten, die als 2. Stimme dienen. Zugordnung über
  // die Raster-Signatur (merge.js matchPagesByGrid): gleiche Onset-Folge =
  // gleiches Raster; zugeordnete Seiten verlassen die 1.-Stimme-Reihenfolge.
  voice2Pages: [],
  // Zweite Stimme aus anderem Dokument (Phase 2b): das Zweit-Dokument selbst
  // ({pages: [{name, musicxml}], fileName}), geladen per Datei-Wahl im Dialog
  // (PDF/Bild → OMR-Helper, MusicXML/MXL direkt). Es ist eine EIGENE Quelle:
  // überlebt den Laden einer neuen Haupt-Datei (kein erneutes OMR nötig).
  // voice2DocSel = Seiten-Indizes (0-basiert) des Zweit-Dokuments, die als
  // 2. Stimme dienen; Zugordnung gegen die 1.-Stimme-Seiten über die
  // Raster-Signatur (merge.js matchDocPages), Versatz 0.
  voice2Doc: null,
  voice2DocSel: [],
  shiftOverride: null, // manuelle Versatz-Wahl (Halbtöne); null = automatisch bester
  profile: DEFAULT_PROFILE, // Harfen-Profile: Saitenumfang + Layout (hoch/quer)
  paperSize: 'a4', // Papierformat-Wahl (a4/a3); Solo 37 erzwingt a3
  lastGood: null, // letztes gutes Blatt (Melodie+Info) – kommt bei fehl-
    // geschlagener OMR zurück, damit nicht das Platzblatt steht
  sourceIsDemo: false, // aktuelles Blatt stammt aus dem eingebauten Beispiel
    // statt aus einer eigenen Datei (Datei-Box behält dann die Ameisen)
  editTexts: {}, // Ziel → erzeugter Notationstext (ABC/MusicXML/LilyPond)
  notationView: 'sheet', // Vorschau zeigt 'sheet' (Harfen-Blatt) oder
    // 'editor' (editierbarer Notationstext – nur bei Text-Zielen)
  editDirty: {}, // Ziel → Nutzer hat den Text seit der Erzeugung geändert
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
      Math.max(1, Number($('#omrBars').value) || 1), state.shiftOverride,
      state.voice2Part, state.voice2Pages, state.voice2DocSel);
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
 * Part-Wahl „Zweite Stimme" im Dialog „Stimmen, Kanäle & Takte" befüllen.
 * Angeboten wird nur, was aus demselben Ergebnis gebraut werden kann:
 * Parts > 1 mit Noten (leere Parts – z. B. ein Piano-Platzhalter der OMR –
 * entfallen). Ohne OMR-/MusicXML-Quelle erklärt ein Hinweis, warum die
 * Gruppe leer bleibt (Gruppen bleiben im Dialog immer sichtbar).
 */
function syncVoice2Controls() {
  const sel = $('#voice2Part');
  const hint = $('#voice2Hint');
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '– ohne –';
  sel.appendChild(none);
  const info = state.voice2Info;
  const usable = info && info.parts > 1
    && (info.notesPerPart || []).some((n, i) => i >= 1 && n > 0);
  // Zweite Stimme aus anderer Seite: Seiten-Checkboxen. Nur bei mehr als
  // einer Seite sinnvoll (eine Seite kann ihr eigenes Gegenstück nicht
  // sein); die Wahl überlebt den Neuaufbau nur, solange die Seite existiert.
  const box = $('#voice2PageBox');
  const list = $('#voice2PageList');
  list.innerHTML = '';
  const pages = state.omrPages || [];
  state.voice2Pages = state.voice2Pages
    .filter((k) => Number.isInteger(k) && k >= 0 && k < pages.length);
  if (pages.length > 1) {
    box.hidden = false;
    pages.forEach((p, k) => {
      const label = document.createElement('label');
      label.className = 'pgsel';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = String(k);
      cb.checked = state.voice2Pages.includes(k);
      cb.title = p.name;
      cb.addEventListener('change', () => {
        state.voice2Pages = [...list.querySelectorAll('input:checked')]
          .map((el) => Number(el.value));
        try {
          runConversion(); // Wahl sofort neu anwenden (wie die übrigen Gruppen)
        } catch (err) {
          setInfo(`Zweite Stimme: ${err.message}`, true);
        }
      });
      label.appendChild(cb);
      label.appendChild(document.createTextNode(` ${p.name}`));
      list.appendChild(label);
    });
  } else {
    box.hidden = true;
    state.voice2Pages = [];
  }
  // Zweite Stimme aus anderem Dokument (Phase 2b): Seiten-Checkboxen des
  // Zweit-Dokuments. Das Dokument überlebt den Neuaufbau (eigene Quelle),
  // die Wahl nur, solange die Seite existiert. Ohne erkannte Haupt-Seiten
  // (MIDI/ABC/…) erklärt ein Hinweis, warum zugeordnet nichts geht.
  const doc = state.voice2Doc;
  const docBox = $('#voice2DocPagesBox');
  const docList = $('#voice2DocPageList');
  docList.innerHTML = '';
  state.voice2DocSel = state.voice2DocSel
    .filter((d) => Number.isInteger(d) && d >= 0 && d < (doc ? doc.pages.length : 0));
  $('#voice2DocName').textContent = doc ? doc.fileName : '';
  $('#voice2DocPick').textContent = doc ? 'Anderes Dokument laden …' : 'Dokument laden …';
  $('#voice2DocClear').hidden = !doc;
  if (doc && doc.pages.length) {
    docBox.hidden = false;
    doc.pages.forEach((p, d) => {
      const label = document.createElement('label');
      label.className = 'pgsel';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = String(d);
      cb.checked = state.voice2DocSel.includes(d);
      cb.title = p.name;
      cb.addEventListener('change', () => {
        state.voice2DocSel = [...docList.querySelectorAll('input:checked')]
          .map((el) => Number(el.value));
        try {
          runConversion(); // Wahl sofort neu anwenden (wie die übrigen Gruppen)
        } catch (err) {
          setInfo(`Zweite Stimme: ${err.message}`, true);
        }
      });
      label.appendChild(cb);
      label.appendChild(document.createTextNode(` ${p.name}`));
      docList.appendChild(label);
    });
  } else {
    docBox.hidden = true;
  }
  $('#voice2DocInfo').textContent = doc && !state.omrPages
    ? 'Die Haupt-Quelle hat keine erkannten Seiten – Zuordnung und Merge '
      + 'brauchen Bild/PDF/MusicXML.'
    : '';
  if (!usable) {
    sel.disabled = true;
    sel.value = '';
    hint.textContent = state.omrPages
      ? 'Dieses Ergebnis kennt nur eine Stimme mit Noten.'
      : 'Die zweite Stimme aus demselben Ergebnis gibt es nur bei OMR-/MusicXML-Quellen.';
    return;
  }
  sel.disabled = false;
  hint.textContent = '';
  for (let k = 2; k <= info.parts; k++) {
    const notes = info.notesPerPart ? info.notesPerPart[k - 1] : null;
    if (notes === 0) continue; // leeren Part nicht anbieten
    const name = (info.partNames && info.partNames[k - 1]) || `Part ${k}`;
    const opt = document.createElement('option');
    opt.value = String(k);
    opt.textContent = `Part ${k} – ${name}${notes !== null ? ` (${notes} Noten)` : ''}`;
    sel.appendChild(opt);
  }
  sel.value = state.voice2Part && [...sel.options].some((o) => o.value === String(state.voice2Part))
    ? String(state.voice2Part) : '';
  if (!sel.value) state.voice2Part = null; // Wahl gilt nicht mehr für dieses Ergebnis
}

/**
 * OMR-/MusicXML-Seiten ({name, musicxml}) als Melodie übernehmen.
 * Part 1; Seiten werden aneinandergereiht (jede Seite wird einzeln
 * oktaviert – bei mehreren Seiten mit Hinweis).
 * barsTotal: vom Nutzer eingestellte Taktzahl (Takte-Feld); null = alle
 * erkannten Takte. Die Seiten werdenanteilig begrenzt. Die erkannte
 * Taktzahl wird ins Takte-Feld eingetragen (Bearbeitung möglich).
 * shift: manueller Versatz (Halbtöne); null = automatisch bester.
 * voice2Part: Part-Nummer (1-basiert, ≥ 2) für eine zweite Stimme aus
 *   demselben Ergebnis (Dialog „Zweite Stimme"); null = keine. Beide
 *   Stimmen bekommen dann einen GEMEINSAMEN Versatz über ihren
 *   Vereinigungs-Umfang (Merge, merge.js) und laufen als Zeit-Modus-
 *   Melodie (t + voice) aufs Blatt – Stimme 1 rot, Stimme 2 blau.
 * voice2Pages: Seiten-Indizes (0-basiert) von Seiten, die als zweite
 *   Stimme aus ANDERER Seite dienen (Phase 2a). Zugordnung über die
 *   Raster-Signatur (Onset-Folge, merge.js matchPagesByGrid): gleiche
 *   Signatur = gleiches Raster, First-Fit in Dokumentreihenfolge.
 *   Zugeordnete Seiten verlassen die 1.-Stimme-Reihenfolge und werden
 *   mit ihrer Gegen-Seite gemergt; nicht zugeordnete laufen mit Warning
 *   als 1. Stimme weiter (kein Tonverlust). Ein Pair hat Vorrang vor der
 *   Part-Wahl derselben Seite.
 * voice2DocSel: Seiten-Indizes (0-basiert) des Zweit-Dokuments (state.
 *   voice2Doc), die als zweite Stimme dienen (Phase 2b). Zugordnung gegen
 *   die REST-Linke der 1.-Stimme-Seiten (match.flow aus der Seiten-Wahl)
 *   über merge.js matchDocPages; Versatz 0 (gleiches Raster = gleicher
 *   Beginn). Ohne Gegen-Raster bleibt die Dokument-Seite unzugeordnet
 *   (Warning – das Haupt-Blatt verliert keinen Ton).
 */
function applyOmrPages(pages, sourceLabel, barsTotal = null, shift = null, voice2Part = null, voice2Pages = null, voice2DocSel = null) {
  const prof = currentProfile();
  const infos = pages.map((p) => parseMusicXmlInfo(p.musicxml));
  for (const info0 of infos) {
    if (!info0.parts) throw new Error('MusicXML ohne Parts');
  }
  // Zweite Stimme: die Wahl muss zum Ergebnis passen (Part existiert und
  // hat Noten) – sonst gilt sie als nicht mehr vorhanden. Die Struktur-
  // Infos (Parts/Namen/Noten je Part) werden für die Part-Wahl im Dialog
  // gecached; die erste Seite repräsentiert das Ergebnis (alle Seiten
  // teilen dieselbe Part-Struktur).
  if (voice2Part !== null && voice2Part !== undefined) {
    const first = infos[0];
    const notes = first.notesPerPart ? first.notesPerPart[voice2Part - 1] : null;
    if (voice2Part < 2 || voice2Part > first.parts || notes === 0) voice2Part = null;
  } else {
    voice2Part = null;
  }
  // Seiten-Wahl der zweiten Stimme validieren (Index im Bereich, keine
  // Duplikate); ungültige Einträge fallen still raus (die Seite kann z. B.
  // durch einen neueren Lade-Vorgang nicht mehr existieren).
  const v2Sel = [...new Set((voice2Pages || [])
    .map((k) => Number(k))
    .filter((k) => Number.isInteger(k) && k >= 0 && k < pages.length))];
  // Wahl des Zweit-Dokuments (Phase 2b) analog validieren – gegen die
  // Seiten des DOKUMENTS, nicht gegen die Haupt-Seiten.
  const docPages = state.voice2Doc ? state.voice2Doc.pages : [];
  const v2DocSel = [...new Set((voice2DocSel || [])
    .map((d) => Number(d))
    .filter((d) => Number.isInteger(d) && d >= 0 && d < docPages.length))];
  state.voice2Part = voice2Part;
  state.voice2Pages = v2Sel;
  state.voice2DocSel = v2DocSel;
  state.voice2Info = {
    parts: infos[0].parts,
    partNames: infos[0].partNames,
    notesPerPart: infos[0].notesPerPart,
  };
  // Seiten für Nachbearbeitung merken (Takte-Feld, Seiten-Checkboxen der
  // zweiten Stimme) – VOR syncVoice2Controls, damit die Checkbox-Liste
  // die neuen Seiten abbildet.
  state.omrPages = pages;
  state.omrSourceLabel = sourceLabel;
  syncVoice2Controls();
  // Takte pro Seite: Nutzerzahl anteilig verteilt, sonst alles erkennen
  const perPage = barsTotal === null
    ? infos.map((i) => Math.min(i.measures, 200))
    : distributeBars(infos.map((i) => i.measures), barsTotal);

  const melody = [];
  const warnings = [];

  // Zweite Stimme aus anderer Seite (Phase 2a): Raster-Signatur je Seite
  // (Part 1, mit derselben Takt-Begrenzung wie das Blatt) und 1:1-Zuordnung
  // über merge.js. Ohne Seiten-Wahl bleibt jede Seite in der 1.-Stimme-Reihe.
  // Zweite Stimme aus anderem Dokument (Phase 2b): die gewählten Seiten des
  // Zweit-Dokuments werden gegen die REST-Linke der 1.-Stimme-Seiten
  // (match.flow) gematcht – dieselbe Signatur-Logik, merge.js matchDocPages.
  let match = { pairs: [], unmatched: [], flow: pages.map((_, i) => i) };
  let docMatch = { pairs: [], unmatched: [] };
  if (v2Sel.length || v2DocSel.length) {
    const grids = pages.map((p, k) => onsetSignature(
      musicXmlToMelody(p.musicxml, {
        part: 1, bars: perPage[k], firstBar: 1, raw: true,
      }).score.voices[0].events));
    if (v2Sel.length) {
      match = matchPagesByGrid(grids, v2Sel);
      // Seiten ohne Gegenstück: Warning (nur wenn die Seite überhaupt im
      // Blatt läuft – durch das Takte-Feld ausgeschlossene Seiten melden
      // schon „keine Takte").
      for (const v of match.unmatched) {
        if (perPage[v] >= 1) {
          warnings.push(`Seite „${pages[v].name}”: kein Gegenstück mit gleicher `
            + 'Taktstruktur – läuft als 1. Stimme weiter.');
        }
      }
    }
    if (v2DocSel.length) {
      // Signatur des Zweit-Dokuments über ALLE erkannten Takte der Seite
      // (die Takt-Begrenzung kommt erst beim Merge durch perPage[k] dazu –
      // gleiche volle Signatur ⇒ nach Kürzung auf dieselbe Taktzahl wieder
      // gleiche Signatur).
      // Roh-Events-Seiten (MIDI/ABC/LilyPond/MSCZ) tragen ihre Signatur
      // direkt; MusicXML-Seiten über alle erkannten Takte der Seite.
      const docGrids = docPages.map((p) => onsetSignature(
        p.events ? p.events : musicXmlToMelody(p.musicxml, {
          part: 1, bars: Math.min(parseMusicXmlInfo(p.musicxml).measures, 200),
          firstBar: 1, raw: true,
        }).score.voices[0].events));
      // Position in flowGrids = Index in match.flow (Orchestrierung
      // übersetzt beim Merge zurück auf den Seiten-Index).
      docMatch = matchDocPages(match.flow.map((k) => grids[k]), docGrids, v2DocSel);
      // Dokument-Seiten ohne Gegen-Raster: Warning – sie werden nicht
      // gemergt (das Haupt-Blatt verliert dadurch keinen Ton).
      for (const d of docMatch.unmatched) {
        warnings.push(`2. Stimme „${docPages[d].name}” aus „${state.voice2Doc.fileName}”: `
          + 'kein Gegenstück mit gleicher Taktstruktur – nicht gemergt.');
      }
    }
  }
  // Blatt ist zweistimmig, wenn gemergt wird oder gemergt werden könnte
  // (alle Seiten laufen dann im Zeit-Modus – Zeit- und Sequenz-Modus
  // dürfen nicht gemischt werden, veeh.js wählt den Modus über isTime).
  const v2Active = !!voice2Part || match.pairs.length > 0 || docMatch.pairs.length > 0;
  // Zuordnungstabelle für die Seiten-Schleife: Seiten-Index → Dokument-Seite.
  // Kollisionsfall: eine Seite, die schon eine 2a-Seiten-Wahl als Gegen-Seite
  // hat (pair.flow), kann hier nicht noch eine zweite Stimme gebrauchen –
  // das 2a-Paar gewinnt (Branch-Reihenfolge unten), die Dokument-Seite läuft
  // dann nicht mit. Das wird gemeldet, statt still zu verwerfen.
  const docPairByPage = new Map();
  for (const pr of docMatch.pairs) {
    const k = match.flow[pr.flow];
    if (match.pairs.some((pp) => pp.flow === k)) {
      warnings.push(`2. Stimme „${docPages[pr.doc].name}” aus „${state.voice2Doc.fileName}”: `
        + `Gegen-Seite „${pages[k].name}” hat schon eine zweite Stimme aus der `
        + 'Seiten-Wahl – nicht gemergt.');
      continue;
    }
    docPairByPage.set(k, pr.doc);
  }

  const outOfRange = [];
  const meters = [];   // Taktarten über alle Seiten (eindeutig)
  const barBeats = [0]; // Taktgrenzen über alle Seiten (absolute Schläge)
  let transposed = 0, octaveShift = 0, autoShift = 0, barsUsed = 0;
  let transposed1 = 0, transposed2 = 0; // je Stimme (Merge)
  let origRange = null; // Roh-Tonhöhen über alle Seiten (Original-Tonlage)
  let pageBeatOffset = 0; // Summe der Schläge vorheriger Seiten
  // 1.-Stimme-Reihenfolge: zugeordnete Seiten-Wahl-Seiten sind bereits
  // herausgefiltert (match.flow); sie werden mit ihrer Gegen-Seite gemergt
  // und laufen hier nicht noch einmal als Stimme 1.
  for (const k of match.flow) {
    const p = pages[k];
    const bars = perPage[k];
    if (bars < 1) {
      warnings.push(`Seite „${p.name}”: keine Takte (durch Takte-Feld ausgeschlossen).`);
      continue;
    }
    let m, info;
    let pageSpan = 0; // Länge dieser Seite in Schlägen (für den Seitenversatz)
    // Gegen-Stimme für diese Seite: zugeordnete externe Seite (Paar, 2a),
    // zugeordnete Dokument-Seite (Paar, 2b) oder der gewählte Part derselben
    // Seite. Ein Paar hat Vorrang vor der Part-Wahl dieser Seite.
    const pair = match.pairs.find((pr) => pr.flow === k);
    // Gegen-Stimme aus dem Zweit-Dokument (Phase 2b): Zuordnungstabelle
    // (Seiten-Index → Dokument-Seite). Seiten mit 2a-Paar stehen nicht in
    // der Tabelle – das 2a-Paar hat Vorrang (siehe Kollisions-Warning oben).
    const docPair = docPairByPage.has(k) ? docPairByPage.get(k) : null;
    // OMR liefert seitenweise unterschiedliche Part-Strukturen (einige Seiten
    // kennen nur einen Part). Eine Seite, die den gewählten Part nicht kennt,
    // läuft als reine 1. Stimme weiter (mit Warning) – sie abbricht das ganze
    // Blatt nicht.
    const pageKnownV2 = voice2Part
      && infos[k].parts >= voice2Part
      && (infos[k].notesPerPart || [])[voice2Part - 1] > 0;
    if (pair) {
      // Zweite Stimme aus anderer Seite: beide Seiten roh parsen (je Part 1,
      // gleiche Takt-Begrenzung – gleiches Raster ist die Voraussetzung für
      // das Paar) und mit EINEM gemeinsamen Versatz in den Harfen-Umfang
      // legen (Zeit-Modus: t + voice 0|1).
      const ra = musicXmlToMelody(p.musicxml, { part: 1, bars, firstBar: 1, raw: true });
      const rv = musicXmlToMelody(pages[pair.v2].musicxml, { part: 1, bars, firstBar: 1, raw: true });
      const merged = mergeVoices(
        ra.score.voices[0].events, rv.score.voices[0].events,
        { shift, min: prof.min, max: prof.max });
      // Seiteneinanderreihung: Onsets von Seiten- in Gesamt-Bezüge
      m = merged.melody.map((ev) => ({ ...ev, t: ev.t + pageBeatOffset }));
      info = {
        ...merged.info,
        barsUsed: ra.info.barsUsed,
        meters: ra.info.meters,
        barBeats: ra.info.barBeats || [],
      };
      pageSpan = merged.info.totalBeats;
    } else if (docPair !== null) {
      // Zweite Stimme aus anderem Dokument (Phase 2b): beide Seiten roh
      // parsen (je Part 1, gleiche Takt-Begrenzung perPage[k] – das gleiche
      // volle Raster ist die Voraussetzung für das Paar) und mit EINEM
      // gemeinsamen Versatz in den Harfen-Umfang legen (Zeit-Modus:
      // t + voice 0|1). Versatz 0: gleiches Raster = gleicher Beginn.
      const ra = musicXmlToMelody(p.musicxml, { part: 1, bars, firstBar: 1, raw: true });
      const dp = state.voice2Doc.pages[docPair];
      // Zweit-Stimme als Roh-Events: auf die Taktgrenzen der Haupt-Seite
      // schneiden (endBeat = bars. Taktende); MusicXML-Seiten werden wie
      // bisher über bars gekürzt.
      const rvEvents = dp.events
        ? cutEventsAt(dp.events, ra.info.barBeats
          ? ra.info.barBeats[Math.min(bars, ra.info.barBeats.length - 1)]
          : Infinity)
        : musicXmlToMelody(dp.musicxml, { part: 1, bars, firstBar: 1, raw: true })
          .score.voices[0].events;
      const merged = mergeVoices(
        ra.score.voices[0].events, rvEvents,
        { shift, min: prof.min, max: prof.max });
      // Seiteneinanderreihung: Onsets von Seiten- in Gesamt-Bezüge
      m = merged.melody.map((ev) => ({ ...ev, t: ev.t + pageBeatOffset }));
      info = {
        ...merged.info,
        barsUsed: ra.info.barsUsed,
        meters: ra.info.meters,
        barBeats: ra.info.barBeats || [],
      };
      pageSpan = merged.info.totalBeats;
    } else if (voice2Part && pageKnownV2) {
      // Zweite Stimme: beide Parts roh parsen und mit EINEM gemeinsamen
      // Versatz in den Harfen-Umfang legen (Zeit-Modus: t + voice 0|1).
      // Gleiches Ergebnis → identisches Raster → kein Zeitversatz.
      const ra = musicXmlToMelody(p.musicxml, { part: 1, bars, firstBar: 1, raw: true });
      const rb = musicXmlToMelody(p.musicxml, { part: voice2Part, bars, firstBar: 1, raw: true });
      const merged = mergeVoices(
        ra.score.voices[0].events, rb.score.voices[0].events,
        { shift, min: prof.min, max: prof.max });
      // Seiteneinanderreihung: Onsets von Seiten- in Gesamt-Bezüge
      m = merged.melody.map((ev) => ({ ...ev, t: ev.t + pageBeatOffset }));
      info = {
        ...merged.info,
        barsUsed: ra.info.barsUsed,
        meters: ra.info.meters,
        barBeats: ra.info.barBeats || [],
      };
      // Seiten-Spanne aus dem Merge-Info (Seiten-Bezüge): m trägt den
      // Gesamt-Versatz bereits in t – daraus würde der alte Versatz doppelt
      // zählen. totalBeats ist genau die Seiten-Spanne.
      pageSpan = merged.info.totalBeats;
    } else if (voice2Part) {
      // Fallback für Seiten ohne den gewählten Part: 1. Stimme roh parsen und
      // als Zeit-Modus mit leerer zweiter Stimme führen. Ein gemergtes Blatt
      // darf Zeit- und Sequenz-Modus nicht mischen – veeh.js wählt den Modus
      // über melody.some(isTime), und gemischte Einträge würden die
      // Zeitachse durcheinanderbringen.
      const ra = musicXmlToMelody(p.musicxml, { part: 1, bars, firstBar: 1, raw: true });
      const merged = mergeVoices(ra.score.voices[0].events, [],
        { shift, min: prof.min, max: prof.max });
      m = merged.melody.map((ev) => ({ ...ev, t: ev.t + pageBeatOffset }));
      info = {
        ...merged.info,
        barsUsed: ra.info.barsUsed,
        meters: ra.info.meters,
        barBeats: ra.info.barBeats || [],
      };
      pageSpan = merged.info.totalBeats;
      warnings.push(`Seite „${p.name}”: Part ${voice2Part} nicht erkannt – nur 1. Stimme.`);
    } else if (v2Active) {
      // Blatt ist zweistimmig (andere Seiten sind zugeordnet), diese Seite
      // hat aber kein Paar: läuft trotzdem als Zeit-Modus mit leerer zweiter
      // Stimme weiter – Modus-Mischung wäre falsch (siehe oben). Keine
      // Warning: erwarteter Fall (nicht jede Seite hat ein Gegenstück).
      const ra = musicXmlToMelody(p.musicxml, { part: 1, bars, firstBar: 1, raw: true });
      const merged = mergeVoices(ra.score.voices[0].events, [],
        { shift, min: prof.min, max: prof.max });
      m = merged.melody.map((ev) => ({ ...ev, t: ev.t + pageBeatOffset }));
      info = {
        ...merged.info,
        barsUsed: ra.info.barsUsed,
        meters: ra.info.meters,
        barBeats: ra.info.barBeats || [],
      };
      pageSpan = merged.info.totalBeats;
    } else {
      ({ melody: m, info } = musicXmlToMelody(
        p.musicxml, {
          part: 1, bars, firstBar: 1, beatsPerBar: 4, shift,
          min: prof.min, max: prof.max, // Umfang des aktiven Harfen-Profils
        }));
    }
    melody.push(...m);
    barsUsed += info.barsUsed;
    transposed += info.transposed;
    if (info.transposed1 !== undefined) {
      transposed1 += info.transposed1;
      transposed2 += info.transposed2;
    }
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
    // Seitenabschluss: Stimme 1 = Summe der Schläge; Merge/Zeit-Modus = die
    // berechnete Seiten-Spanne (die Summen beider Stimmen würden sich doppeln)
    pageBeatOffset += v2Active ? pageSpan : m.reduce((s, x) => s + x.beats, 0);
    if (pages.length > 1) {
      warnings.push(`Seite „${p.name}”: ${info.barsUsed} Takte`
        + (info.octaveShift ? `, Versatz ${info.octaveShift > 0 ? '+' : ''}${info.octaveShift} Halbtöne` : '') + '.');
    }
  }
  if (!melody.length) throw new Error('keine Takte – Takte-Feld erhöhen');

  // Takte-Feld befüllen (Seiten für die Nachbearbeitung sind schon gemerkt)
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
    // Zeit-Modus (Merge): Länge = Spanne, nicht Summe (siehe Seitenabschluss)
    totalBeats: v2Active
      ? melody.reduce((s, m) => Math.max(s, (m.t || 0) + m.beats), 0)
      : melody.reduce((s, m) => s + m.beats, 0),
    measures: barsUsed,
    meters,
    barBeats,
    transposed, octaveShift, autoShift, outOfRange,
    range: origRange,
    // Zweite Stimme: Label für die Ergebnis-Zeile + Transponierten-Zahlen
    // je Stimme (nur bei Merge gesetzt). Beide Quellen möglich: Part aus
    // demselben Ergebnis UND zugeordnete externe Seiten.
    ...(v2Active ? {
      twoVoices: true,
      transposed1, transposed2,
      voice2Label: [
        voice2Part
          ? `Part ${voice2Part} „${(state.voice2Info.partNames[voice2Part - 1] || 'Stimme')}“`
          : null,
        match.pairs.length
          ? `Seiten ${match.pairs.map((pr) => `„${pages[pr.v2].name}“`).join(', ')}`
          : null,
        // Zweit-Dokument (Phase 2b): nur die Seiten, die wirklich gemergt
        // wurden (Kollisionsfälle fehlen in docPairByPage).
        docPairByPage.size
          ? `Dokument „${state.voice2Doc.fileName}“`
            + (docPairByPage.size > 1
              ? ` (Seiten ${[...docPairByPage.values()]
                .map((d) => `„${state.voice2Doc.pages[d].name}“`).join(', ')})`
              : '')
          : null,
      ].filter(Boolean).join(' + '),
    } : {}),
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
  syncCut();
  state.melody = g.melody;
  state.info = g.info;
  state.warnings = g.warnings;
  state.sourceIsDemo = !!g.sourceIsDemo; // Ameisen-Zustand zurückholen
  // Zweite Stimme zurückholen (das gute Blatt kann gemergt sein)
  state.voice2Part = g.voice2Part || null;
  state.voice2Info = g.voice2Info || null;
  state.voice2Pages = (g.voice2Pages || []).slice();
  // Zweit-Dokument (Phase 2b): eigene Quelle – gehört zum guten Blatt,
  // damit ein erneuter Lauf den Merge reproduziert.
  state.voice2Doc = g.voice2Doc || null;
  state.voice2DocSel = (g.voice2DocSel || []).slice();
  // Blatt-Bearbeitung zurückholen (Textblöcke/Linien des guten Blatts).
  state.overlays = copyOverlays(g.overlays);
  resetSheetEdit();
  syncVoice2Controls();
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

/**
 * Zweite Stimme aus anderem Dokument (Phase 2b): Datei-Wahl im Dialog
 * „Stimmen, Kanäle & Takte". PDF → OMR über den Helper (alle Seiten – die
 * Seiten-Checkboxen im Dialog sind die Auswahl, kein separater Seiten-Dialog);
 * MusicXML/.mxl → direkt als eine Seite. Andere Typen (MIDI/ABC/Bild …)
 * liefern keine Seiten zum Zuordnen – Hinweis statt Ratens.
 *
 * Das Dokument ist eine EIGENE Quelle: es überlebt den Laden einer neuen
 * Haupt-Datei (kein erneutes, teures OMR nötig). Nach dem Laden erscheint
 * die Seiten-Liste mit allen Seiten angewählt – der Zuordnungs-Versuch
 * (Raster-Signatur gegen die 1.-Stimme-Seiten) läuft sofort.
 */
/**
 * Zweit-Dokument (Phase 2b/2c): beliebiger Quellentyp → Seiten für den
 * Merge. MusicXML/MXL und OMR-Seiten (PDF/Bild) liefern MusicXML-Text,
 * MIDI/ABC/LilyPond/MSCZ die Roh-Events (score.js-IR) der Haupt-Stimme –
 * dieselbe Signatur-Logik (merge.js) ordnet sie dann gegen die
 * 1.-Stimme-Seiten des Haupt-Dokuments.
 *
 * Vorwahlen wie im Haupt-Loader „direkt mit Vorwahl": Melodie-Kanal bei
 * MIDI (suggestHands), erste Stimme bei ABC/LilyPond, erster Staff mit
 * Noten bei MuseScore; bars = ganze Stücklänge (kein Takt-Ausschnitt).
 */
async function voice2DocPages(file, buf) {
  const kind = detectKind(file.name, buf, file.type);
  if (kind === 'musicxml') {
    const text = await readMusicXml(buf);
    return [{ name: file.name, musicxml: text }];
  }
  if (kind === 'pdf' || kind === 'image') {
    const helper = await fetchHelperOmr(file);
    if (!helper.up) {
      throw new Error('Der OMR-Helfer (Audiveris) läuft nicht – bitte erst starten, siehe Readme.md');
    }
    if (!helper.pages || !helper.pages.length) {
      throw new Error('OMR-Helfer: keine Seiten erkannt');
    }
    return helper.pages;
  }
  if (kind === 'midi') {
    // Haupt-Stimme = suggested-Melodie-Kanal; bars = eigene Stücklänge plus
    // ein Takt Marge – der letzte Anschlag liegt damit sicher innerhalb des
    // Schnitts (nicht exakt auf der Grenze), und der letzte Ton wächst nicht
    // bis 200 Takte.
    const { ons, division } = parseOnsets(buf);
    if (!ons.length) throw new Error('keine Noten in der MIDI-Datei');
    const sug = suggestHands(channelInfo(ons));
    const lastBeat = ons.reduce((s, [tick]) => Math.max(s, tick), 0) / division;
    const bars = Math.min(200, Math.max(1, Math.ceil(lastBeat / 4) + 1));
    const { score } = midiToMelody(buf, {
      raw: true, top: false, channel: sug.melody, channel2: null, bars,
    });
    return [{ name: file.name, events: score.voices[0].events }];
  }
  if (kind === 'abc') {
    const text = new TextDecoder().decode(buf);
    const { score } = abcToMelody(text, {
      raw: true, voice: null, voice2: null, firstBar: 1, bars: null,
    });
    return [{ name: file.name, events: score.voices[0].events }];
  }
  if (kind === 'lilypond') {
    const text = new TextDecoder().decode(buf);
    const { score } = lilypondToMelody(text, {
      raw: true, voice: null, voice2: null, firstBar: 1, bars: null,
    });
    return [{ name: file.name, events: score.voices[0].events }];
  }
  if (kind === 'mscz') {
    const text = file.name.toLowerCase().endsWith('.mscx')
      ? new TextDecoder().decode(buf) : await readMscx(buf);
    const info = parseScoreInfo(text);
    const notes = info.notesPerStaff || [];
    const withNotes = notes.findIndex((n) => n > 0);
    const staff = withNotes >= 0 ? withNotes + 1 : 1;
    const { score } = await msczToMelody(buf, {
      raw: true, staff, bars: info.measures, firstBar: 1,
    });
    return [{ name: file.name, events: score.voices[0].events }];
  }
  throw new Error(`nicht unterstützt als zweites Dokument: ${file.name} `
    + '(erwartet: mid, mscz, musicxml, mxl, abc, ly, png, jpg, pdf).');
}

async function loadVoice2Doc(file) {
  const buf = await file.arrayBuffer();
  const kind = detectKind(file.name, buf, file.type);
  const accept = () => {
    syncVoice2Controls();
    try {
      runConversion(); // Zuordnung/Merge sofort anwenden
    } catch (err) {
      setInfo(`Zweite Stimme: ${err.message}`, true);
    }
  };
  setBusy(true, (kind === 'pdf' || kind === 'image')
    ? '2. Dokument: OMR läuft…' : '2. Dokument: wird gelesen…');
  try {
    const pages = await voice2DocPages(file, buf);
    state.voice2Doc = { pages, fileName: file.name };
    state.voice2DocSel = pages.map((_, d) => d); // alle Seiten vorgewählt
    accept();
  } catch (err) {
    setInfo(`2. Dokument: ${err.message}`, true);
  } finally {
    setBusy(false);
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
          + (pageSel ? `, Auswahl: ${pageSel.join(', ')}` : '') + ')',
          null, null, null, null, state.voice2DocSel);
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
 *  Seitenverhältnis) + Saitenfeld-Höhe (Seite minus Minimal-Kopf 96 minus
 *  Fuß-Labelzeile 40, siehe PAGE_LAYOUT in veeh.js) + Kapazität einer
 *  unkomprimierten Seite (Notenabstand 30). Standard 25 (276 mm Saitenraum)
 *  und Solo 37 (414 mm) drucken im Querformat, Basis 18 im Hochformat. */
function pageMetrics(profile) {
  const pageH = profile.pageHeight;
  const staffH = pageH - PAGE_LAYOUT.top - PAGE_LAYOUT.foot;
  return {
    pageH, staffH,
    beatsPerPage: Math.max(1, Math.floor(staffH / DY_FULL)),
  };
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
      stringNames: profile.stringNames,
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
 * Dialog „Stimmen, Kanäle & Takte": der Takt-Bereich („Ab Takt" +
 * „Takte") steht einmal sichtbar unter der 2. Stimme (Gruppe „3. Bereich")
 * und führt die je-Typ-Felder in #cutFields – dort liegen die Werte, die
 * die Konvertierung liest (die Änderung-Listener bounden unverändert über
 * die IDs). „Ab Takt" wird immer gerendert, ist aber disabled (=
 * ausgegraut), wenn der geladene Typ keinen Starttakt kennt (MIDI, OMR).
 */
function cutPair() {
  const kind = state.kind;
  if (kind === 'midi') return { first: null, bars: '#bars' };
  if (kind === 'mscz') return { first: '#firstBar', bars: '#msczBars' };
  if (kind === 'abc' || kind === 'lilypond')
    return { first: '#scoreFirstBar', bars: '#scoreBars' };
  if (kind === 'image' || kind === 'pdf' || kind === 'musicxml')
    return { first: null, bars: '#omrBars' };
  return null; // kein Typ geladen: beide Felder ausgegraut
}

/** Sichtbare Bereich-Zeile mit den Werten der je-Typ-Felder spiegeln. */
function syncCut() {
  const pair = cutPair();
  const fb = $('#cutFirstBar');
  const nb = $('#cutBars');
  const hint = $('#cutHint');
  if (!pair) {
    fb.disabled = true;
    nb.disabled = true;
    hint.textContent = '';
    return;
  }
  // „Ab Takt" nur aktiv, wenn der Typ einen Starttakt kennt (MIDI/OMR:
  // ausgegraut); „Takte" kennt jeder Typ.
  fb.disabled = !pair.first;
  nb.disabled = false;
  const f = pair.first ? $(pair.first) : null;
  const b = $(pair.bars);
  // Werte + Max-Grenze aus dem je-Typ-Feld übernehmen – ohne das aktive
  // Eingabefeld zu überschreiben, solange der Nutzer dort tippt.
  if (f && document.activeElement !== fb) {
    fb.value = f.value;
    fb.max = f.max || '';
  }
  if (document.activeElement !== nb) {
    nb.value = b.value;
    nb.max = b.max || '200';
    nb.placeholder = pair.bars === '#scoreBars' ? 'alle' : '';
  }
  hint.textContent = pair.bars === '#omrBars'
    ? 'Vom OMR erkannte Taktzahl – Ändern begrenzt den Inhalt neu'
    : '';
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
  const { pageH, staffH, beatsPerPage } = pageMetrics(profile);
  // Kompression-Meldung/Seitenwahl nur bei SPÜRBAR verkleinertem Abstand
  // (< 90 % des Normalabstands): leichte Überhöhung der nutzbaren Höhe
  // bleibt unauffällig auf einer Seite (veeh.js verkleinert dann nur knapp,
  // um den Inhalt nicht über den Seitenrand zu legen).
  const fitScale = staffH / Math.max(1, totalBeats * DY_FULL);
  const compressed = fitScale < 0.9;

  // Seitenverteilung: Entscheidung des Nutzers (state.pageCount);
  // ohne Kompression gibt es nur eine Seite. Physische Untergrenze: bei
  // MIN_DY passt das Stück nicht mehr auf eine Seite – die Wahl beginnt
  // dann bei minPages (lesbar bleibt sie bis maxPages).
  const minPages = Math.max(1, Math.ceil((totalBeats * PAGE_LAYOUT.minDy) / staffH));
  const maxPages = Math.max(1, Math.ceil(totalBeats / beatsPerPage));
  const pages = compressed
    ? Math.min(Math.max(minPages, state.pageCount), maxPages)
    : 1;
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
        stringNames: profile.stringNames, // Harfen-Profile: eigener Saizensatz
        noteToString: profile.noteToString,
        printStringMm: profile.printStringMm,
        left: profile.left,
        idOffset: part.start, // Fallback ohne idMap (Soll-Fall: idMap unten)
        idMap: part.idx, // Note-IDs = echte Melodie-Indizes (Editor/Highlight)
        timeOffset: part.timeOffset, // Zeit-Modus: Onset-Nullpunkt der Seite
        overlays: pageOverlays(k), // Blatt-Bearbeitung: Textblöcke/Linien
      },
    );
  });
  return { svgs, pages, title, compressed, maxPages, minPages };
}

/**
 * Blatt-Bearbeitung: die Overlays einer Seite (state.overlays, nach
 * Seiten-Index gefiltert). Die laufende Strichzeichnung (lineDrawing)
 * erscheint als gestrichelte Geister-Linie; ab dem ersten gesetzten
 * Punkt hängt zusätzlich ein Gummiband (lineDrawing.cursor) am Zeiger –
 * für alle weiteren Punkte ebenso.
 */
function pageOverlays(pageIndex) {
  const texts = [];
  const lines = [];
  for (const ov of state.overlays) {
    if (ov.page !== pageIndex) continue;
    if (ov.kind === 'text') texts.push(ov);
    else lines.push(ov);
  }
  if (lineDrawing && lineDrawing.page === pageIndex && lineDrawing.points.length) {
    // Gummiband: der Zeiger steht als Schlusspunkt am laufenden Strich.
    const pts = lineDrawing.cursor
      ? lineDrawing.points.concat([lineDrawing.cursor])
      : lineDrawing.points;
    lines.push({ id: '__drawing', kind: 'line', page: pageIndex,
      points: pts, ghost: true });
  }
  return { texts, lines };
}

/** Kopie der Overlays (points/lines nicht mit dem Original verknüpfen). */
function copyOverlays(list) {
  return (list || []).map((o) => (o.kind === 'line'
    ? { ...o, points: o.points.map(([x, y]) => [x, y]) }
    : { ...o, lines: o.lines.slice() }));
}

function render() {
  syncNotationBtn();
  syncCut(); // Bereich-Zeile bleibt nach jeder Konvertierung aktuell
  // Text-Ziel mit aktivem Editor: die Vorschau zeigt das editierbare
  // Notationstext-Feld statt des Harfen-Blatts (ersetzt es, nicht ergänzt).
  if (notationEditorActive()) { renderNotationEditor(); return; }
  if (!state.melody) return;
  const totalBeats = state.info.totalBeats;
  const { svgs, pages, compressed, maxPages, minPages } = buildPageSvgs();

  let html = '';
  for (const svg of svgs) html += `<div class="page">${svg}</div>`;
  setPreview(html);
  applyOvSelection(); // Blatt-Bearbeitung: Auswahl hervorheben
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
  for (let n = compressed ? minPages : 1; n <= (compressed ? maxPages : 1); n++) {
    const opt = document.createElement('option');
    opt.value = String(n);
    // Erste wählbare Seite = physisches Minimum (minPages); ab der
    // Kapazität pro Seite (beatsPerPage) normaler Abstand.
    opt.textContent = compressed
      ? (n === minPages
        ? `${n} ${n === 1 ? 'Seite' : 'Seiten'} (Abstand verkleinert)`
        : `${n} Seiten (normaler Abstand)`)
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
    + (state.info.transposed1 !== undefined
      ? ` (1. Stimme: ${state.info.transposed1}, 2. Stimme: ${state.info.transposed2})`
      : '')
    + (state.info.octaveShift
      ? ` (${state.info.octaveShift % 12 === 0 ? 'ganze Oktave(n) ' : ''}`
        + `${state.info.octaveShift > 0 ? '+' : ''}${state.info.octaveShift} Halbtöne versetzt`
        + (state.shiftOverride !== null ? ', manuell gewählt' : '') + ')'
      : '')
    + '.'
    + (state.info.voice2Label ? ` | 2. Stimme: ${state.info.voice2Label}` : '')
    + (oor.length
      ? ` ⚠ ${oor.length} Töne außerhalb des Umfangs (${rangeLabel}): ${oor.slice(0, 8).join(', ')}${oor.length > 8 ? ' …' : ''} → als Lücken dargestellt.`
      : '')
    + (warns.length ? ' ⚠ ' + warns.join(' ') : ''));
}

// --- Editierbare Notation (Text-Ziele: ABC / MusicXML / LilyPond) ----------
// Wahl des Export-ZieleDropdowns auf eines dieser Text-Formate: die
// Vorschau ersetzt das Harfen-Blatt durch ein Textfeld mit der erzeugten
// Notation. „Übernehmen" liest den (bearbeiteten) Text mit dem passenden
// Parser als neue Quelle ein und rechnet das Harfen-Blatt neu (WYSIWYG-
// Schleife: Notation ändern → Blatt sieht anders); „Exportieren" lädt den
// Text aus dem Feld. Der „✎ Notation"-Knopf bei den Export-Optionen holt
// das Feld zurück, wenn nach dem Übernehmen wieder das Blatt zeigt.

const TEXT_TARGETS = new Set(['abc', 'musicxml', 'lilypond']);

const isTextTarget = (t) => TEXT_TARGETS.has(t);

/** Editor aktiv? (Text-Ziel gewählt, Editor-Ansicht, Text erzeugt) */
function notationEditorActive() {
  const t = $('#exportTarget').value;
  return isTextTarget(t) && state.notationView === 'editor'
    && state.editTexts[t] != null;
}

/** „✎ Notation"-Knopf: sichtbar bei Text-Ziel + Blatt-Ansicht + Blatt da
 *  (nach dem Übernehmen zeigt die Vorschau das Blatt – der Knopf holt das
 *  Textfeld zurück). Ohne aktiven Editor ist die Blatt-Ansicht maßgebend,
 *  auch wenn notationView veraltet 'editor' sagt. */
function syncNotationBtn() {
  const t = $('#exportTarget').value;
  $('#notationBtn').hidden = !(isTextTarget(t)
    && !notationEditorActive() && state.melody);
}

/** Das Textfeld-UI in die Vorschau zeichnen (ersetzt das Harfen-Blatt). */
function renderNotationEditor() {
  const t = $('#exportTarget').value;
  const tgt = EXPORT_TARGETS[t];
  setPreview(
    '<div class="notation-edit">'
    + `<p class="hint">Notation als ${tgt.label} – direkt im Text bearbeiten.`
    + ' „Übernehmen“ rechnet das Harfen-Blatt neu; „Exportieren“ lädt diesen Text.</p>'
    + '<div class="notation-edit-actions">'
    + '<button id="notationApplyBtn" type="button">▶ Aufs Harfen-Blatt übernehmen</button>'
    + '<button id="notationRegenBtn" type="button">↺ Aus Quelle neu erzeugen</button>'
    + '</div>'
    + `<textarea id="notationText" spellcheck="false" rows="26"`
    + ` aria-label="Notation als ${tgt.label}">${escHtml(state.editTexts[t])}</textarea>`
    + '</div>');
  const ta = $('#notationText');
  ta.addEventListener('input', () => {
    // Der Export lädt immer den aktuellen Feldtext – auch vor „Übernehmen".
    state.editTexts[t] = ta.value;
    state.editDirty[t] = true;
  });
  $('#notationApplyBtn').addEventListener('click', applyNotationEdit);
  $('#notationRegenBtn').addEventListener('click', regenerateNotationText);
}

/** Bearbeiteten Text als Harfen-Melodie parsen (Übernehmen → Blatt).
 *  ABC/LilyPond nutzen die Stimmen-/Takt-Wahlen wie convertAbc/convertLily;
 *  MusicXML: Part 1 (Melodie-Stimme), ganze Datei. */
function parseNotationToMelody(kind, text) {
  const prof = currentProfile();
  const scoreOpts = {
    voice: $('#scoreVoice').value || null,
    voice2: $('#scoreVoice2').value || null,
    firstBar: Number($('#scoreFirstBar').value) || 1,
    bars: Number($('#scoreBars').value) || null,
    shift: state.shiftOverride,
    min: prof.min, max: prof.max,
  };
  if (kind === 'abc') return abcToMelody(text, scoreOpts);
  if (kind === 'lilypond') return lilypondToMelody(text, scoreOpts);
  return musicXmlToMelody(text, {
    part: 1, bars: 999, firstBar: 1, beatsPerBar: 4,
    shift: state.shiftOverride, min: prof.min, max: prof.max,
  });
}

/** Bearbeiteten Text roh in die IR parsen (Export-Quelle). */
function parseNotationToScore(kind, text) {
  if (kind === 'musicxml') {
    return musicXmlToMelody(text, { raw: true, part: 1, bars: 999, firstBar: 1 }).score;
  }
  const opts = {
    raw: true,
    voice: $('#scoreVoice').value || null,
    voice2: $('#scoreVoice2').value || null,
    firstBar: Number($('#scoreFirstBar').value) || 1,
    bars: $('#scoreBars').value ? Number($('#scoreBars').value) : null,
  };
  const { score } = kind === 'abc'
    ? abcToMelody(text, opts)
    : lilypondToMelody(text, opts);
  return score;
}

/** „Übernehmen": Feldtext parsen → Harfen-Blatt neu berechnen + anzeigen.
 *  Bei Fehler bleibt das bisherige Blatt stehen (Meldung rot im Ergebnis). */
function applyNotationEdit() {
  const t = $('#exportTarget').value;
  const text = $('#notationText').value;
  state.editTexts[t] = text;
  try {
    const { melody, info } = parseNotationToMelody(t, text);
    state.melody = melody;
    state.info = info;
    // Der bearbeitete Text ist jetzt die einzige Quelle – eine aktive
    // zweite Stimme (Part- oder Seiten-Wahl) würde beim nächsten Re-Convert
    // still überschreiben; sie wird abgehängt (Wahl bleibt im Dialog wählbar).
    state.voice2Part = null;
    state.voice2Pages = [];
    state.voice2DocSel = []; // Dokument bleibt geladen, Wahl ist zurückgesetzt
    syncVoice2Controls();
    setupVoiceControls(info);
    setupShiftControls(info);
    state.notationView = 'sheet'; // Ergebnis zeigen: das Harfen-Blatt
    render();
    const notes = melody.filter((m) => m.note && m.note !== 'PAUSE').length;
    setInfo(`Notation übernommen – Harfen-Blatt neu berechnet (${notes} Töne).`);
  } catch (err) {
    setInfo(`Übernahme fehlgeschlagen: ${err.message}`, true);
  }
}

/** „Aus Quelle neu erzeugen": Text aus der aktuellen Quelle neu bauen
 *  (Bearbeitung verwerfen – bewusste Neufassung). */
async function regenerateNotationText() {
  const t = $('#exportTarget').value;
  const ok = await ensureEditText(t, { force: true });
  if (!ok) return;
  state.notationView = 'editor';
  render();
  setInfo(`Notation aus ${state.fileName || 'Quelle'} neu erzeugt.`);
}

/** Quelle vorhanden, damit überhaupt Notation erzeugt werden kann? */
function ensureSourceForEdit() {
  if (!state.buf && !state.omrPages && !state.melody) {
    setInfo('Zuerst eine Datei laden – dann erscheint hier die Notation.', true);
    return false;
  }
  return true;
}

/** Notationstext für ein Text-Ziel erzeugen (Zwischenstand: editTexts).
 *  force=true erzeugt neu (verwirft eine Bearbeitung). */
async function ensureEditText(target, { force = false } = {}) {
  if (!force && state.editTexts[target] != null) return true;
  if (!ensureSourceForEdit()) return false;
  const tgt = EXPORT_TARGETS[target];
  setBusy(true, `${tgt.label} wird erzeugt…`);
  try {
    const score = await buildExportScore();
    if (!score.meta.tempoBpm) score.meta.tempoBpm = Number($('#bpm').value) || 120;
    state.editTexts[target] = tgt.run(score);
    state.editDirty[target] = false;
    return true;
  } catch (err) {
    setInfo(`Notation konnte nicht erzeugt werden: ${err.message}`, true);
    return false;
  } finally {
    setBusy(false);
  }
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

// --- Dolmetscher – Phase 3: Export-Ziele ---------------------------------
// „Exportieren" ist ein Ziel-Dropdown + ein Knopf: Veeh bleibt der
// PDF-Hauptpfad (saveSheetPdf); die übrigen Ziele konvertieren die neutrale
// IR (score.js) über den jeweiligen Exporter direkt in eine Datei.

const EXPORT_TARGETS = {
  abc: { label: 'ABC-Notation', ext: 'abc', mime: 'text/plain; charset=utf-8', run: exportAbc },
  musicxml: { label: 'MusicXML', ext: 'musicxml', mime: 'application/vnd.recordare.musicxml+xml', run: exportMusicXml },
  midi: { label: 'MIDI-Datei', ext: 'mid', mime: 'audio/midi', run: exportMidi },
  lilypond: { label: 'LilyPond-Text', ext: 'ly', mime: 'text/plain; charset=utf-8', run: exportLilypond },
};

/** Datei als Download anbieten (Anchor mit download-Attribut). */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * IR für den Export bauen: die aktuelle Quelle wird mit den aktuellen
 * Dialog-Wahlen roh geparst (opts.raw) – ohne Harfen-Umfang, Versatz und
 * Seitenwahl (das ist Veeh-Arrangement; der Dolmetscher konvertiert das
 * Stück). Die Auswahl (Kanäle/Stimmen, Takte, Staff/Part) gilt wie in der
 * Vorschau. Quellen: MIDI, MuseScore, MusicXML bzw. OMR-Seiten (Helper),
 * ABC, LilyPond; der Browser-Minimal-OMR kennt nur die erkannte Melodie
 * (melodyToScore rechnet die Veeh-Namen zurück). OMR-/MusicXML-Seiten
 * tragen ihre zweite Stimme (Part-/Seiten-Wahl, Zweit-Dokument) als zweite
 * IR-Stimme (musicxml.js pagesToRawScore) – der Notationstext-Editor und
 * der MIDI-Export funktionieren damit auch bei gemergtem Blatt.
 */
async function buildExportScore() {
  if (state.kind === 'midi') {
    const top = $('#top').checked;
    const v2 = $('#midiVoice2').value;
    const { score } = midiToMelody(state.buf, {
      raw: true,
      bars: Number($('#bars').value) || 10,
      top,
      channel: Number($('#midiVoice').value),
      channel2: !top && v2 !== '' ? Number(v2) : null,
    });
    return score;
  }
  if (state.kind === 'mscz') {
    const { score } = await msczToMelody(state.buf, {
      raw: true,
      staff: Number($('#staff').value) || 1,
      bars: Number($('#msczBars').value) || 4,
      firstBar: Number($('#firstBar').value) || 1,
    });
    return score;
  }
  // MusicXML-Datei oder OMR über den Helper: Seiten aneinandern (wie die
  // Vorschau), je Seite Part 1; Takteinteilung wie applyOmrPages. Titel/
  // Tonart/Tempo und Taktarten nimmt die erste Seite – bei ungleich
  // großen Taktarten der Seiten gilt die erste (die IR trägt Taktarten
  // zyklisch über die Gesamtlänge). Nach einer fehlgeschlagenen Bild-OMR
  // ist omrPages ggf. leer (restoreLastGood stellt nur Buf/Kind wieder
  // her) – dann die MusicXML-Quelldatei aus dem Puffer neu lesen.
  let pages = state.omrPages;
  if (!pages && state.kind === 'musicxml') {
    const text = await readMusicXml(state.buf);
    pages = [{ name: state.fileName, musicxml: text }];
  }
  if (pages) {
    // Roh-IR über musicxml.js pagesToRawScore – inklusive zweiter Stimme
    // (Part-Wahl, Seiten-Wahl, Zweit-Dokument): dieselbe Raster-Zuordnung
    // wie im Blatt, aber ohne Harfen-Umfang/Versatz. Damit funktionieren
    // Notationstext (ABC/MusicXML/LilyPond) und MIDI-Export auch bei
    // gemergtem Zwei-Stimmen-Blatt (Notationstext-Editor in der Vorschau).
    return pagesToRawScore(pages, {
      barsTotal: Math.max(1, Number($('#omrBars').value) || 1),
      voice2Part: state.voice2Part,
      v2Sel: state.voice2Pages,
      docPages: state.voice2Doc ? state.voice2Doc.pages : null,
      docSel: state.voice2DocSel,
    });
  }
  if (state.kind === 'abc' || state.kind === 'lilypond') {
    const text = new TextDecoder().decode(state.buf);
    const voiceOpts = {
      raw: true,
      voice: $('#scoreVoice').value || null,
      voice2: $('#scoreVoice2').value || null,
      firstBar: Number($('#scoreFirstBar').value) || 1,
      bars: $('#scoreBars').value ? Number($('#scoreBars').value) : null,
    };
    const { score } = state.kind === 'abc'
      ? abcToMelody(text, voiceOpts)
      : lilypondToMelody(text, voiceOpts);
    return score;
  }
  if (state.kind === 'image' || state.kind === 'pdf') {
    // Browser-Minimal-OMR: einzige Quelle ist die erkannte Melodie
    if (!state.melody || !state.melody.length) throw new Error('keine erkannten Noten');
    const prof = currentProfile();
    return melodyToScore(state.melody, {
      baseMidi: prof.baseMidi, noteToString: prof.noteToString,
    });
  }
  throw new Error(`${state.fileName || 'Diese Datei'}: kein Export möglich (unbekannter Typ)`);
}

/**
 * „Exportieren"-Knopf: Ziel aus dem Dropdown. Veeh bleibt der PDF-Haupt-
 * pfad; die übrigen Ziele bauen die IR (buildExportScore) und schreiben sie
 * über den passenden Exporter in eine Datei. Tempo: Quellen ohne eigene
 * Tempo-Angabe (MIDI/MuseScore/OMR) erben das Tempo-Feld (Default 120).
 */
async function exportSheet() {
  const target = $('#exportTarget').value;
  if (target === 'veeh') { await saveSheetPdf(); return; }
  const tgt = EXPORT_TARGETS[target];
  if (!tgt) { setInfo(`Unbekanntes Export-Ziel: ${target}`, true); return; }
  if (!state.buf && !state.omrPages && !state.melody) {
    setInfo('Zuerst eine Datei laden.', true);
    return;
  }
  setBusy(true, `${tgt.label} wird exportiert…`);
  try {
    // Editierbarer Notationstext ist die Export-Quelle, sobald für das Ziel
    // ein (ggf. bearbeiteter) Text vorliegt – „Exportieren" lädt ihn.
    const score = isTextTarget(target) && state.editTexts[target] != null
      ? parseNotationToScore(target, state.editTexts[target])
      : await buildExportScore();
    if (!score.meta.tempoBpm) score.meta.tempoBpm = Number($('#bpm').value) || 120;
    const data = tgt.run(score);
    const base = String(state.fileName || 'Stück').replace(/\.[^.]+$/, '');
    const filename = `${base}.${tgt.ext}`;
    downloadBlob(new Blob([data], { type: tgt.mime }), filename);
    const voices = score.voices.length;
    const notes = score.voices
      .reduce((s, v) => s + v.events.filter((e) => e.midi !== null && !e.chord).length, 0);
    setInfo(`${filename} exportiert – ${tgt.label}, ${voices} Stimme(n), ${notes} Töne.`);
  } catch (err) {
    setInfo(`Export fehlgeschlagen: ${err.message}`, true);
  } finally {
    setBusy(false);
  }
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
      // Zweite Stimme gehört zum guten Blatt: ein fehlgeschlagener Lade-/
      // OMR-Versuch darf einen aktiven Merge nicht kosten.
      voice2Part: state.voice2Part, voice2Info: state.voice2Info,
      voice2Pages: state.voice2Pages.slice(),
      voice2Doc: state.voice2Doc, voice2DocSel: state.voice2DocSel.slice(),
      // Blatt-Bearbeitung gehört zum guten Blatt: ein fehlgeschlagener
      // Versuch darf gesetzte Textblöcke/Linien nicht kosten.
      overlays: copyOverlays(state.overlays),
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
  state.overlays = []; // Blatt-Bearbeitung: neue Seiten → Overlays verwerfen
  resetSheetEdit();
  state.shiftOverride = null; // Versatz-Wahl pro Quelle neu fällen
  // Notationstexte der alten Quelle verwerfen: das Textfeld (bei Text-Zielen)
  // erzeugt beim nächsten Anwahl-Wechsel frisch aus der neuen Quelle.
  state.editTexts = {};
  state.editDirty = {};
  state.notationView = 'sheet';
  state.omrPages = null; // alte OMR-Seiten dürfen nicht weiterversucht werden
  state.omrSourceLabel = '';
  // Zweite Stimme pro Quelle neu wählen (Part-Wahl und Seiten-Wahl gibt es
  // nur bei OMR-/MusicXML-Quellen; die Gruppe erklärt das per Hinweis).
  state.voice2Part = null;
  state.voice2Info = null;
  state.voice2Pages = [];
  // Das Zweit-Dokument (Phase 2b) ist eine EIGENE Quelle: es überlebt den
  // Neueinstieg – seine Seiten-Indizes zeigen in die eigene Seiten-Liste,
  // und das Raster-Matching ordnet es nur gegen gleiche 1.-Stimme-Seiten zu.
  syncVoice2Controls();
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
  syncCut(); // Bereich-Zeile führt die je-Typ-Felder des neuen Typs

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
      applyOmrPages([{ name: file.name, musicxml: text }], `${file.name} (MusicXML)`,
        null, null, null, null, state.voice2DocSel);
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
// Blatt-Bearbeitung: aktives Werkzeug ('off'|'text'|'line'), Auswahl und
// laufende Strichzeichnung. Overlays liegen in state.overlays (Seiten-
// Koordinaten), veeh.js rendert sie ins SVG (WYSIWYG + PDF-Export).
let editTool = 'off';
let selectedOv = null; // Overlay-Objekt aus state.overlays
let lineDrawing = null; // { page, points: [[x, y], …], cursor } – laufender
                        // Strich; cursor = Gummiband-Ende am Zeiger (oder null)
let ovTextCtx = null; // Text-Dialog: { page, x, y, existing }
let ovTextOpenedAt = 0; // gegen Doppelklick-Flackern (Backdrop-Klick)
let ovDrag = null; // laufendes Ziehen: { ov, moved, ox, oy, start, pt0 }
let ovSuppressClick = false; // Klick nach Ziehen nicht auswerten
let ovUpSeq = 0; // Zeiger-Sequenzen (Dedup Klick + Kontextmenü)
let ovClickSeq = -1; // Sequenz, die die Klick-Logik schon behandelt hat
let ovIdSeq = 1;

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
    // Bearbeitungsmodus: Klicks gehören den Overlays (Text/Linie) – der
    // Note-Dialog öffnet erst wieder ohne aktives Werkzeug.
    if (editTool !== 'off') return;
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

// ---------------------------------------------------------------------------
// Blatt-Bearbeitung: freie Textblöcke und Linien/Klammern wie in der Vorlage
// (statt automatischer Wiederholungs-Bögen). Werkzeuge sind Schalter: Text
// anklicken → Dialog, Linie → Punkte setzen (Doppelklick/Enter/„Fertig“
// schließt, Esc bricht ab). Overlays anklicken → Auswahl, ziehen →
// verschieben, Ent/Delete oder „Löschen“ → entfernen. Gespeichert in
// state.overlays (Seiten-Koordinaten), gerendert von veeh.js ins SVG –
// der PDF-Export enthält sie automatisch (Rasterisierung der SVG-Seiten).
// ---------------------------------------------------------------------------

function nextOvId() { return `ov${ovIdSeq++}`; }

/** Client-Koordinaten → Seiten-SVG-Koordinaten (viewBox 0 0 1100 H). */
function ovPoint(e, svg) {
  const r = svg.getBoundingClientRect();
  const h = +svg.getAttribute('height') || svg.viewBox.baseVal.height;
  return {
    x: (e.clientX - r.left) / r.width * 1100,
    y: (e.clientY - r.top) / r.height * h,
  };
}

function ovPageIndexOf(svg) {
  return [...document.querySelectorAll('#preview svg')].indexOf(svg);
}

/** Abstand Punkt → Segment (Linien-Trefferprobe). */
function segDist(p, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const len2 = vx * vx + vy * vy;
  const t = len2
    ? Math.max(0, Math.min(1, ((p.x - a[0]) * vx + (p.y - a[1]) * vy) / len2))
    : 0;
  return Math.hypot(p.x - a[0] - t * vx, p.y - a[1] - t * vy);
}

/**
 * STRG/Cmd-Einrastung: Punkt auf Waagerechte oder Senkrechte zum Bezug
 * p/q ziehen – die Achse mit der größeren Abweichung wird halten, die
 * andere auf den Bezugswert gesetzt (Klammern- und Blocklinien).
 */
function snapOrtho(p, q) {
  return Math.abs(p[0] - q[0]) >= Math.abs(p[1] - q[1])
    ? [p[0], q[1]]
    : [q[0], p[1]];
}

/**
 * Overlay-Treffer am Ereignis: erst das DOM (data-ov-Attribut auf Text/
 * Polyline), dann Geometrie (Linie: Segmentabstand ≤ 10; Text: geschätzte
 * Box – ~10 px je Zeichen bei 18 px Schrift, Zeilenhöhe 22).
 */
function ovHit(e, svg) {
  const page = ovPageIndexOf(svg);
  const ovs = state.overlays.filter((o) => o.page === page);
  const dom = e.target.closest && e.target.closest('[data-ov]');
  if (dom) {
    const [kind, id] = dom.getAttribute('data-ov').split(':');
    const hit = ovs.find((o) => o.kind === kind && o.id === id);
    if (hit) return hit;
  }
  const pt = ovPoint(e, svg);
  for (const o of ovs) {
    if (o.kind === 'line') {
      for (let i = 1; i < o.points.length; i++) {
        if (segDist(pt, o.points[i - 1], o.points[i]) <= 10) return o;
      }
    } else {
      const w = Math.max(...o.lines.map((l) => l.length), 1) * 10 + 8;
      const h = o.lines.length * 22 + 6;
      if (pt.x >= o.x - 4 && pt.x <= o.x + w + 4
        && pt.y >= o.y - 18 && pt.y <= o.y + h) return o;
    }
  }
  return null;
}

function selectOv(ov) {
  selectedOv = ov;
  applyOvSelection();
  syncEditUI();
}

/** Auswahl-Hervorhebung: gewähltes Text-/Linien-Element akzent-blau.
 *  Ausgewählte Linien bekommen zusätzlich Eckpunkt-Griffe (blaue Punkte):
 *  sie zeigen, dass sich Einzelpunkte ziehen lassen, und dienen als
 *  greifbare Griff-Fläche. Nur im App-DOM – der PDF-Export rasterisiert die
 *  SVG-Seiten aus buildPageSvgs, die Griffe landen nicht mit ins PDF. */
function applyOvSelection() {
  for (const el of document.querySelectorAll('#preview [data-ov]')) {
    const [kind, id] = el.getAttribute('data-ov').split(':');
    const on = !!selectedOv && selectedOv.kind === kind && selectedOv.id === id;
    if (kind === 'text') el.style.fill = on ? '#2c60c1' : '';
    else {
      el.style.stroke = on ? '#2c60c1' : '';
      el.style.strokeWidth = on ? '5' : '';
    }
  }
  document.querySelectorAll('#preview [data-ovv]').forEach((c) => c.remove());
  if (!selectedOv || selectedOv.kind !== 'line') return;
  const svg = document.querySelectorAll('#preview svg')[selectedOv.page];
  if (!svg) return;
  selectedOv.points.forEach(([x, y], i) => {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', x);
    c.setAttribute('cy', y);
    c.setAttribute('r', 7);
    c.setAttribute('fill', '#2c60c1');
    c.setAttribute('stroke', 'white');
    c.setAttribute('stroke-width', '2');
    c.setAttribute('data-ovv', String(i));
    svg.appendChild(c);
  });
}

/** Werkzeug umschalten (gleicher Klick = aus); Auswahl/Zeichnung verwerfen. */
function setEditTool(tool) {
  editTool = editTool === tool ? 'off' : tool;
  lineDrawing = null;
  selectedOv = null;
  syncEditUI();
  render(); // Cursor-Klassen + Geister-Linie
}

function setEditToolOff() {
  editTool = 'off';
  lineDrawing = null;
  selectedOv = null;
  syncEditUI();
  render();
}

/** Schaltflächen/Hinweis/Cursor zum Zustand synchronisieren. */
function syncEditUI() {
  $('#editTextBtn').classList.toggle('active', editTool === 'text');
  $('#editLineBtn').classList.toggle('active', editTool === 'line');
  const preview = $('#preview');
  preview.classList.toggle('tool-text', editTool === 'text');
  preview.classList.toggle('tool-line', editTool === 'line');
  $('#editDoneBtn').hidden = !(editTool === 'line' && lineDrawing);
  $('#editDelBtn').hidden = !selectedOv;
  const hint = $('#editHint');
  if (selectedOv) {
    hint.textContent = selectedOv.kind === 'line'
      ? 'Ausgewählte Linie: blaue Punkte = Eckpunkte einzeln ziehen '
        + '(STRG/Cmd rastet waagerecht/senkrecht ein), dazwischen greift = ganze '
        + 'Linie verschieben; Ent löscht.'
      : 'Ausgewählter Textblock: ziehen verschiebt, Doppelklick bearbeitet; '
        + 'Ent löscht.';
  } else if (editTool === 'text') {
    hint.textContent = 'Auf eine freie Stelle im Blatt klicken – Text im '
      + 'Dialog eingeben. Ziehen verschiebt, Doppelklick bearbeitet.';
  } else if (editTool === 'line') {
    hint.textContent = lineDrawing
      ? `${lineDrawing.points.length === 1 ? '1 Punkt' : `${lineDrawing.points.length} Punkte`} `
        + `gesetzt – das Gummiband folgt dem Cursor (STRG/Cmd rastet `
        + 'waagerecht/senkrecht ein); Doppelklick oder „Fertig“ schließt '
        + 'die Linie, „Esc“ bricht ab.'
      : 'Klicken für Punkte (Klammer = 3–4 Punkte); ab dem 1. Punkt hängt '
        + 'ein Gummiband am Cursor (STRG/Cmd rastet waagerecht/senkrecht ein); '
        + 'Doppelklick schließt die Linie.';
  } else {
    hint.textContent = 'Werkzeug wählen, dann ins Blatt klicken – Textblöcke '
      + 'und Linien (Klammern) frei platzieren.';
  }
}

function resetSheetEdit() {
  editTool = 'off';
  selectedOv = null;
  lineDrawing = null;
  ovTextCtx = null;
  ovDrag = null;
  syncEditUI();
}

function deleteSelectedOv() {
  if (!selectedOv) return;
  const i = state.overlays.indexOf(selectedOv);
  if (i >= 0) state.overlays.splice(i, 1);
  selectedOv = null;
  render();
  syncEditUI();
}

/** Laufende Strichzeichnung abschließen (≥ 2 Punkte, sonst verwerfen). */
function commitLineDrawing() {
  if (!lineDrawing) return;
  // Dubletten entfernen (Doppelklick setzt den Punkt zweimal).
  const pts = lineDrawing.points.filter((p, i) => i === 0
    || Math.hypot(p[0] - lineDrawing.points[i - 1][0],
      p[1] - lineDrawing.points[i - 1][1]) > 0.5);
  if (pts.length >= 2) {
    state.overlays.push({
      id: nextOvId(), kind: 'line', page: lineDrawing.page, points: pts,
    });
  }
  lineDrawing = null;
  render();
  syncEditUI();
}

function openOvTextDialog(page, x, y, existing) {
  ovTextCtx = { page, x, y, existing: existing || null };
  ovTextOpenedAt = Date.now();
  $('#ovTextContent').value = existing ? existing.lines.join('\n') : '';
  $('#ovTextDialog').hidden = false;
  $('#ovTextContent').focus();
}

function closeOvTextDialog() {
  $('#ovTextDialog').hidden = true;
  ovTextCtx = null;
}

function saveOvTextDialog() {
  if (!ovTextCtx) return;
  const lines = $('#ovTextContent').value.split('\n').map((l) => l.trimEnd());
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const { page, x, y, existing } = ovTextCtx;
  if (existing) {
    if (!lines.some((l) => l.trim())) {
      // Leerer Text → Block entfernen
      const i = state.overlays.indexOf(existing);
      if (i >= 0) state.overlays.splice(i, 1);
      if (selectedOv === existing) selectedOv = null;
    } else {
      existing.lines = lines;
    }
  } else if (lines.some((l) => l.trim())) {
    state.overlays.push({ id: nextOvId(), kind: 'text', page, x, y, lines });
  }
  closeOvTextDialog();
  render();
  syncEditUI();
}

function setupSheetEditor() {
  $('#editTextBtn').addEventListener('click', () => setEditTool('text'));
  $('#editLineBtn').addEventListener('click', () => setEditTool('line'));
  $('#editDoneBtn').addEventListener('click', commitLineDrawing);
  $('#editDelBtn').addEventListener('click', deleteSelectedOv);

  const preview = $('#preview');

  // Ziehen: Zeigerstart auf einem Overlay → Auswahl + Verschieben; ein
  // Klick ohne Bewegung wählt nur aus (der Klick danach wird unterbunden).
  // Auf einem Eckpunkt einer Linie (Griff oder Nahe-Treffer ≤ 12) wird
  // stattdessen nur dieser Punkt gezogen, nicht die ganze Linie.
  preview.addEventListener('pointerdown', (e) => {
    // Mac: STRG-Klick ist ein Sekundärklick (button 2) – wie ein Linksklick
    // behandeln, damit Overlays auch mit gedrückter STRG/Cmd-Taste wandern.
    const primary = e.button === 0
      || (e.button === 2 && (e.ctrlKey || e.metaKey));
    if (editTool === 'off' || !state.melody || !primary) return;
    const svg = e.target.closest && e.target.closest('svg');
    if (!svg) return;
    let ov = null;
    let vertex = null;
    const handle = e.target.closest && e.target.closest('[data-ovv]');
    if (handle && selectedOv && selectedOv.kind === 'line') {
      ov = selectedOv;
      vertex = +handle.getAttribute('data-ovv');
    } else {
      ov = ovHit(e, svg);
      if (ov && ov.kind === 'line') {
        const pt = ovPoint(e, svg);
        let best = 12, bi = -1;
        ov.points.forEach(([x, y], i) => {
          const d = Math.hypot(pt.x - x, pt.y - y);
          if (d <= best) { best = d; bi = i; }
        });
        if (bi >= 0) vertex = bi;
      }
    }
    if (!ov) return;
    e.preventDefault(); // kein Text-Auswahl-/Bild-Ziehen während des Verschiebens
    const pt = ovPoint(e, svg);
    ovDrag = {
      ov, vertex, moved: false, pt0: pt,
      ox: ov.kind === 'text' ? ov.x : 0,
      oy: ov.kind === 'text' ? ov.y : 0,
      start: ov.kind === 'line' ? ov.points.map(([x, y]) => [x, y]) : null,
    };
    selectOv(ov);
  });
  window.addEventListener('pointermove', (e) => {
    if (!ovDrag) return;
    const svg = document.querySelectorAll('#preview svg')[ovDrag.ov.page];
    if (!svg) return;
    const pt = ovPoint(e, svg);
    if (!ovDrag.moved
      && Math.hypot(pt.x - ovDrag.pt0.x, pt.y - ovDrag.pt0.y) < 3) return;
    ovDrag.moved = true;
    const o = ovDrag.ov;
    if (o.kind === 'text') {
      o.x = ovDrag.ox + (pt.x - ovDrag.pt0.x);
      o.y = ovDrag.oy + (pt.y - ovDrag.pt0.y);
    } else if (ovDrag.vertex !== null) {
      // Einzelpunkt: Griff-Position + Zeiger-Weg; STRG/Cmd hält den Punkt
      // auf der Achse zum Zug-Anfang (waagerecht oder senkrecht).
      const [sx, sy] = ovDrag.start[ovDrag.vertex];
      let nx = sx + (pt.x - ovDrag.pt0.x);
      let ny = sy + (pt.y - ovDrag.pt0.y);
      if (e.ctrlKey || e.metaKey) {
        const snapped = snapOrtho([nx, ny], [sx, sy]);
        nx = snapped[0]; ny = snapped[1];
      }
      o.points[ovDrag.vertex] = [nx, ny];
    } else {
      for (let i = 0; i < o.points.length; i++) {
        o.points[i][0] = ovDrag.start[i][0] + (pt.x - ovDrag.pt0.x);
        o.points[i][1] = ovDrag.start[i][1] + (pt.y - ovDrag.pt0.y);
      }
    }
    // Live-Vorschau (gedrosselt über einen Frame).
    requestAnimationFrame(() => render());
  });
  window.addEventListener('pointerup', () => {
    ovUpSeq++; // neue Zeiger-Sequenz (Dedup für Klick + Kontextmenü)
    if (!ovDrag) return;
    ovSuppressClick = ovDrag.moved;
    // Endposition zeichnen – der Live-Frame (rAF) kann gedrosselt sein
    // (Hintergrund-Tab), die letzte Position darf nicht verloren gehen.
    if (ovDrag.moved) render();
    ovDrag = null;
  });

  // Gummiband beim Strichzeichnen: ab dem ersten gesetzten Punkt hängt ein
  // gestrichelter Schlusspunkt am Zeiger – für alle weiteren Punkte ebenso.
  // STRG/Cmd rastet das Gummiband-Ende waagerecht/senkrecht zum letzten
  // Punkt ein (greift damit ab dem 1. Punkt). Live-Vorschau gedrosselt über
  // einen Frame; außerhalb des Blattes (oder auf einer anderen Seite)
  // entfällt das Gummiband.
  let rubberFrame = 0;
  preview.addEventListener('pointermove', (e) => {
    if (editTool !== 'line' || !lineDrawing || !lineDrawing.points.length
      || ovDrag) return;
    const svg = e.target.closest && e.target.closest('svg');
    const page = svg ? ovPageIndexOf(svg) : -1;
    if (!svg || page !== lineDrawing.page) {
      if (lineDrawing.cursor) { lineDrawing.cursor = null; render(); }
      return;
    }
    const pt = ovPoint(e, svg);
    let p = [pt.x, pt.y];
    const last = lineDrawing.points[lineDrawing.points.length - 1];
    if (e.ctrlKey || e.metaKey) p = snapOrtho(p, last);
    const prev = lineDrawing.cursor;
    lineDrawing.cursor = p;
    if ((!prev || prev[0] !== p[0] || prev[1] !== p[1]) && !rubberFrame) {
      rubberFrame = requestAnimationFrame(() => { rubberFrame = 0; render(); });
    }
  });
  preview.addEventListener('pointerleave', () => {
    if (lineDrawing && lineDrawing.cursor) {
      lineDrawing.cursor = null;
      render();
    }
  });

  /**
   * Klick-Aktion (Linksklick, oder auf dem Mac STRG/Cmd-Klick über das
   * contextmenu-Ereignis): Overlay treffen → auswählen; sonst Werkzeug-
   * Aktion an der Stelle. Auf Windows/Linux feuern Klick und Kontextmenü
   * für denselben Zeiger-Hub beide – der Sequenzzähler verhindert, dass
   * die Aktion doppelt ausgeführt wird.
   */
  function handleSheetClick(e) {
    if (ovClickSeq === ovUpSeq) return; // Hub schon behandelt
    ovClickSeq = ovUpSeq;
    if (editTool === 'off' || !state.melody) return;
    if (ovSuppressClick) { ovSuppressClick = false; return; }
    const svg = e.target.closest && e.target.closest('svg');
    if (!svg) return;
    const hit = ovHit(e, svg);
    if (hit) { selectOv(hit); return; }
    const pt = ovPoint(e, svg);
    const page = ovPageIndexOf(svg);
    if (editTool === 'text') {
      openOvTextDialog(page, Math.round(pt.x), Math.round(pt.y), null);
    } else if (editTool === 'line') {
      // Seitenwechsel schließt die laufende Linie (falls ≥ 2 Punkte).
      if (lineDrawing && lineDrawing.page !== page && lineDrawing.points.length >= 2) {
        state.overlays.push({
          id: nextOvId(), kind: 'line', page: lineDrawing.page,
          points: lineDrawing.points,
        });
      }
      if (!lineDrawing || lineDrawing.page !== page) {
        lineDrawing = { page, points: [] };
      }
      let p = [Math.round(pt.x), Math.round(pt.y)];
      const last = lineDrawing.points[lineDrawing.points.length - 1];
      // STRG/Cmd gedrückt: neuer Punkt waagerecht/senkrecht zum letzten.
      if ((e.ctrlKey || e.metaKey) && last) p = snapOrtho(p, last);
      lineDrawing.points.push(p);
      lineDrawing.cursor = p; // Gummiband hängt ab jetzt am neuen Punkt
      render(); // Geister-Linie + Gummiband
      syncEditUI();
    }
  }

  // Klick: Overlay treffen → auswählen; sonst Werkzeug-Aktion an der Stelle.
  preview.addEventListener('click', handleSheetClick);

  // Doppelklick: Linie schließen; Textblock inplace bearbeiten.
  preview.addEventListener('dblclick', (e) => {
    if (editTool === 'off' || !state.melody) return;
    const svg = e.target.closest && e.target.closest('svg');
    if (!svg) return;
    if (editTool === 'line') { commitLineDrawing(); return; }
    const hit = ovHit(e, svg);
    if (hit && hit.kind === 'text') openOvTextDialog(hit.page, hit.x, hit.y, hit);
  });

  // Mac: STRG-Klick ist dort ein Sekundärklick (Kontextmenü). Solange ein
  // Werkzeug aktiv ist, bleibt das Menü weg – sonst würde die STRG-
  // Einrastung beim Zeichnen auf dem Mac von einem Menü überlagert.
  // Sauber ist der STRG/Cmd-Klick außerdem ein Setzen/Auswählen: auf dem
  // Mac feuert dafür kein click-Ereignis, hier wird die Klick-Logik daher
  // aus dem contextmenu ausgelöst (deduppt über den Zeiger-Sequenzzähler).
  preview.addEventListener('contextmenu', (e) => {
    if (editTool === 'off') return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) handleSheetClick(e);
  });

  // Tastatur: Esc (Dialog → Zeichnung → Auswahl → Werkzeug), Ent/Löschen.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#ovTextDialog').hidden) { closeOvTextDialog(); return; }
      if (lineDrawing) { lineDrawing = null; render(); syncEditUI(); return; }
      if (selectedOv) { selectedOv = null; applyOvSelection(); syncEditUI(); return; }
      if (editTool !== 'off') setEditToolOff();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedOv) {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
        || t.isContentEditable)) return;
      e.preventDefault();
      deleteSelectedOv();
      return;
    }
    if (e.key === 'Enter' && lineDrawing && $('#ovTextDialog').hidden) {
      e.preventDefault();
      commitLineDrawing();
    }
  });

  // Text-Dialog: Speichern/Abbrechen; Enter = Zeilenumbruch (mehrzeilig),
  // Strg/Cmd+Enter speichert. Backdrop schließt nicht direkt nach dem
  // Öffnen (Doppelklick auf freier Stelle sonst zu/auf).
  $('#ovTextSaveBtn').addEventListener('click', saveOvTextDialog);
  $('#ovTextCancelBtn').addEventListener('click', closeOvTextDialog);
  $('#ovTextDialog').addEventListener('click', (e) => {
    if (e.target === $('#ovTextDialog') && Date.now() - ovTextOpenedAt > 350) {
      closeOvTextDialog();
    }
  });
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
  setupSheetEditor(); // Blatt-Bearbeitung (Textblöcke/Linien)
  syncEditUI(); // Hinweis-Text + Schaltflächen im Startzustand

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
  $('#applyBtn').addEventListener('click', async () => {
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
      return;
    }
    // Editor offen + Text unverändert (seit der Erzeugung nie angefasst):
    // an die neue Quellenlage anpassen. Eine Bearbeitung bleibt stehen –
    // „Aus Quelle neu erzeugen" holt sie bewusst neu.
    const t = $('#exportTarget').value;
    if (isTextTarget(t) && state.editTexts[t] != null && !state.editDirty[t]) {
      if (await ensureEditText(t, { force: true })
        && state.notationView === 'editor') render();
    }
  });

  // Dialog „Stimmen, Kanäle & Takte": die Wahlgruppen für die Hände
  // (Kanäle bzw. Stimmen) und den Taktbereich liegen im Dialog. Die
  // Änderung-Listener unten bounden über die IDs – der Dialog bleibt
  // offen, während die Vorschau im Hintergrund sofort neu rechnet.
  const convDlg = $('#convertDialog');
  $('#convertBtn').addEventListener('click', () => {
    convDlg.hidden = false;
    syncCut(); // Bereich-Zeile mit dem aktuellen Typ spiegeln
    // Fokus auf das erste sichtbare, aktive Feld (versteckte Ausschnitt-
    // Zeilen überspringen)
    const first = [...convDlg.querySelectorAll('select, input')]
      .find((el) => !el.disabled && el.offsetParent !== null);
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
        Math.max(1, Number($('#omrBars').value) || 1), state.shiftOverride,
        state.voice2Part, state.voice2Pages, state.voice2DocSel);
    } catch (err) {
      setInfo(`Takte-Anpassung: ${err.message}`, true);
    }
  };
  $('#omrBars').addEventListener('change', reapplyOmr);

  // Bereich-Zeile („Ab Takt"/„Takte"): die sichtbare Zeile führt die
  // je-Typ-Felder – ein Change schreibt in das Zielfeld und löst dort den
  // bestehenden Listener aus (Konvertierung wie bisher, IDs unverändert).
  const cutApply = () => {
    const pair = cutPair();
    if (!pair) return;
    if (pair.first) $(pair.first).value = $('#cutFirstBar').value;
    $(pair.bars).value = $('#cutBars').value;
    $(pair.first || pair.bars).dispatchEvent(new Event('change', { bubbles: true }));
  };
  $('#cutFirstBar').addEventListener('change', cutApply);
  $('#cutBars').addEventListener('change', cutApply);

  // Zweite Stimme aus demselben OMR-/MusicXML-Ergebnis (Part-Wahl): wirkt
  // sofort – wie alle anderen Gruppen bleibt der Dialog offen, während die
  // Vorschau im Hintergrund neu rechnet. „– ohne –" entfernen die zweite
  // Stimme wieder.
  $('#voice2Part').addEventListener('change', () => {
    const v = $('#voice2Part').value;
    state.voice2Part = v === '' ? null : Number(v);
    try {
      runConversion();
    } catch (err) {
      setInfo(`Zweite Stimme: ${err.message}`, true);
    }
  });

  // Zweite Stimme aus anderem Dokument (Phase 2b): Datei-Wahl → laden
  // (PDF → OMR über den Helper, MusicXML direkt; die Lade-Logik steht in
  // loadVoice2Doc). „Entfernen" hängt das Dokument wieder ab. Die
  // Seiten-Checkboxen im Dialog wirken sofort – ihr Listener sitzt in
  // syncVoice2Controls (die Liste wird bei jedem Neuaufbau neu gebaut).
  $('#voice2DocPick').addEventListener('click', () => $('#voice2DocFile').click());
  $('#voice2DocFile').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = ''; // dieselbe Datei darf erneut wählbar bleiben
    if (file) await loadVoice2Doc(file);
  });
  $('#voice2DocClear').addEventListener('click', () => {
    state.voice2Doc = null;
    state.voice2DocSel = [];
    syncVoice2Controls();
    try {
      runConversion();
    } catch (err) {
      setInfo(`Zweite Stimme: ${err.message}`, true);
    }
  });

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
  $('#printBtn').addEventListener('click', exportSheet);

  // Ziel-Dropdown: Text-Ziele (ABC/MusicXML/LilyPond) zeigen in der Vorschau
  // das editierbare Notationstext-Feld (statt des Harfen-Blatts); die übrigen
  // Ziele zeigen das Blatt. Der Text wird einmalig aus der Quelle erzeugt
  // und anschließend (auch bearbeitet) im Zustand editTexts gehalten.
  $('#exportTarget').addEventListener('change', async () => {
    const t = $('#exportTarget').value;
    if (!isTextTarget(t)) {
      state.notationView = 'sheet';
      render();
      return;
    }
    if (await ensureEditText(t)) state.notationView = 'editor';
    render();
  });

  // „✎ Notation": das Textfeld zurückholen (nach dem Übernehmen zeigt die
  // Vorschau das Blatt – hier geht es zurück zur Bearbeitung).
  $('#notationBtn').addEventListener('click', async () => {
    const t = $('#exportTarget').value;
    if (!isTextTarget(t)) return;
    if (await ensureEditText(t)) state.notationView = 'editor';
    render();
  });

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