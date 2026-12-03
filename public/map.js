// Draws the airport from above: ground, runways, taxiways, terminal, gates and planes.
// Used by the TV for the whole airport, and later by controllers for a close-up around one plane.
// Plain ES5 for older TV browsers.
var AirportMap = (function () {
  'use strict';

  // ---------- sprites ----------

  // Sprites are trimmed to their visible pixels once loaded, so sizes below are the plane itself.
  var sprites = {};
  function loadSprite(name, url) {
    var img = new Image();
    img.onload = function () {
      var c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      var g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      var d = g.getImageData(0, 0, c.width, c.height).data;
      var x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
      for (var y = 0; y < c.height; y++) {
        for (var x = 0; x < c.width; x++) {
          if (d[(y * c.width + x) * 4 + 3] > 20) {
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
      }
      if (x1 < 0) return;
      var t = document.createElement('canvas');
      t.width = x1 - x0 + 1; t.height = y1 - y0 + 1;
      t.getContext('2d').drawImage(c, x0, y0, t.width, t.height, 0, 0, t.width, t.height);
      // A black copy for the plane's shadow on the ground.
      var s = document.createElement('canvas');
      s.width = t.width; s.height = t.height;
      var sg = s.getContext('2d');
      sg.drawImage(t, 0, 0);
      sg.globalCompositeOperation = 'source-in';
      sg.fillStyle = '#000';
      sg.fillRect(0, 0, s.width, s.height);
      sprites[name] = { img: t, shadow: s };
    };
    img.src = url;
  }
  loadSprite('light', '/assets/plane-light.png');
  loadSprite('medium', '/assets/plane-medium.png');
  loadSprite('heavy', '/assets/plane-heavy.png');
  loadSprite('terminal', '/assets/terminal.png');
  loadSprite('explosion', '/assets/explosion.png');

  // Wingspan on screen in pixels, for a map 1600 pixels wide. Bigger than true scale, so planes
  // read from the couch.
  var PLANE_SIZE = { light: 30, medium: 42, heavy: 54 };

  var COLORS = {
    grass: '#4f7d3a',
    asphalt: '#3b3f46',
    taxiway: '#5a5f68',
    marking: '#f3f3f0',
    taxiLine: '#f2c230',
    holding: '#c9d3e3',
    manual: '#ffffff',
    approach: '#ffb627',
    landed: '#3ddc97',
    rollout: '#3ddc97',
    taxi: '#c9d3e3',
    crashed: '#ff5d5d',
    ai: '#7cf3ff',       // planes nobody plays
  };

  // ---------- ground ----------

  // A pixel-art ground texture: grass with farm fields and tree clumps, 1 pixel per 8 metres,
  // drawn scaled up without smoothing. Seeded, so every screen draws the same land.
  function groundTexture(airport) {
    var W = Math.ceil(airport.w / 8), H = Math.ceil(airport.h / 8);
    var c = document.createElement('canvas');
    c.width = W; c.height = H;
    var g = c.getContext('2d');
    var seed = 7;
    function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    g.fillStyle = COLORS.grass;
    g.fillRect(0, 0, W, H);
    var fields = ['#5b8a40', '#46703a', '#6f8f3d', '#8c8a45', '#557f3f'];
    for (var i = 0; i < 90; i++) {
      g.fillStyle = fields[Math.floor(rnd() * fields.length)];
      var fw = 20 + rnd() * 70, fh = 15 + rnd() * 50;
      g.fillRect(Math.floor(rnd() * W), Math.floor(rnd() * H), Math.floor(fw), Math.floor(fh));
    }
    // Speckle so it doesn't look flat.
    for (i = 0; i < W * H * 0.05; i++) {
      g.fillStyle = rnd() < 0.5 ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.05)';
      g.fillRect(Math.floor(rnd() * W), Math.floor(rnd() * H), 1, 1);
    }
    // Tree clumps.
    for (i = 0; i < 160; i++) {
      var tx = Math.floor(rnd() * W), ty = Math.floor(rnd() * H), n = 3 + Math.floor(rnd() * 8);
      for (var j = 0; j < n; j++) {
        g.fillStyle = rnd() < 0.5 ? '#2f5a2a' : '#386b2f';
        g.fillRect(tx + Math.floor(rnd() * 6), ty + Math.floor(rnd() * 6), 2, 2);
      }
    }
    // Keep the airport area itself plain mown grass.
    g.fillStyle = '#5a8a42';
    var pad = 40;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    airport.runways.forEach(function (r) {
      minX = Math.min(minX, r.a.x, r.b.x); maxX = Math.max(maxX, r.a.x, r.b.x);
      minY = Math.min(minY, r.a.y, r.b.y); maxY = Math.max(maxY, r.a.y, r.b.y);
    });
    terminalsOf(airport).forEach(function (t) {
      minX = Math.min(minX, t.x); maxX = Math.max(maxX, t.x + t.w);
      minY = Math.min(minY, t.y); maxY = Math.max(maxY, t.y + t.h);
    });
    g.fillRect(Math.floor(minX / 8) - pad, Math.floor(minY / 8) - pad, Math.ceil((maxX - minX) / 8) + pad * 2, Math.ceil((maxY - minY) / 8) + pad * 2);
    return c;
  }

  function terminalsOf(airport) { return airport.terminals || [airport.terminal]; }

  // A gate's lead-in: from its taxiway to the stand (older data: straight up from the stand).
  function leadOf(gt) { return gt.lead || [gt.x, gt.y - 120]; }

  // ---------- drawing ----------

  function create(canvas) {
    var ctx = canvas.getContext('2d');
    var ground = null, groundFor = null;
    var trails = {}; // plane id -> [{x, y}], oldest first
    var crashedAt = {}; // plane id -> when this screen first saw it crash
    var lastTrail = 0;

    // view: { cx, cy, scale } = world point at the centre and pixels per metre.
    function toScreen(view, x, y) {
      return [canvas.width / 2 + (x - view.cx) * view.scale, canvas.height / 2 + (y - view.cy) * view.scale];
    }

    function line(view, pts, width, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (var i = 0; i < pts.length; i++) {
        var p = toScreen(view, pts[i][0], pts[i][1]);
        if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
      }
      ctx.stroke();
    }

    function sign(text, x, y, size, bg, fg) {
      ctx.font = 'bold ' + size + 'px system-ui, sans-serif';
      var w = ctx.measureText(text).width + size * 0.6;
      ctx.fillStyle = bg;
      ctx.fillRect(Math.round(x - w / 2), Math.round(y - size * 0.7), Math.round(w), Math.round(size * 1.4));
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y + 1);
    }

    function drawAirport(airport, view, ui) {
      if (groundFor !== airport.id) { ground = groundTexture(airport); groundFor = airport.id; }
      ctx.imageSmoothingEnabled = false;
      var tl = toScreen(view, 0, 0);
      ctx.fillStyle = COLORS.grass;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(ground, tl[0], tl[1], airport.w * view.scale, airport.h * view.scale);

      // Taxiways under the runways.
      airport.taxiways.forEach(function (t) { line(view, t.points, Math.max(4, t.width * view.scale * 1.6), COLORS.taxiway); });
      airport.taxiways.forEach(function (t) { line(view, t.points, Math.max(1, ui * 1.5), COLORS.taxiLine); });

      // Runways: asphalt, dashed centreline, threshold bars.
      airport.runways.forEach(function (r) {
        var w = Math.max(8, r.width * view.scale * 1.7);
        line(view, [[r.a.x, r.a.y], [r.b.x, r.b.y]], w, COLORS.asphalt);
        ctx.setLineDash([ui * 10, ui * 8]);
        line(view, [[r.a.x, r.a.y], [r.b.x, r.b.y]], Math.max(1, ui * 1.5), COLORS.marking);
        ctx.setLineDash([]);
      });
      // Closed runways: a big red X at each end and in the middle (airport.closed set by the page).
      airport.runways.forEach(function (r, i) {
        if (!airport.closed || !airport.closed[i]) return;
        [0.12, 0.5, 0.88].forEach(function (k) {
          var c = toScreen(view, r.a.x + (r.b.x - r.a.x) * k, r.a.y + (r.b.y - r.a.y) * k);
          var s = Math.max(6, r.width * view.scale * 2.2);
          ctx.strokeStyle = '#ff3b3b';
          ctx.lineWidth = Math.max(2, ui * 4);
          ctx.beginPath();
          ctx.moveTo(c[0] - s, c[1] - s); ctx.lineTo(c[0] + s, c[1] + s);
          ctx.moveTo(c[0] + s, c[1] - s); ctx.lineTo(c[0] - s, c[1] + s);
          ctx.stroke();
        });
      });
      airport.ends.forEach(function (e) {
        var h = Game.rad(e.heading), along = 40, side = 22;
        var sx = Math.cos(h), sy = Math.sin(h);   // across the runway
        var fx = Math.sin(h), fy = -Math.cos(h);  // along it, toward the far end
        var bx = e.x + fx * along, by = e.y + fy * along;
        line(view, [[bx - sx * side, by - sy * side], [bx + sx * side, by + sy * side]], ui * 5, COLORS.marking);
        // The runway's name, just off the end it's used from.
        var lab = toScreen(view, e.x - fx * 190, e.y - fy * 190);
        sign(e.name, lab[0], lab[1], ui * 22, 'rgba(10,16,28,0.85)', '#ffffff');
      });

      // Taxiway names.
      airport.taxiways.forEach(function (t) {
        var a = t.points[0], b = t.points[t.points.length - 1];
        var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        var p = toScreen(view, mx, my);
        var vertical = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]);
        sign(t.name, p[0] + (vertical ? ui * 16 : 0), p[1] + (vertical ? 0 : -ui * 12), ui * 11, '#111', COLORS.taxiLine);
      });

      // Terminals and gates.
      terminalsOf(airport).forEach(function (term) {
        var tp = toScreen(view, term.x, term.y);
        if (sprites.terminal) {
          ctx.drawImage(sprites.terminal.img, tp[0], tp[1], term.w * view.scale, term.h * view.scale);
        } else {
          ctx.fillStyle = '#9aa3b2';
          ctx.fillRect(tp[0], tp[1], term.w * view.scale, term.h * view.scale);
        }
      });
      airport.gates.forEach(function (gt) {
        var p = toScreen(view, gt.x, gt.y);
        var ld = leadOf(gt), dir = gt.y >= ld[1] ? 1 : -1; // which way the stand faces the terminal
        line(view, [[gt.x, gt.y - 70 * dir], [gt.x, gt.y + 50 * dir]], Math.max(1, ui * 1.2), COLORS.taxiLine);
        sign(gt.name, p[0], p[1] + ui * 14 * dir, ui * 10, '#f2c230', '#111');
      });
    }

    function drawPlanes(planes, view, ui, now) {
      // Trails: a dot every half second for the last few seconds of flight.
      if (now - lastTrail > 500) {
        lastTrail = now;
        var seen = {};
        planes.forEach(function (p) {
          seen[p.id] = true;
          var t = trails[p.id] || (trails[p.id] = []);
          t.push({ x: p.x, y: p.y });
          if (t.length > 10) t.shift();
        });
        for (var id in trails) if (!seen[id]) delete trails[id];
      }
      planes.forEach(function (p) {
        var t = trails[p.id];
        if (!t || p.a <= 0) return;
        for (var i = 0; i < t.length; i++) {
          var q = toScreen(view, t[i].x, t[i].y);
          ctx.fillStyle = 'rgba(255,255,255,' + (0.08 + 0.35 * (i / t.length)) + ')';
          ctx.fillRect(Math.round(q[0]) - ui, Math.round(q[1]) - ui, ui * 2, ui * 2);
        }
      });

      // Lowest planes first, so high ones are drawn on top.
      var sorted = planes.slice().sort(function (a, b) { return a.a - b.a; });
      sorted.forEach(function (p) {
        var s = toScreen(view, p.x, p.y);
        var spr = sprites[p.s] || sprites.medium;
        var size = PLANE_SIZE[p.s] * ui * (1 + Math.min(p.a, 9000) / 9000 * 0.35);
        var lift = Math.min(p.a, 9000) / 1000 * ui * 2.2; // shadow drifts further away when high
        if (spr) {
          var w = size, h = size * spr.img.height / spr.img.width;
          ctx.save();
          ctx.translate(s[0] + lift, s[1] + lift);
          ctx.rotate(Game.rad(p.h));
          ctx.globalAlpha = 0.3;
          ctx.drawImage(spr.shadow, -w / 2, -h / 2, w, h);
          ctx.restore();
          ctx.save();
          ctx.translate(s[0], s[1]);
          ctx.rotate(Game.rad(p.h));
          if (p.m === 'crashed') ctx.globalAlpha = 0.5;
          ctx.drawImage(spr.img, -w / 2, -h / 2, w, h);
          ctx.restore();
        }
        if (p.m === 'crashed' && sprites.explosion) {
          // The fireball pops out big, settles, then flickers until the wreck is cleared.
          if (!crashedAt[p.id]) crashedAt[p.id] = now;
          var age = (now - crashedAt[p.id]) / 1000;
          var pop = age < 0.35 ? 0.4 + age / 0.35 * 1.4 : 1.8 - Math.min(0.6, (age - 0.35) * 1.5);
          var boom = PLANE_SIZE[p.s] * ui * 1.6 * pop * (1 + 0.05 * Math.sin(now / 60));
          ctx.drawImage(sprites.explosion.img, s[0] - boom / 2, s[1] - boom / 2, boom, boom);
        }

        // Data block: flight number, altitude in hundreds of feet, and what it's doing.
        var color = p.m === 'crashed' ? COLORS.crashed : p.k === 'ai' ? COLORS.ai : COLORS[p.m] || '#fff';
        var lx = s[0] + size * 0.55, ly = s[1] - size * 0.55;
        // Altitude in hundreds of feet, three digits like real radar: 4,000 ft shows as 040.
        var h100 = Math.round(p.a / 100);
        var alt = p.a <= 0 ? '' : ' ' + (h100 < 10 ? '00' : h100 < 100 ? '0' : '') + h100;
        var status = p.m === 'crashed' ? 'CRASH'
          : p.k === 'ai' ? (p.m === 'final' ? 'AI ARR ' + p.r : p.m === 'around' ? 'AI GO-AROUND ' + p.r : p.m === 'takeoff' || p.m === 'climb' ? 'AI DEP ' + p.r : p.m === 'taxi' ? (p.hd ? 'AI HELD' : 'AI TAXI') : 'AI')
          : p.m === 'approach' ? 'RWY ' + p.r : p.m === 'rollout' ? 'LANDED' : p.m === 'taxi' && p.w === 'GRASS' ? 'ON GRASS' : p.m === 'taxi' && p.p ? 'TAXI ' + p.w : p.m === 'parked' ? 'PARKED' : p.m === 'taxi' ? 'TO GATE' : !p.p ? 'NO PILOT' : !p.g ? '' : 'GEAR DN';
        ctx.font = 'bold ' + (ui * 14) + 'px system-ui, sans-serif';
        ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
        var text = p.f + alt;
        var tw = Math.max(ctx.measureText(text).width, status ? ctx.measureText(status).width * 0.85 : 0);
        ctx.fillStyle = 'rgba(8,12,22,0.72)';
        ctx.fillRect(lx - ui * 3, ly - ui * 14, tw + ui * 6, status ? ui * 30 : ui * 18);
        // Teams mode: a stripe in the plane's crew colour.
        if (p.cr) {
          ctx.fillStyle = p.cr === 'red' ? '#ff5d6c' : '#5da8ff';
          ctx.fillRect(lx - ui * 7, ly - ui * 14, ui * 4, status ? ui * 30 : ui * 18);
        }
        ctx.fillStyle = color;
        ctx.fillText(text, lx, ly);
        if (status) {
          ctx.font = 'bold ' + (ui * 11) + 'px system-ui, sans-serif';
          ctx.fillText(status, lx, ly + ui * 13);
        }
      });
    }

    // Draws everything. view defaults to the whole airport, fitted to the canvas.
    // opts: { ui: label scale, highlight: plane id to ring }.
    function draw(airport, planes, view, opts) {
      opts = opts || {};
      if (!view) {
        var scale = Math.min(canvas.width / airport.w, canvas.height / airport.h);
        view = { cx: airport.w / 2, cy: airport.h / 2, scale: scale };
      }
      var ui = opts.ui || canvas.width / 1600; // label and icon scale
      drawAirport(airport, view, ui);
      drawPlanes(planes || [], view, ui, Date.now());
      if (opts.highlight) {
        var hp = (planes || []).filter(function (p) { return p.id === opts.highlight; })[0];
        if (hp) {
          var c = toScreen(view, hp.x, hp.y);
          ctx.strokeStyle = '#ffd166';
          ctx.lineWidth = Math.max(2, ui * 3);
          ctx.beginPath();
          ctx.arc(c[0], c[1], ui * 40, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    return { draw: draw };
  }

  // Smooth movement between the server's frames (20 a second): blends the last two frames by
  // how long ago the newest arrived.
  function interpolator() {
    var prev = null, cur = null, curAt = 0;
    return {
      push: function (planes) { prev = cur; cur = planes; curAt = Date.now(); },
      planes: function () {
        if (!cur) return [];
        var t = Math.min(1, (Date.now() - curAt) / 50);
        if (!prev) return cur;
        var byId = {};
        prev.forEach(function (p) { byId[p.id] = p; });
        return cur.map(function (p) {
          var q = byId[p.id];
          if (!q) return p;
          var o = {};
          for (var k in p) o[k] = p[k];
          o.x = q.x + (p.x - q.x) * t;
          o.y = q.y + (p.y - q.y) * t;
          o.h = Game.lerpHeading(q.h, p.h, t);
          o.a = q.a + (p.a - q.a) * t;
          return o;
        });
      },
    };
  }

  return { create: create, interpolator: interpolator, groundTexture: groundTexture, COLORS: COLORS };
})();
