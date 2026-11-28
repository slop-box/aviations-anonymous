// Phone page: join with a name, pick pilot or controller, then play.
(function () {
  'use strict';
  var $ = Game.$;

  // The key identifies this phone across reloads and reconnects. Keep it secret: it's the player.
  var key = Game.store.get('key');
  if (!key) { key = Game.randomKey(); Game.store.set('key', key); }
  var myId = null;
  var latest = null;

  function render() {
    var s = latest;
    var me = s && myId && s.players.filter(function (p) { return p.id === myId; })[0];
    var inLobby = !!me && (s.phase === 'lobby' || !me.team);
    $('#join').hidden = !!me;
    $('#lobby').hidden = !inLobby;
    $('#playing').hidden = !me || inLobby;
    if (!me) return;

    if (inLobby) {
      document.body.classList.remove('flying');
      $('#me').textContent = me.name;
      $('#lobby-note').textContent = s.phase === 'lobby' ? 'pick your team' : 'a session is on: pick a team to jump in';
      ['pilot', 'controller'].forEach(function (team) {
        var n = s.players.filter(function (p) { return p.team === team && p.connected; }).length;
        $('#count-' + team).textContent = n + (n === 1 ? ' player' : ' players');
        $('#pick-' + team).className = 'team-card ' + team + (me.team === team ? ' chosen' : '');
      });
      var lobby = s.phase === 'lobby';
      $('#problem').textContent = lobby ? (s.problem || 'Ready for takeoff') : '';
      $('#problem').className = 'problem' + (lobby && !s.problem ? ' ready' : '');
      $('#start').hidden = !lobby;
      $('#start').disabled = !!s.problem;
      return;
    }

    $('#play-me').textContent = me.name;
    $('#clock').textContent = Game.clock(s.elapsed);
    $('#role-pilot').hidden = me.team !== 'pilot';
    $('#role-controller').hidden = me.team !== 'controller';
    if (me.team !== 'pilot') document.body.classList.remove('flying');
  }

  function join(name) {
    return Game.act('join', { key: key, name: name }).then(function (out) {
      myId = out.id;
      Game.store.set('name', name);
      render();
    });
  }

  function showError(err) { $('#lobby-error').textContent = err.message; }

  $('#join-form').addEventListener('submit', function (e) {
    e.preventDefault();
    $('#join-error').textContent = '';
    join($('#name').value).catch(function (err) { $('#join-error').textContent = err.message; });
  });

  ['pilot', 'controller'].forEach(function (team) {
    $('#pick-' + team).addEventListener('click', function () {
      $('#lobby-error').textContent = '';
      Game.act('team', { key: key, team: team }).catch(showError);
    });
  });

  $('#start').addEventListener('click', function () {
    $('#lobby-error').textContent = '';
    Game.act('start', { key: key }).catch(showError);
  });

  // Rejoin automatically after a reload, using the saved name.
  var savedName = Game.store.get('name');
  if (savedName) { $('#name').value = savedName; join(savedName).catch(function () {}); }

  function myTeam() {
    var me = latest && myId && latest.players.filter(function (p) { return p.id === myId; })[0];
    return me ? me.team : null;
  }

  // Each frame carries every plane: pilots fly their own, controllers look any of them up.
  function onFrame(f) {
    if (!latest || latest.phase !== 'playing' || !myId) return;
    if (myTeam() === 'pilot') {
      var mine = f.planes.filter(function (p) { return p.p === myId; })[0] || null;
      Cockpit.update(mine, f.planes, latest.airport);
    } else {
      Tower.frame(f.planes);
    }
  }

  // A crash freezes the game: say what happened and send everyone's eyes to the TV.
  var TITLES = { midair: 'MID-AIR COLLISION', runway: 'RUNWAY COLLISION', ground: 'GROUND COLLISION' };
  var crashTimer = null;
  function onCrash(c) {
    var first = c.crashes[0];
    $('#crash-type').textContent = TITLES[first.type] || 'CRASH';
    $('#crash-text').textContent = c.crashes.map(function (x) { return x.text; }).join(' · ');
    var mine = c.crashes.some(function (x) { return x.pilots.indexOf(myId) >= 0; });
    $('#crash-you').textContent = mine ? 'That was you!' : '';
    $('#crash').className = 'crash-screen ' + first.type;
    $('#crash').hidden = false;
    var until = Date.now() + c.seconds * 1000;
    clearInterval(crashTimer);
    function tickDown() {
      var left = Math.ceil((until - Date.now()) / 1000);
      $('#crash-left').textContent = 'back in ' + Math.max(0, left);
      if (left <= 0) { clearInterval(crashTimer); $('#crash').hidden = true; }
    }
    tickDown();
    crashTimer = setInterval(tickDown, 250);
  }

  var conn = Game.connect('?key=' + encodeURIComponent(key), {
    state: function (s) {
      latest = s;
      render();
      if (s.phase === 'playing' && myTeam() === 'controller') Tower.update(s);
      if (!s.paused) $('#crash').hidden = true;
    },
    frame: onFrame,
    crash: onCrash,
    connection: function (up) { $('#offline').hidden = up; },
  });
  Cockpit.init(conn.send, key);
  render();
})();
