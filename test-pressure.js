'use strict';
// Phase 6: the pressure. Against the simulation directly: two planes on one runway crash, near-misses
// are warned about, late landings are counted, and spare planes scale with the pilots. Then against a
// real server: the host picks the length, and the clock ends the session on the end screen.
// Run: node test-pressure.js (npm test runs it too).

const assert = require('assert');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const { createSim, APPROACH } = require('./lib/sim');
const { AIRPORTS, runwayEnds } = require('./lib/airports');

const airport = AIRPORTS.small;
const rad = (d) => (d * Math.PI) / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const turnTo = (a, b) => ((b - a + 540) % 360) - 180;
const DT = 0.05;

function seeded(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}

// The practised landing from test-landing.js.
function land(p, e) {
  if (p.mode === 'rollout') return { throttle: 0 };
  const h = rad(e.heading);
  const dx = p.x - e.threshold.x, dy = p.y - e.threshold.y;
  const along = dx * Math.sin(h) - dy * Math.cos(h);
  const across = dx * Math.cos(h) + dy * Math.sin(h);
  const slope = Math.max(0, (APPROACH.aim - along) * APPROACH.slope);
  const turn = clamp(turnTo(p.hdg, e.heading - clamp(across * 0.4, -12, 12)) / 6, -1, 1);
  const vs = p.alt < 45 ? -10 : -p.spd * APPROACH.slope + (slope - p.alt) * 0.6;
  return { turn, pitch: clamp(vs / 100, -1, 1), throttle: 0.1, gear: true };
}

function newSim(seed) { return createSim(airport, { rand: seeded(seed), calm: true, aiStart: 99999 }); }

// Ticks until every pilot has a plane.
function handOut(sim, pilots) {
  for (let i = 0; i < 400 && pilots.some((id) => !sim.planeOf(id)); i++) sim.tick(DT, pilots);
  pilots.forEach((id) => assert.ok(sim.planeOf(id), id + ' got a plane'));
}

// Flies pilot's plane onto runway until it touches down. Returns everything that happened meanwhile.
function flyIn(sim, pilots, pilot, runway) {
  sim.setRunway(pilot, runway);
  const p = sim.planeOf(pilot);
  const end = runwayEnds(airport).find((x) => x.name === runway);
  const seen = { crashes: [], touchdowns: [], events: [] };
  for (let i = 0; i < 2000; i++) {
    if (p.mode === 'approach') sim.input(pilot, land(p, end));
    const out = sim.tick(DT, pilots);
    seen.crashes.push(...out.crashes);
    seen.touchdowns.push(...out.touchdowns);
    seen.events.push(...out.events);
    if (out.crashes.length || out.touchdowns.length) break;
  }
  return seen;
}

function simTests() {
  // ---- Late landing: the touchdown says how late against the flight's scheduled time.
  {
    const sim = newSim(1);
    handOut(sim, ['a']);
    const p = sim.planeOf('a');
    p.land = Math.round(sim.time) - 30;
    const seen = flyIn(sim, ['a'], 'a', '27L');
    assert.equal(seen.touchdowns.length, 1, 'landed');
    assert.ok(seen.touchdowns[0].late >= 30, 'late by at least 30 s, got ' + seen.touchdowns[0].late);
    assert.ok(p.events.some((e) => e.type === 'lateLanding' && e.by >= 30), 'late landing kept for scores');
  }
  {
    const sim = newSim(2);
    handOut(sim, ['a']);
    const p = sim.planeOf('a');
    p.land = Math.round(sim.time) + 600;
    const seen = flyIn(sim, ['a'], 'a', '27L');
    assert.equal(seen.touchdowns[0].late, 0, 'on time');
    assert.ok(p.events.some((e) => e.type === 'onTime'), 'on-time landing kept for scores');
  }

  // ---- Two planes on one runway: the second to land crashes into the first, wherever it is.
  {
    const sim = newSim(3);
    const pilots = ['a', 'b'];
    handOut(sim, pilots);
    const first = sim.planeOf('a');
    flyIn(sim, pilots, 'a', '27L');
    // Roll out and sit on the runway with the brakes on.
    for (let i = 0; i < 600 && first.mode === 'rollout'; i++) { sim.input('a', { throttle: 0 }); sim.tick(DT, pilots); }
    assert.equal(first.mode, 'taxi', 'first plane rolled out and is still on the runway');
    const status = sim.runwayStatus().find((r) => r.name.includes('27L'));
    assert.equal(status.status, 'occupied', 'runway shows occupied');
    let seen = { crashes: [] };
    for (let tries = 0; tries < 3 && !seen.crashes.length; tries++) {
      sim.input('a', { throttle: 0, turn: 0 });
      seen = flyIn(sim, pilots, 'b', '27L');
    }
    assert.equal(seen.crashes.length, 1, 'landing on an occupied runway crashes');
    const c = seen.crashes[0];
    assert.equal(c.type, 'runway');
    assert.ok(c.text.includes('landed on top of'), c.text);
    assert.deepEqual(c.pilots.sort(), ['a', 'b'], 'both pilots crashed');
  }

  // ---- Near-misses: warned once, to both pilots, and not again straight away.
  {
    const sim = newSim(4);
    const pilots = ['a', 'b'];
    handOut(sim, pilots);
    const a = sim.planeOf('a'), b = sim.planeOf('b');
    Object.assign(a, { x: 3000, y: 3000, alt: 4000, hdg: 90, mode: 'manual' });
    Object.assign(b, { x: 3000, y: 3200, alt: 4200, hdg: 90, mode: 'manual' });
    const events = [];
    for (let i = 0; i < 40; i++) {
      sim.input('a', { turn: 0, pitch: 0 }); sim.input('b', { turn: 0, pitch: 0 });
      events.push(...sim.tick(DT, pilots).events);
    }
    const near = events.filter((e) => e.type === 'nearMiss');
    assert.equal(near.length, 1, 'one near-miss, not one per tick');
    assert.equal(near[0].where, 'air');
    assert.deepEqual(near[0].pilots.sort(), ['a', 'b'], 'both pilots warned');
    assert.ok(a.events.some((e) => e.type === 'nearMiss' && e.other === b.flight), 'kept on each plane for scores');
  }

  // ---- Spare planes scale with the pilots, and grow as the session goes on.
  {
    const waitingAfter = (n, seconds) => {
      const sim = newSim(5);
      const pilots = Array.from({ length: n }, (_, i) => 'p' + i);
      for (let t = 0; t < seconds; t += DT) sim.tick(DT, pilots);
      return sim.planes.filter((p) => p.kind === 'player').length;
    };
    const few = waitingAfter(2, 60), many = waitingAfter(6, 60);
    assert.ok(few >= 2 + 2 && many >= 6 + 4, 'spares: 2 pilots ' + few + ', 6 pilots ' + many);
    assert.ok(many - 6 > few - 2, 'more pilots, more spares');
    const later = waitingAfter(2, 960);
    assert.ok(later > few, 'more spares later in the session: ' + few + ' then ' + later);
  }
  console.log('PASS pressure (sim)');
}

// ---------- against a real server ----------

const PORT = 3988;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ROOM = null; // the room the test plays in, created once the server is up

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

async function serverTest() {
  // 10x speed and a 20-second session, so the clock runs out in about 2 s.
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), SIM_SPEED: '10', SIM_LENGTH: '20', SIM_AI_START: '9999' }),
    stdio: 'ignore',
  });
  const socks = [];
  try {
    for (let i = 0; i < 40; i++) { try { await act('nothing'); break; } catch (e) { await sleep(100); } }
    ROOM = (await act('create', { tv: true })).room;
    let latest = null;
    const tv = new WebSocket(BASE.replace('http', 'ws') + '/ws?tv=1&room=' + ROOM);
    tv.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'state') latest = m; };
    socks.push(tv);
    const until = async (fn, what, ms = 5000) => {
      for (let i = 0; i < ms / 50; i++) { if (fn()) return; await sleep(50); }
      throw new Error('Timed out waiting for ' + what);
    };
    await until(() => latest, 'first state');
    assert.equal(latest.minutes, 20, 'defaults to 20 minutes');
    assert.equal((await act('length', { minutes: 25 })).ok, false, 'only 20 or 30');
    assert.ok((await act('length', { minutes: 30 })).ok);
    await until(() => latest.minutes === 30, 'length to change');

    const keys = ['k1', 'k2', 'k3', 'k4'].map((k) => k.padEnd(20, 'x'));
    for (let i = 0; i < 4; i++) {
      const s = new WebSocket(BASE.replace('http', 'ws') + '/ws?room=' + ROOM + '&key=' + keys[i]);
      socks.push(s);
      await new Promise((r) => { s.onopen = r; });
      await act('join', { key: keys[i], name: 'P' + i });
      await act('team', { key: keys[i], team: i < 2 ? 'pilot' : 'controller' });
    }
    // Phase 8: the host picks the airport.
    assert.deepEqual(latest.airports.map((x) => x.id), ['small', 'medium', 'large']);
    assert.equal(latest.airportId, 'small', 'small by default');
    assert.equal((await act('airport', { id: 'huge' })).ok, false, 'only real airports');
    assert.equal((await act('airport', { id: 'toString' })).ok, false, 'not object keys');
    assert.ok((await act('airport', { id: 'medium' })).ok);
    await until(() => latest.airportId === 'medium', 'the airport to change');
    assert.ok((await act('start')).ok, 'start');
    await until(() => latest.phase === 'playing', 'session to start');
    assert.equal(latest.airport.id, 'medium', 'the session is at the picked airport');
    assert.ok(latest.airport.rules && [90, 270].includes(latest.wind), 'rules on, and a wind');
    assert.equal((await act('airport', { id: 'small' })).ok, false, 'airport is locked once playing');
    assert.equal((await act('length', { minutes: 20 })).ok, false, 'length is locked once playing');
    assert.equal(latest.length, 20, 'SIM_LENGTH sets the clock');
    await until(() => latest.phase === 'over', 'the clock to end the session');
    assert.ok(latest.stats && Array.isArray(latest.stats.crashes), 'end screen has the stats');
    assert.equal(latest.elapsed, 20);
    // Phase 7: scores for everyone who played, and commending 2 others.
    const meId = (i) => latest.players.find((p) => p.name === 'P' + i).id;
    assert.equal(latest.scores.players.length, 4, 'a score for every player');
    assert.ok(latest.highlights && latest.points, 'highlights and the point table on the end screen');
    assert.equal((await act('commend', { key: keys[0], ids: [meId(0)] })).ok, false, "can't commend yourself");
    assert.equal((await act('commend', { key: keys[0], ids: [meId(1), meId(2), meId(3)] })).ok, false, '2 at most');
    assert.equal((await act('commend', { key: keys[0], ids: ['nobody'] })).ok, false, 'only players');
    assert.ok((await act('commend', { key: keys[0], ids: [meId(1), meId(2)] })).ok);
    assert.ok((await act('commend', { key: keys[3], ids: [meId(2)] })).ok);
    await until(() => latest.scores.players.find((p) => p.id === meId(2)).commended === 2, 'commendations to count');
    const before = latest.scores.players.find((p) => p.id === meId(1)).score;
    assert.ok((await act('commend', { key: keys[0], ids: [meId(2)] })).ok, 'changing your mind replaces the picks');
    await until(() => latest.scores.players.find((p) => p.id === meId(1)).commended === 0, 'the dropped commendation to go');
    assert.ok(latest.scores.players.find((p) => p.id === meId(1)).score < before);
    assert.ok((await act('end')).ok);
    await until(() => latest.phase === 'lobby' && latest.stats === null, 'back to the lobby');
    console.log('PASS pressure (server)');
  } finally {
    socks.forEach((s) => s.close());
    server.kill();
  }
}

simTests();
serverTest().catch((e) => { console.error(e); process.exit(1); });
