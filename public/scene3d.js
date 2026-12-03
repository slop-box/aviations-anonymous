// The 3D airport, drawn with three.js at a low resolution and scaled up for a pixel look.
// Used by the pilot's windshield and the TV's crash replays. Plain ES5 for older TV browsers.
//
// World to three.js: x (east) stays x, altitude in feet becomes y in metres, y (south) becomes z.
// A plane heading h faces (sin h, 0, -cos h). Models come from Blender (art/build_models.py) with
// X right, Y forward, Z up, and are turned to face -z.
var Scene3D = (function () {
  'use strict';
  var FT = 0.3048;
  var MODEL_NAMES = ['plane_light', 'plane_medium', 'plane_heavy', 'tower', 'hangar', 'tree', 'windsock'];
  var PLANE_SCALE = 1.6; // planes drawn a bit bigger than life so they read on a small screen
  var SKY = 0x8fc4ea;

  // Models load once and are shared by every scene.
  var geometries = {};
  var loading = null;
  function loadModels() {
    if (loading) return loading;
    loading = Promise.all(MODEL_NAMES.map(function (name) {
      return fetch('/models/' + name + '.json').then(function (r) { return r.json(); }).then(function (m) {
        var pos = new Float32Array(m.positions.length);
        for (var i = 0; i < m.positions.length; i += 3) {
          pos[i] = m.positions[i];           // Blender X -> x
          pos[i + 1] = m.positions[i + 2];   // Blender Z (up) -> y
          pos[i + 2] = -m.positions[i + 1];  // Blender Y (forward) -> -z
        }
        var g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(m.colors), 3));
        g.computeVertexNormals(); // one normal per face, since no vertices are shared: flat shading
        geometries[name] = g;
      });
    }));
    return loading;
  }

  // ---------- the ground ----------

  // The airport painted onto one texture at 2 metres a pixel: farmland, runways with their
  // markings and numbers, taxiways with yellow lines, the apron and gate stands.
  function groundTexture(airport) {
    // 2 metres a pixel, coarser for big airports so the texture stays under 4096 pixels (phones).
    var M = Math.max(2, Math.ceil(Math.max(airport.w, airport.h) / 4000));
    var c = document.createElement('canvas');
    c.width = Math.ceil(airport.w / M); c.height = Math.ceil(airport.h / M);
    var g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(AirportMap.groundTexture(airport), 0, 0, c.width, c.height);
    function line(pts, w, color) {
      g.strokeStyle = color; g.lineWidth = w / M; g.lineCap = 'square';
      g.beginPath();
      pts.forEach(function (p, i) { if (i) g.lineTo(p[0] / M, p[1] / M); else g.moveTo(p[0] / M, p[1] / M); });
      g.stroke();
    }
    // Aprons in front of the terminals.
    g.fillStyle = '#8d9096';
    (airport.aprons || []).forEach(function (a) { g.fillRect(a.x / M, a.y / M, a.w / M, a.h / M); });
    airport.taxiways.forEach(function (tw) { line(tw.points, tw.width * 1.4, '#62666e'); });
    // Centrelines a bit wider than real, so the pilot can follow them at the low resolution.
    airport.taxiways.forEach(function (tw) { line(tw.points, 3, '#f2c230'); });
    airport.gates.forEach(function (gt) {
      var ld = gt.lead, dir = gt.y >= ld[1] ? 1 : -1;
      line([ld, [gt.x, gt.y + 20 * dir]], 3, '#f2c230');
    });
    airport.runways.forEach(function (r) {
      line([[r.a.x, r.a.y], [r.b.x, r.b.y]], r.width, '#3a3d44');
      g.setLineDash([30 / M, 20 / M]);
      line([[r.a.x, r.a.y], [r.b.x, r.b.y]], 1.5, '#f0f0ea');
      g.setLineDash([]);
    });
    // Threshold "piano keys" and the runway number, upright for a pilot landing on that end.
    airport.ends.forEach(function (e) {
      var rw = airport.runways.filter(function (r) {
        return (r.a.x === e.x && r.a.y === e.y) || (r.b.x === e.x && r.b.y === e.y);
      })[0];
      var width = rw ? rw.width : 45;
      g.save();
      g.translate(e.x / M, e.y / M);
      g.rotate(Game.rad(e.heading));
      g.fillStyle = '#f0f0ea';
      for (var k = -3; k <= 3; k++) g.fillRect((k * width / 8 - 1.5) / M, -26 / M, 3 / M, 22 / M);
      g.font = 'bold ' + Math.round(22 / M) + 'px monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(e.name, 0, -50 / M);
      g.restore();
    });
    var tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function create(canvas, opts) {
    opts = opts || {};
    var pixelHeight = opts.pixelHeight || 200; // the scene's real height in pixels before scaling up
    // Anti-aliasing at the low resolution stops thin, distant things (trees, hangar roofs, runway
    // edges) flickering on and off as the camera moves; the upscale still gives chunky pixels.
    // A logarithmic depth buffer stops faces that nearly touch (the ground layers, the terminal's
    // glass band) fighting over which is in front, which showed as flashing at a distance.
    var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, logarithmicDepthBuffer: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(1);
    var scene = new THREE.Scene();
    scene.background = new THREE.Color(SKY);
    scene.fog = new THREE.Fog(SKY, 3000, 11000);
    var camera = new THREE.PerspectiveCamera(opts.fov || 60, 16 / 9, 2, 20000);
    scene.add(new THREE.HemisphereLight(0xdff2ff, 0x4f6b3a, 1.6));
    var sun = new THREE.DirectionalLight(0xfff4dd, 1.6);
    sun.position.set(-0.4, 1, 0.3);
    scene.add(sun);

    var material = new THREE.MeshLambertMaterial({ vertexColors: true });
    var world = null, worldFor = null;
    var planeMeshes = {}; // id -> mesh

    // Builds the airport: ground, buildings, trees and a windsock.
    function buildWorld(airport) {
      if (world) scene.remove(world);
      world = new THREE.Group();
      // Plain grass out to the horizon, under the painted airport.
      var far = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000), new THREE.MeshLambertMaterial({ color: 0x4f7d3a }));
      far.rotation.x = -Math.PI / 2;
      far.position.set(airport.w / 2, -4, airport.h / 2); // well below the airport, so they never fight
      world.add(far);
      var ground = new THREE.Mesh(new THREE.PlaneGeometry(airport.w, airport.h), new THREE.MeshLambertMaterial({ map: groundTexture(airport) }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(airport.w / 2, 0, airport.h / 2);
      world.add(ground);

      // The terminals: long boxes with a glass band, on the half of each footprint facing its gates.
      var terminals = airport.terminals || [airport.terminal];
      terminals.forEach(function (t) {
        var facesUp = airport.gates.some(function (gt) { return gt.x > t.x && gt.x < t.x + t.w && gt.y < t.y; });
        var z = facesUp ? t.y + t.h * 0.25 : t.y + t.h * 0.75;
        var term = new THREE.Mesh(new THREE.BoxGeometry(t.w, 18, t.h * 0.5), new THREE.MeshLambertMaterial({ color: 0xc8cbd0 }));
        term.position.set(t.x + t.w / 2, 9, z);
        world.add(term);
        var glass = new THREE.Mesh(new THREE.BoxGeometry(t.w + 4, 6, t.h * 0.5 + 4), new THREE.MeshLambertMaterial({ color: 0x2d5571 }));
        glass.position.set(t.x + t.w / 2, 10, z);
        world.add(glass);
      });
      var t = terminals[0];

      function put(name, x, z, rotY, scale) {
        if (!geometries[name]) return;
        var m = new THREE.Mesh(geometries[name], material);
        m.position.set(x, 0, z);
        m.rotation.y = rotY || 0;
        if (scale) m.scale.setScalar(scale);
        world.add(m);
      }
      var tw = airport.tower || [t.x + t.w + 120, t.y + 40];
      put('tower', tw[0], tw[1]);
      (airport.hangars || [[t.x - 220, t.y + 60], [t.x - 220, t.y + 190]]).forEach(function (h) { put('hangar', h[0], h[1], 0); });
      airport.runways.forEach(function (r, i) { put('windsock', r.a.x + 120, r.a.y - r.width - 30 - i * 5, Math.PI / 2, 3); });
      // Trees scattered around the fields, kept off the airport itself (seeded, so all screens match).
      var seed = 11;
      function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      // Kept 500 m clear of every runway, taxiway and terminal.
      var minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      function grow(x, z) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
      airport.runways.forEach(function (r) { grow(r.a.x, r.a.y); grow(r.b.x, r.b.y); });
      terminals.forEach(function (tm) { grow(tm.x, tm.y); grow(tm.x + tm.w, tm.y + tm.h); });
      var trees = Math.round(260 * (airport.w * airport.h) / (6400 * 3600));
      for (var i = 0; i < trees; i++) {
        var x = rnd() * airport.w, z = rnd() * airport.h;
        if (x > minX - 500 && x < maxX + 500 && z > minZ - 500 && z < maxZ + 500) continue;
        put('tree', x, z, rnd() * 6, 2 + rnd() * 2);
      }
      // Junction signs, set back on the corner between the ways, and a number over every gate.
      (airport.signs || []).forEach(function (s) {
        var corner = bestCorner(s.ways);
        var parts = [], seen = {};
        s.ways.forEach(function (w) {
          if (seen[w.name]) return;
          seen[w.name] = true;
          parts.push({ text: w.name, runway: w.kind === 'runway' });
        });
        var b = board(parts, 7);
        b.position.set(s.x + Math.sin(corner) * 48, 5, s.y - Math.cos(corner) * 48);
        world.add(b);
      });
      // Gate numbers hang on the terminal wall behind each stand.
      airport.gates.forEach(function (gt) {
        var b = board([{ text: gt.name }], 11);
        var dir = gt.y >= gt.lead[1] ? 1 : -1;
        b.position.set(gt.x, 26, gt.y + 58 * dir);
        world.add(b);
      });
      scene.add(world);
      worldFor = airport.id;
    }

    // The diagonal (radians) furthest from every way out of a junction, so its sign stands on grass.
    function bestCorner(ways) {
      var best = 0, bestGap = -1;
      [45, 135, 225, 315].forEach(function (d) {
        var gap = 360;
        ways.forEach(function (w) { gap = Math.min(gap, Math.abs(((w.hdg - d + 540) % 360) - 180)); });
        if (gap > bestGap) { bestGap = gap; best = d; }
      });
      return Game.rad(best);
    }

    // A sign board that always faces the camera: black on yellow, runways white on red.
    function board(parts, height) {
      var c = document.createElement('canvas');
      var g = c.getContext('2d');
      var font = 'bold 26px monospace', pad = 8, gap = 4;
      g.font = font;
      var widths = parts.map(function (p) { return Math.ceil(g.measureText(p.text).width) + pad * 2; });
      c.width = widths.reduce(function (a, b) { return a + b + gap; }, -gap) + 4;
      c.height = 36;
      g.fillStyle = '#111';
      g.fillRect(0, 0, c.width, c.height);
      g.font = font;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      var x = 2;
      parts.forEach(function (p, i) {
        g.fillStyle = p.runway ? '#c8102e' : '#f2c230';
        g.fillRect(x, 2, widths[i], c.height - 4);
        g.fillStyle = p.runway ? '#fff' : '#111';
        g.fillText(p.text, x + widths[i] / 2, c.height / 2 + 1);
        x += widths[i] + gap;
      });
      var tex = new THREE.CanvasTexture(c);
      tex.magFilter = THREE.NearestFilter;
      tex.colorSpace = THREE.SRGBColorSpace;
      var s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex }));
      s.scale.set(height * c.width / c.height, height, 1);
      return s;
    }

    function planeMesh(p) {
      var m = planeMeshes[p.id];
      var name = 'plane_' + p.s;
      if (!m && geometries[name]) {
        m = new THREE.Mesh(geometries[name], material);
        m.rotation.order = 'YXZ';
        m.scale.setScalar(PLANE_SCALE);
        scene.add(m);
        planeMeshes[p.id] = m;
      }
      return m;
    }

    // Pitch (radians) from climb rate and speed; bank from the turn.
    function attitude(p) {
      var speed = Math.max(20, (p.v || 0) / 1.944);
      return { pitch: Math.atan2((p.c || 0) * FT, speed), roll: -(p.b || 0) * 0.55 };
    }

    // Places every plane except `hideId` (the pilot's own, seen from inside).
    function setPlanes(planes, hideId) {
      var seen = {};
      planes.forEach(function (p) {
        seen[p.id] = true;
        var m = planeMesh(p);
        if (!m) return;
        m.visible = p.id !== hideId;
        var a = attitude(p);
        m.position.set(p.x, Math.max(0, p.a) * FT + 1.5 * PLANE_SCALE, p.y);
        m.rotation.y = -Game.rad(p.h);
        m.rotation.x = a.pitch;
        m.rotation.z = a.roll;
        if (p.m === 'crashed') { m.rotation.z = 0.9; m.rotation.x = -0.25; }
      });
      for (var id in planeMeshes) {
        if (!seen[id]) { scene.remove(planeMeshes[id]); delete planeMeshes[id]; }
      }
    }

    // Camera in the cockpit of plane p, looking where it's heading.
    function cockpitView(p) {
      var a = attitude(p);
      camera.rotation.order = 'YXZ';
      camera.position.set(p.x, Math.max(0, p.a) * FT + 3, p.y);
      camera.rotation.set(a.pitch - 0.05, -Game.rad(p.h), a.roll);
    }

    // Camera chasing plane p from behind and above, swinging slowly around it.
    // back: how far to pull out (1 normally; more to fit an explosion in).
    function chaseView(p, swing, back) {
      var h = Game.rad(p.h) + (swing || 0);
      var dist = 140 * (back || 1), up = 45 * (back || 1);
      var px = p.x, py = Math.max(0, p.a) * FT, pz = p.y;
      camera.position.set(px - Math.sin(h) * dist, py + up, pz + Math.cos(h) * dist);
      camera.lookAt(px, py + 5, pz);
    }

    // ---------- the explosion ----------
    //
    // A blast of pixel cubes, all drawn as one instanced mesh: a white-hot flash, a fireball that
    // swells and cools from yellow to red to black, sparks, chunks of plane that tumble and bounce,
    // a shockwave across the ground, and a column of smoke. Every cube's path is worked out from
    // the time since the blast, so a replay always looks the same and can loop.
    var BOOM_N = 420;
    var boomMesh = null, boomParts = null;
    var tmpObj = null, tmpColor = null;
    function buildBoom() {
      var seed = 7;
      function r() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      function dir(up) { // a random direction, biased upward by `up`
        var a = r() * Math.PI * 2, z = r() * 2 - 1 + up;
        z = Math.max(-1, Math.min(1, z));
        var k = Math.sqrt(1 - z * z);
        return [Math.cos(a) * k, z, Math.sin(a) * k];
      }
      var parts = [];
      var i;
      for (i = 0; i < 18; i++) parts.push({ kind: 'flash', d: dir(0), speed: 50 + r() * 40, size: 22 + r() * 14, delay: 0, life: 0.25 });
      for (i = 0; i < 150; i++) parts.push({ kind: 'fire', d: dir(0.25), speed: 70 + r() * 110, size: 6 + r() * 9, delay: r() * 0.15, life: 1.2 + r() * 1.0 });
      for (i = 0; i < 60; i++) parts.push({ kind: 'spark', d: dir(0.4), speed: 110 + r() * 120, size: 1.6 + r() * 1.6, delay: 0, life: 0.5 + r() * 0.5 });
      var hull = [[0.92, 0.93, 0.95], [0.6, 0.63, 0.68], [0.75, 0.12, 0.12], [0.25, 0.27, 0.3]];
      for (i = 0; i < 70; i++) parts.push({ kind: 'debris', d: dir(0.55), speed: 50 + r() * 90, size: 2.5 + r() * 4, delay: 0, life: 9, spin: (r() - 0.5) * 14, color: hull[Math.floor(r() * hull.length)] });
      for (i = 0; i < 44; i++) parts.push({ kind: 'ring', a: (i / 44) * Math.PI * 2, size: 7 + r() * 5, delay: 0.05, life: 0.9 });
      for (i = 0; i < 78; i++) parts.push({ kind: 'smoke', d: dir(0.9), speed: 8 + r() * 12, size: 12 + r() * 10, delay: 0.25 + r() * 1.2, life: 3 + r() * 2.5, drift: (r() - 0.5) * 8, shade: 0.12 + r() * 0.2 });
      boomParts = parts.slice(0, BOOM_N);
      var mat = new THREE.MeshBasicMaterial({ fog: false });
      boomMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, boomParts.length);
      boomMesh.frustumCulled = false;
      boomMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      tmpObj = new THREE.Object3D();
      tmpColor = new THREE.Color();
      scene.add(boomMesh);
    }
    function lerp3(a, b, k) { return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; }
    // The fire's colour as it cools: white, yellow, orange, red, then soot.
    function fireColor(k) {
      var stops = [[1, 1, 0.9], [1, 0.85, 0.2], [1, 0.45, 0.05], [0.75, 0.1, 0.05], [0.12, 0.1, 0.1]];
      var x = Math.min(0.999, Math.max(0, k)) * (stops.length - 1), j = Math.floor(x);
      return lerp3(stops[j], stops[j + 1], x - j);
    }

    // The blast at world point (x, alt in feet, y), t seconds after it went off (t < 0 hides it).
    // power: 1 for two planes; bigger crashes make a bigger blast.
    function showExplosion(x, alt, y, t, power) {
      if (!boomMesh) buildBoom();
      boomMesh.visible = t >= 0;
      if (t < 0) return;
      var P = power || 1;
      var oy = Math.max(0, alt) * FT + 4;
      for (var i = 0; i < boomParts.length; i++) {
        var q = boomParts[i];
        var age = t - q.delay;
        var px = x, py = oy, pz = y, size = 0, c = [1, 1, 1], rx = 0, ry = 0;
        if (age >= 0 && age < q.life) {
          var k = age / q.life;
          if (q.kind === 'flash') {
            var out = q.speed * age * P;
            px += q.d[0] * out; py += q.d[1] * out; pz += q.d[2] * out;
            size = q.size * P * (1 + age * 6) * (1 - k);
            c = [1, 1, 1];
          } else if (q.kind === 'fire') {
            // Bursts out fast, slows (drag), and rises as it burns.
            var dist = q.speed * P * (1 - Math.exp(-3.2 * age)) / 3.2;
            px += q.d[0] * dist; pz += q.d[2] * dist;
            py += q.d[1] * dist + age * age * 6;
            size = q.size * P * (k < 0.2 ? 0.6 + k * 4 : 1.4 - (k - 0.2) * 0.9);
            c = fireColor(k * 1.1);
            rx = age * 2; ry = age * 1.3;
          } else if (q.kind === 'spark') {
            px += q.d[0] * q.speed * age; pz += q.d[2] * q.speed * age;
            py += q.d[1] * q.speed * age - 30 * age * age;
            size = q.size * (1 - k);
            c = [1, 0.95 - k * 0.5, 0.5 - k * 0.5];
          } else if (q.kind === 'debris') {
            // Thrown out and up, falls, and lies where it lands.
            var vy = q.d[1] * q.speed, g = 32;
            var land = (vy + Math.sqrt(vy * vy + 2 * g * oy)) / g; // when it reaches the ground
            var ta = Math.min(age, land);
            px += q.d[0] * q.speed * ta * 0.8; pz += q.d[2] * q.speed * ta * 0.8;
            py = Math.max(0.5, oy + vy * ta - 0.5 * g * ta * ta);
            size = q.size * Math.min(1, P);
            c = q.color;
            if (age < land) { rx = age * q.spin; ry = age * q.spin * 0.7; } else { rx = land * q.spin; ry = land * q.spin * 0.7; }
          } else if (q.kind === 'ring') {
            // A shockwave racing across the ground, kicking up dust.
            // A shockwave racing out level from the blast (along the ground, for a crash on it).
            var rr = 220 * P * Math.sqrt(k);
            px += Math.cos(q.a) * rr; pz += Math.sin(q.a) * rr;
            size = q.size * P * (1 - k);
            c = lerp3([1, 0.9, 0.6], [0.55, 0.5, 0.42], k);
          } else { // smoke: billows up, spreads and drifts, fades to grey
            var up = q.speed * age;
            px += q.d[0] * 26 * P * Math.sqrt(age) + q.drift * age; pz += q.d[2] * 26 * P * Math.sqrt(age);
            py += up + 6;
            size = q.size * P * (0.6 + k * 1.6) * (k > 0.85 ? (1 - k) / 0.15 : 1);
            var sh = q.shade + k * 0.25;
            c = k < 0.12 ? lerp3([0.9, 0.35, 0.05], [sh, sh, sh], k / 0.12) : [sh, sh, sh * 1.05];
            rx = age * 0.4; ry = age * 0.3;
          }
        }
        tmpObj.position.set(px, py, pz);
        tmpObj.rotation.set(rx, ry, 0);
        tmpObj.scale.setScalar(Math.max(0.0001, size));
        tmpObj.updateMatrix();
        boomMesh.setMatrixAt(i, tmpObj.matrix);
        boomMesh.setColorAt(i, tmpColor.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace));
      }
      boomMesh.instanceMatrix.needsUpdate = true;
      if (boomMesh.instanceColor) boomMesh.instanceColor.needsUpdate = true;
    }

    // Rattles the camera (after chaseView): amount in metres.
    function shake(amount) {
      if (!amount) return;
      camera.position.x += (Math.random() - 0.5) * amount;
      camera.position.y += (Math.random() - 0.5) * amount;
      camera.position.z += (Math.random() - 0.5) * amount;
    }

    // Draws at `pixelHeight` real pixels; CSS scales the canvas up with image-rendering: pixelated.
    function render(airport) {
      if (airport && worldFor !== airport.id && Object.keys(geometries).length === MODEL_NAMES.length) buildWorld(airport);
      var w = canvas.clientWidth || 320, h = canvas.clientHeight || 180;
      var rh = pixelHeight, rw = Math.round(pixelHeight * w / h);
      if (canvas.width !== rw || canvas.height !== rh) {
        renderer.setSize(rw, rh, false);
        camera.aspect = rw / rh;
        camera.updateProjectionMatrix();
      }
      renderer.render(scene, camera);
    }

    loadModels();
    return {
      render: render, setPlanes: setPlanes, cockpitView: cockpitView, chaseView: chaseView,
      showExplosion: showExplosion, shake: shake, camera: camera,
      ready: function () { return Object.keys(geometries).length === MODEL_NAMES.length; },
    };
  }

  return { create: create, loadModels: loadModels, FT: FT };
})();
