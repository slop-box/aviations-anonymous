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
    var over = !!me && s.phase === 'over';
    var inLobby = !!me && !over && (s.phase === 'lobby' || !me.team);
    $('#join').hidden = !!me;
    $('#lobby').hidden = !inLobby;
    $('#over').hidden = !over;
    $('#playing').hidden = !me || inLobby || over;
    if (!me) return;
    if (over) {
      document.body.classList.remove('flying');
      renderOver(s, me);
      return;
    }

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
      document.querySelector('#lobby .length-pick').hidden = !lobby;
      $('#airport-pick').hidden = !lobby;
      showLength(s.minutes);
      showAirport(s.airports, s.airportId);
      return;
    }

    // The first time you play a role on this phone, the how-to comes up by itself.
    // (Remembered in memory too: without storage, as in private browsing, it would come back every update.)
    if (me.team && !howtoSeen[me.team] && !Game.store.get('howto-' + me.team)) {
      howtoSeen[me.team] = true;
      Game.store.set('howto-' + me.team, '1');
      showHowto(me.team);
    }
    $('#play-me').textContent = me.name;
    $('#clock').textContent = Game.timeLeft(s) + ' left';
    $('#role-pilot').hidden = me.team !== 'pilot';
    $('#role-controller').hidden = me.team !== 'controller';
    if (me.team !== 'pilot') document.body.classList.remove('flying');
  }

  // ---------- end screen: your score, and commending 2 others ----------

  var myCommends = null; // what this phone last sent, so taps feel instant
  function renderOver(s, me) {
    Game.fillStats($('#over-stats'), s.stats);
    var sc = s.scores || { players: [], team: 0 };
    var mine = sc.players.filter(function (p) { return p.id === myId; })[0];
    $('#my-score').textContent = mine ? mine.score : 0;
    $('#my-team-total').textContent = sc.team;
    var tb = $('#breakdown');
    tb.textContent = '';
    if (mine && s.points) {
      Object.keys(s.points.values).forEach(function (k) {
        var n = mine.counts[k];
        if (!n) return;
        var tr = document.createElement('tr');
        [s.points.labels[k], '× ' + n, Game.signed(n * s.points.values[k])].forEach(function (v, i) {
          var td = document.createElement('td');
          td.textContent = v;
          if (i === 2) td.className = n * s.points.values[k] < 0 ? 'neg' : 'pos';
          tr.appendChild(td);
        });
        tb.appendChild(tr);
      });
    }
    if (!tb.children.length) {
      var tr = document.createElement('tr');
      var td = document.createElement('td');
      td.textContent = me.team ? 'Nothing scored this time.' : 'You joined too late to score.';
      tr.appendChild(td);
      tb.appendChild(tr);
    }
    // Commending: tap up to 2 of the other players.
    var chosen = myCommends || ((s.commends && s.commends[myId]) || []);
    var list = $('#commend-list');
    list.textContent = '';
    var canCommend = !!me.team;
    $('.commend-h').hidden = !canCommend;
    sc.players.forEach(function (p) {
      if (p.id === myId || !canCommend) return;
      var b = document.createElement('button');
      b.type = 'button';
      var on = chosen.indexOf(p.id) >= 0;
      b.className = 'commend ' + p.team + (on ? ' chosen' : '');
      b.textContent = (on ? '★ ' : '☆ ') + p.name;
      b.addEventListener('click', function () { toggleCommend(p.id, chosen); });
      list.appendChild(b);
    });
  }

  function toggleCommend(id, chosen) {
    var next = chosen.indexOf(id) >= 0 ? chosen.filter(function (x) { return x !== id; }) : chosen.concat([id]);
    if (next.length > 2) next = next.slice(1); // a third tap swaps out the oldest pick
    myCommends = next;
    $('#commend-error').textContent = '';
    render();
    Game.act('commend', { key: key, ids: next }).catch(function (err) {
      myCommends = null;
      $('#commend-error').textContent = err.message;
      render();
    });
  }

  // ---------- how to play ----------

  var howtoSeen = {};
  function showHowto(which) {
    var team = which === 'any' ? myTeam() : which;
    $('#howto-any').hidden = which !== 'any';
    $('#howto-pilot').hidden = !(which === 'pilot' || (which === 'any' && team !== 'controller'));
    $('#howto-controller').hidden = !(which === 'controller' || (which === 'any' && team !== 'pilot'));
    $('#howto').hidden = false;
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-howto]'), function (b) {
    b.addEventListener('click', function () { showHowto(b.getAttribute('data-howto')); });
  });
  $('#howto-ok').addEventListener('click', function () { $('#howto').hidden = true; });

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

  var showLength = Game.lengthPicker(showError);
  var showAirport = Game.airportPicker(showError);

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
    if (mine) { Sound.boom(); if (navigator.vibrate) navigator.vibrate([300, 100, 300]); }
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
      if (s.phase !== 'over') myCommends = null;
      latest = s;
      render();
      if (s.phase === 'playing' && myTeam() === 'controller') Tower.update(s, myId);
      if (!s.paused && !myCrash) $('#crash').hidden = true;
    },
    frame: onFrame,
    crash: onCrash,
    touchdown: function (td) { if (td.pilot === myId) Cockpit.touchdown(td); },
    event: function (e) {
      if (e.type === 'nearMiss') { if (e.pilots.indexOf(myId) >= 0) Cockpit.event(e, myId); }
      else if (e.pilot === myId) Cockpit.event(e);
    },
    connection: function (up) { $('#offline').hidden = up; },
  });
  Cockpit.init(conn.send, key);
  Tower.key = key;
  render();
})();
