'use strict';
// Flies many approaches against the simulation directly, with scripted pilots, to check that the
// landing is a skill: a practised pilot lands most of the time and a careless one doesn't.
// Run: node test-landing.js (npm test runs it too).

const assert = require('assert');
const { createSim, APPROACH } = require('./lib/sim');
const { AIRPORTS, runwayEnds } = require('./lib/airports');

const rad = (d) => (d * Math.PI) / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const turnTo = (a, b) => ((b - a + 540) % 360) - 180;

// A small seeded random, so a run is repeatable.
function seeded(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}

// What the cockpit's needles show, worked out the same way the phone does.
function needles(p, e) {
  const h = rad(e.heading);
  const dx = p.x - e.threshold.x, dy = p.y - e.threshold.y;
  const along = dx * Math.sin(h) - dy * Math.cos(h);
  const across = dx * Math.cos(h) + dy * Math.sin(h);
  return { along, across, slope: Math.max(0, (APPROACH.aim - along) * APPROACH.slope) };
}

// Pilots. Each gets the plane and the runway end, and returns stick and throttle. They only look
// a few times a second, like a thumb on a phone.
const PILOTS = {
  // Gear down, follows the needles, flares near the ground, brakes on the runway.
  practised(p, e) {
    if (p.mode === 'rollout') return { throttle: 0 };
    const n = needles(p, e);
    const wantHdg = e.heading - clamp(n.across * 0.4, -12, 12);
    const turn = clamp(turnTo(p.hdg, wantHdg) / 6, -1, 1);
    const onSlope = -p.spd * APPROACH.slope + (n.slope - p.alt) * 0.6;
    const vs = p.alt < 45 ? -10 : onSlope;
    return { turn, pitch: clamp(vs / 100, -1, 1), throttle: 0.1, gear: true };
  },
  // Gear down and pushes the nose down a bit, but never lines up or flares.
  careless(p) {
    if (p.mode === 'rollout') return { throttle: 0.5 };
    return { turn: 0, pitch: -0.5, throttle: 0.4, gear: true };
  },
};

function fly(style, seed) {
  const sim = createSim(AIRPORTS.small, { rand: seeded(seed), aiStart: 1e9 });
  const ends = runwayEnds(AIRPORTS.small);
  const pilot = 'bot';
  for (let i = 0; i < 40 && !sim.planeOf(pilot); i++) sim.tick(0.05, [pilot]);
  const runway = ['27L', '27R', '09L', '09R'][seed % 4];
  sim.setRunway(pilot, runway);
  const e = ends.find((x) => x.name === runway);
  const plane = sim.planeOf(pilot);
  let result = null, look = 0, stick = {};
  for (let t = 0; t < 60 && !result; t += 0.05) {
    if ((look -= 0.05) <= 0) { look = 0.2; stick = PILOTS[style](plane, e); }
    sim.input(pilot, stick);
    const out = sim.tick(0.05, [pilot]);
    if (out.crashes.length) result = 'crash';
    else if (out.touchdowns.length && !plane.grade) result = 'crash';
    else if (out.landed.length) result = plane.grade;
  }
  return { result: result || 'none', took: Math.round(plane.landedAt || 0) };
}

const tally = {};
for (const style of Object.keys(PILOTS)) {
  const t = tally[style] = { good: 0, hard: 0, crash: 0, none: 0 };
  for (let seed = 1; seed <= 40; seed++) t[fly(style, seed).result]++;
}
console.log(JSON.stringify(tally));
assert.ok(tally.practised.good + tally.practised.hard >= 36, 'a practised pilot lands nearly every time');
assert.ok(tally.practised.good >= 24, 'and mostly lands well');
assert.ok(tally.careless.good === 0, 'a careless pilot never lands well');
assert.ok(tally.careless.crash >= 10, 'and often crashes');
console.log('PASS landing');
