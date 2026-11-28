// The pilot's cockpit, held sideways: a live 3D view out of the windshield with a heads-up display,
// and a deck with the throttle, gear, runway box and abort on the left and the joystick on the right.
//
// Cockpit.init(send, key) wires it up. Cockpit.update(plane, planes, airport) is called with every
// frame: the pilot's own plane (or null), every plane, and the airport.
var Cockpit = (function () {
  'use strict';
  var $ = Game.$;
  var send = null, key = null;
  var plane = null, airport = null;
  var stick = { x: 0, y: 0, active: false };
  var throttle = 0.4, throttleActive = false, dirty = false;
  var gear = false, gearDirty = 0;
  var view = null;
  var interp = AirportMap.interpolator();
  var abortArmed = 0;

  var TYPES = { light: 'LIGHT PROP', medium: 'MEDIUM JET', heavy: 'HEAVY JET' };

  function statusText(p) {
    switch (p.m) {
      case 'holding': return 'HOLDING · CALL OUT ' + p.f + ' TO THE TOWER';
      case 'manual': return 'ASK THE TOWER FOR A RUNWAY';
      case 'approach': return 'FINAL RWY ' + p.r + (p.g ? ' · TOUCH DOWN GENTLY' : ' · GEAR IS UP!');
      default: return '';
    }
  }

  // ---------- heads-up display ----------

  function drawHeadingTape(hdg) {
    var c = $('#ck-hdg'), g = c.getContext('2d');
    var w = c.width, h = c.height, pxPerDeg = 2.4;
    g.clearRect(0, 0, w, h);
    g.strokeStyle = '#7dff9a';
    g.fillStyle = '#7dff9a';
    g.font = 'bold 11px ui-monospace, Menlo, Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'top';
    var names = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
    var start = Math.floor((hdg - 50) / 5) * 5;
    for (var d = start; d <= hdg + 50; d += 5) {
      var x = w / 2 + (d - hdg) * pxPerDeg;
      var deg = ((d % 360) + 360) % 360;
      var major = deg % 30 === 0;
      g.lineWidth = major ? 2 : 1;
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, h);
      g.lineTo(Math.round(x) + 0.5, h - (major ? 10 : 5));
      g.stroke();
      if (major) g.fillText(names[deg] || String(deg / 10), x, 1);
    }
    g.fillStyle = '#ffd166';
    g.beginPath();
    g.moveTo(w / 2 - 5, h); g.lineTo(w / 2 + 5, h); g.lineTo(w / 2, h - 9);
    g.fill();
  }

  function update(p, planes, ap) {
    var had = !!plane;
    plane = p;
    airport = ap;
    if (planes) interp.push(planes);
    $('#no-plane').hidden = !!p;
    $('#cockpit').hidden = !p;
    document.body.classList.toggle('flying', !!p);
    if (!p) return;
    if (!had || $('#ck-flight').textContent !== p.f) {
      $('#ck-msg').textContent = '';
      $('#rwy').value = '';
      gearDirty = 0;
    }
    $('#ck-flight').textContent = p.f;
    $('#ck-type').textContent = TYPES[p.s] || '';
    $('#ck-status').textContent = statusText(p);
    $('#g-alt').textContent = Math.round(p.a);
    $('#g-spd').textContent = p.v;
    $('#g-vs').textContent = p.c > 10 ? '▲' : p.c < -10 ? '▼' : '';
    // Follow the plane's gear and throttle unless the pilot just moved them.
    if (Date.now() > gearDirty) setGear(!!p.g, false);
    if (!throttleActive && !dirty && typeof p.t === 'number') setThrottle(p.t, false);
    $('#cockpit').className = 'cockpit mode-' + p.m;
    drawHeadingTape(p.h);
  }

  // The windshield, redrawn every animation frame with smooth movement between server frames.
  function loop() {
    if (plane && airport && window.THREE) {
      if (!view) view = Scene3D.create($('#ck-3d'), { pixelHeight: 180, fov: 62 });
      var all = interp.planes();
      var mine = all.filter(function (q) { return q.id === plane.id; })[0] || plane;
      view.setPlanes(all, mine.id);
      view.cockpitView(mine);
      view.render(airport);
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ---------- controls ----------

  function setThrottle(v, fromUser) {
    throttle = Math.max(0, Math.min(1, v));
    $('#thr-handle').style.bottom = (throttle * 100) + '%';
    $('#thr-fill').style.height = (throttle * 100) + '%';
    if (fromUser) dirty = true;
  }

  function setGear(down, fromUser) {
    gear = down;
    $('#gear').className = 'gear-lever ' + (down ? 'down' : 'up');
    $('#gear-text').textContent = down ? 'GEAR DOWN' : 'GEAR UP';
    $('#hud-gear').textContent = down ? 'GEAR DN' : 'GEAR UP';
    $('#hud-gear').className = 'hud-gear' + (down ? ' down' : '');
    if (fromUser) { dirty = true; gearDirty = Date.now() + 1000; }
  }

  function moveKnob() {
    var r = $('#stick').clientWidth * 0.3;
    $('#knob').style.transform = 'translate(' + (stick.x * r) + 'px,' + (-stick.y * r) + 'px)';
  }

  // One finger on the stick: x turns, up climbs, down descends. The stick stays where it's left,
  // so the pilot can let go to work the other controls and keep the same turn and descent.
  // LEVEL puts it back in the middle.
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
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* fine */ }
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
      el.className = 'stick';
      sendInput();
    }
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    $('#center').addEventListener('click', function () {
      stick.x = 0; stick.y = 0;
      moveKnob();
      sendInput();
    });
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
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* fine */ }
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
    send({ t: 'input', turn: stick.x, pitch: stick.y, throttle: throttle, gear: gear });
    dirty = false;
  }

  // While the stick is off centre or a control is held, send 20 times a second. The server
  // recentres a stick it hasn't heard from in a second, in case the phone drops out.
  setInterval(function () { if (stick.active || stick.x || stick.y || throttleActive || dirty) sendInput(); }, 50);

  function message(text, isError) {
    $('#ck-msg').className = 'ck-msg' + (isError ? ' error' : '');
    $('#ck-msg').textContent = text;
  }

  function bindDeck() {
    $('#gear').addEventListener('click', function () { setGear(!gear, true); sendInput(); });
    $('#rwy-form').addEventListener('submit', function (e) {
      e.preventDefault();
      message('');
      Game.act('runway', { key: key, runway: $('#rwy').value }).then(function (out) {
        message('Cleared to land ' + out.runway);
        $('#rwy').blur();
      }).catch(function (err) { message(err.message, true); });
    });
    // Abort needs two taps, so a stray thumb doesn't throw the plane away.
    $('#abort').addEventListener('click', function () {
      if (Date.now() > abortArmed) {
        abortArmed = Date.now() + 2500;
        $('#abort').textContent = 'TAP AGAIN';
        setTimeout(function () { $('#abort').textContent = 'ABORT'; }, 2500);
        return;
      }
      abortArmed = 0;
      $('#abort').textContent = 'ABORT';
      Game.act('abort', { key: key }).then(function (out) {
        message('Aborted ' + out.flight + '. New plane coming.', true);
      }).catch(function (err) { message(err.message, true); });
    });
    bindFullScreen();
  }

  // Getting rid of the browser bars. Android: real full screen, turned sideways. iPhone (no
  // full screen for pages): the page grows taller so a swipe up hides the bars, then LOCK VIEW
  // stops it scrolling back.
  function bindFullScreen() {
    var el = document.documentElement;
    var req = el.requestFullscreen || el.webkitRequestFullscreen;
    function isFull() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
    function refresh() {
      $('#fs-btn').hidden = isFull() || document.body.classList.contains('locked');
    }
    $('#fs-btn').addEventListener('click', function () {
      var p = null;
      try { p = req ? req.call(el) : null; } catch (err) { p = null; }
      if (p && p.then) {
        p.then(function () {
          if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(function () {});
        }).catch(scrollMode);
      } else if (!req) {
        scrollMode();
      }
    });
    function scrollMode() {
      document.body.classList.add('scroll-mode');
      $('#scroll-hint').hidden = false;
      $('#fs-btn').hidden = true;
    }
    $('#lock-btn').addEventListener('click', function () {
      document.body.classList.remove('scroll-mode');
      document.body.classList.add('locked');
      $('#scroll-hint').hidden = true;
      refresh();
    });
    document.addEventListener('fullscreenchange', refresh);
    document.addEventListener('webkitfullscreenchange', refresh);
  }

  function init(sendFn, playerKey) {
    send = sendFn;
    key = playerKey;
    bindStick();
    bindThrottle();
    bindDeck();
    setThrottle(throttle, false);
    setGear(false, false);
  }

  return { init: init, update: update };
})();
