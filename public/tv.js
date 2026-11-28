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
    if (latest && latest.phase === 'playing' && latest.airport) map.draw(latest.airport, planes.planes());
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  function onFrame(f) {
    planes.push(f.planes);
    lastFrame = f.planes;
    var flying = lastFrame.filter(function (p) { return p.m === 'holding' || p.m === 'manual' || p.m === 'approach'; });
    var waiting = flying.filter(function (p) { return !p.p; }).length;
    $('#traffic').textContent = flying.length + ' in the air' + (waiting ? ' · ' + waiting + ' waiting for a pilot' : '');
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
    connection: function (up) { $('#offline').hidden = up; },
  });
})();
