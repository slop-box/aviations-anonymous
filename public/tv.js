// TV page: lobby with the join QR code and teams, then the whole airport from above.
(function () {
  'use strict';
  var $ = Game.$;
  var shownUrl = null;
  var latest = null;
  var canvas = $('#map');
  var map = AirportMap.create(canvas);
  var planes = AirportMap.interpolator();
  var lastFrame = [];

  function fillList(el, players) {
    el.textContent = '';
    players.forEach(function (p) {
      var li = document.createElement('li');
      li.textContent = p.name;
      if (!p.connected) li.className = 'away';
      el.appendChild(li);
    });
  }

  function render(s) {
    latest = s;
    // Behind Slop Box this is https://<id>.<domain>/, the same address the TV opened.
    var joinUrl = (s.publicUrl || location.origin) + '/';
    if (joinUrl !== shownUrl) {
      shownUrl = joinUrl;
      $('#qr').src = '/qr.svg?u=' + encodeURIComponent(joinUrl);
      $('#join-url').textContent = joinUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
    }

    var lobby = s.phase === 'lobby';
    $('#lobby').hidden = !lobby;
    $('#playing').hidden = lobby;

    if (lobby) {
      fillList($('#list-pilot'), s.players.filter(function (p) { return p.team === 'pilot'; }));
      fillList($('#list-controller'), s.players.filter(function (p) { return p.team === 'controller'; }));
      var undecided = s.players.filter(function (p) { return !p.team && p.connected; });
      $('#undecided').textContent = undecided.length
        ? 'Picking a team: ' + undecided.map(function (p) { return p.name; }).join(', ')
        : '';
      $('#problem').textContent = s.problem || 'Ready for takeoff';
      $('#problem').className = 'problem' + (s.problem ? '' : ' ready');
      $('#start').disabled = !!s.problem;
    } else {
      if (!s.paused && replay) { replay = null; $('#replay').hidden = true; }
      $('#clock').textContent = Game.clock(s.elapsed);
      $('#airport-name').textContent = s.airport ? s.airport.name : '';
      resize();
    }
  }

  // The canvas matches the screen's real pixels, so the map stays sharp on a 4K TV.
  function resize() {
    var w = Math.round(canvas.clientWidth * (window.devicePixelRatio || 1));
    var h = Math.round(canvas.clientHeight * (window.devicePixelRatio || 1));
    if (w && (canvas.width !== w || canvas.height !== h)) { canvas.width = w; canvas.height = h; }
  }
  window.addEventListener('resize', resize);

  function loop() {
    if (latest && latest.phase === 'playing' && latest.airport) {
      if (replay) drawReplay();
      else map.draw(latest.airport, planes.planes());
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  function onFrame(f) {
    planes.push(f.planes);
    lastFrame = f.planes;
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
    el.textContent = td.flight + (td.grade === 'good' ? ' GREASED IT on ' : ' HARD LANDING on ') + td.runway +
      (td.grade === 'good' ? '' : ' · ' + td.why.join(', '));
    el.className = 'callout ' + td.grade;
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
    replay = { frames: c.frames, started: Date.now(), seconds: c.seconds, focus: first.planes[0], crash: first };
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

  function drawReplay() {
    if (!replayView) replayView = Scene3D.create($('#replay-3d'), { pixelHeight: 240, fov: 55 });
    var frames = replay.frames;
    var span = frames[frames.length - 1].time - frames[0].time;
    var elapsed = (Date.now() - replay.started) / 1000;
    var playFor = replay.seconds * 0.7; // the lead-up plays slowly, then the fireball holds
    var k = Math.min(1, elapsed / playFor);
    var now = frames[0].time + span * k;
    var planes = planesAt(frames, now);
    var focus = planes.filter(function (p) { return p.id === replay.focus; })[0] || planes[0];
    replayView.setPlanes(planes, null);
    if (focus) replayView.chaseView(focus, elapsed * 0.25);
    var boom = k < 1 ? 0 : Math.min(1, (elapsed - playFor) / 0.4);
    var c = replay.crash;
    replayView.showExplosion(c.x, c.alt, c.y, boom * (60 + 20 * Math.sin(Date.now() / 70)));
    replayView.render(latest.airport);
  }

  function start() { Game.act('start').catch(function () {}); }
  function end() { Game.act('end').catch(function () {}); }
  $('#start').addEventListener('click', start);
  $('#end').addEventListener('click', end);
  // TV remotes send Enter (keyCode 13) for OK. In the lobby it starts the session.
  document.addEventListener('keydown', function (e) {
    if (!(e.keyCode === 13 || e.key === 'Enter')) return;
    if (document.activeElement === $('#start') || document.activeElement === $('#end')) return;
    if (latest && latest.phase === 'lobby') start();
  });

  Game.connect('', {
    state: render,
    frame: onFrame,
    crash: onCrash,
    touchdown: onTouchdown,
    connection: function (up) { $('#offline').hidden = up; },
  });
})();
