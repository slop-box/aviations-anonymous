// The controller's phone: type a flight number to get everything about it, read the AI timetable,
// and see every flight in the air. Lots of numbers on purpose: information overload is the job.
//
// Tower.update(state) on every state message; Tower.frame(planes) on every plane frame.
var Tower = (function () {
  'use strict';
  var $ = Game.$;
  var state = null;
  var planes = [];
  var selected = null; // flight number being looked at
  var recent = [];     // recent lookups, newest first
  var radar = null;
  var lastCard = 0;

  var SIZE = { light: 'Light prop', medium: 'Medium jet', heavy: 'Heavy jet' };
  var MODE = {
    holding: 'Circling, waiting', manual: 'Flying by hand', approach: 'On final approach',
    final: 'On final approach', rollout: 'Landed, rolling out', taxi: 'Taxiing', takeoff: 'Taking off',
    climb: 'Climbing away', parked: 'At the gate', crashed: 'CRASHED',
  };

  function compass(deg) {
    return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
  }
  function inOrAgo(t, now) {
    var d = Math.round(t - now);
    return d >= 0 ? 'in ' + Game.clock(d) : Game.clock(-d) + ' ago';
  }

  function flightInfo(f) {
    return state && state.flights ? state.flights.filter(function (x) { return x.f === f; })[0] : null;
  }
  function planeNow(f) {
    return planes.filter(function (p) { return p.f === f; })[0] || null;
  }

  var pending = null; // a lookup typed before the first flight list arrived
  function select(f) {
    f = String(f || '').toUpperCase().replace(/\s/g, '');
    if (!state || !state.flights) { pending = f; return; }
    if (!flightInfo(f) && !planeNow(f)) {
      $('#lookup-msg').textContent = f ? 'No flight ' + f + ' right now' : '';
      return;
    }
    $('#lookup-msg').textContent = '';
    selected = f;
    recent = [f].concat(recent.filter(function (x) { return x !== f; })).slice(0, 6);
    renderRecent();
    renderCard(true);
  }

  function chip(f, onTap, cls) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (cls ? ' ' + cls : '');
    b.textContent = f;
    b.addEventListener('click', function () { onTap(f); });
    return b;
  }

  function renderRecent() {
    var el = $('#recent');
    el.textContent = '';
    recent.forEach(function (f) { el.appendChild(chip(f, select, f === selected ? 'on' : '')); });
  }

  function row(dl, label, value, cls) {
    var dt = document.createElement('dt'); dt.textContent = label;
    var dd = document.createElement('dd'); dd.textContent = value;
    if (cls) dd.className = cls;
    dl.appendChild(dt); dl.appendChild(dd);
  }

  // The flight card: everything known about the selected flight.
  function renderCard(force) {
    if (!selected || !state) { $('#card').hidden = true; return; }
    // Numbers change 20 times a second; four redraws a second is plenty to read.
    if (!force && Date.now() - lastCard < 250) return;
    lastCard = Date.now();
    var info = flightInfo(selected) || {};
    var p = planeNow(selected);
    var now = state.elapsed;
    $('#card').hidden = false;
    $('#c-flight').textContent = selected;
    var ai = (info.k || (p && p.k)) === 'ai';
    $('#c-kind').textContent = ai ? 'AI · NOT A PLAYER' : p && p.p ? 'PILOT FLYING' : 'NEEDS A PILOT';
    $('#c-kind').className = 'c-kind' + (ai ? ' ai' : '');
    $('#c-status').textContent = p ? (MODE[p.m] || p.m) + (p.r ? ' · runway ' + p.r : '') : 'Gone';

    var dl = $('#c-grid');
    dl.textContent = '';
    if (p) {
      var ap = state.airport;
      var dx = p.x - ap.w / 2, dy = p.y - ap.h / 2;
      var dist = Math.sqrt(dx * dx + dy * dy);
      var bearing = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
      row(dl, 'Altitude', p.a + ' ft' + (p.c > 10 ? ' ▲' : p.c < -10 ? ' ▼' : ''));
      row(dl, 'Speed', p.v + ' kt');
      row(dl, 'Heading', ('00' + p.h).slice(-3) + '° ' + compass(p.h));
      row(dl, 'Position', (dist / 1000).toFixed(1) + ' km ' + compass(bearing) + ' of the field');
      row(dl, 'Gear', p.g ? 'Down' : 'Up', p.g ? '' : (p.m === 'approach' ? 'bad' : ''));
    }
    if (ai) {
      var t = (state.schedule || []).filter(function (x) { return x.f === selected; })[0];
      if (t) row(dl, t.kind === 'arrival' ? 'Lands' : 'Departs', Game.clock(t.time) + ' (' + inOrAgo(t.time, now) + ') on ' + t.runway);
      if (info.gate) row(dl, 'Gate', info.gate);
    } else {
      row(dl, 'Runway', info.suggested ? 'Use ' + info.suggested : '?', 'big');
      row(dl, 'Gate', info.gate || '?', 'big');
      if (info.land) row(dl, 'Landing', Game.clock(info.land) + ' (' + inOrAgo(info.land, now) + ')', info.land < now && p && p.a > 0 ? 'bad' : '');
      if (info.atGate) row(dl, 'At gate', Game.clock(info.atGate) + ' (' + inOrAgo(info.atGate, now) + ')');
      if (info.fuelEnd) {
        var left = info.fuelEnd - now;
        row(dl, 'Fuel left', left > 0 ? Game.clock(Math.round(left)) : 'EMPTY', left < 60 ? 'bad' : '');
      }
    }
    if (info.from) row(dl, 'From', info.from);
    if (info.pax) row(dl, 'Passengers', String(info.pax));
    if (info.s || p) row(dl, 'Type', SIZE[info.s || p.s] + ((info.s || p.s) === 'heavy' ? ' · needs the long runway' : ''));
  }

  // The close-up radar around the selected plane, drawn every animation frame.
  var smooth = AirportMap.interpolator();
  function drawRadar() {
    if (selected && state && state.airport && !$('#card').hidden) {
      if (!radar) radar = AirportMap.create($('#c-radar'));
      var all = smooth.planes();
      var p = all.filter(function (q) { return q.f === selected; })[0];
      if (p) {
        var canvas = $('#c-radar');
        radar.draw(state.airport, all, { cx: p.x, cy: p.y, scale: canvas.width / 2600 }, { ui: 0.75, highlight: p.id });
      }
    }
    requestAnimationFrame(drawRadar);
  }
  requestAnimationFrame(drawRadar);

  function renderTimetable() {
    var body = $('#timetable');
    body.textContent = '';
    var now = state.elapsed;
    (state.schedule || []).slice(0, 8).forEach(function (t) {
      var tr = document.createElement('tr');
      if (t.time < now) tr.className = 'past';
      [t.f, t.kind === 'arrival' ? 'ARR' : 'DEP', t.runway, Game.clock(t.time), inOrAgo(t.time, now)].forEach(function (v) {
        var td = document.createElement('td'); td.textContent = v; tr.appendChild(td);
      });
      tr.addEventListener('click', function () { select(t.f); });
      body.appendChild(tr);
    });
  }

  function renderAll() {
    var el = $('#all-flights');
    el.textContent = '';
    (state.flights || []).forEach(function (f) {
      el.appendChild(chip(f.f, select, f.k === 'ai' ? 'ai' : ''));
    });
  }

  function update(s) {
    state = s;
    if (s.phase !== 'playing') return;
    if (pending) { var f = pending; pending = null; select(f); }
    renderTimetable();
    renderAll();
    renderCard(true);
  }

  function frame(list) {
    planes = list;
    smooth.push(list);
    renderCard(false);
  }

  $('#lookup-form').addEventListener('submit', function (e) {
    e.preventDefault();
    select($('#lookup').value);
    $('#lookup').value = '';
  });

  return { update: update, frame: frame };
})();
