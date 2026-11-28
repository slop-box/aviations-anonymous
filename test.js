'use strict';
// Plays through the lobby against a real server: players join, pick teams, the controller rule
// blocks bad splits, a session starts and ends. Runs before every publish (the workflow's test-command). Run: npm test

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const assert = require('assert');

const PORT = 3987;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function get(p) {
  return new Promise((resolve, reject) => {
    http.get(BASE + p, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
    }).on('error', reject);
  });
}

function act(type, data = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(BASE + '/action', { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(JSON.parse(body)));
    });
    req.on('error', reject);
    req.end(JSON.stringify(Object.assign({ type }, data)));
  });
}

// Opens the WebSocket (Node's own client) and keeps the latest state and plane frame it received.
function watch(query = '') {
  const w = { latest: null, planes: null, close: () => sock.close(), send: (m) => sock.send(JSON.stringify(m)) };
  const sock = new WebSocket(BASE.replace('http', 'ws') + '/ws' + query);
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') w.latest = m;
    if (m.t === 'frame') w.planes = m.planes;
  };
  return w;
}

async function until(fn, what, ms = 2500) {
  for (let i = 0; i < ms / 50; i++) { if (fn()) return; await sleep(50); }
  throw new Error('Timed out waiting for ' + what);
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), SIM_SPEED: '5' }), // 5x faster flying
    stdio: 'ignore',
  });
  const watchers = [];
  try {
    for (let i = 0; i < 50; i++) { try { if ((await get('/healthz')).status === 200) break; } catch {} await sleep(100); }
    assert.deepEqual(JSON.parse((await get('/healthz')).body), { ok: true, version: 'dev' });

    for (const [p, type] of [['/', 'text/html'], ['/tv', 'text/html'], ['/style.css', 'text/css'], ['/tv-remote.js', 'text/javascript'], ['/map.js', 'text/javascript'], ['/cockpit.js', 'text/javascript'], ['/assets/plane-medium.png', 'image/png']]) {
      const r = await get(p);
      assert.equal(r.status, 200, p);
      assert.ok(r.type.startsWith(type), p);
    }
    assert.ok((await get('/qr.svg?u=' + encodeURIComponent('https://game.example.com/'))).body.startsWith('<svg'));
    assert.equal((await get('/qr.svg?u=javascript:alert(1)')).status, 400);

    const tv = watch();
    const names = ['Ann', 'Bob', 'Cat', 'Dan', 'Eve'];
    const keys = names.map((n) => n[0].toLowerCase().repeat(32));
    const phones = keys.map((k) => watch('?key=' + k));
    watchers.push(tv, ...phones);

    assert.equal((await act('join', { key: keys[0], name: '' })).ok, false, 'empty name is refused');
    const ids = [];
    for (let i = 0; i < 4; i++) {
      const r = await act('join', { key: keys[i], name: names[i] });
      assert.ok(r.ok, 'join ' + names[i]);
      ids.push(r.id);
    }
    await until(() => tv.latest && tv.latest.players.length === 4 && tv.latest.players.every((p) => p.connected), 'four players connected');
    assert.ok(!JSON.stringify(tv.latest).includes(keys[0]), 'player keys are never broadcast');
    assert.match(tv.latest.problem, /Waiting for 4 players to pick a team/);
    assert.equal((await act('start')).ok, false, 'cannot start before teams are picked');

    // 3 pilots and 1 controller: 4 players need at least 2 controllers.
    for (let i = 0; i < 3; i++) await act('team', { key: keys[i], team: 'pilot' });
    await act('team', { key: keys[3], team: 'controller' });
    await until(() => /Need 1 more controller/.test(tv.latest.problem || ''), 'controller shortage');
    assert.equal((await act('team', { key: keys[0], team: 'captain' })).ok, false, 'unknown team is refused');

    // All controllers: needs a pilot.
    for (let i = 0; i < 4; i++) await act('team', { key: keys[i], team: 'controller' });
    await until(() => tv.latest.problem === 'Need at least one pilot', 'pilot shortage');

    // 2 pilots, 2 controllers: ready.
    await act('team', { key: keys[0], team: 'pilot' });
    await act('team', { key: keys[1], team: 'pilot' });
    await until(() => tv.latest.problem === null, 'ready to start');

    // A fifth player joining holds the start until they pick; 5 players still need only 2 controllers.
    await act('join', { key: keys[4], name: names[4] });
    await until(() => /Waiting for Eve/.test(tv.latest.problem || ''), 'Eve to pick');
    await act('team', { key: keys[4], team: 'pilot' });
    await until(() => tv.latest.problem === null, '3 pilots and 2 controllers ready');

    // A dropped phone doesn't count toward the rules, and doesn't block the start.
    phones[4].close();
    await until(() => !tv.latest.players.find((p) => p.name === 'Eve').connected, 'Eve shown as away');

    assert.ok((await act('start', { key: keys[0] })).ok, 'start');
    await until(() => tv.latest.phase === 'playing', 'session to start');
    assert.equal((await act('team', { key: keys[0], team: 'controller' })).ok, false, 'teams are locked mid-session');

    // A latecomer can pick a team mid-session.
    const late = 'f'.repeat(32);
    watchers.push(watch('?key=' + late));
    await act('join', { key: late, name: 'Fay' });
    assert.ok((await act('team', { key: late, team: 'controller' })).ok, 'latecomer picks a team');

    await until(() => tv.latest.elapsed >= 1, 'session clock to tick');

    // ---------- flying ----------
    const planeOf = (id) => (tv.planes || []).find((p) => p.p === id && p.m !== 'landed' && p.m !== 'crashed');
    await until(() => planeOf(ids[0]) && planeOf(ids[1]), 'pilots to be handed planes');
    assert.ok(tv.latest.airport && tv.latest.airport.ends.some((e) => e.name === '27'), 'the TV gets the airport');
    const annPlane = planeOf(ids[0]);
    assert.equal(annPlane.m, 'holding', 'new planes circle until flown');
    assert.ok(!planeOf(ids[3]), 'controllers get no plane');
    await until(() => tv.planes.some((p) => !p.p), 'spare planes waiting without a pilot');

    // Runways: only real ones, only for pilots.
    assert.match((await act('runway', { key: keys[0], runway: '18' })).error, /no runway 18/);
    assert.match((await act('runway', { key: keys[0], runway: 'left' })).error, /runway number/);
    assert.match((await act('runway', { key: keys[3], runway: '27' })).error, /Only pilots/);
    const r = await act('runway', { key: keys[0], runway: 'rwy 27' });
    assert.equal(r.runway, '27');
    await until(() => planeOf(ids[0]) && planeOf(ids[0]).m === 'approach', 'final approach');
    let p = planeOf(ids[0]);
    assert.ok(Math.abs(p.h - 270) < 2 && Math.abs(p.y - 1550) < 30 && p.x > 4200, 'lined up east of runway 27, heading west');

    // Holding the stick right turns right; the input must keep coming or the stick recentres.
    const hold = (phone, input, ms) => new Promise((res) => {
      const t = setInterval(() => phone.send(Object.assign({ t: 'input', throttle: 0.14 }, input)), 40);
      setTimeout(() => { clearInterval(t); res(); }, ms);
    });
    await hold(phones[0], { turn: 1, pitch: 0 }, 300);
    p = planeOf(ids[0]);
    assert.ok(p.h > 275 && p.h < 330, 'turned right, heading now ' + p.h);

    // Diving straight into the ground short of the runway crashes.
    await hold(phones[0], { turn: 0, pitch: -1 }, 1500);
    await until(() => tv.planes.some((q) => q.id === annPlane.id && q.m === 'crashed'), 'Ann to crash');

    // Bob flies runway 09 properly: level until over the runway, then down.
    await act('runway', { key: keys[1], runway: '9' });
    await until(() => planeOf(ids[1]) && planeOf(ids[1]).r === '09', 'Bob on approach to 09');
    const bobPlane = planeOf(ids[1]);
    await until(() => planeOf(ids[1]).x > 2400, 'Bob over the runway', 6000);
    await hold(phones[1], { turn: 0, pitch: -1 }, 1500);
    await until(() => tv.planes.some((q) => q.id === bobPlane.id && q.m === 'landed'), 'Bob to land');

    // Both get new planes once the old ones are cleared away.
    await until(() => planeOf(ids[0]) && planeOf(ids[0]).id !== annPlane.id, 'Ann gets a new plane', 4000);
    await until(() => planeOf(ids[1]) && planeOf(ids[1]).id !== bobPlane.id, 'Bob gets a new plane', 4000);
    await act('end');
    await until(() => tv.latest.phase === 'lobby', 'back to the lobby');
    assert.equal(tv.latest.players.find((p) => p.name === 'Ann').team, 'pilot', 'teams are kept after a session');

    console.log('PASS');
  } catch (e) {
    console.error('FAIL:', e.message);
    process.exitCode = 1;
  } finally {
    watchers.forEach((w) => w.close());
    server.kill();
  }
}

main();
