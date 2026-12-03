// Phone page: join a room with its code and a name, pick pilot or controller, then play.
(function () {
  'use strict';
  var $ = Game.$;

  // The key identifies this phone across reloads and reconnects. Keep it secret: it's the player.
  var key = Game.store.get('key');
  if (!key) { key = Game.randomKey(); Game.store.set('key', key); }
  var myId = null;
  var latest = null;
  var room = null;  // code of the room this phone is in
  var conn = null;  // its live-update connection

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
    Array.prototype.forEach.call(document.querySelectorAll('.room-label'), function (el) { el.textContent = s.room; });
    if (over) {
      document.body.classList.remove('flying');
      renderOver(s, me);
      return;
    }

    if (inLobby) {
      document.body.classList.remove('flying');
      $('#me').textContent = me.name;
      var crews = s.mode !== 'coop';
      $('#lobby-note').textContent = s.phase === 'lobby' ? (crews ? 'pick your crew and role' : 'pick your role') : 'a session is on: pick ' + (crews && !me.crew ? 'a crew and ' : '') + 'a role to jump in';
      $('#crew-pick').hidden = !crews;
      ['red', 'blue'].forEach(function (c) {
        $('#pick-' + c).className = 'crew-btn ' + c + (me.crew === c ? ' chosen' : '');
      });
      ['pilot', 'controller'].forEach(function (team) {
        // In teams and race, the counts are for your own crew.
        var n = s.players.filter(function (p) { return p.team === team && p.connected && (!crews || p.crew === me.crew); }).length;
        $('#count-' + team).textContent = n + (n === 1 ? ' player' : ' players') + (crews && me.crew ? ' in ' + Game.CREWS[me.crew] : '');
        $('#pick-' + team).className = 'team-card ' + team + (me.team === team ? ' chosen' : '');
      });
      $('#mode-pick').hidden = s.phase !== 'lobby';
      showMode(s.modes, s.mode);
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
    // Teams and race: your crew's total, against the other crew's.
    var cr = s.mode !== 'coop' && sc.crews && me.crew;
    $('#my-team-total').textContent = cr
      ? Game.CREWS[me.crew] + ' ' + (sc.crews[me.crew] || 0) + ' vs ' + (me.crew === 'red' ? 'Blue ' + (sc.crews.blue || 0) : 'Red ' + (sc.crews.red || 0))
      : sc.team;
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

  // ---------- rooms ----------

  function enter(code, name) {
    return Game.act('join', { room: code, key: key, name: name }).then(function (out) {
      myId = out.id;
      room = code;
      Game.setRoom(code);
      Game.store.set('room', code);
      Game.store.set('name', name);
      if (conn) conn.close();
      latest = null;
      conn = Game.connect('?room=' + code + '&key=' + encodeURIComponent(key), handlers);
      render();
    });
  }

  // The room closed (its TV left). Back to the join screen, keeping the name.
  function left(info) {
    if (conn) conn.close();
    room = myId = latest = conn = null;
    Game.setRoom(null);
    Game.store.set('room', '');
    Game.clearFromUrl('room');
    document.body.classList.remove('flying');
    $('#crash').hidden = $('#howto').hidden = true;
    $('#code').value = '';
    showCodeBox();
    $('#join-error').textContent = (info && info.message ? info.message + ' ' : '') + 'Enter a new room code to play again.';
    render();
  }

  // Leave room: out of this room, and back to the Slop Box page.
  Array.prototype.forEach.call(document.querySelectorAll('.leave-btn'), function (b) {
    b.addEventListener('click', function () {
      var go = function () {
        Game.store.set('room', '');
        var hub = Game.hubUrl();
        if (hub === '/') left(); else location.href = hub;
      };
      if (conn) conn.close();
      Game.act('leave', { key: key }).then(go, go);
    });
  });

  $('#code').addEventListener('input', function () {
    var v = this.value.toUpperCase().replace(/[^A-Z]/g, '');
    if (v !== this.value) this.value = v;
  });

  // A code from a link (the TV's QR code, or Slop Box's Join Room) needs no typing: the code box
  // steps aside for "Joining room ABCD", and only the name is asked for.
  function showCodeFromLink(code) {
    $('#code').value = code;
    $('#link-code').textContent = code;
    $('#room-from-link').hidden = false;
    $('#code-label').hidden = $('#code').hidden = true;
  }
  function showCodeBox() {
    $('#room-from-link').hidden = true;
    $('#code-label').hidden = $('#code').hidden = false;
  }
  $('#other-room').addEventListener('click', function () {
    $('#code').value = '';
    showCodeBox();
    $('#code').focus();
  });

  function showError(err) { $('#lobby-error').textContent = err.message; }

  $('#join-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = Game.cleanCode($('#code').value);
    if (!code) { $('#join-error').textContent = 'Enter the 4-letter room code from the TV'; return; }
    $('#join-error').textContent = '';
    enter(code, $('#name').value).catch(function (err) { $('#join-error').textContent = err.message; });
  });

  ['pilot', 'controller'].forEach(function (team) {
    $('#pick-' + team).addEventListener('click', function () {
      $('#lobby-error').textContent = '';
      Game.act('team', { key: key, team: team }).catch(showError);
    });
  });

  var showLength = Game.lengthPicker(showError);
  var showAirport = Game.airportPicker(showError);
  var showMode = Game.modePicker(showError);
  ['red', 'blue'].forEach(function (crew) {
    $('#pick-' + crew).addEventListener('click', function () {
      $('#lobby-error').textContent = '';
      Game.act('crew', { key: key, crew: crew }).catch(showError);
    });
  });

  $('#start').addEventListener('click', function () {
    $('#lobby-error').textContent = '';
    Game.act('start', { key: key }).catch(showError);
  });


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

  // A pinned flight parked: its pilot and controller swap roles. The next state message moves this
  // phone to its new screen; the banner says why.
  var swapTimer = null;
  function showSwap(e) {
    var nowController = e.pilot === myId;
    var b = $('#swap-banner');
    b.textContent = nowController ? 'PARKED! YOU\'RE A CONTROLLER NOW' : 'YOUR FLIGHT IS HOME! YOU\'RE A PILOT NOW';
    var sub = document.createElement('span');
    sub.textContent = nowController ? e.controllerName + ' takes the next plane. Pin a flight and bring it home.' : e.pilotName + ' takes over the tower. A plane is on its way.';
    b.appendChild(sub);
    b.hidden = false;
    if (navigator.vibrate) navigator.vibrate([100, 60, 100]);
    Sound.chime();
    clearTimeout(swapTimer);
    swapTimer = setTimeout(function () { b.hidden = true; }, 4000);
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

  var handlers = {
    state: function (s) {
      if (!room || s.room !== room) return; // a late message from a room this phone just left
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
      if (e.type === 'swap') { if (e.pilot === myId || e.controller === myId) showSwap(e); return; }
      if (e.type === 'nearMiss') { if (e.pilots.indexOf(myId) >= 0) Cockpit.event(e, myId); }
      else if (e.pilot === myId) Cockpit.event(e);
    },
    connection: function (up) { $('#offline').hidden = up; },
    gone: left,
  };
  Cockpit.init(function (obj) { if (conn) conn.send(obj); }, key);
  Tower.key = key;

  // The code comes from the link (?room=), or else the room this phone was in last. A phone that
  // knows its name joins straight away; without a name it waits on the name box.
  var urlCode = Game.roomFromUrl();
  var savedCode = Game.cleanCode(Game.store.get('room'));
  var savedName = Game.store.get('name') || '';
  $('#code').value = urlCode || savedCode;
  $('#name').value = savedName;
  if (urlCode) showCodeFromLink(urlCode);
  var autoCode = urlCode || savedCode;
  if (savedName && autoCode) {
    enter(autoCode, savedName).catch(function (err) {
      Game.store.set('room', '');
      $('#code').value = '';
      showCodeBox();
      if (urlCode) $('#join-error').textContent = err.message; // a link to a room that has closed
      render();
    });
  } else if (urlCode) {
    $('#name').focus();
  }
  render();
})();
