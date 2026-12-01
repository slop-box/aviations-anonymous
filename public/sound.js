// Sounds, made on the fly with Web Audio (no files), for the TV and the phones: a crash alarm, the
// boom, a near-miss warning, the end-of-session fanfare, and on phones the cockpit's warning beep,
// the tyre squeak on touchdown and a chime for parking. Browsers only allow sound after a press, so
// any press unlocks it. Plain ES5 for older TV browsers; silent where Web Audio is missing.
var Sound = (function () {
  'use strict';
  var ctx = null;

  function unlock() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!ctx && AC) ctx = new AC();
      if (ctx && ctx.state === 'suspended') ctx.resume();
    } catch (e) { ctx = null; }
  }
  // Any press counts, not just Start.
  document.addEventListener('keydown', unlock);
  document.addEventListener('click', unlock);
  document.addEventListener('pointerdown', unlock);
  document.addEventListener('touchend', unlock);

  function ready() { return ctx && ctx.state === 'running'; }

  // One tone: type, frequency (or [from, to] for a sweep), start offset and length in seconds, volume.
  function tone(type, freq, at, len, vol) {
    var t = ctx.currentTime + at;
    var o = ctx.createOscillator();
    var g = ctx.createGain();
    o.type = type;
    if (freq.length) {
      o.frequency.setValueAtTime(freq[0], t);
      o.frequency.exponentialRampToValueAtTime(freq[1], t + len);
    } else {
      o.frequency.setValueAtTime(freq, t);
    }
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(t);
    o.stop(t + len + 0.05);
  }

  // A cockpit-style alarm: a wailing two-tone siren for the slow-motion lead-up.
  function alarm() {
    if (!ready()) return;
    for (var i = 0; i < 4; i++) {
      tone('square', [620, 920], i * 0.5, 0.25, 0.12);
      tone('square', [920, 620], i * 0.5 + 0.25, 0.25, 0.12);
    }
  }

  // The fireball: a burst of noise falling through a low-pass filter, with a thump under it.
  function boom() {
    if (!ready()) return;
    var len = 2.2;
    var buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * len), ctx.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 2);
    var src = ctx.createBufferSource();
    src.buffer = buf;
    var f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    var t = ctx.currentTime;
    f.frequency.setValueAtTime(3000, t);
    f.frequency.exponentialRampToValueAtTime(80, t + len);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.9, t);
    src.connect(f);
    f.connect(g);
    g.connect(ctx.destination);
    src.start(t);
    tone('sine', [120, 30], 0, 0.9, 0.8);
  }

  // Near-miss: three quick high beeps.
  function warn() {
    if (!ready()) return;
    for (var i = 0; i < 3; i++) tone('triangle', 1400, i * 0.14, 0.09, 0.15);
  }

  // Time's up: a little rising arpeggio.
  function fanfare() {
    if (!ready()) return;
    [523, 659, 784, 1047].forEach(function (f, i) { tone('triangle', f, i * 0.16, i === 3 ? 0.8 : 0.2, 0.2); });
  }

  // Cockpit warning: one short, harsh two-tone beep (the HUD calls repeat it while they're red).
  var lastBeep = 0;
  function beep() {
    if (!ready() || Date.now() - lastBeep < 700) return;
    lastBeep = Date.now();
    tone('square', 880, 0, 0.12, 0.08);
    tone('square', 660, 0.14, 0.12, 0.08);
  }

  // Touchdown: a tyre chirp, and a thump if it was hard.
  function squeak(hard) {
    if (!ready()) return;
    tone('sawtooth', [1800, 900], 0, 0.12, 0.05);
    tone('sawtooth', [1700, 800], 0.09, 0.1, 0.04);
    if (hard) tone('sine', [140, 40], 0, 0.4, 0.6);
  }

  // Parked, or something else good: a two-note ding-dong, like a cabin chime.
  function chime() {
    if (!ready()) return;
    tone('sine', 988, 0, 0.6, 0.18);
    tone('sine', 784, 0.35, 0.8, 0.18);
  }

  return { unlock: unlock, alarm: alarm, boom: boom, warn: warn, fanfare: fanfare, beep: beep, squeak: squeak, chime: chime };
})();
