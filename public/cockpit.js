// The pilot's cockpit: instruments, the runway box, the joystick and the throttle.
// Cockpit.init(send, key) wires it up; Cockpit.update(plane) is called with the pilot's own plane
// from every frame (or null when they have none).
var Cockpit = (function () {
  'use strict';
  var $ = Game.$;
  var send = null, key = null;
  var plane = null;
  var stick = { x: 0, y: 0, active: false };
  var throttle = 0.4, throttleActive = false, throttleDirty = false;
  var lastAlt = null, lastAltAt = 0, vs = 0;

  var TYPES = { light: 'Light prop', medium: 'Medium jet', heavy: 'Heavy jet' };

  function statusText(p) {
    switch (p.m) {
      case 'holding': return 'HOLDING · Call out ' + p.f + ' to the tower';
      case 'manual': return 'FLYING · Ask the tower for a runway';
      case 'approach': return 'FINAL APPROACH · RWY ' + p.r + ' · Line up and touch down';
      case 'landed': return 'LANDED! A new plane is on its way';
      case 'crashed': return 'CRASHED. A new plane is on its way';
      default: return '';
    }
  }

  // ---------- instruments ----------

  function drawHeadingTape(hdg) {
    var c = $('#ck-hdg'), g = c.getContext('2d');
    var w = c.width, h = c.height, pxPerDeg = 3;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#05080e';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#7cf3ff';
    g.fillStyle = '#7cf3ff';
    g.font = 'bold 14px ui-monospace, Menlo, Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'top';
    var names = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
    var start = Math.floor((hdg - 60) / 5) * 5;
    for (var d = start; d <= hdg + 60; d += 5) {
      var x = w / 2 + (d - hdg) * pxPerDeg;
      var deg = ((d % 360) + 360) % 360;
      var major = deg % 30 === 0;
      g.lineWidth = major ? 2 : 1;
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, h);
      g.lineTo(Math.round(x) + 0.5, h - (major ? 14 : 7));
      g.stroke();
      if (major) g.fillText(names[deg] || String(deg / 10), x, 4);
    }
    // The plane's own heading, marked in amber.
    g.fillStyle = '#ffb627';
    g.beginPath();
    g.moveTo(w / 2 - 7, h); g.lineTo(w / 2 + 7, h); g.lineTo(w / 2, h - 12);
    g.fill();
  }

  function pad3(n) { n = Math.round(n) % 360; return (n < 10 ? '00' : n < 100 ? '0' : '') + n; }

  function update(p) {
    var had = !!plane;
    plane = p;
    $('#no-plane').hidden = !!p;
    $('#cockpit').hidden = !p;
    if (!p) { lastAlt = null; return; }
    if (!had || $('#ck-flight').textContent !== p.f) {
      $('#ck-msg').textContent = '';
      $('#rwy').value = '';
    }
    $('#ck-flight').textContent = p.f;
    $('#ck-type').textContent = TYPES[p.s] || '';
    $('#ck-status').textContent = statusText(p);
    $('#cockpit').className = 'cockpit mode-' + p.m;
    $('#g-alt').textContent = Math.round(p.a);
    $('#g-spd').textContent = p.v;
    $('#g-hdg').textContent = pad3(p.h);

    // Vertical speed from the change in altitude, smoothed.
    var now = Date.now();
    if (lastAlt !== null && now > lastAltAt) vs = vs * 0.7 + 0.3 * ((p.a - lastAlt) / ((now - lastAltAt) / 1000));
    lastAlt = p.a; lastAltAt = now;
    $('#g-vs').textContent = vs > 20 ? '▲' : vs < -20 ? '▼' : '';

    // Follow the server's throttle (it changes when a runway is set) unless the pilot is holding it.
    if (!throttleActive && !throttleDirty && typeof p.t === 'number') setThrottle(p.t, false);
    drawHeadingTape(p.h);
  }

  // ---------- controls ----------

  function setThrottle(v, fromUser) {
    throttle = Math.max(0, Math.min(1, v));
    $('#thr-handle').style.bottom = (throttle * 100) + '%';
    $('#thr-fill').style.height = (throttle * 100) + '%';
    if (fromUser) throttleDirty = true;
  }

  function moveKnob() {
    var el = $('#stick');
    var r = el.clientWidth * 0.3;
    $('#knob').style.transform = 'translate(' + (stick.x * r) + 'px,' + (-stick.y * r) + 'px)';
  }

  // One finger on the stick: x turns, up climbs, down descends. Lifting the finger recentres it.
  function bindStick() {
    var el = $('#stick');
    var pointerId = null;
    function at(e) {
      var b = el.getBoundingClientRect();
      var r = b.width * 0.3;
      var dx = (e.clientX - (b.left + b.width / 2)) / r;
      var dy = -(e.clientY - (b.top + b.height / 2)) / r;
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len > 1) { dx /= len; dy /= len; }
      stick.x = Math.abs(dx) < 0.08 ? 0 : dx;
      stick.y = Math.abs(dy) < 0.08 ? 0 : dy;
      moveKnob();
    }
    el.addEventListener('pointerdown', function (e) {
      pointerId = e.pointerId;
      el.setPointerCapture(e.pointerId);
      stick.active = true;
      el.className = 'stick active';
      at(e);
      sendInput();
    });
    el.addEventListener('pointermove', function (e) { if (e.pointerId === pointerId) at(e); });
    function release(e) {
      if (e.pointerId !== pointerId) return;
      pointerId = null;
      stick.active = false;
      stick.x = 0; stick.y = 0;
      el.className = 'stick';
      moveKnob();
      sendInput();
    }
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
  }

  function bindThrottle() {
    var el = $('#throttle');
    var pointerId = null;
    function at(e) {
      var b = el.querySelector('.thr-track').getBoundingClientRect();
      setThrottle(1 - (e.clientY - b.top) / b.height, true);
    }
    el.addEventListener('pointerdown', function (e) {
      pointerId = e.pointerId;
      el.setPointerCapture(e.pointerId);
      throttleActive = true;
      at(e);
    });
    el.addEventListener('pointermove', function (e) { if (e.pointerId === pointerId) at(e); });
    function release(e) {
      if (e.pointerId !== pointerId) return;
      pointerId = null;
      throttleActive = false;
      sendInput();
    }
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
  }

  function sendInput() {
    if (!send || !plane) return;
    send({ t: 'input', turn: stick.x, pitch: stick.y, throttle: throttle });
    throttleDirty = false;
  }

  // While the stick or throttle is held, send 20 times a second (the server recentres a stick it
  // hasn't heard from in a second, in case the phone drops out).
  setInterval(function () { if (stick.active || throttleActive || throttleDirty) sendInput(); }, 50);

  function bindRunway() {
    $('#rwy-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var text = $('#rwy').value;
      $('#ck-msg').className = 'ck-msg';
      $('#ck-msg').textContent = '';
      Game.act('runway', { key: key, runway: text }).then(function (out) {
        $('#ck-msg').textContent = 'Cleared to land, runway ' + out.runway;
        $('#rwy').blur();
      }).catch(function (err) {
        $('#ck-msg').className = 'ck-msg error';
        $('#ck-msg').textContent = err.message;
      });
    });
  }

  function init(sendFn, playerKey) {
    send = sendFn;
    key = playerKey;
    bindStick();
    bindThrottle();
    bindRunway();
    setThrottle(throttle, false);
  }

  return { init: init, update: update };
})();
