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
let ROOM = null; // the room the test plays in, created once the server is up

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
    req.end(JSON.stringify(Object.assign({ type, room: ROOM }, data)));
  });
}

// Opens the WebSocket (Node's own client) and keeps the latest state and plane frame it received.
function watch(query = '?tv=1') {
  const w = { latest: null, planes: null, close: () => sock.close(), send: (m) => sock.send(JSON.stringify(m)) };
  const sock = new WebSocket(BASE.replace('http', 'ws') + '/ws' + query + '&room=' + ROOM);
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') w.latest = m;
    if (m.t === 'frame') w.planes = m.planes;
    if (m.t === 'crash') w.crash = m;
    if (m.t === 'touchdown') w.touchdown = m;
    if (m.t === 'event') w.event = m;
    if (m.t === 'gone') w.gone = m;
  };
  return w;
}

async function until(fn, what, ms = 2500) {
  for (let i = 0; i < ms / 50; i++) { if (fn()) return; await sleep(50); }
  throw new Error('Timed out waiting for ' + what);
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), SIM_SPEED: '5', SIM_AI_START: '70', SIM_CALM: '1' }), // 5x faster flying, AI traffic from 70 s, no crosswind
    stdio: 'ignore',
  });
  const watchers = [];
  try {
    for (let i = 0; i < 50; i++) { try { if ((await get('/healthz')).status === 200) break; } catch {} await sleep(100); }
    assert.deepEqual(JSON.parse((await get('/healthz')).body), { ok: true, version: 'dev' });

    for (const [p, type] of [['/', 'text/html'], ['/tv', 'text/html'], ['/style.css', 'text/css'], ['/tv-remote.js', 'text/javascript'], ['/map.js', 'text/javascript'], ['/cockpit.js', 'text/javascript'], ['/assets/plane-medium.png', 'image/png'], ['/scene3d.js', 'text/javascript'], ['/tower.js', 'text/javascript'], ['/vendor/three.min.js', 'text/javascript'], ['/models/plane_medium.json', 'application/json'], ['/assets/cockpit-frame.png', 'image/png'], ['/sound.js', 'text/javascript'], ['/dials.js', 'text/javascript']]) {
      const r = await get(p);
      assert.equal(r.status, 200, p);
      assert.ok(r.type.startsWith(type), p);
    }
    assert.ok((await get('/qr.svg?u=' + encodeURIComponent('https://game.example.com/'))).body.startsWith('<svg'));
    assert.equal((await get('/qr.svg?u=javascript:alert(1)')).status, 400);

    // Rooms: no room yet, then the TV opens one and it's listed.
    assert.deepEqual(JSON.parse((await get('/rooms')).body), { rooms: [] });
    const created = await act('create', { tv: true });
    assert.ok(/^[A-Z]{4}$/.test(created.room) && created.host, 'a 4-letter room with a host secret');
    ROOM = created.room;
    assert.deepEqual(JSON.parse((await get('/rooms')).body), { rooms: [ROOM] });
    assert.equal((await act('join', { room: 'ZZZZ', key: 'x'.repeat(20), name: 'Lost' })).ok, false, 'no such room');
    const tv = watch();
    global.lastPlanes = () => tv.planes || [];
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
    const live = (q) => q.m !== 'crashed' && q.m !== 'rollout' && q.m !== 'taxi' && q.m !== 'parked';
    const planeOf = (id) => (tv.planes || []).find((p) => p.p === id && live(p));
    await until(() => planeOf(ids[0]) && planeOf(ids[1]), 'pilots to be handed planes');
    const runwayNames = tv.latest.airport.ends.map((e) => e.name).sort().join(',');
    assert.equal(runwayNames, '09L,09R,27L,27R', 'two parallel runways');
    const annPlane = planeOf(ids[0]);
    assert.equal(annPlane.m, 'holding', 'new planes circle until flown');
    assert.ok(!planeOf(ids[3]), 'controllers get no plane');
    await until(() => tv.planes.some((p) => !p.p && p.k === 'p'), 'spare planes waiting without a pilot');

    // Controllers can look flights up: gate, runway, landing time, fuel.
    await until(() => tv.latest.flights.some((f) => f.f === annPlane.f), 'flight details');
    const info = tv.latest.flights.find((f) => f.f === annPlane.f);
    assert.ok(info.gate && /^27[LR]$/.test(info.suggested) && info.land > 0 && info.atGate > info.land && info.fuelEnd > 0, 'flight card details');
    // Two controllers can pin the same flight; pilots can't pin; unpinning keeps the other's pin.
    assert.ok((await act('pin', { key: keys[2], flight: annPlane.f, on: true })).pinned);
    assert.ok((await act('pin', { key: keys[3], flight: annPlane.f.toLowerCase(), on: true })).pinned, 'flight numbers are not case sensitive');
    assert.match((await act('pin', { key: keys[0], flight: annPlane.f, on: true })).error, /Only controllers/);
    assert.match((await act('pin', { key: keys[2], flight: 'Q00', on: true })).error, /No flight Q00/);
    await until(() => tv.latest.flights.find((f) => f.f === annPlane.f).pins.length === 2, 'two pins');
    await act('pin', { key: keys[2], flight: annPlane.f, on: false });
    await until(() => tv.latest.flights.find((f) => f.f === annPlane.f).pins.join() === ids[3], 'Dan still pinned');
    assert.deepEqual(tv.latest.runways.map((r) => r.name + ' ' + r.status), ['09L/27R free', '09R/27L free'], 'runways start free');
    assert.ok(tv.latest.schedule.length >= 5 && tv.latest.schedule.every((t) => /^27[LR]$/.test(t.runway)), 'AI timetable uses the active runways');

    // Runways: only real ones, only for pilots, and say which side.
    assert.match((await act('runway', { key: keys[0], runway: '18' })).error, /no runway 18/);
    assert.match((await act('runway', { key: keys[0], runway: 'left' })).error, /Type a runway/);
    assert.match((await act('runway', { key: keys[0], runway: '27' })).error, /Which one: 27L or 27R/);
    assert.match((await act('runway', { key: keys[3], runway: '27L' })).error, /Only pilots/);
    assert.equal((await act('runway', { key: keys[0], runway: 'rwy 27l' })).runway, '27L');
    await until(() => planeOf(ids[0]) && planeOf(ids[0]).m === 'approach', 'final approach');
    let p = planeOf(ids[0]);
    assert.ok(Math.abs(p.h - 270) < 2 && Math.abs(p.y - 1600) < 30 && p.x > 4200, 'lined up east of 27L, heading west');

    // Holding the stick right turns right; the input must keep coming or the stick recentres.
    const hold = (phone, input, ms) => new Promise((res) => {
      const t = setInterval(() => phone.send(Object.assign({ t: 'input', throttle: 0.14 }, input)), 40);
      setTimeout(() => { clearInterval(t); res(); }, ms);
    });
    // Holds the stick until cond() is true (or ms runs out), so a slow machine can't cut it short.
    const holdUntil = async (phone, input, cond, ms) => {
      const t = setInterval(() => phone.send(Object.assign({ t: 'input', throttle: 0.14 }, input)), 40);
      try { await until(cond, 'the plane to get there', ms); } finally { clearInterval(t); }
    };
    await hold(phones[0], { turn: 1, pitch: 0 }, 300);
    p = planeOf(ids[0]);
    assert.ok(p.h > 275 && p.h < 330, 'turned right, heading now ' + p.h);

    // Diving into a field crashes, and freezes the game for a replay.
    await hold(phones[0], { turn: 0, pitch: -1 }, 1500);
    await until(() => tv.crash && tv.crash.crashes[0].flights.includes(annPlane.f), 'Ann to crash');
    assert.equal(tv.crash.crashes[0].type, 'ground');
    assert.equal(tv.crash.crashes[0].you[ids[0]], 'INTO THE GROUND', 'Ann is told what she hit');
    assert.ok(tv.crash.frames.length > 10, 'the crash comes with frames to replay');
    await until(() => tv.latest.paused, 'the game to pause');
    await until(() => !tv.latest.paused, 'the game to carry on', 4000);

    // Bob lands on 09R: gear down, down the glide slope without a flare, so a hard landing.
    await act('runway', { key: keys[1], runway: '9r' });
    await until(() => planeOf(ids[1]) && planeOf(ids[1]).r === '09R', 'Bob on approach to 09R');
    const bobPlane = planeOf(ids[1]);
    await until(() => tv.latest.runways[1].status === 'landing' && tv.latest.runways[1].flights.includes(bobPlane.f), '09R/27L to show Bob landing');
    await holdUntil(phones[1], { turn: 0, pitch: -0.33, gear: true }, () => tv.planes.some((q) => q.id === bobPlane.id && q.a === 0), 15000);
    await until(() => tv.planes.some((q) => q.id === bobPlane.id && (q.m === 'rollout' || q.m === 'taxi')), 'Bob to land');
    await until(() => phones[1].touchdown, 'Bob to hear how it went');
    await until(() => tv.latest.runways[1].status === 'occupied', 'a plane rolling out to occupy the runway');
    assert.equal(phones[1].touchdown.flight, bobPlane.f);
    assert.equal(phones[1].touchdown.grade, 'hard', 'no flare is a hard landing');
    assert.deepEqual(phones[1].touchdown.why, ['too steep', 'tailwind'], '09R lands with the wind behind it');
    // Closing the throttle brakes; the plane rolls out, then Bob drives it on the ground.
    await holdUntil(phones[1], { throttle: 0 }, () => tv.planes.some((q) => q.id === bobPlane.id && q.m === 'taxi'), 8000);
    await holdUntil(phones[1], { throttle: 0 }, () => tv.planes.some((q) => q.id === bobPlane.id && q.v === 0), 4000);
    const bobTaxi = tv.planes.find((q) => q.id === bobPlane.id);
    assert.equal(bobTaxi.p, ids[1], 'Bob keeps his plane on the ground');
    assert.equal(bobTaxi.w, 'RWY 09R/27L', 'the cockpit is told what it is on');
    assert.equal(tv.latest.runways[1].status, 'occupied', 'the runway is occupied until he turns off');
    assert.ok(tv.latest.airport.signs.length > 10, 'phones get the junction signs');
    // Giving up on the ground: the plane is towed away, freeing the runway, and Bob gets a new one.
    phones[1].event = null;
    assert.ok((await act('abort', { key: keys[1] })).towed, 'abort on the ground tows');
    await until(() => phones[1].event && phones[1].event.type === 'towed' && phones[1].event.pilot === ids[1], 'Bob to hear he was towed');
    // Free of Bob's plane, that is: AI traffic (from 70 s) may already be lining up for it.
    await until(() => !tv.latest.runways[1].flights.includes(bobPlane.f) && tv.latest.runways[1].status !== 'occupied', 'the runway to be free of the towed plane');

    // Ann's next plane forgets the gear: a belly landing is a runway collision.
    await until(() => planeOf(ids[0]) && planeOf(ids[0]).id !== annPlane.id, 'Ann gets a new plane', 4000);
    const ann2 = planeOf(ids[0]);
    await act('runway', { key: keys[0], runway: '09R' });
    await until(() => planeOf(ids[0]) && planeOf(ids[0]).x > 2300, 'Ann over the runway', 6000);
    await holdUntil(phones[0], { turn: 0, pitch: -0.3, gear: false }, () => tv.crash && tv.crash.crashes[0].flights.includes(ann2.f), 15000);
    await until(() => tv.crash && tv.crash.crashes[0].flights.includes(ann2.f), 'Ann to belly-flop');
    assert.equal(tv.crash.crashes[0].type, 'runway');
    assert.match(tv.crash.crashes[0].text, /gear up/);
    assert.match(tv.crash.crashes[0].you[ids[0]], /WITH THE GEAR UP/);
    await until(() => !tv.latest.paused, 'the game to carry on', 4000);

    // Bob got a new plane after being towed, and can abort it for another.
    await until(() => planeOf(ids[1]) && planeOf(ids[1]).id !== bobPlane.id, 'Bob gets a new plane', 4000);
    const bob2 = planeOf(ids[1]);
    assert.ok(tv.latest.airport.approach.slope > 0, 'phones get the glide slope for the needles');
    assert.equal((await act('abort', { key: keys[1] })).flight, bob2.f);
    await until(() => planeOf(ids[1]) && planeOf(ids[1]).id !== bob2.id, 'Bob gets another plane after aborting', 4000);

    // AI traffic shows up on its timetable.
    await until(() => tv.planes.some((q) => q.k === 'ai'), 'AI traffic', 20000);
    await act('end');
    await until(() => tv.latest.phase === 'lobby', 'back to the lobby');
    assert.equal(tv.latest.players.find((p) => p.name === 'Ann').team, 'pilot', 'teams are kept after a session');

    // Rooms: a second room is a separate game, a phone can leave, and only the host closes a room.
    const ROOM1 = ROOM;
    const other = await act('create', { tv: true });
    ROOM = other.room;
    const tv2 = watch();
    watchers.push(tv2);
    await until(() => tv2.latest && tv2.latest.room === other.room, 'the second room');
    assert.equal(tv2.latest.players.length, 0, 'a new room starts empty');
    assert.equal(JSON.parse((await get('/rooms')).body).rooms.length, 2);
    ROOM = ROOM1;
    assert.ok((await act('leave', { key: keys[3] })).ok);
    await until(() => !tv.latest.players.some((p) => p.id === ids[3]), 'a player who left to drop off the list');
    assert.equal((await act('close', { host: other.host })).ok, false, "another room's secret can't close this one");
    assert.ok((await act('close', { host: created.host })).ok);
    await until(() => phones[0].gone, 'phones to hear the room closed');
    assert.deepEqual(JSON.parse((await get('/rooms')).body), { rooms: [other.room] });
    assert.equal((await act('team', { key: keys[0], team: 'pilot' })).ok, false, 'a closed room takes no actions');
    const late2 = watch(); // connecting to a closed room is told it's gone
    watchers.push(late2);
    await until(() => late2.gone, 'a closed room to say it is gone');

    console.log('PASS');
  } catch (e) {
    console.error('FAIL:', e.message);
    if (global.lastPlanes) console.error(JSON.stringify(global.lastPlanes().filter((q) => q.k === 'p')));
    process.exitCode = 1;
  } finally {
    watchers.forEach((w) => w.close());
    server.kill();
  }
}

main();
