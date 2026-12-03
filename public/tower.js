// The controller's phone. A pinned strip on top (one tap opens a flight), then tabs:
//   Flights   every plane, searchable; tap one for its card, ☆ to pin it
//   Airport   runways and whether they're free, the gates and who's heading for them
//   Timetable the AI arrivals and departures
// The flight card has the close-up radar and everything known about one flight. A pin is a
// controller taking a pilot's flight: one controller per flight, and it can't be undone. AI flights
// get order buttons instead: go around, another runway, hold or go.
//
// Tower.update(state, myId) on every state message; Tower.frame(planes) on every plane frame.
var Tower = (function () {
  'use strict';
  var $ = Game.$;
  var state = null;
  var myId = null;
  var planes = [];
  var tab = 'flights';
  var selected = null; // flight number on the card
  var radar = null, gateMap = null;
  var lastDraw = 0;

  var SIZE = { light: 'Light prop', medium: 'Medium jet', heavy: 'Heavy jet' };
  var MODE = {
    holding: 'Circling, waiting', manual: 'Flying by hand', approach: 'On final approach',
    final: 'On final approach', rollout: 'Landed, rolling out', taxi: 'Taxiing', takeoff: 'Taking off',
    climb: 'Climbing away', parked: 'At the gate', crashed: 'CRASHED', around: 'Going around',
  };
  var SHORT = {
    holding: 'circling', manual: 'flying', approach: 'final', final: 'final', rollout: 'landed',
    taxi: 'taxi', takeoff: 'takeoff', climb: 'departing', parked: 'at gate', around: 'go-around',
  };

  function compass(deg) {
    return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
  }
  function inOrAgo(t, now) {
    var d = Math.round(t - now);
    return d >= 0 ? 'in ' + Game.clock(d) : Game.clock(-d) + ' ago';
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function flights() { return (state && state.flights) || []; }
  function flightInfo(f) { return flights().filter(function (x) { return x.f === f; })[0] || null; }
  function planeNow(f) { return planes.filter(function (p) { return p.f === f; })[0] || null; }
  function nameOf(id) {
    var p = state && state.players.filter(function (x) { return x.id === id; })[0];
    return p ? p.name : '?';
  }
  function pinnedByMe(info) { return !!info && (info.pins || []).indexOf(myId) >= 0; }
  function pinnedByOther(info) { return !!info && (info.pins || []).some(function (id) { return id !== myId; }); }
  // Teams mode: a flight of the other crew's (only its own crew's controllers can pin it).
  function otherCrew(info) { return !!(info && info.crew && state.crew && info.crew !== state.crew); }
  function scheduled(f) { return ((state && state.schedule) || []).filter(function (x) { return x.f === f; })[0] || null; }

  // ---------- tabs ----------

  function show(name) {
    tab = name;
    ['flights', 'card', 'airport', 'times'].forEach(function (t) { $('#tab-' + t).hidden = t !== name; });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.className = 'tab' + (b.getAttribute('data-tab') === name ? ' on' : '');
    });
    renderTab(true);
  }

  function open(f) {
    f = String(f || '').toUpperCase().replace(/\s/g, '');
    if (!flightInfo(f) && !planeNow(f) && !scheduled(f)) {
      $('#lookup-msg').textContent = f ? 'No flight ' + f + ' right now' : '';
      return;
    }
    $('#lookup-msg').textContent = '';
    selected = f;
    show('card');
    renderPins();
  }

  // Takes a flight. There's no unpinning: it's yours until it's over.
  function pin(f) {
    var info = flightInfo(f);
    if (!info || pinnedByMe(info)) return;
    if (info.k === 'ai') { open(f); return; } // AI flights get orders, not pins
    if (pinnedByOther(info)) { $('#lookup-msg').textContent = f + ' is ' + nameOf(info.pins[0]) + "'s"; return; }
    // Show it straight away; the server's next state confirms it.
    info.pins = [myId];
    renderPins();
    renderTab(true);
    Game.act('pin', { key: Tower.key, flight: f }).catch(function (err) {
      info.pins = [];
      $('#lookup-msg').textContent = err.message;
      renderPins();
      renderTab(true);
    });
  }

  // ---------- pinned strip ----------

  function renderPins() {
    var box = $('#pins');
    box.textContent = '';
    var mine = flights().filter(pinnedByMe);
    if (!mine.length) { box.appendChild(el('span', 'muted', "Tap ☆ to take a pilot's flight")); return; }
    mine.forEach(function (f) {
      var b = el('button', 'chip' + (f.f === selected && tab === 'card' ? ' on' : '') + (f.k === 'ai' ? ' ai' : ''), f.f);
      b.type = 'button';
      b.addEventListener('click', function () { open(f.f); });
      box.appendChild(b);
    });
  }

  // ---------- flights tab ----------

  // Pinned by me first, then pinned by someone else, then the rest; players' planes before AI.
  function renderFlights() {
    var q = $('#lookup').value.toUpperCase().replace(/\s/g, '');
    var list = flights().filter(function (f) { return !q || f.f.indexOf(q) >= 0; });
    var rank = function (f) { return (pinnedByMe(f) ? 0 : (f.pins || []).length ? 1 : 2) * 2 + (f.k === 'ai' ? 1 : 0); };
    list.sort(function (a, b) { return rank(a) - rank(b) || (a.f < b.f ? -1 : 1); });
    // Rows are kept and updated in place, so a tap never lands on a row that was just replaced.
    var ul = $('#flight-list');
    var keep = {};
    list.forEach(function (f, i) {
      var r = rows[f.f] || (rows[f.f] = makeRow(f.f));
      keep[f.f] = true;
      var p = planeNow(f.f);
      var mine = pinnedByMe(f);
      r.li.className = f.k === 'ai' ? 'ai' : '';
      var taken = pinnedByOther(f) || otherCrew(f);
      r.star.className = 'fl-star' + (mine ? ' on' : '') + (taken ? ' taken' : '');
      r.star.textContent = f.k === 'ai' ? '⇄' : mine ? '★' : taken ? '–' : '☆';
      var what = p ? (SHORT[p.m] || p.m) + (p.a > 0 ? ' · ' + p.a + ' ft' : '') + (p.w ? ' · ' + p.w : p.r ? ' · ' + p.r : '') : '';
      if (f.k === 'ai') what = 'AI' + (f.held ? ' HELD' : '') + ' · ' + what;
      else if (f.crew && state.mode !== 'coop') what = Game.CREWS[f.crew] + ' · ' + what;
      else if (p && !p.p && p.m === 'holding') what = 'no pilot · ' + what;
      r.what.textContent = what;
      r.who.textContent = (f.pins || []).filter(function (id) { return id !== myId; }).map(nameOf).join(', ');
      if (ul.children[i] !== r.li) ul.insertBefore(r.li, ul.children[i] || null);
    });
    Object.keys(rows).forEach(function (k) {
      if (!keep[k]) { if (rows[k].li.parentNode) ul.removeChild(rows[k].li); if (!flightInfo(k)) delete rows[k]; }
    });
    $('#flight-empty').textContent = list.length ? '' : q ? 'No flight matches ' + q : 'No flights yet';
  }

  var rows = {}; // flight -> { li, star, what, who }
  function makeRow(f) {
    var r = { li: el('li') };
    r.star = el('button', 'fl-star', '☆');
    r.star.type = 'button';
    r.star.addEventListener('click', function (e) { e.stopPropagation(); pin(f); });
    r.what = el('span', 'fl-what');
    r.who = el('span', 'fl-who');
    r.li.appendChild(r.star);
    r.li.appendChild(el('span', 'fl-f', f));
    r.li.appendChild(r.what);
    r.li.appendChild(r.who);
    r.li.addEventListener('click', function () { open(f); });
    return r;
  }

  // ---------- flight card ----------

  function row(dl, label, value, cls) {
    dl.appendChild(el('dt', '', label));
    dl.appendChild(el('dd', cls || '', value));
  }

  function renderCard() {
    if (!selected || !state) return;
    var info = flightInfo(selected) || {};
    var p = planeNow(selected);
    var now = state.elapsed;
    $('#c-flight').textContent = selected;
    var ai = (info.k || (p && p.k)) === 'ai' || (!info.f && !p && !!scheduled(selected));
    $('#c-kind').textContent = ai ? 'AI · NOT A PLAYER' : p && p.p ? 'PILOT FLYING' : 'NEEDS A PILOT';
    $('#c-kind').className = 'c-kind' + (ai ? ' ai' : '');
    $('#c-status').textContent = p ? (MODE[p.m] || p.m) + (info.held ? ' · HELD' : '') + (p.r ? ' · runway ' + p.r : '') : scheduled(selected) ? 'On the timetable' : 'Gone';
    var mine = pinnedByMe(info);
    var taken = pinnedByOther(info);
    $('#c-pin').hidden = ai || !info.f;
    $('#c-pin').disabled = mine || taken || otherCrew(info);
    $('#c-pin').textContent = mine ? '★ YOURS' : taken ? 'TAKEN' : otherCrew(info) ? Game.CREWS[info.crew].toUpperCase() + "'S" : '☆ PIN';
    $('#c-pin').className = 'pin-btn' + (mine ? ' on' : '');
    $('#c-pinned').textContent = taken ? nameOf(info.pins[0]) + ' has this flight' : mine ? 'Yours until it parks. Park it and you swap with the pilot.' : '';
    renderOrders(info, p);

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
      if (p.w) row(dl, 'On', p.w, p.w === 'GRASS' ? 'bad' : '');
    }
    if (ai) {
      var t = (state.schedule || []).filter(function (x) { return x.f === selected; })[0];
      if (t) row(dl, t.kind === 'arrival' ? 'Lands' : 'Departs', Game.clock(t.time) + ' (' + inOrAgo(t.time, now) + ') on ' + t.runway);
      if (info.gate) row(dl, 'Gate', info.gate);
    } else {
      if (info.suggested) {
        row(dl, 'Runway', 'Use ' + info.suggested, 'big');
        var rw = runwayOf(info.suggested);
        if (rw && rw.status !== 'free') row(dl, 'Runway now', rw.status.toUpperCase() + (rw.flights.length ? ' · ' + rw.flights.join(', ') : ''), 'bad');
      } else {
        // Bigger airports: the controller works it out. Spell out what this plane needs.
        var size = info.s || (p && p.s);
        var need = state.airport.minLength && state.airport.minLength[size];
        row(dl, 'Runway', 'Work it out', 'big');
        row(dl, 'Needs', (need ? need + ' m or longer' : 'any length') + ' · into the wind (from ' + state.wind + '°) · open');
      }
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
    if (info.s || p) row(dl, 'Type', SIZE[info.s || p.s] + ((info.s || p.s) === 'heavy' && !state.airport.rules ? ' · needs the long runway' : ''));
  }

  // ---------- orders to AI flights ----------

  // Which orders an AI flight can take right now, as buttons: [label, cmd, runway].
  function orders(info, p) {
    var mode = info.mode || (p && p.m);
    var open = (state.airport.ends || []).map(function (e) { return e.name; }).filter(function (n) {
      var rw = runwayOf(n);
      return !rw || rw.status !== 'closed';
    });
    var t = scheduled(selected);
    if (!info.f && t) { // on the timetable, not started: only its runway can change
      return open.filter(function (n) { return n !== t.runway; }).map(function (n) { return ['Use ' + n, 'runway', n]; });
    }
    if (mode === 'final' || mode === 'around') {
      var out = mode === 'final' ? [['GO AROUND', 'around', null]] : [];
      return out.concat(open.filter(function (n) { return n !== (p && p.r); }).map(function (n) { return ['Land ' + n, 'runway', n]; }));
    }
    if (mode === 'taxi') {
      var hold = info.held ? [['GO', 'go', null]] : [['HOLD', 'hold', null]];
      if (info.kind !== 'departure') return hold;
      return hold.concat(open.filter(function (n) { return n !== (p && p.r); }).map(function (n) { return ['Depart ' + n, 'runway', n]; }));
    }
    return [];
  }

  var ordersShown = '';
  function renderOrders(info, p) {
    var ai = (info.k || (p && p.k)) === 'ai' || (!info.f && scheduled(selected));
    $('#c-ai').hidden = !ai;
    if (!ai) return;
    var list = orders(info, p);
    var key = selected + '|' + list.map(function (o) { return o[0]; }).join();
    if (key === ordersShown) return; // rebuilt only when the choices change, so taps land
    ordersShown = key;
    var box = $('#c-ai-btns');
    box.textContent = '';
    if (!list.length) box.appendChild(el('span', 'muted', 'No orders for it now'));
    list.forEach(function (o) {
      var b = el('button', 'ai-btn' + (o[1] === 'runway' ? '' : ' big'), o[0]);
      b.type = 'button';
      b.addEventListener('click', function () {
        $('#c-ai-msg').textContent = '';
        var f = selected;
        Game.act('ai', { key: Tower.key, flight: f, cmd: o[1], runway: o[2] }).then(function (out) {
          $('#c-ai-msg').textContent = f + (out.held === true ? ' holding' : out.held === false ? ' moving again' : out.around ? ' going around' + (out.runway ? ' for ' + out.runway : '') : ' now on ' + out.runway);
        }).catch(function (err) { $('#c-ai-msg').textContent = err.message; });
      });
      box.appendChild(b);
    });
  }

  function runwayOf(end) {
    if (!end || !state.runways) return null;
    return state.runways.filter(function (r) { return r.name.split('/').indexOf(end) >= 0; })[0] || null;
  }

  // ---------- airport tab ----------

  function renderAirport() {
    var ap = state.airport;
    var body = $('#rwy-table');
    body.textContent = '';
    (state.runways || []).forEach(function (r, i) {
      var len = ap.ends.filter(function (e) { return r.name.split('/').indexOf(e.name) >= 0; })[0];
      // Which end of it faces into the wind, if either does.
      var into = ap.ends.filter(function (e) {
        return r.name.split('/').indexOf(e.name) >= 0 && Math.abs(((e.heading - state.wind + 540) % 360) - 180) < 90;
      }).map(function (e) { return e.name; });
      var tr = el('tr');
      tr.appendChild(el('td', '', r.name));
      tr.appendChild(el('td', '', len ? len.length + ' m' : ''));
      tr.appendChild(el('td', 'rw-' + r.status, r.status.toUpperCase() + (r.status === 'closed' ? ' for ' + Game.clock(Math.max(0, r.until - state.elapsed)) : '')));
      tr.appendChild(el('td', '', r.flights.join(', ') || (into.length ? 'into wind: ' + into.join(', ') : '')));
      body.appendChild(tr);
    });
    $('#ap-wind').textContent = 'Wind from ' + state.wind + '°' + (ap.rules ?
      ' · Land into the wind, on an open runway, long enough for the plane: medium ' + ap.minLength.medium + ' m, heavy ' + ap.minLength.heavy + ' m, light any.' : '');
    var gates = $('#gate-table');
    gates.textContent = '';
    ap.gates.forEach(function (g) {
      var bound = flights().filter(function (f) { return f.gate === g.name && f.k !== 'ai'; });
      var ai = flights().filter(function (f) { return f.gate === g.name && f.k === 'ai'; });
      var tr = el('tr');
      tr.appendChild(el('td', '', 'Gate ' + g.name));
      tr.appendChild(el('td', '', bound.concat(ai).map(function (f) { return f.f; }).join(', ') || 'free'));
      gates.appendChild(tr);
    });
  }

  function renderTimetable() {
    var body = $('#timetable');
    body.textContent = '';
    var now = state.elapsed;
    (state.schedule || []).slice(0, 10).forEach(function (t) {
      var tr = el('tr', t.time < now ? 'past' : '');
      [t.f, t.kind === 'arrival' ? 'ARR' : 'DEP', t.runway, Game.clock(t.time), inOrAgo(t.time, now)].forEach(function (v) {
        tr.appendChild(el('td', '', v));
      });
      tr.addEventListener('click', function () { open(t.f); });
      body.appendChild(tr);
    });
  }

  // Numbers change 20 times a second; four redraws a second is plenty to read.
  function renderTab(force) {
    if (!state || state.phase !== 'playing') return;
    if (!force && Date.now() - lastDraw < 250) return;
    lastDraw = Date.now();
    if (tab === 'flights') renderFlights();
    else if (tab === 'card') renderCard();
    else if (tab === 'airport') renderAirport();
    else if (tab === 'times' && force) renderTimetable(); // rows are tappable: only once a second
  }

  // The close-up radar on the card, or the gate map, drawn every animation frame.
  var smooth = AirportMap.interpolator();
  function drawMaps() {
    if (state && state.airport && state.phase === 'playing') {
      var all = smooth.planes();
      if (tab === 'card' && selected) {
        if (!radar) radar = AirportMap.create($('#c-radar'));
        var p = all.filter(function (q) { return q.f === selected; })[0];
        if (p) radar.draw(state.airport, all, { cx: p.x, cy: p.y, scale: $('#c-radar').width / 2600 }, { ui: 0.75, highlight: p.id });
      } else if (tab === 'airport') {
        if (!gateMap) gateMap = AirportMap.create($('#gate-map'));
        // Fitted round every gate, so all terminals show.
        var gs = state.airport.gates;
        var x0 = Math.min.apply(null, gs.map(function (g) { return g.x; })), x1 = Math.max.apply(null, gs.map(function (g) { return g.x; }));
        var y0 = Math.min.apply(null, gs.map(function (g) { return g.y; })), y1 = Math.max.apply(null, gs.map(function (g) { return g.y; }));
        var cv = $('#gate-map');
        var sc = Math.min(cv.width / (x1 - x0 + 900), cv.height / (y1 - y0 + 700));
        gateMap.draw(state.airport, all, { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, scale: sc }, { ui: 0.8 });
      }
    }
    requestAnimationFrame(drawMaps);
  }
  requestAnimationFrame(drawMaps);

  // ---------- wiring ----------

  function update(s, id) {
    state = s;
    if (s.airport) s.airport.closed = (s.runways || []).map(function (r) { return r.status === 'closed'; });
    myId = id;
    if (s.phase !== 'playing') return;
    renderPins();
    renderTab(true);
  }

  function frame(list) {
    planes = list;
    smooth.push(list);
    renderTab(false);
  }

  $('#lookup-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var q = $('#lookup').value;
    $('#lookup').value = '';
    open(q);
  });
  $('#lookup').addEventListener('input', function () { $('#lookup-msg').textContent = ''; renderFlights(); });
  $('#c-pin').addEventListener('click', function () { if (selected) pin(selected); });
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
    b.addEventListener('click', function () { show(b.getAttribute('data-tab')); });
  });

  return { update: update, frame: frame, key: null };
})();
