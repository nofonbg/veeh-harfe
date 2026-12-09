/**
 * Abspielfunktion für erkannte Noten (Web Audio API, keine Libraries).
 * Klang: kurze „Zupf"-Hüllkurve (Dreieck + schnelle Abklingkurve),
 * Anschlagzeiten aus dem Melodie-Format (kumulative Schläge × Tempo).
 *
 * play(melody, { bpm, onNote, onEnd })
 *   - onNote(melodyIndex | null): Highlight-Callback (null = Ende/pauselos)
 * stop()
 */

import { NOTE_TO_STRING_25 } from './veeh.js';

// Saite n (1-basiert) = MIDI 54+n, chromatisch g..g''. Hinweis: die Karte
// NOTE_TO_STRING_25 verwendet die Melodie-Namen in deutscher Notation
// (klein: 'b' = B♭, 'h' = B natur, "h'" = B4).
// Für andere Harfen-Profile übergibt die App eine eigene noteToMidi-Funktion
// (profile.baseMidi + Saite − 1) – Default bleibt Standard 25.
const NOTE_TO_MIDI = {};
for (const [name, n] of Object.entries(NOTE_TO_STRING_25)) NOTE_TO_MIDI[name] = 54 + n;

export function noteToMidi(note) {
  return NOTE_TO_MIDI[note] ?? null;
}

export function midiToFreq(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** Melodie → Abspiel-Plan: { events:[{t, dur, midi, index}], totalBeats }
 *  Toleriert Objekt- {note,beats} und Tuple-Format [note,beats,lyric].
 *  Zwei-Stimmen-Format: Einträge mit t = absoluter Onset (Zeit-Modus) –
 *  beide Stimmen klingen dann zeitgleich auf gemeinsamer Zeitachse.
 *  toMidi: Name→MIDI-Funktion (Default: Standard 25; Harfen-Profile eigene). */
export function planPlayback(melody, toMidi = noteToMidi) {
  const timeMode = melody.some((raw) => {
    const m = Array.isArray(raw) ? {} : raw;
    return m.t !== undefined && m.t !== null;
  });
  const events = [];
  let cum = 0;
  melody.forEach((raw, index) => {
    const m = Array.isArray(raw) ? { note: raw[0], beats: raw[1] } : raw;
    const beats = m.beats;
    if (m.note !== 'PAUSE') {
      const midi = toMidi(m.note);
      if (midi !== null) events.push({ t: timeMode ? m.t : cum, dur: beats, midi, index });
    }
    if (!timeMode) cum += beats;
  });
  if (timeMode) {
    // Anschlagzeiten sortiert (beide Stimmen mischen sich auf der Achse);
    // Länge = Spanne bis zum letzten Onset+Dauer (nicht die Summe).
    events.sort((a, b) => a.t - b.t || a.index - b.index);
    cum = melody.reduce((s, raw) => {
      const m = Array.isArray(raw) ? {} : raw;
      return Math.max(s, (m.t || 0) + (m.beats || 0));
    }, 0);
  }
  return { events, totalBeats: cum };
}

export function createPlayer() {
  let ctx = null;
  let active = [];       // geplante OscillatorNodes (für stop)
  let rafId = null;
  let playing = false;

  function ensureCtx() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function pluck(at, freq, durSec, gainNode) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, at);
    // Zupf-Hüllkurve: schneller Attack, exponentielles Abklingen
    const decay = Math.max(0.15, Math.min(durSec, 2.5));
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.9, at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    osc.connect(g).connect(gainNode);
    osc.start(at);
    osc.stop(at + decay + 0.05);
    active.push(osc);
  }

  function stop() {
    playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    for (const osc of active) { try { osc.stop(); } catch { /* bereits vorbei */ } }
    active = [];
  }

  /**
   * melody: Melodie-Format; opts: { bpm=120, onNote, onEnd, noteToMidi }
   * noteToMidi: optionale Name→MIDI-Funktion (Harfen-Profile); Default Standard 25.
   * Akkorde (beats=0) klingt mit der nächsten Note mit.
   */
  function play(melody, opts = {}) {
    const { bpm = 120, onNote = null, onEnd = null, noteToMidi: toMidi = null } = opts;
    stop();
    ensureCtx();
    const { events, totalBeats } = planPlayback(melody, toMidi || undefined);
    if (!events.length) return;

    const spb = 60 / bpm;                 // Sekunden pro Schlag
    const t0 = ctx.currentTime + 0.06;    // kleiner Vorlauf
    const master = ctx.createGain();
    master.gain.value = 0.25;
    master.connect(ctx.destination);

    for (const ev of events) {
      const at = t0 + ev.t * spb;
      const durSec = Math.max(0.12, (ev.dur > 0 ? ev.dur : 0.5) * spb * 0.92);
      pluck(at, midiToFreq(ev.midi), durSec, master);
    }

    playing = true;
    const totalSec = totalBeats * spb;

    function frame() {
      if (!playing) return;
      const elapsed = ctx.currentTime - t0;
      if (elapsed >= totalSec) {
        playing = false;
        rafId = null;
        if (onNote) onNote(null);
        if (onEnd) onEnd();
        return;
      }
      // aktuell klingende Note(n) finden (Akkorde: letzte mit t <= elapsed)
      let cur = null;
      for (const ev of events) {
        if (ev.t * spb <= elapsed + 1e-6) cur = ev.index;
        else break;
      }
      if (onNote) onNote(cur);
      rafId = requestAnimationFrame(frame);
    }
    rafId = requestAnimationFrame(frame);
  }

  return {
    play,
    stop,
    isPlaying: () => playing,
  };
}
