// Shared by the phone and TV pages. Plain ES2017 (no optional chaining or `??`) so older TV
// browsers like LG webOS 6 can run it.
var Game = (function () {
  'use strict';

  // Send an action to the server. Resolves with the server's reply; rejects with its error message.
  function act(type, data) {
    return fetch('/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ type: type }, data || {})),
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
  // Returns { send(obj) }, which quietly drops messages while disconnected.
  function connect(query, handlers) {
    var sock = null;
    var retry = 500;
    function open() {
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
      };
      sock.onclose = function () {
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
        if (sock && sock.readyState === 1) sock.send(JSON.stringify(obj));
      },
    };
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
    act: act, connect: connect, store: store, randomKey: randomKey, $: $,
    clock: clock, rad: rad, lerpHeading: lerpHeading, timeLeft: timeLeft, lengthPicker: lengthPicker, fillStats: fillStats,
    signed: signed, airportPicker: airportPicker,
  };
})();
