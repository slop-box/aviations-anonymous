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

  return {
    act: act, connect: connect, store: store, randomKey: randomKey, $: $,
    clock: clock, rad: rad, lerpHeading: lerpHeading,
  };
})();
