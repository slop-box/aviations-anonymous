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
    var M = 2;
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
    // Apron in front of the terminal.
    var t = airport.terminal;
    var taxiY = airport.taxiways[0].points[0][1];
    g.fillStyle = '#8d9096';
    g.fillRect((t.x - 60) / M, (taxiY + 20) / M, (t.w + 120) / M, (t.y - taxiY) / M);
    airport.taxiways.forEach(function (tw) { line(tw.points, tw.width * 1.4, '#62666e'); });
    airport.taxiways.forEach(function (tw) { line(tw.points, 1.5, '#f2c230'); });
    airport.gates.forEach(function (gt) { line([[gt.x, taxiY], [gt.x, gt.y + 20]], 1.5, '#f2c230'); });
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
    var explosion = null;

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

      // The terminal: a long box with a glass band, from the airport's footprint.
      var t = airport.terminal;
      var term = new THREE.Mesh(new THREE.BoxGeometry(t.w, 18, t.h * 0.5), new THREE.MeshLambertMaterial({ color: 0xc8cbd0 }));
      term.position.set(t.x + t.w / 2, 9, t.y + t.h * 0.25);
      world.add(term);
      var glass = new THREE.Mesh(new THREE.BoxGeometry(t.w + 4, 6, t.h * 0.5 + 4), new THREE.MeshLambertMaterial({ color: 0x2d5571 }));
      glass.position.set(t.x + t.w / 2, 10, t.y + t.h * 0.25);
      world.add(glass);

      function put(name, x, z, rotY, scale) {
        if (!geometries[name]) return;
        var m = new THREE.Mesh(geometries[name], material);
        m.position.set(x, 0, z);
        m.rotation.y = rotY || 0;
        if (scale) m.scale.setScalar(scale);
        world.add(m);
      }
      put('tower', t.x + t.w + 120, t.y + 40);
      put('hangar', t.x - 220, t.y + 60, 0);
      put('hangar', t.x - 220, t.y + 190, 0);
      airport.runways.forEach(function (r, i) { put('windsock', r.a.x + 120, r.a.y - r.width - 30 - i * 5, Math.PI / 2, 3); });
      // Trees scattered around the fields, kept off the airport itself (seeded, so all screens match).
      var seed = 11;
      function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      for (var i = 0; i < 260; i++) {
        var x = rnd() * airport.w, z = rnd() * airport.h;
        if (x > 1700 && x < 4700 && z > 1100 && z < 2500) continue;
        put('tree', x, z, rnd() * 6, 2 + rnd() * 2);
      }
      scene.add(world);
      worldFor = airport.id;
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
    function chaseView(p, swing) {
      var h = Game.rad(p.h) + (swing || 0);
      var dist = 140, up = 45;
      var px = p.x, py = Math.max(0, p.a) * FT, pz = p.y;
      camera.position.set(px - Math.sin(h) * dist, py + up, pz + Math.cos(h) * dist);
      camera.lookAt(px, py + 5, pz);
    }

    // The crash fireball: a flat sprite that always faces the camera.
    function showExplosion(x, alt, y, size) {
      if (!explosion) {
        var tex = new THREE.TextureLoader().load('/assets/explosion.png');
        tex.magFilter = THREE.NearestFilter;
        tex.colorSpace = THREE.SRGBColorSpace;
        explosion = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, fog: false }));
        scene.add(explosion);
      }
      explosion.visible = size > 0;
      explosion.position.set(x, Math.max(0, alt) * FT + size * 0.3, y);
      explosion.scale.set(size, size, 1);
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
      showExplosion: showExplosion, camera: camera,
      ready: function () { return Object.keys(geometries).length === MODEL_NAMES.length; },
    };
  }

  return { create: create, loadModels: loadModels, FT: FT };
})();
