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
      if (myCrash && mine && !latest.paused) { myCrash = false; clearInterval(crashTimer); $('#crash').hidden = true; }
      Cockpit.update(mine, f.planes, latest.airport);
    } else {
      Tower.frame(f.planes);
    }
  }

  // A crash freezes the game: say what happened and send everyone's eyes to the TV.
  var TITLES = { midair: 'MID-AIR COLLISION', runway: 'RUNWAY COLLISION', ground: 'GROUND COLLISION' };
  // A pilot who crashed sees "YOU CRASHED INTO ..." until their next plane arrives (the server
  // waits a few seconds after the replay before handing one over).
  var crashTimer = null;
  var myCrash = false;
  function onCrash(c) {
    var first = c.crashes[0];
    var mine = c.crashes.filter(function (x) { return x.you && x.you[myId]; })[0];
    myCrash = !!mine;
    $('#crash-type').textContent = mine ? 'YOU CRASHED' : TITLES[first.type] || 'CRASH';
    $('#crash-you').textContent = mine ? mine.you[myId] : '';
    $('#crash-text').textContent = mine ? TITLES[mine.type] : c.crashes.map(function (x) { return x.text; }).join(' · ');
    $('#crash').className = 'crash-screen ' + first.type + (mine ? ' mine' : '');
    $('#crash').hidden = false;
    var until = Date.now() + c.seconds * 1000;
    clearInterval(crashTimer);
    function tickDown() {
      var left = Math.ceil((until - Date.now()) / 1000);
      if (left > 0) $('#crash-left').textContent = 'Watch the TV · back in ' + left;
      else if (myCrash) $('#crash-left').textContent = 'A new plane is on its way…';
      else { clearInterval(crashTimer); $('#crash').hidden = true; }
    }
    tickDown();
    crashTimer = setInterval(tickDown, 250);
  }

  var conn = Game.connect('?key=' + encodeURIComponent(key), {
    state: function (s) {
      latest = s;
      render();
      if (s.phase === 'playing' && myTeam() === 'controller') Tower.update(s);
      if (!s.paused && !myCrash) $('#crash').hidden = true;
    },
    frame: onFrame,
    crash: onCrash,
    touchdown: function (td) { if (td.pilot === myId) Cockpit.touchdown(td); },
    connection: function (up) { $('#offline').hidden = up; },
  });
  Cockpit.init(conn.send, key);
  render();
})();
