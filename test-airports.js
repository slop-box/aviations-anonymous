'use strict';
// Phase 8: the medium and large airports, and the runway rules controllers work out there.
//   - Every gate can be reached from every runway, on taxiways only.
//   - A scripted pilot lands into the wind on every runway and drives to a gate on each airport.
//   - 20 minutes of AI traffic alone never crashes, and runways close and reopen.
//   - The rules: a closed runway is a crash, a tailwind and a too-short runway are counted, and the
//     flight card only names the runway at the small airport.
// Run: node test-airports.js (npm test runs it too).

const assert = require('assert');
const { createSim, APPROACH } = require('./lib/sim');
const { AIRPORTS, MIN_LENGTH, runwayEnds, taxiGraph, route } = require('./lib/airports');
const { POINTS } = require('./lib/score');

const rad = (d) => (d * Math.PI) / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const turnTo = (a, b) => ((b - a + 540) % 360) - 180;
const headingTo = (p, n) => (Math.atan2(n.x - p.x, -(n.y - p.y)) * 180 / Math.PI + 360) % 360;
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

// A controller's directions: from the nearest turn-off ahead (or beside) to the gate.
function directions(airport, p, gateName) {
  const graph = taxiGraph(airport);
  const gate = airport.gates.find((g) => g.name === gateName);
  const ahead = [...graph.nodes.values()]
    .filter((n) => n.edges.some((e) => e.kind !== 'runway') && Math.abs(turnTo(p.hdg, headingTo(p, n))) < 10 && Math.hypot(n.x - p.x, n.y - p.y) > 60)
    .sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
  for (const exit of ahead) {
    const path = route(graph, exit, graph.node(gate.x, gate.y), false);
    if (path) return path.map((n) => ({ x: n.x, y: n.y }));
  }
  return null;
}

// The thumb on the stick, from test-taxi.js.
function driver(p, path) {
  while (path.length > 1 && Math.hypot(path[0].x - p.x, path[0].y - p.y) < 12) path.shift();
  const n = path[0];
  const d = Math.hypot(n.x - p.x, n.y - p.y);
  const off = turnTo(p.hdg, headingTo(p, n));
  const turn = clamp(off / 20, -1, 1);
  let throttle = Math.abs(off) > 30 ? 0.3 : 1;
  const corner = path.length > 1 && Math.abs(turnTo(headingTo(p, n), headingTo(n, path[1]))) > 30;
  if (corner && d < (p.spd * p.spd) / 32 + 25) throttle = Math.min(throttle, 0.5);
  if (path.length === 1) throttle = d < 6 || d < (p.spd * p.spd) / 32 + 4 ? 0 : 0.5;
  return { turn, throttle };
}

// One player flight on an airport: land on runway, drive to the gate. Returns what happened.
function flight(airport, seed, runway, opts) {
  opts = opts || {};
  const sim = createSim(airport, Object.assign({ rand: seeded(seed), aiStart: 1e9, calm: true }, opts.sim));
  const pilot = 'bot';
  for (let i = 0; i < 40 && !sim.planeOf(pilot); i++) sim.tick(DT, [pilot]);
  const plane = sim.planeOf(pilot);
  if (opts.size) plane.size = opts.size;
  if (opts.before) opts.before(sim, plane);
  const e = runwayEnds(airport).find((x) => x.name === runway);
  sim.setRunway(pilot, runway);
  const log = { events: [], crashes: [], touchdowns: [], plane, sim };
  let path = null, look = 0, stick = {};
  for (let t = 0; t < 240; t += DT) {
    if (plane.mode === 'taxi' && !path) path = directions(airport, plane, plane.gate);
    if ((look -= DT) <= 0) { look = 0.1; stick = plane.mode === 'taxi' && path ? driver(plane, path) : land(plane, e); }
    sim.input(pilot, stick);
    const out = sim.tick(DT, [pilot]);
    log.events.push(...out.events);
    log.crashes.push(...out.crashes);
    log.touchdowns.push(...out.touchdowns);
    if (opts.trace && Math.round(t / DT) % 40 === 0) console.log(Math.round(t), plane.mode, Math.round(plane.x), Math.round(plane.y), Math.round(plane.hdg), plane.spd.toFixed(1), plane.surface, path && path.slice(0, 3).map((n) => n.x + ',' + n.y).join(' '));
    if (out.crashes.length || plane.mode === 'parked' || plane.gone || (opts.stopAtTouchdown && out.touchdowns.length)) break;
  }
  log.took = Math.round(sim.time - (plane.landedAt || sim.time));
  return log;
}

// TRACE=medium,27R,21,270 prints one flight every 2 s and stops.
if (process.env.TRACE) {
  const [id, rw, seed, wind] = process.env.TRACE.split(',');
  const f = flight(AIRPORTS[id], Number(seed), rw, { size: 'light', sim: { wind: Number(wind || 270) }, trace: true });
  console.log('gate', f.plane.gate, f.plane.mode, f.events.map((x) => x.type).join(','), f.crashes.map((c) => c.text).join());
  process.exit(0);
}

// ---- Every gate reachable from every runway, without driving along a runway.
for (const airport of Object.values(AIRPORTS)) {
  const graph = taxiGraph(airport);
  for (const e of runwayEnds(airport)) {
    const exits = [...graph.nodes.values()].filter((n) =>
      n.edges.some((x) => x.kind === 'runway' && x.name === 'R' + e.runway) && n.edges.some((x) => x.kind !== 'runway'));
    for (const g of airport.gates) {
      assert.ok(exits.some((x) => route(graph, x, graph.node(g.x, g.y), false)), airport.id + ': gate ' + g.name + ' from ' + e.name);
    }
  }
}
assert.ok(AIRPORTS.medium.gates.length >= 15 && AIRPORTS.large.gates.length >= 30, 'gate counts');
assert.equal(AIRPORTS.large.runways.length, 4, 'large has 4 runways');

// ---- Land into the wind on every runway of the bigger airports, and taxi to the gate.
const taxiTimes = {};
for (const id of ['medium', 'large']) {
  const airport = AIRPORTS[id];
  taxiTimes[id] = [];
  for (const wind of airport.winds) {
    const into = runwayEnds(airport).filter((e) => Math.abs(turnTo(e.heading, wind)) < 90);
    into.forEach((e, k) => {
      for (let seed = 1; seed <= 3; seed++) {
        const f = flight(airport, seed * 10 + k, e.name, { size: 'light', sim: { wind } });
        const what = id + ' ' + e.name + ' wind ' + wind + ' seed ' + seed;
        assert.equal(f.crashes.length, 0, what + ' crashed: ' + (f.crashes[0] && f.crashes[0].text));
        assert.equal(f.plane.mode, 'parked', what + ' parked at gate ' + f.plane.gate + ' (events: ' + f.events.map((x) => x.type) + ')');
        assert.ok(!f.events.some((x) => x.type === 'tailwind'), what + ': into the wind is no tailwind');
        taxiTimes[id].push(f.took);
        if (process.env.TAXI_DEBUG) console.log(what, 'gate', f.plane.gate, f.took + ' s');
      }
    });
  }
}
console.log('rollout + taxi seconds:', Object.entries(taxiTimes).map(([id, t]) => id + ' ' + t.sort((a, b) => a - b).join(' ')).join(' | '));

// ---- The rules.
{
  const airport = AIRPORTS.medium;
  // A tailwind: landing 09 with the wind from 270.
  let f = flight(airport, 5, '09L', { size: 'light', sim: { wind: 270 }, stopAtTouchdown: true });
  assert.ok(f.events.some((x) => x.type === 'tailwind'), 'tailwind counted');
  // A heavy on the short south runway (1700 m).
  f = flight(airport, 6, '27L', { size: 'heavy', sim: { wind: 270 }, stopAtTouchdown: true });
  assert.ok(runwayEnds(airport).find((e) => e.name === '27L').length < MIN_LENGTH.heavy);
  assert.ok(f.events.some((x) => x.type === 'shortRunway' && x.size === 'heavy'), 'too-short runway counted');
  assert.ok(POINTS.tailwind < 0 && POINTS.shortRunway < 0, 'both cost points');
  // A closed runway: landing on it is a crash into the roadworks.
  f = flight(airport, 7, '27R', {
    size: 'light', sim: { wind: 270 },
    before: (sim) => {
      for (let i = 0; i < 20000; i++) {
        sim.tick(DT, ['bot']);
        if (sim.runwayStatus().some((r) => r.status === 'closed' && r.name.includes('27R'))) return;
      }
      throw new Error('27R never closed');
    },
  });
  assert.equal(f.crashes.length, 1, 'landing on a closed runway crashes');
  assert.ok(f.crashes[0].text.includes('roadworks'), f.crashes[0].text);

  // The flight card names the runway only at the small airport.
  for (const [id, named] of [['small', true], ['medium', false], ['large', false]]) {
    const sim = createSim(AIRPORTS[id], { rand: seeded(3), aiStart: 1e9 });
    for (let i = 0; i < 40; i++) sim.tick(DT, ['x']);
    const card = sim.flights().find((x) => x.k === 'p');
    assert.equal(!!card.suggested, named, id + ' card names the runway: ' + card.suggested);
  }
  // The wind is picked per session from the airport's choices.
  const seen = new Set();
  for (let s = 1; s <= 20; s++) seen.add(createSim(AIRPORTS.large, { rand: seeded((s * 2654435761) % 4294967296) }).wind);
  assert.deepEqual([...seen].sort((a, b) => a - b), [90, 270, 360], 'every wind comes up');
}

// ---- 20 minutes of AI traffic on each airport: no crashes among AI planes, and closures come and go.
for (const airport of Object.values(AIRPORTS)) {
  const sim = createSim(airport, { rand: seeded(42), aiStart: 10 });
  const crashes = [], kinds = {};
  let landed = 0;
  for (let t = 0; t < 1200; t += DT) {
    const out = sim.tick(DT, []);
    crashes.push(...out.crashes);
    for (const e of out.events) kinds[e.type] = (kinds[e.type] || 0) + 1;
    landed += sim.planes.filter((p) => p.kind === 'ai' && p.mode === 'parked' && p.doneAt !== null && sim.time - p.doneAt < DT / 2).length;
  }
  const what = airport.id + ' AI traffic';
  assert.equal(crashes.length, 0, what + ' crashed: ' + crashes.map((c) => c.text).join('; '));
  assert.ok(landed >= 5, what + ': arrivals park (' + landed + ')');
  if (airport.closures) {
    assert.ok(kinds.runwayClosed >= 3 && kinds.runwayOpen >= 2, what + ': closures ' + JSON.stringify(kinds));
  } else {
    assert.ok(!kinds.runwayClosed, 'the small airport never closes a runway');
  }
  console.log(what + ':', landed, 'parked,', (kinds.runwayClosed || 0), 'closures');
}

console.log('PASS airports');
