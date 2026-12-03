// TV page: a title screen that opens a room, the lobby with the join QR code and teams, then the
// whole airport from above.
(function () {
  'use strict';
  var $ = Game.$;
  var shownUrl = null;
  var room = null;      // code of the room this TV shows
  var conn = null;      // its live-update connection
  var opening = false;
  var latest = null;
  var canvas = $('#map');
  var map = AirportMap.create(canvas);
  var planes = AirportMap.interpolator();
  // Race mode: the blue crew's airport on the right half of the screen.
  var canvas2 = $('#map2');
  var map2 = AirportMap.create(canvas2);
  var planes2 = AirportMap.interpolator();
  var CREW_UP = { red: 'RED', blue: 'BLUE' };
  var lastFrame = [];

  function fillList(el, players, roles) {
    el.textContent = '';
    players.forEach(function (p) {
      var li = document.createElement('li');
      li.textContent = p.name;
      li.className = (roles && p.team ? p.team : '') + (p.connected ? '' : ' away');
      el.appendChild(li);
    });
  }

  // The lobby's boxes: pilots and controllers in co-op, the two crews (with each player's role) otherwise.
  var teamsShown = '';
  function renderTeams(s) {
    var box = $('#teams');
    var groups = s.mode === 'coop'
      ? [['pilot', 'Pilots', function (p) { return p.team === 'pilot'; }], ['controller', 'Controllers', function (p) { return p.team === 'controller'; }]]
      : ['red', 'blue'].map(function (c) { return [c, Game.CREWS[c] + ' crew', function (p) { return p.crew === c; }]; });
    var key = groups.map(function (g) { return g[0]; }).join();
    if (key !== teamsShown) {
      teamsShown = key;
      box.textContent = '';
      groups.forEach(function (g) {
        var d = document.createElement('div');
        d.className = 'team ' + g[0];
        var h = document.createElement('h2'); h.textContent = g[1];
        var ul = document.createElement('ul'); ul.className = 'players';
        d.appendChild(h); d.appendChild(ul);
        box.appendChild(d);
      });
    }
    groups.forEach(function (g, i) {
      var list = s.players.filter(g[2]);
      var ul = box.children[i].querySelector('ul');
      fillList(ul, list, s.mode !== 'coop');
      if (s.mode !== 'coop') {
        var c = list.filter(function (p) { return p.team === 'controller'; }).length;
        box.children[i].querySelector('h2').textContent = g[1] + ' · ' + (list.length - c) + ' ✈ ' + c + ' ◉';
      }
    });
  }

  function render(s) {
    if (!room) return; // a late message from a room this TV just left
    latest = s;
    // Behind Slop Box this is https://<id>.<domain>/, the same address the TV opened. The QR code
    // links straight into this room.
    var base = (s.publicUrl || location.origin) + '/';
    var joinUrl = base + '?room=' + s.room;
    if (joinUrl !== shownUrl) {
      shownUrl = joinUrl;
      $('#qr').src = '/qr.svg?u=' + encodeURIComponent(joinUrl);
      $('#join-url').textContent = base.replace(/^https?:\/\//, '').replace(/\/$/, '');
      $('#room-code').textContent = s.room;
      $('#session-room').textContent = 'ROOM ' + s.room;
    }

    $('#title').hidden = true;

    var lobby = s.phase === 'lobby';
    var over = s.phase === 'over';
    $('#lobby').hidden = !lobby;
    $('#playing').hidden = lobby || over;
    $('#over').hidden = !over;
    if (over) {
      if (replay) { replay = null; $('#replay').hidden = true; }
      renderOver(s);
      return;
    }

    if (lobby) {
      renderTeams(s);
      var crews = s.mode !== 'coop';
      var undecided = s.players.filter(function (p) { return (!p.team || (crews && !p.crew)) && p.connected; });
      $('#undecided').textContent = undecided.length
        ? 'Still picking: ' + undecided.map(function (p) { return p.name; }).join(', ')
        : '';
      showMode(s.modes, s.mode);
      $('#problem').textContent = s.problem || 'Ready for takeoff';
      $('#problem').className = 'problem' + (s.problem ? '' : ' ready');
      $('#start').disabled = !!s.problem;
      showLength(s.minutes);
      showAirport(s.airports, s.airportId);
      fitLobby();
    } else {
      if (!s.paused && replay) { replay = null; $('#replay').hidden = true; }
      var left = Math.max(0, s.length - s.elapsed);
      $('#clock').textContent = Game.timeLeft(s);
      var crews = s.scores && s.scores.crews && s.mode !== 'coop';
      $('#team-score').textContent = !s.scores ? '' : crews
        ? 'RED ' + (s.scores.crews.red || 0) + ' · BLUE ' + (s.scores.crews.blue || 0)
        : 'TEAM ' + s.scores.team;
      var race = !!s.race;
      $('#playing').className = 'tv-session' + (race ? ' race' : '');
      canvas2.hidden = $('#race-red').hidden = $('#race-blue').hidden = $('#rwy-status2').hidden = !race;
      if (race) renderRunways(s.race[1].runways || [], $('#rwy-status2'));
      $('#clock').className = 'clock' + (left <= 60 ? ' ending' : '');
      $('#airport-name').textContent = s.airport ? s.airport.name : '';
      renderRunways(s.runways || [], $('#rwy-status'));
      if (s.airport) s.airport.closed = (s.runways || []).map(function (r) { return r.status === 'closed'; });
      $('#wind').textContent = s.wind !== null ? 'WIND ' + ('00' + s.wind).slice(-3) + '° ' + windArrow(s.wind) : '';
      resize();
    }
  }

  // The end screen: everyone's score, the team total, highlights, and the best crash again.
  var overShown = false;
  function renderOver(s) {
    var sc = s.scores || { players: [], team: 0 };
    $('#team-total').textContent = sc.team;
    // Teams and race: the crews' totals, and who won.
    var cr = s.mode !== 'coop' && sc.crews;
    $('.team-total').hidden = !!cr;
    $('#crew-result').hidden = !cr;
    if (cr) {
      var r = cr.red || 0, b = cr.blue || 0;
      $('#crew-result').innerHTML = '';
      var w = document.createElement('b');
      w.className = 'crew-tag ' + (r === b ? '' : r > b ? 'red' : 'blue');
      w.textContent = r === b ? "IT'S A TIE" : (r > b ? 'RED' : 'BLUE') + ' CREW WINS';
      $('#crew-result').appendChild(w);
      $('#crew-result').appendChild(document.createTextNode('  Red ' + r + ' · Blue ' + b));
    }
    var tb = $('#board');
    tb.textContent = '';
    sc.players.forEach(function (p, i) {
      var tr = document.createElement('tr');
      tr.className = p.team;
      [i + 1, p.name + (p.crew && s.mode !== 'coop' ? ' (' + Game.CREWS[p.crew] + ')' : ''), p.team === 'pilot' ? 'Pilot' : 'Controller', p.commended ? '★ ' + p.commended : '', p.score].forEach(function (v, j) {
        var td = document.createElement('td');
        td.textContent = v;
        if (j === 4) td.className = 'num' + (p.score < 0 ? ' neg' : '');
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    var done = Object.keys(s.commends || {}).filter(function (id) { return (s.commends[id] || []).length; }).length;
    $('#commend-status').textContent = 'Commend 2 players on your phone · ' + done + ' of ' + sc.players.length + ' have';
    var hl = $('#highlights');
    hl.textContent = '';
    (s.highlights || []).forEach(function (h) {
      var d = document.createElement('div');
      d.className = 'hl';
      var t = document.createElement('span'); t.className = 'hl-title'; t.textContent = h.title;
      var n = document.createElement('b'); n.textContent = h.name;
      var x = document.createElement('span'); x.className = 'hl-detail'; x.textContent = h.detail;
      d.appendChild(t); d.appendChild(n); d.appendChild(x);
      hl.appendChild(d);
    });
    Game.fillStats($('#over-stats'), s.stats);
    if (!overShown) { overShown = true; Sound.fanfare(); $('#again').focus(); }
  }

  // The best crash of the session, on a loop beside the scores.
  var best = null, bestView = null;
  function onBest(c) {
    if (!c.frames || !c.frames.length) return;
    var first = c.crashes[0];
    $('#best-title').textContent = 'CRASH OF THE DAY · ' + (TITLES[first.type] || 'CRASH');
    $('#best-text').textContent = c.crashes.map(function (x) { return x.text; }).join(' · ');
    $('#best').hidden = false;
    best = { frames: c.frames, started: Date.now(), seconds: c.seconds, focus: first.planes[0], crash: first, boomed: true };
  }

  // An arrow showing which way the wind blows (it comes from `from`, so it points the other way).
  function windArrow(from) {
    var arrows = ['↓', '↙', '←', '↖', '↑', '↗', '→', '↘'];
    return arrows[Math.round(((from % 360) + 360) % 360 / 45) % 8];
  }

  // Runway status in the corner: free, landing or occupied, and by whom.
  function renderRunways(list, box) {
    box.textContent = '';
    list.forEach(function (r) {
      var row = document.createElement('div');
      row.className = 'rs rs-' + r.status;
      row.textContent = r.name + '  ' + r.status.toUpperCase() + (r.flights.length ? ' · ' + r.flights.join(', ') : '') +
        (r.status === 'closed' && latest ? ' · opens in ' + Game.clock(Math.max(0, r.until - latest.elapsed)) : '');
      box.appendChild(row);
    });
  }

  // However many people join, the lobby's right-hand side fits the screen: if it runs off the
  // bottom, it's drawn a step smaller until it fits.
  function fitLobby() {
    var lobby = $('#lobby'), game = lobby.querySelector('.tv-game');
    if (lobby.hidden) return;
    var scale = 1;
    game.style.fontSize = '';
    function lowest() {
      var box = game.getBoundingClientRect();
      return box.bottom;
    }
    while (lowest() > window.innerHeight * 0.97 && scale > 0.55) {
      scale -= 0.05;
      game.style.fontSize = scale + 'em';
    }
  }
  window.addEventListener('resize', fitLobby);

  // The canvas matches the screen's real pixels, so the map stays sharp on a 4K TV.
  function resize() {
    [canvas, canvas2].forEach(function (c) {
      var w = Math.round(c.clientWidth * (window.devicePixelRatio || 1));
      var h = Math.round(c.clientHeight * (window.devicePixelRatio || 1));
      if (w && (c.width !== w || c.height !== h)) { c.width = w; c.height = h; }
    });
  }
  window.addEventListener('resize', resize);

  function loop() {
    if (latest && latest.phase === 'playing' && latest.airport) {
      if (replay) drawReplay(replayView || (replayView = Scene3D.create($('#replay-3d'), { pixelHeight: 240, fov: 55 })), replay);
      else {
        map.draw(latest.airport, planes.planes());
        if (latest.race) map2.draw(latest.airport, planes2.planes());
      }
    } else if (latest && latest.phase === 'over' && best && latest.airport) {
      if (!bestView) bestView = Scene3D.create($('#best-3d'), { pixelHeight: 200, fov: 55 });
      // Loop it, with a breath after each fireball.
      if ((Date.now() - best.started) / 1000 > best.seconds + 1.5) best.started = Date.now();
      drawReplay(bestView, best);
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  var lastBlue = [];
  function onFrame(f) {
    if (f.crew === 'blue') { planes2.push(f.planes); lastBlue = f.planes; return; }
    planes.push(f.planes);
    lastFrame = f.planes.concat(latest && latest.race ? lastBlue : []);
    var flying = lastFrame.filter(function (p) { return p.a > 0 && p.m !== 'crashed'; });
    var waiting = lastFrame.filter(function (p) { return p.k === 'p' && p.m === 'holding' && !p.p; }).length;
    var ai = lastFrame.filter(function (p) { return p.k === 'ai'; }).length;
    $('#traffic').textContent = flying.length + ' in the air · ' + ai + ' AI' + (waiting ? ' · ' + waiting + ' waiting for a pilot' : '');
  }

  // ---------- touchdowns ----------

  // Each landing gets a short call-out across the map, so the room hears about the good ones too.
  var calloutTimer = null;
  function onTouchdown(td) {
    var el = $('#callout');
    el.textContent = (td.crew ? CREW_UP[td.crew] + ': ' : '') + td.flight + (td.grade === 'good' ? ' GREASED IT on ' : ' HARD LANDING on ') + td.runway +
      (td.grade === 'good' ? '' : ' · ' + td.why.join(', ')) + (td.late ? ' · ' + td.late + ' s LATE' : '');
    el.className = 'callout ' + td.grade;
    el.hidden = false;
    clearTimeout(calloutTimer);
    calloutTimer = setTimeout(function () { el.hidden = true; }, 3500);
  }

  // The ground gets called out too: parking is good news, the rest is for the room to laugh at.
  var EVENT_TEXT = {
    parked: function (e) { return [e.flight + ' PARKED AT GATE ' + e.gate + ' · ' + e.took + ' s', 'good']; },
    wrongGate: function (e) { return [e.flight + ' PULLED UP AT THE WRONG GATE (' + e.at + ', not ' + e.gate + ')', 'hard']; },
    grass: function (e) { return [e.flight + ' IS ON THE GRASS', 'hard']; },
    late: function (e) { return [e.flight + ' IS TAKING FOREVER TO TAXI', 'hard']; },
    towed: function (e) { return [e.flight + ' WAS TOWED AWAY', 'hard']; },
  };
  EVENT_TEXT.swap = function (e) { return [e.pilotName + ' PARKED · ' + e.pilotName + ' ⇄ ' + e.controllerName + ' SWAP ROLES', 'good']; };
  EVENT_TEXT.runwayClosed = function (e) { return ['RUNWAY ' + e.runway + ' CLOSED FOR WORKS', 'near']; };
  EVENT_TEXT.runwayOpen = function (e) { return ['RUNWAY ' + e.runway + ' IS OPEN AGAIN', 'good']; };
  EVENT_TEXT.tailwind = function (e) { return [e.flight + ' LANDED ' + e.runway + ' WITH A TAILWIND', 'hard']; };
  EVENT_TEXT.shortRunway = function (e) { return [e.flight + ' SQUEEZED A ' + e.size.toUpperCase() + ' ONTO SHORT ' + e.runway, 'hard']; };
  EVENT_TEXT.nearMiss = function (e) {
    var where = e.where === 'air' ? 'IN THE AIR' : e.where === 'ground' ? 'ON THE GROUND' : 'OVER THE RUNWAY';
    return ['NEAR MISS ' + where + ': ' + e.flights.join(' & ') + ' · ' + e.metres + ' m', 'near'];
  };
  function onEvent(e) {
    if (e.type === 'nearMiss') Sound.warn();
    var make = EVENT_TEXT[e.type];
    if (!make) return;
    var t = make(e);
    var el = $('#callout');
    el.textContent = (e.crew ? CREW_UP[e.crew] + ': ' : '') + t[0];
    el.className = 'callout ' + t[1];
    el.hidden = false;
    clearTimeout(calloutTimer);
    calloutTimer = setTimeout(function () { el.hidden = true; }, 3500);
  }

  // ---------- crash replays ----------

  // The game is frozen while this plays: the last few seconds before the crash, slowed down,
  // from a camera chasing the first plane involved, ending in the fireball.
  var TITLES = { midair: 'MID-AIR COLLISION', runway: 'RUNWAY COLLISION', ground: 'GROUND COLLISION' };
  var replay = null;   // { frames, started, seconds, focus, crash }
  var replayView = null;

  function onCrash(c) {
    if (!c.frames || !c.frames.length) return;
    var first = c.crashes[0];
    $('#replay-title').textContent = TITLES[first.type] || 'CRASH';
    $('#replay-text').textContent = c.crashes.map(function (x) { return x.text; }).join(' · ');
    $('#replay').hidden = false;
    $('#replay').className = 'replay shake';
    replay = { frames: c.frames, started: Date.now(), seconds: c.seconds, focus: first.planes[0], crash: first, boomed: false };
    Sound.alarm();
  }

  // Plane positions at a moment in the recording, blended between the two nearest frames.
  function planesAt(frames, time) {
    var i = 0;
    while (i < frames.length - 2 && frames[i + 1].time < time) i++;
    var a = frames[i], b = frames[Math.min(i + 1, frames.length - 1)];
    var t = b.time > a.time ? Math.max(0, Math.min(1, (time - a.time) / (b.time - a.time))) : 1;
    var byId = {};
    a.planes.forEach(function (p) { byId[p.id] = p; });
    return b.planes.map(function (p) {
      var q = byId[p.id];
      if (!q) return p;
      var o = {};
      for (var k in p) o[k] = p[k];
      o.x = q.x + (p.x - q.x) * t; o.y = q.y + (p.y - q.y) * t; o.a = q.a + (p.a - q.a) * t;
      o.h = Game.lerpHeading(q.h, p.h, t);
      return o;
    });
  }

  function drawReplay(view, replay) {
    var frames = replay.frames;
    var span = frames[frames.length - 1].time - frames[0].time;
    var elapsed = (Date.now() - replay.started) / 1000;
    var playFor = replay.seconds * 0.55; // the lead-up plays slowly, then the blast takes over
    var k = Math.min(1, elapsed / playFor);
    var now = frames[0].time + span * k;
    var planes = planesAt(frames, now);
    var focus = planes.filter(function (p) { return p.id === replay.focus; })[0] || planes[0];
    var c = replay.crash;
    var since = k < 1 ? -1 : elapsed - playFor; // seconds since the blast
    // The wrecks vanish into the blast.
    view.setPlanes(since > 0.15 ? planes.filter(function (p) { return c.planes.indexOf(p.id) < 0; }) : planes, null);
    // Pull out as it goes off, so the whole blast fits, and shake.
    if (focus) view.chaseView(focus, elapsed * 0.25, since < 0 ? 1 : 1 + Math.min(1, since / 0.6) * 1.1);
    view.shake(since < 0 ? 0 : Math.max(0, 9 - since * 9));
    if (k >= 1 && !replay.boomed) {
      replay.boomed = true;
      Sound.boom();
      $('#replay').className = 'replay boom';
    }
    var power = 1 + Math.max(0, c.planes.length - 2) * 0.35 + (c.type === 'midair' ? 0.25 : 0);
    view.showExplosion(c.x, c.alt, c.y, since, power);
    view.render(latest.airport);
  }

  function start() { Game.act('start').catch(function () {}); }
  function end() { Game.act('end').catch(function () {}); }
  var showLength = Game.lengthPicker();
  var showAirport = Game.airportPicker();
  var showMode = Game.modePicker();
  $('#start').addEventListener('click', function () { Sound.unlock(); start(); });
  $('#again').addEventListener('click', function () { overShown = false; best = null; $('#best').hidden = true; end(); });
  $('#end').addEventListener('click', end);
  // ---------- rooms ----------

  // The room survives a refresh of this tab (sessionStorage), but a new tab starts at the title.
  // host is the room's secret from 'create', which lets this TV close it with "Leave room".
  var session = {
    get: function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* fine */ } },
  };

  function showTitle(msg) {
    if (conn) conn.close();
    room = conn = latest = null;
    shownUrl = null;
    Game.setRoom(null);
    session.set('room', '');
    session.set('host', '');
    Game.clearFromUrl('room');
    if (replay) { replay = null; $('#replay').hidden = true; }
    overShown = false; best = null; $('#best').hidden = true;
    $('#lobby').hidden = $('#playing').hidden = $('#over').hidden = true;
    $('#offline').hidden = true;
    $('#title').hidden = false;
    $('#title-msg').textContent = msg || '';
    focusedFor = null;
    $('#open-room').focus();
  }

  function openRoom() {
    if (opening) return;
    opening = true;
    $('#title-msg').textContent = '';
    Sound.unlock();
    Game.act('create', { tv: true })
      .then(function (out) { session.set('host', out.host); enterRoom(out.room); })
      .catch(function (err) { $('#title-msg').textContent = err.message; })
      .then(function () { opening = false; });
  }
  $('#open-room').addEventListener('click', openRoom);

  // Also used for a second screen on the same room: /tv?room=ABCD skips the title screen.
  function enterRoom(code) {
    room = code;
    Game.setRoom(code);
    session.set('room', code);
    Game.clearFromUrl('new');
    conn = Game.connect('?room=' + code + '&tv=1', {
      state: render,
      frame: onFrame,
      crash: onCrash,
      touchdown: onTouchdown,
      event: onEvent,
      best: onBest,
      connection: function (up) { $('#offline').hidden = up; },
      gone: function (info) { showTitle((info && info.message) || 'That room has closed.'); },
    });
  }

  // Leave room: close it for everyone (phones go back to their join screen), then go to Slop Box.
  // A second screen on the room (/tv?room=) has no host secret, so it only leaves.
  function leave() {
    var host = session.get('host');
    var code = room;
    var go = function () {
      var hub = Game.hubUrl(); // on its own there's no Slop Box page: back to the title screen
      showTitle();
      if (hub !== '/') location.href = hub;
    };
    if (conn) conn.close();
    if (code && host) Game.act('close', { room: code, host: host }).then(go, go); else go();
  }
  Array.prototype.forEach.call(document.querySelectorAll('.leave-btn'), function (b) {
    b.addEventListener('click', leave);
  });

  // TV remotes send Enter (keyCode 13) for OK. In the lobby it starts the session.
  // OK on a focused button presses it (the browser does that); OK with nothing focused starts.
  // The arrows move between the buttons on screen, nearest first in that direction.
  var ARROWS = { 37: 'left', 38: 'up', 39: 'right', 40: 'down', ArrowLeft: 'left', ArrowUp: 'up', ArrowRight: 'right', ArrowDown: 'down' };
  document.addEventListener('keydown', function (e) {
    var dir = ARROWS[e.key] || ARROWS[e.keyCode];
    if (dir) { e.preventDefault(); moveFocus(dir); return; }
    if (!(e.keyCode === 13 || e.key === 'Enter')) return;
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
    if (!room) { openRoom(); return; }
    if (latest && latest.phase === 'lobby') { Sound.unlock(); start(); }
  });

  function visibleButtons() {
    return Array.prototype.filter.call(document.querySelectorAll('button'), function (b) {
      if (b.disabled) return false;
      var r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  }

  function moveFocus(dir) {
    var list = visibleButtons();
    if (!list.length) return;
    var cur = document.activeElement;
    if (list.indexOf(cur) < 0) { (list.filter(function (b) { return b.id === 'start' || b.id === 'again' || b.id === 'open-room'; })[0] || list[0]).focus(); return; }
    var a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var best = null, bestScore = Infinity;
    list.forEach(function (b) {
      if (b === cur) return;
      var r = b.getBoundingClientRect(), dx = r.left + r.width / 2 - ax, dy = r.top + r.height / 2 - ay;
      var along = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
      var across = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
      if (along <= 1) return;
      var score = along + across * 2; // prefer straight ahead over off to the side
      if (score < bestScore) { bestScore = score; best = b; }
    });
    if (best) best.focus();
  }

  // In the lobby, Start has the focus so OK just works; the arrows reach the airport and length.
  var focusedFor = null;
  setInterval(function () {
    if (!latest || latest.phase === focusedFor) return;
    focusedFor = latest.phase;
    if (latest.phase === 'lobby' && !$('#start').disabled) $('#start').focus();
  }, 500);

  // ?room= joins that room as a second screen; ?new=1 (Slop Box's "Start New Room") skips the title.
  var code = Game.roomFromUrl() || Game.cleanCode(session.get('room'));
  if (code) enterRoom(code);
  else if (Game.wantsNewRoom()) openRoom();
  else showTitle();
})();
