// Phone page: join with a name, pick pilot or controller, then play.
(function () {
  'use strict';
  var $ = Game.$;

  // The key identifies this phone across reloads and reconnects. Keep it secret: it's the player.
  var key = Game.store.get('key');
  if (!key) { key = Game.randomKey(); Game.store.set('key', key); }
  var myId = null;
  var latest = null;

  function clock(sec) {
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function render() {
    var s = latest;
    var me = s && myId && s.players.filter(function (p) { return p.id === myId; })[0];
    var inLobby = !!me && (s.phase === 'lobby' || !me.team);
    $('#join').hidden = !!me;
    $('#lobby').hidden = !inLobby;
    $('#playing').hidden = !me || inLobby;
    if (!me) return;

    if (inLobby) {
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
    $('#clock').textContent = clock(s.elapsed);
    $('#role-pilot').hidden = me.team !== 'pilot';
    $('#role-controller').hidden = me.team !== 'controller';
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

  Game.listen('?key=' + encodeURIComponent(key), function (s) { latest = s; render(); }, function (up) {
    $('#offline').hidden = up;
  });
  render();
})();
