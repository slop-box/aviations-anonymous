'use strict';
// Controllers moving AI traffic (against the simulation), and the lobby's teams and race modes
// (against a real server). Run: node test-modes.js (npm test runs it too).

const assert = require('assert');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const { createSim } = require('./lib/sim');
const { AIRPORTS } = require('./lib/airports');

function seeded(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}

// ---------- AI orders ----------

function aiOrders() {
  const airport = AIRPORTS.small;
  const sim = createSim(airport, { rand: seeded(3), aiStart: 5, calm: true, wind: 270 });
  const run = (secs, until) => { for (let t = 0; t < secs; t += 0.05) { sim.tick(0.05, []); if (until && until()) return true; } return false; };
  const arrival = () => sim.planes.find((q) => q.kind === 'ai' && q.mode === 'final');
  const departure = () => sim.planes.find((q) => q.kind === 'ai' && q.mode === 'taxi' && q.then === 'takeoff');

  // A flight that hasn't started can be given another runway on the timetable.
  const next = sim.schedule().find((t) => t.time > sim.time + 30);
  const other = next.runway === '27L' ? '27R' : '27L';
  assert.deepEqual(sim.aiCommand(next.f, 'runway', other), { flight: next.f, runway: other });
  assert.equal(sim.schedule().find((t) => t.f === next.f).runway, other, 'the timetable shows the new runway');
  assert.throws(() => sim.aiCommand(next.f, 'hold'), /hasn't started/);
  assert.throws(() => sim.aiCommand(next.f, 'runway', '18'), /no runway 18/);

  // An arrival on final goes around to another runway, comes back round, and lands there.
  assert.ok(run(400, arrival), 'an AI arrival on final');
  const a = arrival();
  const to = a.runway === '27L' ? '27R' : '27L';
  sim.aiCommand(a.flight, 'around', to);
  assert.equal(a.mode, 'around');
  assert.equal(a.runway, to);
  run(1, null);
  assert.ok(a.alt > 0 && a.mode === 'around', 'climbing away');
  assert.ok(run(240, () => a.mode === 'final'), 'back on final after going around');
  assert.ok(run(120, () => a.mode === 'rollout' || a.mode === 'taxi'), 'landed');
  assert.equal(a.end.name, to, 'on the new runway');

  // A departure taxiing out holds where it is, then carries on.
  assert.ok(run(900, departure), 'an AI departure taxiing');
  const d = departure();
  sim.aiCommand(d.flight, 'hold');
  const at = { x: d.x, y: d.y };
  run(5, null);
  assert.ok(Math.hypot(d.x - at.x, d.y - at.y) < 1, 'held still');
  assert.equal(sim.flights().find((f) => f.f === d.flight).held, true, 'controllers see it held');
  sim.aiCommand(d.flight, 'go');
  run(2, null);
  assert.ok(Math.hypot(d.x - at.x, d.y - at.y) > 5, 'moving again');
  console.log('PASS AI orders');
}

// ---------- teams and race ----------

const PORT = 3990;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ROOM = null;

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

function watch(query) {
  const w = { latest: null, frames: [] };
  w.sock = new WebSocket(BASE.replace('http', 'ws') + '/ws?room=' + ROOM + query);
  w.sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') w.latest = m;
    if (m.t === 'frame') w.frames.push(m);
  };
  w.ready = new Promise((r) => { w.sock.onopen = r; });
  return w;
}

async function until(fn, what, ms = 5000) {
  for (let i = 0; i < ms / 50; i++) { if (fn()) return; await sleep(50); }
  throw new Error('Timed out waiting for ' + what);
}

async function modes() {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), SIM_AI_START: '9999' }),
    stdio: 'ignore',
  });
  const socks = [];
  try {
    for (let i = 0; i < 40; i++) { try { await act('nothing'); break; } catch (e) { await sleep(100); } }
    ROOM = (await act('create', { tv: true })).room;
    const tv = watch('&tv=1');
    socks.push(tv);
    await until(() => tv.latest, 'first state');
    assert.equal(tv.latest.mode, 'coop', 'co-op by default');
    assert.equal((await act('mode', { mode: 'battle' })).ok, false, 'only real modes');
    assert.ok((await act('mode', { mode: 'teams' })).ok);
    await until(() => tv.latest.mode === 'teams', 'teams mode');

    // Red: Ann flies, Bob controls. Blue: Cat flies, Dan controls.
    const names = ['Ann', 'Bob', 'Cat', 'Dan'];
    const keys = names.map((n) => n.toLowerCase().repeat(8));
    const phones = [];
    const ids = [];
    for (let i = 0; i < 4; i++) {
      const w = watch('&key=' + keys[i]);
      socks.push(w);
      phones.push(w);
      await w.ready;
      ids.push((await act('join', { key: keys[i], name: names[i] })).id);
      await act('team', { key: keys[i], team: i % 2 ? 'controller' : 'pilot' });
    }
    await until(() => /pick a crew/.test(tv.latest.problem || ''), 'crews to be needed');
    assert.equal((await act('crew', { key: keys[0], crew: 'green' })).ok, false, 'only red or blue');
    for (let i = 0; i < 3; i++) await act('crew', { key: keys[i], crew: 'red' });
    await act('crew', { key: keys[3], crew: 'blue' });
    await until(() => /Blue crew needs 1 more player/.test(tv.latest.problem || ''), 'blue short');
    await act('crew', { key: keys[2], crew: 'blue' });
    await until(() => tv.latest.problem === null, 'ready');
    assert.ok((await act('start', { key: keys[0] })).ok);
    await until(() => tv.latest.phase === 'playing', 'teams session');
    assert.equal((await act('crew', { key: keys[0], crew: 'blue' })).ok, false, 'crews locked mid-session');

    // Each crew's pilot gets a plane of their crew; a controller can't pin the other crew's.
    const planeOf = (id) => tv.frames.length && tv.frames[tv.frames.length - 1].planes.find((q) => q.p === id);
    await until(() => planeOf(ids[0]) && planeOf(ids[2]), 'both pilots get planes');
    assert.equal(planeOf(ids[0]).cr, 'red');
    assert.equal(planeOf(ids[2]).cr, 'blue');
    assert.match((await act('pin', { key: keys[3], flight: planeOf(ids[0]).f })).error, /other crew/);
    assert.ok((await act('pin', { key: keys[1], flight: planeOf(ids[0]).f })).pinned, 'red controller pins red plane');
    await act('end');
    await until(() => tv.latest.phase === 'lobby', 'back to the lobby');

    // Race: an airport each. The TV gets both; each phone only its own crew's frames.
    assert.ok((await act('mode', { mode: 'race' })).ok);
    assert.ok((await act('start', { key: keys[0] })).ok);
    await until(() => tv.latest.phase === 'playing' && tv.latest.race, 'race session');
    assert.deepEqual(tv.latest.race.map((r) => r.crew), ['red', 'blue'], 'two airports on the TV');
    phones[0].frames = [];
    tv.frames = [];
    await until(() => phones[0].frames.length > 10 && tv.frames.some((f) => f.crew === 'blue'), 'frames');
    assert.ok(phones[0].frames.every((f) => f.crew === 'red'), "red phones only get red's airport");
    const red = tv.frames.filter((f) => f.crew === 'red').pop().planes;
    const blue = tv.frames.filter((f) => f.crew === 'blue').pop().planes;
    assert.ok(red.some((q) => q.p === ids[0]) && !red.some((q) => q.p === ids[2]), 'Ann flies at the red airport');
    assert.ok(blue.some((q) => q.p === ids[2]), 'Cat flies at the blue airport');
    await until(() => tv.latest.scores && tv.latest.scores.players.every((p) => p.crew), 'scores by crew');
    console.log('PASS modes');
  } catch (e) {
    console.error('FAIL modes:', e.message);
    process.exitCode = 1;
  } finally {
    socks.forEach((w) => w.sock.close());
    server.kill();
  }
}

aiOrders();
modes();
