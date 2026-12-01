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
      case 'approach': return 'FINAL RWY ' + p.r + ' · FLY TO THE ◆';
      case 'rollout': return p.t > 0.15 ? 'CLOSE THE THROTTLE TO BRAKE' : 'BRAKING';
      case 'taxi': return 'TAXI · ASK THE TOWER FOR YOUR GATE · THROTTLE = SPEED';
      case 'parked': return 'PARKED';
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

  // ---------- landing aids ----------

  // Where plane p is relative to the runway end it's landing on: metres past the threshold, metres
  // right of the centreline, height above the glide slope, and metres to the touchdown point.
  function approachTo(p) {
    var ap = airport.approach;
    var e = p.r && ap && airport.ends.filter(function (x) { return x.name === p.r; })[0];
    if (!e) return null;
    var h = Game.rad(e.heading);
    var dx = p.x - e.x, dy = p.y - e.y;
    var along = dx * Math.sin(h) - dy * Math.cos(h);
    var across = dx * Math.cos(h) + dy * Math.sin(h);
    return {
      end: e, along: along, across: across,
      above: p.a - Math.max(0, (ap.aim - along) * ap.slope),
      toTouch: ap.aim - along, left: e.length - along,
    };
  }

  // Two needles, fly-to style: the diamond shows where the glide slope (right) and the centreline
  // (bottom) are, so steer and pitch toward it. Plus distance to touchdown and sink rate.
  function drawIls(p) {
    var c = $('#ck-ils');
    var w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    var g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    var call = '', red = false;
    var r = (p.m === 'approach' || p.m === 'rollout') ? approachTo(p) : null;
    if (r && p.m === 'approach') {
      var sink = -p.c, kt = p.v;
      var lim = airport.approach.sink;
      g.strokeStyle = g.fillStyle = '#7dff9a';
      g.lineWidth = 2;
      g.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      // Glide slope: a vertical scale right of centre. Above the slope, the diamond sits low.
      var gx = w * 0.72, gTop = h * 0.3, gH = h * 0.36;
      var gs = Math.max(-1, Math.min(1, r.above / 120));
      scale(g, gx, gTop, 0, gH);
      diamond(g, gx, gTop + gH / 2 + gs * gH / 2, Math.abs(gs) < 0.25);
      g.fillText('GLIDE', gx, gTop - 10);
      // Centreline: a horizontal scale under the middle. Right of it, the diamond sits left.
      var lx = w * 0.5, lY = h * 0.76, lW = w * 0.28;
      var lc = Math.max(-1, Math.min(1, -r.across / 40));
      scale(g, lx - lW / 2, lY, lW, 0);
      diamond(g, lx + lc * lW / 2, lY, Math.abs(lc) < 0.25);
      g.fillText('LINE', lx - lW / 2 - 22, lY);
      // Distance to the touchdown point and the sink rate.
      g.textAlign = 'left';
      g.fillText('TD ' + (r.toTouch > 0 ? Math.round(r.toTouch / 10) * 10 + ' M' : 'NOW'), gx + 16, gTop + gH + 4);
      g.fillStyle = sink > lim[1] ? '#ff5a5a' : sink > lim[0] ? '#ffd166' : '#7dff9a';
      g.fillText('SINK ' + Math.max(0, Math.round(sink)), gx + 16, gTop + gH + 18);
      // Spoken warnings, most urgent first.
      if (!p.g) { call = 'GEAR!'; red = p.a < 300; }
      else if (p.a < 200 && sink > lim[1]) { call = 'PULL UP'; red = true; }
      else if (p.a < 60 && sink > lim[0]) call = 'FLARE ▲';
      else if (r.above < -90 && r.toTouch > 250) call = 'TOO LOW';
      else if (Math.abs(r.across) > 60 && r.toTouch < 500) call = 'LINE UP';
      else if (kt > 145 && p.a < 300) call = 'TOO FAST · THROTTLE BACK';
    } else if (p.m === 'taxi' || p.m === 'parked') {
      var t = drawTaxi(g, p, w, h);
      call = t.call; red = t.red;
    } else if (r && p.m === 'rollout') {
      if (p.t > 0.15) call = 'THROTTLE BACK!';
      red = r.left < 350 && p.t > 0.15;
      g.fillStyle = r.left < 350 ? '#ff5a5a' : '#7dff9a';
      g.font = '800 13px ui-monospace, Menlo, Consolas, monospace';
      g.textAlign = 'center';
      g.fillText('RUNWAY LEFT ' + Math.max(0, Math.round(r.left / 10) * 10) + ' M', w / 2, h * 0.76);
    }
    var callEl = $('#hud-call');
    if (callEl.textContent !== call) callEl.textContent = call;
    callEl.className = 'hud-call' + (red ? ' red' : '');
    if (red) Sound.beep();
  }

  // ---------- taxi aids ----------

  // The next junction ahead of p: the nearest sign in front, roughly on the line it's driving.
  function signAhead(p) {
    var h = Game.rad(p.h), best = null;
    (airport.signs || []).forEach(function (s) {
      var dx = s.x - p.x, dy = s.y - p.y;
      var along = dx * Math.sin(h) - dy * Math.cos(h);
      var across = dx * Math.cos(h) + dy * Math.sin(h);
      if (along < 15 || along > 400 || Math.abs(across) > 25 + along * 0.15) return;
      if (!best || along < best.along) best = { sign: s, along: along };
    });
    return best;
  }

  function turnTo(a, b) { return ((b - a + 540) % 360) - 180; }

  // On the ground the HUD reads out what's underfoot and the sign at the next junction: each way
  // out of it with an arrow (left, ahead, right), like the yellow signs at a real airport.
  function drawTaxi(g, p, w, h) {
    var on = p.w || '';
    var grass = on === 'GRASS';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '800 12px ui-monospace, Menlo, Consolas, monospace';
    g.fillStyle = grass ? '#ff5a5a' : '#7dff9a';
    if (on) g.fillText('ON ' + on, w / 2, h * 0.3);

    var next = p.m === 'taxi' && signAhead(p);
    if (next) {
      var ways = [], seen = {};
      next.sign.ways.forEach(function (way) {
        var rel = turnTo(p.h, way.hdg);
        if (Math.abs(rel) > 135) return; // the way we came from
        var arrow = Math.abs(rel) < 30 ? '▲' : rel < 0 ? '◀' : '▶';
        var label = way.kind === 'runway' ? 'RWY ' + way.name : way.name;
        if (seen[label + arrow]) return;
        seen[label + arrow] = true;
        ways.push({ rel: rel, text: arrow === '▶' ? label + ' ▶' : arrow + ' ' + label, runway: way.kind === 'runway' });
      });
      ways.sort(function (a, b) { return a.rel - b.rel; });
      // One board: black on yellow for taxiways and gates, white on red for runways.
      g.font = '800 13px ui-monospace, Menlo, Consolas, monospace';
      var pad = 6, gap = 3, boxH = 20;
      var widths = ways.map(function (x) { return g.measureText(x.text).width + pad * 2; });
      var total = widths.reduce(function (a, b) { return a + b + gap; }, -gap);
      var x = w / 2 - total / 2, y = h * 0.62;
      ways.forEach(function (way, i) {
        g.fillStyle = way.runway ? '#c8102e' : '#f2c230';
        g.fillRect(Math.round(x), Math.round(y - boxH / 2), Math.round(widths[i]), boxH);
        g.fillStyle = way.runway ? '#fff' : '#111';
        g.fillText(way.text, x + widths[i] / 2, y + 1);
        x += widths[i] + gap;
      });
      g.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
      g.fillStyle = '#7dff9a';
      g.fillText(Math.round(next.along / 10) * 10 + ' M', w / 2, y + boxH);
    }

    if (grass) return { call: 'ON THE GRASS!', red: true };
    if (p.m === 'parked') return { call: '', red: false };
    if (/^GATE /.test(on)) return { call: p.v > 4 ? 'STOP HERE TO PARK' : '', red: false };
    if (p.v < 2 && p.t < 0.05) return { call: 'THROTTLE UP TO TAXI', red: false };
    return { call: '', red: false };
  }

  function scale(g, x, y, dx, dy) {
    g.beginPath();
    g.moveTo(x, y); g.lineTo(x + dx, y + dy);
    g.stroke();
    for (var i = 0; i <= 4; i++) {
      var px = x + (dx * i) / 4, py = y + (dy * i) / 4;
      g.beginPath();
      g.arc(px, py, i === 2 ? 4 : 2.5, 0, Math.PI * 2);
      i === 2 ? g.stroke() : g.fill();
    }
  }

  function diamond(g, x, y, onIt) {
    g.save();
    g.fillStyle = onIt ? '#7dff9a' : '#ff6bd6';
    g.beginPath();
    g.moveTo(x, y - 8); g.lineTo(x + 7, y); g.lineTo(x, y + 8); g.lineTo(x - 7, y);
    g.closePath();
    g.fill();
    g.restore();
  }

  // How the touchdown went, big in the middle for a few seconds. It stays up after the plane is
  // handed over, so the pilot reads it while the next one arrives.
  var landTimer = null;
  var VERDICT = { good: 'GREASED IT!', hard: 'HARD LANDING' };
  function touchdown(td) {
    $('#ck-land-title').textContent = VERDICT[td.grade] || '';
    var why = td.why.length ? td.why.join(' · ') : td.sink + ' ft/s · ' + td.kt + ' kt';
    $('#ck-land-why').textContent = why + (td.late ? ' · ' + td.late + ' s LATE' : ' · ON TIME');
    $('#ck-land').className = 'ck-land ' + td.grade;
    $('#ck-land').hidden = false;
    clearTimeout(landTimer);
    landTimer = setTimeout(function () { $('#ck-land').hidden = true; }, 3500);
    if (navigator.vibrate) navigator.vibrate(td.grade === 'good' ? 60 : [120, 60, 120]);
    Sound.squeak(td.grade !== 'good');
  }

  // Something on the ground: parked, the wrong gate, the grass, running late, towed. Same banner
  // as a touchdown.
  var EVENTS = {
    parked: function (e) { return ['PARKED AT GATE ' + e.gate, 'flight done in ' + e.took + ' s · new plane coming', 'good']; },
    wrongGate: function (e) { return ['WRONG GATE', 'gate ' + e.at + ' is not yours · ask the tower', 'hard']; },
    grass: function () { return ['ON THE GRASS', 'get back on the taxiway', 'hard']; },
    late: function () { return ['RUNNING LATE', 'the passengers are getting cross', 'hard']; },
    towed: function () { return ['TOWED AWAY', 'new plane coming', 'hard']; },
    tailwind: function (e) { return ['TAILWIND!', 'landed ' + e.runway + ' with the wind behind you', 'hard']; },
    shortRunway: function (e) { return ['RUNWAY TOO SHORT', e.runway + ' is too short for a ' + e.size + ' plane', 'hard']; },
    nearMiss: function (e, other) { return ['NEAR MISS!', 'with ' + other + ' · ' + e.metres + ' m', 'hard']; },
  };
  // me: this phone's pilot id, for a near-miss (it names both flights).
  function event(e, me) {
    var make = EVENTS[e.type];
    if (!make) return;
    var other = e.type === 'nearMiss' ? (plane && plane.f === e.flights[0] ? e.flights[1] : e.flights[0]) : null;
    var t = make(e, other);
    $('#ck-land-title').textContent = t[0];
    $('#ck-land-why').textContent = t[1];
    $('#ck-land').className = 'ck-land ' + t[2];
    $('#ck-land').hidden = false;
    clearTimeout(landTimer);
    landTimer = setTimeout(function () { $('#ck-land').hidden = true; }, 3000);
    if (navigator.vibrate) navigator.vibrate(e.type === 'nearMiss' ? [80, 40, 80, 40, 200] : t[2] === 'good' ? 60 : [120, 60, 120]);
    if (e.type === 'parked') Sound.chime();
    else if (e.type === 'nearMiss') Sound.warn();
    if (e.type === 'towed') message('Towed ' + e.flight + ' away. New plane coming.', true);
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
      drawIls(mine);
      Dials.draw($('#ck-dials'), mine, airport.approach || {});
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
        message((out.towed ? 'Towed ' : 'Aborted ') + out.flight + '. New plane coming.', true);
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

  return { init: init, update: update, touchdown: touchdown, event: event };
})();
