'use strict';
// Phase 7: scores. Every event on a flight scores for its pilot and for every controller who pinned
// it; commendations add on top; the team total is everyone's added up. Also checks that a real
// simulated flight leaves the right events behind for scoring.
// Run: node test-score.js (npm test runs it too).

const assert = require('assert');
const { POINTS, score, highlights } = require('./lib/score');
const { createSim, APPROACH } = require('./lib/sim');
const { AIRPORTS, runwayEnds } = require('./lib/airports');

const players = [
  { id: 'pa', name: 'Ann', team: 'pilot' },
  { id: 'pb', name: 'Bob', team: 'pilot' },
  { id: 'c1', name: 'Cat', team: 'controller' },
  { id: 'c2', name: 'Dan', team: 'controller' },
];

// ---- The rules, on a hand-made ledger.
{
  const ledger = [
    // Ann lands well and parks on time; Cat helped the whole way.
    { flight: 'A10', helpers: ['c1'], events: [
      { type: 'goodLanding', pilot: 'pa' }, { type: 'onTime', pilot: 'pa' },
      { type: 'parked', pilot: 'pa', onTime: true },
    ] },
    // Bob aborts (his), then Ann picks the plane up and crashes it. Cat and Dan both pinned it.
    { flight: 'B20', helpers: ['c1', 'c2'], events: [
      { type: 'abort', pilot: 'pb' }, { type: 'crash', pilot: 'pa' }, { type: 'nearMiss', pilot: null },
    ] },
    // Things that aren't scored are ignored.
    { flight: 'C30', helpers: [], events: [{ type: 'somethingNew', pilot: 'pb' }] },
  ];
  const s = score(ledger, players, { pa: ['c1', 'pb'], c2: ['c1'] });
  const of = (id) => s.players.find((p) => p.id === id);
  const flight1 = POINTS.goodLanding + POINTS.onTime + POINTS.parked + POINTS.parkedOnTime;
  assert.equal(of('pa').score, flight1 + POINTS.crash, 'Ann: her landing and her crash');
  assert.equal(of('pb').score, POINTS.abort + POINTS.commendation, 'Bob: his abort, one commendation');
  assert.equal(of('c1').score, flight1 + POINTS.abort + POINTS.crash + POINTS.nearMiss + 2 * POINTS.commendation, 'Cat: both flights she pinned, and 2 commendations');
  assert.equal(of('c2').score, POINTS.abort + POINTS.crash + POINTS.nearMiss, 'Dan: only the flight he pinned');
  assert.equal(of('c1').commended, 2);
  assert.equal(of('c1').flights, 2, 'Cat helped 2 flights');
  assert.equal(s.team, s.players.reduce((t, p) => t + p.score, 0), 'team total adds up');
  assert.ok(s.players[0].score >= s.players[1].score, 'best first');
  assert.ok(of('c2').score < 0, 'scores can go negative');
  assert.ok(of('pb').counts.abort === 1 && of('pa').counts.crash === 1, 'counts per kind');

  const h = highlights(s);
  const hl = (t) => h.find((x) => x.title === t);
  assert.equal(hl('Smoothest pilot').name, 'Ann');
  assert.equal(hl('Busiest controller').name, 'Cat');
  assert.equal(hl('Most crashes').name, 'Ann');
  assert.equal(hl('Most commended').name, 'Cat');
  assert.ok(!hl('Lost on the ground'), 'no award when nobody did it');
}

// ---- A real flight: landing, a wrong runway, a pin, then a crash, all end up in the ledger.
{
  let seed = 7;
  const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const airport = AIRPORTS.small;
  const sim = createSim(airport, { rand, calm: true, aiStart: 99999 });
  const pilots = ['pa'];
  for (let i = 0; i < 400 && !sim.planeOf('pa'); i++) sim.tick(0.05, pilots);
  const p = sim.planeOf('pa');
  sim.pin('c1', p.flight, true);
  sim.pin('c1', p.flight, false); // unpinning later still counts as having helped
  // Type 27R, then fly onto 27L by being put there: easiest is to type 27L and pretend 27R was said.
  sim.setRunway('pa', '27L');
  p.runway = '27R';
  const e = runwayEnds(airport).find((x) => x.name === '27L');
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const turnTo = (a, b) => ((b - a + 540) % 360) - 180;
  for (let i = 0; i < 2000 && p.mode === 'approach'; i++) {
    const h = (e.heading * Math.PI) / 180;
    const dx = p.x - e.threshold.x, dy = p.y - e.threshold.y;
    const along = dx * Math.sin(h) - dy * Math.cos(h);
    const across = dx * Math.cos(h) + dy * Math.sin(h);
    const slope = Math.max(0, (APPROACH.aim - along) * APPROACH.slope);
    const vs = p.alt < 45 ? -10 : -p.spd * APPROACH.slope + (slope - p.alt) * 0.6;
    sim.input('pa', { turn: clamp(turnTo(p.hdg, e.heading - clamp(across * 0.4, -12, 12)) / 6, -1, 1), pitch: clamp(vs / 100, -1, 1), throttle: 0.1, gear: true });
    sim.tick(0.05, pilots);
  }
  assert.equal(p.mode, 'rollout', 'landed');
  const types = p.events.map((x) => x.type);
  assert.ok(types.includes('goodLanding') || types.includes('hardLanding'), 'landing graded: ' + types);
  assert.ok(types.includes('wrongRunway'), 'wrong runway counted');
  // Drive into the terminal for a ground crash.
  for (let i = 0; i < 600 && p.mode === 'rollout'; i++) { sim.input('pa', { throttle: 0 }); sim.tick(0.05, pilots); }
  const t = airport.terminal;
  Object.assign(p, { x: t.x + t.w / 2, y: t.y + t.h / 2 });
  sim.tick(0.05, pilots);
  assert.ok(p.events.some((x) => x.type === 'crash' && x.pilot === 'pa'), 'crash counted for the pilot');
  // Cleared off the map, it stays in the ledger with its helper.
  for (let i = 0; i < 200; i++) sim.tick(0.05, pilots);
  const rec = sim.ledger().find((f) => f.flight === p.flight);
  assert.ok(rec, 'finished flight kept for scoring');
  assert.deepEqual(rec.helpers, ['c1']);
  const s = score(sim.ledger(), players, {});
  const c1 = s.players.find((x) => x.id === 'c1');
  assert.equal(c1.counts.crash, 1, 'the controller shares the crash');
  assert.equal(c1.counts.wrongRunway, 1, 'and the wrong runway');
}

console.log('PASS score');
