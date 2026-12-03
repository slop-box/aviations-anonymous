'use strict';
// Lands, then drives to the gate against the simulation directly, with a scripted pilot who
// follows the controller's directions (the route to their gate). Checks the whole flight fits in
// about a minute, and that the grass, a wrong gate, the terminal and towing all count.
// Run: node test-taxi.js (npm test runs it too).

const assert = require('assert');
const { createSim, APPROACH } = require('./lib/sim');
const { AIRPORTS, runwayEnds, taxiGraph, route } = require('./lib/airports');

const airport = AIRPORTS.small;
const rad = (d) => (d * Math.PI) / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const turnTo = (a, b) => ((b - a + 540) % 360) - 180;
const headingTo = (p, n) => (Math.atan2(n.x - p.x, -(n.y - p.y)) * 180 / Math.PI + 360) % 360;

function seeded(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}

// The practised landing from test-landing.js: follow the needles, flare, brake.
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

// The directions a controller would give: from the first turn-off ahead to the gate.
function directions(p, gateName) {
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

// Drives along the waypoints like a thumb would: steer at the next one, slow down for turns,
// stop on the last.
function driver(p, path) {
  while (path.length > 1 && Math.hypot(path[0].x - p.x, path[0].y - p.y) < 12) path.shift();
  const n = path[0];
  const d = Math.hypot(n.x - p.x, n.y - p.y);
  const off = turnTo(p.hdg, headingTo(p, n));
  const turn = clamp(off / 20, -1, 1);
  let throttle = Math.abs(off) > 30 ? 0.3 : 1;
  // A real corner coming up (not just a junction passed straight through): slow to take it.
  const corner = path.length > 1 && Math.abs(turnTo(headingTo(p, n), headingTo(n, path[1]))) > 30;
  if (corner && d < (p.spd * p.spd) / 32 + 25) throttle = Math.min(throttle, 0.5);
  // The gate: keep going until it's time to brake, then stop on the stand.
  if (path.length === 1) throttle = d < 6 || d < (p.spd * p.spd) / 32 + 4 ? 0 : 0.5;
  return { turn, throttle };
}

// One whole flight. wander: drive somewhere wrong first (a waypoint to go to before the route).
function flight(seed, opts) {
  opts = opts || {};
  const sim = createSim(airport, { rand: seeded(seed), aiStart: 1e9, calm: true });
  const pilot = 'bot';
  for (let i = 0; i < 40 && !sim.planeOf(pilot); i++) sim.tick(0.05, [pilot]);
  const runway = opts.runway || ['27L', '27R', '09L', '09R'][seed % 4];
  const e = runwayEnds(airport).find((x) => x.name === runway);
  sim.setRunway(pilot, runway);
  const plane = sim.planeOf(pilot);
  if (opts.pin) sim.pin(opts.pin, plane.flight);
  const startedAt = sim.time;
  const log = { events: [], crashes: [], frames: [] };
  let path = null, look = 0, stick = {};
  for (let t = 0; t < 180; t += 0.05) {
    if (plane.mode === 'taxi' && !path) {
      path = directions(plane, opts.gate || plane.gate);
      if (opts.detour) path = opts.detour.concat(path);
    }
    if ((look -= 0.05) <= 0) {
      look = 0.1;
      stick = plane.mode === 'taxi' && path ? driver(plane, path) : land(plane, e);
      if (opts.stall && plane.mode === 'taxi') stick = { turn: 0, throttle: 0 };
    }
    sim.input(pilot, stick);
    const out = sim.tick(0.05, [pilot]);
    log.events.push(...out.events);
    log.crashes.push(...out.crashes);
    if (plane.mode === 'taxi') log.frames.push(sim.frame().find((q) => q.id === plane.id));
    if (out.crashes.length || plane.mode === 'parked' || plane.gone) break;
  }
  log.took = Math.round(sim.time - startedAt);
  log.rollTaxi = Math.round(sim.time - (plane.landedAt || sim.time));
  log.plane = plane;
  log.sim = sim;
  return log;
}

// TAXI_TRACE=<seed> prints one flight's taxi once a second; TAXI_DEBUG=1 lists every flight.
if (process.env.TAXI_TRACE) { const f = flight(Number(process.env.TAXI_TRACE)); f.frames.filter((q, i) => q && i % 20 === 0).forEach((q) => console.log(q.x, q.y, q.h, q.v, q.t, q.w)); process.exit(0); }
// 1. Every runway, many gates: land, turn off, follow directions, park. About a minute each.
const times = [];
const flights = [];
for (let seed = 1; seed <= 24; seed++) flights.push(flight(seed));
if (process.env.TAXI_DEBUG) {
  flights.forEach((f, i) => console.log(i + 1, f.plane.runway, 'gate', f.plane.gate, f.plane.mode, 'took', f.took, 'roll+taxi', f.rollTaxi,
    f.events.map((ev) => ev.type).join(','), f.crashes.map((c) => c.text).join()));
}
for (let seed = 1; seed <= 24; seed++) {
  const f = flights[seed - 1];
  // Landing the wrong way (tailwind) or a heavy on the short runway are landing rules, not taxi ones.
  const types = f.events.map((ev) => ev.type).filter((t) => t !== 'tailwind' && t !== 'shortRunway');
  assert.equal(f.crashes.length, 0, 'seed ' + seed + ' crashed: ' + (f.crashes[0] && f.crashes[0].text));
  assert.equal(f.plane.mode, 'parked', 'seed ' + seed + ' parked (events: ' + types + ')');
  assert.deepEqual(types, ['parked'], 'seed ' + seed + ' clean taxi');
  assert.ok(f.took <= 80, 'seed ' + seed + ' whole flight took ' + f.took + ' s');
  times.push(f.rollTaxi);
}
times.sort((a, b) => a - b);
console.log('rollout + taxi seconds:', times.join(' '));
assert.ok(times[Math.floor(times.length / 2)] <= 40, 'rollout plus taxi is around half a minute (median ' + times[Math.floor(times.length / 2)] + ')');

// 2. The frames say what's under a driven plane, for the cockpit.
const f2 = flight(3);
const under = new Set(f2.frames.map((q) => q && q.w).filter(Boolean));
assert.ok([...under].some((w) => /^RWY /.test(w)) && [...under].some((w) => /^GATE /.test(w)), 'frames name the pavement: ' + [...under]);

// 3. Stopping at the wrong gate counts, once, and doesn't finish the flight.
{
  const right = flight(5).plane.gate;
  const wrong = airport.gates.find((g) => g.name !== right);
  const f = flight(5, { gate: wrong.name }); // the pilot misheard: drives to the wrong gate and waits there
  const wrongs = f.events.filter((ev) => ev.type === 'wrongGate');
  assert.equal(wrongs.length, 1, 'wrong gate counted once: ' + f.events.map((ev) => ev.type));
  assert.equal(wrongs[0].at, wrong.name);
  assert.notEqual(f.plane.mode, 'parked', 'the wrong gate does not finish the flight');
}

// 4. Cutting across the grass counts, and the grass is slow.
{
  const f = flight(1, { detour: [{ x: 3000, y: 1700 }] }); // between the south runway and taxiway A
  const types = f.events.map((ev) => ev.type);
  assert.ok(types.includes('grass'), 'grass counted: ' + types);
  // Each time it rolls onto the grass it slows to a crawl within a second and a half.
  let run = 0, fastOnGrass = 0;
  for (const q of f.frames) { run = q && q.w === 'GRASS' ? run + 1 : 0; if (run > 30 && q.v > 7 * 1.944 + 1) fastOnGrass++; }
  assert.equal(fastOnGrass, 0, 'slow on the grass');
}

// 5. Driving into the terminal is a crash.
{
  const f = flight(2, { detour: [{ x: 3300, y: 1800 }, { x: 3300, y: 2100 }] });
  assert.equal(f.crashes.length, 1, 'terminal crash');
  assert.match(f.crashes[0].text, /terminal/);
  assert.equal(f.crashes[0].type, 'ground');
}

// 6. Sitting still: late after a minute, towed away after two minutes.
{
  const f = flight(4, { stall: true });
  const types = f.events.map((ev) => ev.type);
  assert.deepEqual(types, ['late', 'towed'], 'late then towed: ' + types);
  assert.ok(f.plane.gone, 'towed planes are gone');
}

// 7. The runway stays occupied until the plane turns off it.
{
  const sim = createSim(airport, { rand: seeded(9), aiStart: 1e9, calm: true });
  for (let i = 0; i < 40 && !sim.planeOf('bot'); i++) sim.tick(0.05, ['bot']);
  sim.setRunway('bot', '27L');
  const e = runwayEnds(airport).find((x) => x.name === '27L');
  const p = sim.planeOf('bot');
  for (let t = 0; t < 40 && p.mode !== 'taxi'; t += 0.05) { sim.input('bot', land(p, e)); sim.tick(0.05, ['bot']); }
  assert.equal(p.mode, 'taxi', 'rolled out and driving');
  for (let t = 0; t < 3; t += 0.05) { sim.input('bot', { turn: 0, throttle: 0 }); sim.tick(0.05, ['bot']); }
  assert.equal(sim.runwayStatus().find((r) => r.name === '09R/27L').status, 'occupied', 'stopped on the runway: occupied');
  // Aborting on the ground tows the plane away.
  assert.ok(sim.abort('bot').towed, 'abort on the ground tows');
  sim.tick(0.05, ['bot']);
  assert.equal(sim.runwayStatus().find((r) => r.name === '09R/27L').status, 'free', 'towed: runway free');
}

// 8. A pilot who leaves mid-taxi: the plane finds its own way to the gate.
{
  const sim = createSim(airport, { rand: seeded(6), aiStart: 1e9, calm: true });
  for (let i = 0; i < 40 && !sim.planeOf('bot'); i++) sim.tick(0.05, ['bot']);
  sim.setRunway('bot', '27L');
  const e = runwayEnds(airport).find((x) => x.name === '27L');
  const p = sim.planeOf('bot');
  for (let t = 0; t < 40 && p.mode !== 'taxi'; t += 0.05) { sim.input('bot', land(p, e)); sim.tick(0.05, ['bot']); }
  for (let t = 0; t < 120 && p.mode !== 'parked'; t += 0.05) sim.tick(0.05, []);
  assert.equal(p.mode, 'parked', 'taxied itself in');
}

// 9. Pins: one controller per flight, AI flights can't be pinned, and parking names the controller
// (the server swaps the two players' roles, and scores the controller's bonus).
{
  const f = flight(7, { pin: 'tower1' });
  assert.equal(f.plane.mode, 'parked');
  const parked = f.events.find((ev) => ev.type === 'parked');
  assert.equal(parked.controller, 'tower1', 'the parked event names the controller');
  assert.equal(parked.pilot, 'bot');

  const sim = createSim(airport, { rand: seeded(8), aiStart: 1, calm: true });
  for (let i = 0; i < 40 && !sim.planeOf('bot'); i++) sim.tick(0.05, ['bot']);
  const fl = sim.planeOf('bot').flight;
  assert.ok(sim.pin('c1', fl).pinned);
  assert.ok(sim.pin('c1', fl).pinned, 'pinning your own flight again is fine');
  assert.throws(() => sim.pin('c2', fl), /already pinned/);
  sim.releasePins('c1');
  assert.ok(sim.pin('c2', fl).pinned, 'free again once the controller lets go');
  for (let i = 0; i < 400 && !sim.planes.some((q) => q.kind === 'ai'); i++) sim.tick(0.05, ['bot']);
  const ai = sim.planes.find((q) => q.kind === 'ai');
  assert.throws(() => sim.pin('c1', ai.flight), /AI flights/);
}

console.log('PASS taxi');
