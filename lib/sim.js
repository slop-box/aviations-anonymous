'use strict';
// The flight simulation: planes arrive at the edge of the map and circle there, pilots are handed
// planes, fly them with the joystick and throttle, and type a runway to be placed on final approach.
//
// Units: metres and seconds for position and speed, feet for altitude, compass degrees for heading.
// Everything is much faster than real life, so a landing and taxi fit in about a minute.

const { runwayEnds, normaliseRunway } = require('./airports');

const MIN_SPEED = 70;          // m/s with the throttle closed
const MAX_SPEED = 180;         // m/s at full throttle
const ACCEL = 15;              // m/s per second toward the throttle's speed
const MAX_TURN = 25;           // degrees per second at full stick
const HOLD_TURN = 8;           // degrees per second while circling on autopilot
const MAX_CLIMB = 250;         // feet per second at full stick
const MAX_ALT = 9000;
const APPROACH_DIST = 1350;    // metres before the threshold where a typed runway puts the plane
const APPROACH_ALT = 900;      // feet
const APPROACH_SPEED = 85;     // m/s, about 15 seconds to the threshold
const SPAWN_GAP = 6;           // seconds between new planes
const REMOVE_AFTER = 4;        // seconds a landed or crashed plane stays on the map
const INPUT_TIMEOUT = 1;       // seconds without input before the stick recentres (dropped phone)
const EDGE_MARGIN = 800;       // metres past the map edge before a plane is turned back
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
const SIZES = [['light', 0.4], ['medium', 0.5], ['heavy', 0.1]];

const rad = (d) => (d * Math.PI) / 180;
const wrap = (d) => ((d % 360) + 360) % 360;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// Signed smallest turn from heading a to heading b, in degrees (-180..180).
const turnTo = (a, b) => ((b - a + 540) % 360) - 180;

function createSim(airport, rand) {
  rand = rand || Math.random;
  const ends = runwayEnds(airport);
  const planes = [];
  let nextId = 1;
  let time = 0;
  let lastSpawn = -Infinity;

  function pickSize() {
    let r = rand();
    for (const [size, p] of SIZES) { if (r < p) return size; r -= p; }
    return 'medium';
  }

  function newFlight() {
    for (let i = 0; i < 200; i++) {
      const f = LETTERS[Math.floor(rand() * LETTERS.length)] + (10 + Math.floor(rand() * 90));
      if (!planes.some((p) => p.flight === f)) return f;
    }
    return 'X' + nextId;
  }

  function spawn() {
    // A random point just inside the edge, heading roughly toward the middle.
    const inset = 400;
    const side = Math.floor(rand() * 4);
    const along = 0.15 + rand() * 0.7;
    const x = side === 0 ? inset : side === 1 ? airport.w - inset : along * airport.w;
    const y = side === 2 ? inset : side === 3 ? airport.h - inset : along * airport.h;
    const toCentre = wrap((Math.atan2(airport.w / 2 - x, -(airport.h / 2 - y)) * 180) / Math.PI);
    planes.push({
      id: nextId++,
      flight: newFlight(),
      size: pickSize(),
      x, y,
      hdg: wrap(toCentre + (rand() - 0.5) * 60),
      alt: 3000 + Math.round(rand() * 6) * 500,
      spd: 110,
      throttle: (110 - MIN_SPEED) / (MAX_SPEED - MIN_SPEED),
      turn: 0, pitch: 0, inputAt: 0,
      holdDir: rand() < 0.5 ? -1 : 1,
      mode: 'holding', // holding | manual | approach | landed | crashed
      runway: null,
      pilot: null,
      doneAt: null,
    });
    lastSpawn = time;
  }

  function flying(p) { return p.mode === 'holding' || p.mode === 'manual' || p.mode === 'approach'; }

  // Where the plane is relative to a runway end: metres along the centreline from the threshold,
  // and metres to the side of it.
  function onRunway(p) {
    for (const e of ends) {
      const dx = p.x - e.threshold.x, dy = p.y - e.threshold.y;
      const h = rad(e.heading);
      const along = dx * Math.sin(h) - dy * Math.cos(h);
      const across = dx * Math.cos(h) + dy * Math.sin(h);
      if (along >= -30 && along <= e.length + 30 && Math.abs(across) <= e.width / 2 + 10) return e;
    }
    return null;
  }

  // pilots: public ids of the pilots who should be flying, oldest first.
  function tick(dt, pilots) {
    time += dt;

    // Keep a couple of planes waiting beyond one per pilot, so there's always traffic.
    const inAir = planes.filter(flying).length;
    if (inAir < pilots.length + 2 && time - lastSpawn >= (inAir < pilots.length ? 1 : SPAWN_GAP)) spawn();

    // Hand waiting planes to pilots without one, oldest plane first.
    for (const pilot of pilots) {
      if (planes.some((p) => p.pilot === pilot && p.doneAt === null)) continue;
      const free = planes.find((p) => !p.pilot && p.mode === 'holding');
      if (free) free.pilot = pilot;
    }

    for (const p of planes) {
      if (!flying(p)) {
        p.spd = Math.max(0, p.spd - 30 * dt); // roll out or skid to a stop
        p.x += Math.sin(rad(p.hdg)) * p.spd * dt;
        p.y -= Math.cos(rad(p.hdg)) * p.spd * dt;
        continue;
      }
      if (time - p.inputAt > INPUT_TIMEOUT) { p.turn = 0; p.pitch = 0; }

      let turnRate;
      const outside = p.x < -EDGE_MARGIN || p.y < -EDGE_MARGIN || p.x > airport.w + EDGE_MARGIN || p.y > airport.h + EDGE_MARGIN;
      if (outside) {
        // Wandered off the map: turn back toward the middle.
        const toCentre = wrap((Math.atan2(airport.w / 2 - p.x, -(airport.h / 2 - p.y)) * 180) / Math.PI);
        turnRate = clamp(turnTo(p.hdg, toCentre), -MAX_TURN, MAX_TURN);
      } else if (p.mode === 'holding') {
        turnRate = HOLD_TURN * p.holdDir;
      } else {
        turnRate = p.turn * MAX_TURN;
      }
      p.hdg = wrap(p.hdg + turnRate * dt);
      if (p.mode !== 'holding') p.alt = clamp(p.alt + p.pitch * MAX_CLIMB * dt, -1, MAX_ALT);

      const target = MIN_SPEED + p.throttle * (MAX_SPEED - MIN_SPEED);
      p.spd += clamp(target - p.spd, -ACCEL * dt, ACCEL * dt);
      p.x += Math.sin(rad(p.hdg)) * p.spd * dt;
      p.y -= Math.cos(rad(p.hdg)) * p.spd * dt;

      // Stand-in touchdown until phase 3 judges landings properly: reaching the ground on a runway
      // lands, anywhere else crashes.
      if (p.alt <= 0) {
        p.alt = 0;
        p.mode = onRunway(p) ? 'landed' : 'crashed';
        p.doneAt = time;
      }
    }

    // Clear away finished planes; their pilots get new ones next tick.
    for (let i = planes.length - 1; i >= 0; i--) {
      if (planes[i].doneAt !== null && time - planes[i].doneAt > REMOVE_AFTER) planes.splice(i, 1);
    }
    // Pilots who left the session give their planes back to the queue.
    for (const p of planes) if (p.pilot && !pilots.includes(p.pilot) && p.doneAt === null) { p.pilot = null; p.mode = 'holding'; }
  }

  function planeOf(pilot) {
    return planes.find((p) => p.pilot === pilot && p.doneAt === null) || null;
  }

  // Joystick and throttle from a pilot's phone. turn and pitch are -1..1, throttle 0..1.
  function input(pilot, msg) {
    const p = planeOf(pilot);
    if (!p || !flying(p)) return;
    const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v) ? clamp(v, lo, hi) : 0);
    p.turn = num(msg.turn, -1, 1);
    p.pitch = num(msg.pitch, -1, 1);
    if (typeof msg.throttle === 'number') p.throttle = num(msg.throttle, 0, 1);
    p.inputAt = time;
    if (p.mode === 'holding' && (Math.abs(p.turn) > 0.05 || Math.abs(p.pitch) > 0.05)) p.mode = 'manual';
  }

  // A typed runway places the plane on final approach for it.
  function setRunway(pilot, text) {
    const p = planeOf(pilot);
    if (!p) throw new Error('You have no plane yet');
    if (!flying(p)) throw new Error('Your plane is already down');
    const name = normaliseRunway(text);
    if (!name) throw new Error('Type a runway number, like 27');
    const end = ends.find((e) => e.name === name);
    if (!end) throw new Error('There is no runway ' + name + ' here');
    const h = rad(end.heading);
    p.x = end.threshold.x - Math.sin(h) * APPROACH_DIST;
    p.y = end.threshold.y + Math.cos(h) * APPROACH_DIST;
    p.hdg = end.heading;
    p.alt = APPROACH_ALT;
    p.spd = APPROACH_SPEED;
    p.throttle = (APPROACH_SPEED - MIN_SPEED) / (MAX_SPEED - MIN_SPEED);
    p.turn = 0; p.pitch = 0;
    p.mode = 'approach';
    p.runway = name;
    return { runway: name };
  }

  // What the TV and phones get 20 times a second. Kept small: short keys, whole numbers.
  function frame() {
    return planes.map((p) => ({
      id: p.id, f: p.flight, s: p.size,
      x: Math.round(p.x), y: Math.round(p.y), h: Math.round(p.hdg),
      a: Math.max(0, Math.round(p.alt)), v: Math.round(p.spd * 1.944), // knots
      t: Math.round(p.throttle * 100) / 100,
      m: p.mode, r: p.runway, p: p.pilot,
    }));
  }

  return { tick, input, setRunway, frame, planeOf, planes };
}

module.exports = { createSim };
