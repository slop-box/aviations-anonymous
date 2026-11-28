// TV page: lobby with the join QR code and teams, then the session screen.
(function () {
  'use strict';
  var $ = Game.$;
  var shownUrl = null;
  var latest = null;

  function clock(sec) {
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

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
      $('#clock').textContent = clock(s.elapsed);
    }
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

  Game.listen('', render, function (up) { $('#offline').hidden = up; });
})();
