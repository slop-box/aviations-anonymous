// The cockpit's round instruments, on one canvas in the deck: airspeed, attitude, altimeter and
// vertical speed, in a 2 x 2 block like a real six-pack (minus two). Drawn every animation frame
// from the pilot's plane. Plain ES5.
//
// Dials.draw(canvas, plane, limits): plane is a frame entry (v knots, a feet, c climb ft/s,
// b bank -1..1); limits.sink is [good, hard] ft/s and limits.kt is [good, hard] knots.
var Dials = (function () {
  'use strict';

  var FACE = '#0b0e13', RIM = '#3a414d', INK = '#e8edf3', NEEDLE = '#ffffff';
  var GREEN = '#3ddc97', YELLOW = '#ffd166', RED = '#ff5a5a';

  function rad(d) { return (d * Math.PI) / 180; }

  function bezel(g, x, y, r, label) {
    g.fillStyle = '#1a1f27';
    g.beginPath(); g.arc(x, y, r + 3, 0, Math.PI * 2); g.fill();
    g.fillStyle = FACE;
    g.strokeStyle = RIM;
    g.lineWidth = Math.max(2, r * 0.08);
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.stroke();
    // Four screws on the bezel.
    g.fillStyle = '#5b6472';
    [45, 135, 225, 315].forEach(function (d) {
      g.beginPath(); g.arc(x + Math.cos(rad(d)) * (r + 1), y + Math.sin(rad(d)) * (r + 1), Math.max(1.2, r * 0.05), 0, Math.PI * 2); g.fill();
    });
    if (label) {
      g.fillStyle = '#8a94a3';
      g.font = '800 ' + Math.round(r * 0.2) + 'px ui-monospace, Menlo, Consolas, monospace';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(label, x, y + r * 0.45);
    }
  }

  // A scale from angle a0 to a1 (degrees, 0 = up, clockwise) for values v0..v1.
  function angleOf(v, v0, v1, a0, a1) {
    var k = Math.max(0, Math.min(1, (v - v0) / (v1 - v0)));
    return a0 + (a1 - a0) * k;
  }
  function polar(x, y, r, a) { return [x + Math.sin(rad(a)) * r, y - Math.cos(rad(a)) * r]; }

  function ticks(g, x, y, r, a0, a1, n, major) {
    g.strokeStyle = INK;
    for (var i = 0; i <= n; i++) {
      var a = a0 + (a1 - a0) * i / n;
      var big = i % major === 0;
      var p = polar(x, y, r * 0.92, a), q = polar(x, y, r * (big ? 0.74 : 0.82), a);
      g.lineWidth = big ? Math.max(1.5, r * 0.05) : 1;
      g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke();
    }
  }

  function arc(g, x, y, r, a0, a1, color) {
    g.strokeStyle = color;
    g.lineWidth = Math.max(2, r * 0.09);
    g.beginPath();
    g.arc(x, y, r * 0.86, rad(a0 - 90), rad(a1 - 90));
    g.stroke();
  }

  function needle(g, x, y, len, a, width, color) {
    var p = polar(x, y, len, a), b = polar(x, y, len * 0.18, a + 180);
    g.strokeStyle = color || NEEDLE;
    g.lineWidth = width;
    g.lineCap = 'round';
    g.beginPath(); g.moveTo(b[0], b[1]); g.lineTo(p[0], p[1]); g.stroke();
    g.fillStyle = '#5b6472';
    g.beginPath(); g.arc(x, y, Math.max(2, width * 1.2), 0, Math.PI * 2); g.fill();
  }

  function numbers(g, x, y, r, list) {
    g.fillStyle = INK;
    g.font = '700 ' + Math.round(r * 0.19) + 'px ui-monospace, Menlo, Consolas, monospace';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    list.forEach(function (it) { var p = polar(x, y, r * 0.58, it[1]); g.fillText(it[0], p[0], p[1]); });
  }

  // Airspeed: 0-300 knots round 300 degrees, green to good touchdown speed, yellow to hard.
  function airspeed(g, x, y, r, kt, lim) {
    bezel(g, x, y, r, 'KT');
    var A0 = -150, A1 = 150, at = function (v) { return angleOf(v, 0, 300, A0, A1); };
    arc(g, x, y, r, at(60), at(lim[0]), GREEN);
    arc(g, x, y, r, at(lim[0]), at(lim[1]), YELLOW);
    arc(g, x, y, r, at(lim[1]), at(300), RED);
    ticks(g, x, y, r, A0, A1, 30, 5);
    numbers(g, x, y, r, [['0', at(0)], ['100', at(100)], ['200', at(200)], ['300', at(300)]]);
    needle(g, x, y, r * 0.8, at(kt), Math.max(2, r * 0.07));
  }

  // Altimeter: the long needle goes round once per 1000 ft, the short one per 10,000 ft.
  function altimeter(g, x, y, r, ft) {
    bezel(g, x, y, r, 'ALT');
    ticks(g, x, y, r, 0, 360, 50, 5);
    var nums = [];
    for (var i = 0; i < 10; i++) nums.push([String(i), i * 36]);
    numbers(g, x, y, r, nums);
    needle(g, x, y, r * 0.5, (ft / 10000) * 360, Math.max(3, r * 0.1), '#c9d3e3');
    needle(g, x, y, r * 0.82, ((ft % 1000) / 1000) * 360, Math.max(2, r * 0.06));
  }

  // Vertical speed: climb up the right side, sink down; yellow and red where touchdowns get hard.
  function vsi(g, x, y, r, fps, sink) {
    bezel(g, x, y, r, 'V/S');
    // Level at 9 o'clock (-90), climb clockwise up to -10, sink anticlockwise down to -170: ±100 ft/s.
    var at = function (v) { return -90 + Math.max(-80, Math.min(80, v * 0.8)); };
    arc(g, x, y, r, at(-sink[1]) - 2, at(-sink[0]), YELLOW);
    arc(g, x, y, r, -170, at(-sink[1]), RED);
    ticks(g, x, y, r, -170, -10, 16, 4);
    numbers(g, x, y, r, [['0', -90], ['+', -30], ['−', -150]]);
    needle(g, x, y, r * 0.8, at(fps), Math.max(2, r * 0.07));
  }

  // Attitude: sky over ground, tilted with the bank and shifted with the climb; fixed yellow wings.
  function attitude(g, x, y, r, bank, fps) {
    bezel(g, x, y, r, '');
    g.save();
    g.beginPath(); g.arc(x, y, r * 0.9, 0, Math.PI * 2); g.clip();
    g.translate(x, y);
    g.rotate(-bank * rad(35));
    var shift = Math.max(-1, Math.min(1, fps / 150)) * r * 0.45;
    g.fillStyle = '#3d8fd6'; g.fillRect(-r * 2, -r * 2 + shift, r * 4, r * 2);
    g.fillStyle = '#8a5a2b'; g.fillRect(-r * 2, shift, r * 4, r * 2);
    g.strokeStyle = '#fff'; g.lineWidth = Math.max(1.5, r * 0.04);
    g.beginPath(); g.moveTo(-r, shift); g.lineTo(r, shift); g.stroke();
    [-2, -1, 1, 2].forEach(function (k) {
      var yy = shift - k * r * 0.18, w = r * (k % 2 ? 0.18 : 0.3);
      g.beginPath(); g.moveTo(-w, yy); g.lineTo(w, yy); g.stroke();
    });
    g.restore();
    // The little plane: fixed.
    g.strokeStyle = YELLOW; g.lineWidth = Math.max(3, r * 0.08); g.lineCap = 'round';
    g.beginPath(); g.moveTo(x - r * 0.5, y); g.lineTo(x - r * 0.15, y); g.lineTo(x, y + r * 0.1); g.lineTo(x + r * 0.15, y); g.lineTo(x + r * 0.5, y); g.stroke();
    g.fillStyle = YELLOW; g.beginPath(); g.arc(x, y, Math.max(2, r * 0.05), 0, Math.PI * 2); g.fill();
  }

  function draw(canvas, p, limits) {
    var dpr = window.devicePixelRatio || 1;
    var w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    var g = canvas.getContext('2d');
    g.clearRect(0, 0, w, h);
    var cw = w / 2, ch = h / 2, r = Math.min(cw, ch) / 2 - 4 * dpr;
    var kt = limits.kt || [146, 195], sink = limits.sink || [20, 70];
    airspeed(g, cw / 2, ch / 2, r, p.v || 0, kt);
    attitude(g, cw * 1.5, ch / 2, r, p.b || 0, p.c || 0);
    altimeter(g, cw / 2, ch * 1.5, r, p.a || 0);
    vsi(g, cw * 1.5, ch * 1.5, r, p.c || 0, sink);
  }

  return { draw: draw };
})();
