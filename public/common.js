// Shared by the phone and TV pages. Plain ES2017 (no optional chaining or `??`) so older TV
// browsers like LG webOS 6 can run it.
var Game = (function () {
  'use strict';

  // The room this page is in (a 4-letter code), set by the page once it's in one. Every action
  // carries it, so the rest of the code never has to.
  var currentRoom = null;
  function setRoom(code) { currentRoom = code || null; }

  // Send an action to the server. Resolves with the server's reply; rejects with its error message.
  function act(type, data) {
    return fetch('/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ type: type, room: currentRoom }, data || {})),
    })
      .then(function (r) { return r.json(); })
      .then(function (out) { if (!out.ok) throw new Error(out.error || 'Something went wrong'); return out; });
  }

  // Live updates over a WebSocket. Reconnects by itself after a dropped connection or a locked
  // phone, and the server sends the full state again on every connect.
  //   handlers.state(s)      lobby and session state, on every change
  //   handlers.frame(f)      plane positions, 20 times a second during a session
  //   handlers.crash(c)      a crash: the game is paused for a slow-motion replay
  //   handlers.connection(up)
  //   handlers.gone({ message }) the room closed: this stops reconnecting
  // Returns { send(obj), close() }; send quietly drops messages while disconnected.
  function connect(query, handlers) {
    var sock = null;
    var retry = 500;
    var stopped = false;
    function open() {
      if (stopped) return;
      var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws' + (query || '');
      sock = new WebSocket(url);
      sock.onopen = function () {
        retry = 500;
        if (handlers.connection) handlers.connection(true);
      };
      sock.onmessage = function (e) {
        var m;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === 'state' && handlers.state) handlers.state(m);
        else if (m.t === 'frame' && handlers.frame) handlers.frame(m);
        else if (m.t === 'crash' && handlers.crash) handlers.crash(m);
        else if (m.t === 'touchdown' && handlers.touchdown) handlers.touchdown(m);
        else if (m.t === 'event' && handlers.event) handlers.event(m);
        else if (m.t === 'best' && handlers.best) handlers.best(m);
        else if (m.t === 'gone') {
          stopped = true;
          if (handlers.connection) handlers.connection(true); // not "reconnecting": it's over
          if (handlers.gone) handlers.gone(m);
        }
      };
      sock.onclose = function () {
        if (stopped) return;
        if (handlers.connection) handlers.connection(false);
        setTimeout(open, retry);
        retry = Math.min(retry * 2, 4000);
      };
    }
    open();
    // A phone waking from sleep may hold a dead socket for a while; reconnect straight away.
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && sock && sock.readyState > 1) { retry = 0; }
    });
    return {
      send: function (obj) {
        if (!stopped && sock && sock.readyState === 1) sock.send(JSON.stringify(obj));
      },
      close: function () {
        stopped = true;
        if (sock) sock.close();
      },
    };
  }

  // Room codes are 4 letters. Anything else (typos, an old link) counts as no code.
  function cleanCode(c) {
    c = String(c || '').trim().toUpperCase();
    return /^[A-Z]{4}$/.test(c) ? c : '';
  }

  // ?room=ABCD from the page address (the TV's QR code links to /?room=ABCD).
  function roomFromUrl() {
    var m = /[?&]room=([^&#]*)/.exec(location.search);
    return m ? cleanCode(decodeURIComponent(m[1])) : '';
  }

  // ?new=1: Slop Box's "Start New Room" button. The TV opens a fresh room straight away.
  function wantsNewRoom() { return /[?&]new=1(&|$)/.test(location.search); }

  // Drop ?<name>= from the address bar, so a reload doesn't repeat it (go back to a closed room, or
  // open yet another new one).
  function clearFromUrl(name) {
    if (!new RegExp('[?&]' + name + '=').test(location.search)) return;
    var rest = location.search.slice(1).split('&').filter(function (p) { return p && p.indexOf(name + '=') !== 0; }).join('&');
    try { history.replaceState(history.state, '', location.pathname + (rest ? '?' + rest : '')); } catch (e) { /* fine */ }
  }

  // The Slop Box page, where "Leave room" goes. The game lives at <id>.<domain>, so that's <domain>.
  // Running on its own (localhost, or an IP address on the home network) there's no Slop Box page,
  // so it's this game's own start page instead.
  function hubUrl() {
    var host = location.hostname;
    if (host.indexOf('.') < 0 || /^[\d.]+$/.test(host) || host.indexOf(':') >= 0) return '/';
    return location.protocol + '//' + host.replace(/^[^.]+\./, '') + (location.port ? ':' + location.port : '') + '/';
  }

  // localStorage can be missing or throw (private mode, some TV browsers), so never rely on it.
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* fine */ } },
  };

  function randomKey() {
    var bytes = new Uint8Array(16);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  function $(sel) { return document.querySelector(sel); }

  function clock(sec) {
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  // Angles: compass degrees (0 north, clockwise) to canvas radians, and the shortest blend
  // between two headings for smooth drawing between frames.
  function rad(deg) { return (deg * Math.PI) / 180; }
  function lerpHeading(a, b, t) {
    var d = ((b - a + 540) % 360) - 180;
    return (a + d * t + 360) % 360;
  }

  // The session clock counts down: time left, never below zero.
  function timeLeft(s) { return clock(Math.max(0, (s.length || 0) - (s.elapsed || 0))); }

  // The 20 / 30 minute buttons in a lobby: highlights the chosen one and sends the host's pick.
  function lengthPicker(onError) {
    var btns = document.querySelectorAll('.len-btn');
    Array.prototype.forEach.call(btns, function (b) {
      b.addEventListener('click', function () {
        act('length', { minutes: Number(b.getAttribute('data-minutes')) }).catch(onError || function () {});
      });
    });
    return function (minutes) {
      Array.prototype.forEach.call(btns, function (b) {
        b.className = 'len-btn' + (Number(b.getAttribute('data-minutes')) === minutes ? ' chosen' : '');
      });
    };
  }

  // A score with its sign, like +250 or -40.
  function signed(n) { return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n); }

  // The airport buttons in a lobby, built from the server's list. Returns a function that
  // shows the current choice.
  function airportPicker(onError) {
    var box = document.getElementById('airport-pick');
    var built = '';
    return function (list, chosen) {
      list = list || [];
      var key = list.map(function (a) { return a.id; }).join();
      if (key !== built) {
        built = key;
        box.textContent = '';
        list.forEach(function (a) {
          var b = document.createElement('button');
          b.type = 'button';
          b.setAttribute('data-id', a.id);
          var n = document.createElement('b'); n.textContent = a.name;
          var d = document.createElement('span'); d.textContent = a.blurb;
          b.appendChild(n); b.appendChild(d);
          b.addEventListener('click', function () { act('airport', { id: a.id }).catch(onError || function () {}); });
          box.appendChild(b);
        });
      }
      Array.prototype.forEach.call(box.children, function (b) {
        b.className = 'ap-btn' + (b.getAttribute('data-id') === chosen ? ' chosen' : '');
      });
    };
  }

  // The game modes, and the lobby's buttons for them (TV and phones). Returns a function that shows
  // the current choice.
  var MODES = {
    coop: ['Co-op', 'Everyone together'],
    teams: ['Teams', 'Red vs Blue, one airport'],
    race: ['Race', 'Red vs Blue, an airport each'],
  };
  var CREWS = { red: 'Red', blue: 'Blue' };
  function modePicker(onError) {
    var box = document.getElementById('mode-pick');
    var built = '';
    return function (list, chosen) {
      list = list || [];
      if (list.join() !== built) {
        built = list.join();
        box.textContent = '';
        list.forEach(function (m) {
          var b = document.createElement('button');
          b.type = 'button';
          b.setAttribute('data-mode', m);
          var n = document.createElement('b'); n.textContent = MODES[m][0];
          var d = document.createElement('span'); d.textContent = MODES[m][1];
          b.appendChild(n); b.appendChild(d);
          b.addEventListener('click', function () { act('mode', { mode: m }).catch(onError || function () {}); });
          box.appendChild(b);
        });
      }
      Array.prototype.forEach.call(box.children, function (b) {
        b.className = 'mode-btn' + (b.getAttribute('data-mode') === chosen ? ' chosen' : '');
      });
    };
  }

  // The end screen's numbers, as rows of big figures.
  function fillStats(el, st) {
    el.textContent = '';
    if (!st) return;
    [
      [st.parked, 'flights parked'], [st.landings, 'landings'], [st.greased, 'greased'],
      [st.crashes.length, st.crashes.length === 1 ? 'crash' : 'crashes'], [st.nearMisses, 'near-misses'],
      [st.lateLandings, 'landed late'], [st.wrongGates, 'wrong gates'], [st.towed, 'towed away'],
    ].forEach(function (r) {
      var d = document.createElement('div');
      d.className = 'stat';
      var n = document.createElement('b');
      n.textContent = r[0];
      var l = document.createElement('span');
      l.textContent = r[1];
      d.appendChild(n);
      d.appendChild(l);
      el.appendChild(d);
    });
  }

  return {
    act: act, setRoom: setRoom, connect: connect, store: store, randomKey: randomKey, $: $,
    cleanCode: cleanCode, roomFromUrl: roomFromUrl, wantsNewRoom: wantsNewRoom, clearFromUrl: clearFromUrl, hubUrl: hubUrl,
    clock: clock, rad: rad, lerpHeading: lerpHeading, timeLeft: timeLeft, lengthPicker: lengthPicker, fillStats: fillStats,
    signed: signed, airportPicker: airportPicker, modePicker: modePicker, MODES: MODES, CREWS: CREWS,
  };
})();
