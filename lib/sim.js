'use strict';
// The flight simulation.
//
// Player planes arrive at the edge of the map and circle there until a pilot is handed one. Pilots
// fly with the joystick, throttle and gear, and type a runway to be placed on final approach.
// AI planes follow a timetable: arrivals fly straight in, land and taxi to a gate; departures taxi
// out, take off and climb away. They never dodge anyone.
//
// Every crash freezes the game for a slow-motion replay: tick() returns the crash, with the last few
// seconds of positions, and the server pauses the simulation while the TV plays it.
//
// Units: metres and seconds for position and speed, feet for altitude, compass degrees for heading.
// Everything is much faster than real life, so a landing and taxi fit in about a minute.

const { runwayEnds, normaliseRunway, taxiGraph, route } = require('./airports');

const MIN_SPEED = 70;          // m/s with the throttle closed
const MAX_SPEED = 180;         // m/s at full throttle
const GEAR_DRAG = 0.8;         // top speed with the gear down
const ACCEL = 15;              // m/s per second toward the throttle's speed
const MAX_TURN = 25;           // degrees per second at full stick
const HOLD_TURN = 8;           // degrees per second while circling on autopilot
const MAX_CLIMB = 250;         // feet per second at full stick
const MAX_ALT = 9000;
const APPROACH_DIST = 1050;    // metres before the threshold where a typed runway puts the plane
const APPROACH_SPEED = 80;     // m/s, about 15 seconds to touchdown
const AIM = 300;               // metres past the threshold where the glide slope meets the runway
const SLOPE = 0.4;             // feet of height per metre out on the glide slope (about 7°, steep for a game)
const APPROACH_TURN = 10;      // degrees per second at full stick on approach: finer than in open air
const APPROACH_CLIMB = 100;    // feet per second at full stick on approach (following the slope is about a third)
const MISSED = 4000;           // metres out where an approach gives up and becomes free flight
// Judging a touchdown. Each pair is [good up to, hard up to]; past the second it's a crash.
const SINK = [20, 70];         // feet per second of descent
const TOUCH_SPEED = [75, 100]; // m/s (about 145 and 195 knots)
const SKEW = [6, 20];          // degrees off the runway heading
const ROLL_BRAKE = [2.5, 10];  // m/s² of braking on rollout at full and at closed throttle
const ROLL_STRAIGHTEN = 8;     // degrees per second the nose wheel straightens the plane on rollout
const LANDED_PAUSE = 2;        // seconds after rolling out before the pilot gets a new plane
const CRASH_COOLDOWN = 3;      // seconds after a crash replay before the pilot gets a new plane
const TAXI_SPEED = 25;         // m/s, fast on purpose
const SPAWN_GAP = 6;           // seconds between new player planes
const REMOVE_AFTER = 4;        // seconds a crashed plane stays on the map
const INPUT_TIMEOUT = 1;       // seconds without input before the stick recentres (dropped phone)
const EDGE_MARGIN = 800;       // metres past the map edge before a plane is turned back
const AIR_HIT = 50;            // metres apart, horizontally, that counts as a mid-air collision
const AIR_HIT_ALT = 120;       // ...if also this close in altitude (feet)
const GROUND_HIT = 32;         // metres apart on the ground
const REPLAY_SECONDS = 2.5;    // how much of the lead-up the crash replay shows
const AI_APPROACH = 3000;      // metres out an AI arrival starts its straight-in approach
const AI_SPEED = 75;           // m/s on approach
const GLIDE = Math.tan((3 * Math.PI) / 180) * 3.28; // feet of height per metre out, a 3° slope
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
const SIZES = [['light', 0.4], ['medium', 0.5], ['heavy', 0.1]];
const CITIES = ['Gravy Falls', 'Port Soggy', 'Lake Nowhere', 'Mt. Wobble', 'Snorkel Bay', 'Fort Biscuit', 'Old Pudding', 'Saint Ugh', 'Upper Muddle', 'Tumbleweed'];

const rad = (d) => (d * Math.PI) / 180;
const wrap = (d) => ((d % 360) + 360) % 360;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const turnTo = (a, b) => ((b - a + 540) % 360) - 180; // signed smallest turn from a to b
const FLYING = { holding: 1, manual: 1, approach: 1, final: 1, climb: 1 };
const ON_GROUND = { rollout: 1, taxi: 1, takeoff: 1, parked: 1 };

function createSim(airport, opts) {
  opts = opts || {};
  const rand = opts.rand || Math.random;
  const calm = !!opts.calm; // no crosswind or jitter on approach, for tests that fly by script
  const ends = runwayEnds(airport);
  const graph = taxiGraph(airport);
  const planes = [];
  const history = []; // recent frames for crash replays: { time, planes }
  let nextId = 1;
  let time = 0;
  let lastSpawn = -Infinity;

  // ---------- flights ----------

  function pick(list) { return list[Math.floor(rand() * list.length)]; }
  function pickSize() {
    let r = rand();
    for (const [size, p] of SIZES) { if (r < p) return size; r -= p; }
    return 'medium';
  }
  function newFlight() {
    for (let i = 0; i < 200; i++) {
      const f = pick(LETTERS) + (10 + Math.floor(rand() * 90));
      if (!planes.some((p) => p.flight === f) && !timetable.some((t) => t.flight === f)) return f;
    }
    return 'X' + nextId;
  }
  // The runways the AI is using: the ones facing the airport's active heading.
  const activeEnds = ends.filter((e) => Math.abs(turnTo(e.heading, airport.activeHeading)) < 45);
  function gateFree(g) { return !planes.some((p) => p.gate === g.name && p.doneAt === null); }
  function pickGate() {
    const free = airport.gates.filter(gateFree);
    return pick(free.length ? free : airport.gates).name;
  }
  function plane(fields) {
    const p = Object.assign({
      id: nextId++, flight: newFlight(), size: pickSize(), kind: 'player',
      x: 0, y: 0, hdg: 0, alt: 0, spd: 0, vs: 0, bank: 0,
      throttle: 0.4, turn: 0, pitch: 0, inputAt: 0, gear: false,
      holdDir: rand() < 0.5 ? -1 : 1, mode: 'holding', runway: null, pilot: null, lastPilot: null,
      abortedBy: [], path: null, doneAt: null, spawned: time,
      from: pick(CITIES), pax: 4 + Math.floor(rand() * 180), gate: pickGate(),
    }, fields);
    planes.push(p);
    return p;
  }

  function spawnPlayerPlane() {
    // A random point just inside the edge, heading roughly toward the middle.
    const inset = 400;
    const side = Math.floor(rand() * 4);
    const along = 0.15 + rand() * 0.7;
    const x = side === 0 ? inset : side === 1 ? airport.w - inset : along * airport.w;
    const y = side === 2 ? inset : side === 3 ? airport.h - inset : along * airport.h;
    const toCentre = wrap((Math.atan2(airport.w / 2 - x, -(airport.h / 2 - y)) * 180) / Math.PI);
    const p = plane({
      x, y, hdg: wrap(toCentre + (rand() - 0.5) * 60),
      alt: 3000 + Math.round(rand() * 6) * 500, spd: 110,
      throttle: (110 - MIN_SPEED) / (MAX_SPEED - MIN_SPEED),
      suggested: pick(activeEnds).name,
      land: Math.round(time + 60 + rand() * 60),       // scheduled landing, session seconds
      fuelEnd: Math.round(time + 240 + rand() * 300),  // when the tanks run dry
    });
    p.atGate = p.land + 45;
    if (p.size === 'heavy') p.suggested = longestActive().name;
    lastSpawn = time;
    return p;
  }
  function longestActive() { return activeEnds.slice().sort((a, b) => b.length - a.length)[0]; }

  // ---------- AI timetable ----------

  // Built up front so controllers can read it: an arrival or departure every 25-45 seconds.
  const timetable = [];
  (function buildTimetable() {
    let t = opts.aiStart || 20;
    for (let i = 0; i < 80; i++) {
      const arrive = rand() < 0.5;
      const size = pickSize();
      const end = size === 'heavy' ? longestActive() : pick(activeEnds);
      timetable.push({ flight: null, kind: arrive ? 'arrival' : 'departure', runway: end.name, size, time: Math.round(t), started: false });
      t += 25 + rand() * 20;
    }
    for (const e of timetable) e.flight = newFlight();
  })();

  function startAi(entry) {
    entry.started = true;
    const end = ends.find((e) => e.name === entry.runway);
    const h = rad(end.heading);
    if (entry.kind === 'arrival') {
      // Starts far enough out to touch down right on time.
      const touch = 250;
      const dist = AI_APPROACH;
      plane({
        flight: entry.flight, size: entry.size, kind: 'ai', mode: 'final', runway: end.name, gear: true,
        x: end.threshold.x - Math.sin(h) * (dist - touch), y: end.threshold.y + Math.cos(h) * (dist - touch),
        hdg: end.heading, spd: AI_SPEED, alt: dist * GLIDE, end, touch,
      });
    } else {
      // Pushes back from a gate and taxis to the runway, then takes off.
      const gateName = pickGate(); // once: picking inside find() would pick a new gate per comparison
      const gate = airport.gates.find((g) => g.name === gateName);
      const start = graph.node(gate.x, gate.y);
      const to = graph.node(end.threshold.x, end.threshold.y);
      const path = route(graph, start, to, false);
      if (!path) return;
      plane({
        flight: entry.flight, size: entry.size, kind: 'ai', mode: 'taxi', runway: end.name, gear: true,
        x: gate.x, y: gate.y, hdg: 0, spd: 0, alt: 0, gate: gate.name, end,
        path: path.slice(1).map((n) => ({ x: n.x, y: n.y })), then: 'takeoff',
      });
    }
  }

  // After landing: roll out, then taxi to the plane's gate along the taxiways.
  function taxiToGate(p) {
    const end = p.end;
    const h = rad(end.heading);
    const along = (n) => (n.x - end.threshold.x) * Math.sin(h) - (n.y - end.threshold.y) * Math.cos(h);
    const here = along(p);
    // The first turn-off ahead along this runway.
    const exits = [...graph.nodes.values()].filter((n) =>
      n.edges.some((e) => e.kind === 'runway' && e.name === 'R' + end.runway) &&
      n.edges.some((e) => e.kind !== 'runway') && along(n) >= here - 5);
    exits.sort((a, b) => along(a) - along(b));
    const gate = airport.gates.find((g) => g.name === p.gate) || airport.gates[0];
    const target = graph.node(gate.x, gate.y);
    for (const exit of exits) {
      const path = route(graph, exit, target, false);
      if (path) {
        p.path = path.map((n) => ({ x: n.x, y: n.y }));
        p.mode = 'taxi';
        p.then = 'park';
        return;
      }
    }
    p.mode = 'parked';
    p.doneAt = time;
  }

  // ---------- movement ----------

  // The runway end p is on, preferring the one it's facing (both ends cover the same pavement).
  function onRunway(p) {
    const byFacing = ends.slice().sort((a, b) => Math.abs(turnTo(p.hdg, a.heading)) - Math.abs(turnTo(p.hdg, b.heading)));
    for (const e of byFacing) {
      const dx = p.x - e.threshold.x, dy = p.y - e.threshold.y;
      const h = rad(e.heading);
      const along = dx * Math.sin(h) - dy * Math.cos(h);
      const across = dx * Math.cos(h) + dy * Math.sin(h);
      // Generous on purpose: a little short of the threshold or off the centreline still counts.
      if (along >= -150 && along <= e.length + 60 && Math.abs(across) <= e.width / 2 + 30) return e;
    }
    return null;
  }

  // Where p is relative to runway end e: metres past the threshold (negative before it), metres
  // right of the centreline, and the glide slope's height there in feet.
  function relTo(p, e) {
    const h = rad(e.heading);
    const dx = p.x - e.threshold.x, dy = p.y - e.threshold.y;
    const along = dx * Math.sin(h) - dy * Math.cos(h);
    const across = dx * Math.cos(h) + dy * Math.sin(h);
    return { along, across, slope: Math.max(0, (AIM - along) * SLOPE) };
  }

  function move(p, dt) {
    p.x += Math.sin(rad(p.hdg)) * p.spd * dt;
    p.y -= Math.cos(rad(p.hdg)) * p.spd * dt;
  }

  function flyPlayer(p, dt) {
    if (time - p.inputAt > INPUT_TIMEOUT) { p.turn = 0; p.pitch = 0; }
    let turnRate;
    const outside = p.x < -EDGE_MARGIN || p.y < -EDGE_MARGIN || p.x > airport.w + EDGE_MARGIN || p.y > airport.h + EDGE_MARGIN;
    if (outside) {
      const toCentre = wrap((Math.atan2(airport.w / 2 - p.x, -(airport.h / 2 - p.y)) * 180) / Math.PI);
      turnRate = clamp(turnTo(p.hdg, toCentre), -MAX_TURN, MAX_TURN);
    } else if (p.mode === 'holding') {
      turnRate = HOLD_TURN * p.holdDir;
    } else {
      turnRate = p.turn * (p.mode === 'approach' ? APPROACH_TURN : MAX_TURN);
    }
    p.hdg = wrap(p.hdg + turnRate * dt);
    p.bank = turnRate / MAX_TURN;
    if (p.mode === 'holding') {
      p.vs = p.alt < 2500 ? 60 : 0; // the autopilot climbs back to a safe height
      p.alt = Math.min(Math.max(2500, p.alt), p.alt + p.vs * dt);
    } else {
      // The stick's climb rate, not the height change: the last tick before touchdown is cut short.
      p.vs = p.alt >= MAX_ALT && p.pitch > 0 ? 0 : p.pitch * (p.mode === 'approach' ? APPROACH_CLIMB : MAX_CLIMB);
      p.alt = clamp(p.alt + p.vs * dt, -1, MAX_ALT);
    }
    const top = p.gear ? GEAR_DRAG : 1;
    const target = (MIN_SPEED + p.throttle * (MAX_SPEED - MIN_SPEED)) * top;
    p.spd += clamp(target - p.spd, -ACCEL * dt, ACCEL * dt);
    move(p, dt);
    if (p.mode === 'approach') {
      // A crosswind pushes the plane sideways off the centreline.
      const h = rad(p.approachEnd.heading);
      p.x += Math.cos(h) * p.drift * dt;
      p.y += Math.sin(h) * p.drift * dt;
      // Flown far away or past the runway: the approach is over, and it's free flight again.
      const r = relTo(p, p.approachEnd);
      if (p.alt > 0 && (r.along < -MISSED || r.along > p.approachEnd.length || Math.abs(r.across) > 800)) {
        p.mode = 'manual'; p.runway = null; p.approachEnd = null;
      }
    }
    if (p.alt <= 0) touchdown(p);
  }

  // Reaching the ground. Off the runway, or with the gear up, is a crash. On a runway the
  // touchdown is judged on sink rate, speed, line-up and where it touched: good, hard or crash.
  function touchdown(p) {
    p.alt = 0;
    const end = onRunway(p);
    if (!end) return crash([p], 'ground', p.flight + ' flew into the ground', ['INTO THE GROUND']);
    if (!p.gear) return crash([p], 'runway', p.flight + ' belly-flopped onto ' + end.name + ' with the gear up', ['ON RUNWAY ' + end.name + ' WITH THE GEAR UP']);
    const j = judge(p, end);
    if (j.crash) return crash([p], 'runway', p.flight + ' ' + j.crash[0] + ' ' + end.name, [j.crash[1] + ' ' + end.name]);
    p.mode = 'rollout';
    p.end = end;
    p.grade = j.grade;
    p.landedAt = time;
    touchdowns.push({
      flight: p.flight, pilot: p.pilot, runway: end.name, grade: j.grade, why: j.why,
      sink: Math.round(-p.vs), kt: Math.round(p.spd * 1.944), wrong: !!p.runway && p.runway !== end.name,
    });
  }

  // How a touchdown on runway end e went: { grade: 'good' | 'hard', why } or { crash: [text, you] }.
  function judge(p, e) {
    const r = relTo(p, e);
    const sink = -p.vs;
    const skew = Math.abs(turnTo(p.hdg, e.heading));
    const off = Math.abs(r.across);
    if (sink > SINK[1]) return { crash: ['slammed into', 'INTO RUNWAY, TOO STEEP ON'] };
    if (p.spd > TOUCH_SPEED[1]) return { crash: ['came in far too fast on', 'WAY TOO FAST ON'] };
    if (skew > SKEW[1]) return { crash: ['cartwheeled sideways onto', 'SIDEWAYS ONTO'] };
    const why = [];
    if (sink > SINK[0]) why.push('too steep');
    if (p.spd > TOUCH_SPEED[0]) why.push('too fast');
    if (skew > SKEW[0]) why.push('crooked');
    if (off > e.width / 2) why.push('off the edge');
    else if (off > e.width / 4) why.push('off centre');
    if (r.along < 0) why.push('short');
    else if (r.along > e.length / 2) why.push('long');
    // Off centre or long are fine on their own (long risks the far end); the rest make it hard.
    const hard = why.some((w) => w !== 'off centre' && w !== 'long');
    return { grade: hard ? 'hard' : 'good', why };
  }

  function flyAi(p, dt) {
    if (p.mode === 'final') {
      move(p, dt);
      const h = rad(p.end.heading);
      const out = -((p.x - p.end.threshold.x) * Math.sin(h) - (p.y - p.end.threshold.y) * Math.cos(h)) + p.touch;
      p.alt = Math.max(0, out * GLIDE);
      p.vs = -AI_SPEED * GLIDE;
      if (out <= 0) { p.alt = 0; p.vs = 0; p.mode = 'rollout'; }
    } else if (p.mode === 'climb') {
      p.spd = Math.min(140, p.spd + 6 * dt);
      p.alt += 45 * dt;
      p.vs = 45;
      move(p, dt);
      if (p.x < -1500 || p.y < -1500 || p.x > airport.w + 1500 || p.y > airport.h + 1500) p.gone = true;
    }
  }

  function groundMove(p, dt) {
    if (p.mode === 'rollout' && p.kind === 'player') {
      rollout(p, dt);
    } else if (p.mode === 'rollout') {
      p.spd = Math.max(TAXI_SPEED, p.spd - 10 * dt);
      move(p, dt);
      if (p.spd <= TAXI_SPEED + 0.1) taxiToGate(p);
    } else if (p.mode === 'taxi') {
      p.spd = Math.min(TAXI_SPEED, p.spd + 10 * dt);
      let step = p.spd * dt;
      while (step > 0 && p.path && p.path.length) {
        const n = p.path[0];
        const d = Math.hypot(n.x - p.x, n.y - p.y);
        if (d > 0.5) p.hdg = wrap((Math.atan2(n.x - p.x, -(n.y - p.y)) * 180) / Math.PI);
        if (d <= step) { p.x = n.x; p.y = n.y; step -= d; p.path.shift(); } else { move(p, step / p.spd); step = 0; }
      }
      if (!p.path || !p.path.length) {
        if (p.then === 'takeoff') { p.mode = 'takeoff'; p.hdg = p.end.heading; p.spd = 10; }
        else { p.mode = 'parked'; p.spd = 0; p.doneAt = time; }
      }
    } else if (p.mode === 'takeoff') {
      p.spd += 7 * dt;
      move(p, dt);
      if (p.spd >= 80) { p.mode = 'climb'; p.alt = 1; }
    }
  }

  // A player's rollout: the pilot brakes by closing the throttle, and the nose wheel straightens
  // the plane. Running off the end or the side is a crash. Once at taxi speed, the plane taxis
  // itself in (until phase 5) and the pilot moves on to a new plane.
  function rollout(p, dt) {
    const e = p.end;
    const brake = ROLL_BRAKE[0] + (1 - p.throttle) * (ROLL_BRAKE[1] - ROLL_BRAKE[0]);
    p.spd = Math.max(TAXI_SPEED, p.spd - brake * dt);
    p.hdg = wrap(p.hdg + clamp(turnTo(p.hdg, e.heading), -ROLL_STRAIGHTEN * dt, ROLL_STRAIGHTEN * dt));
    p.bank = 0; p.vs = 0;
    move(p, dt);
    const r = relTo(p, e);
    if (r.along > e.length + 40) return crash([p], 'runway', p.flight + ' ran off the end of ' + e.name, ['OFF THE END OF RUNWAY ' + e.name]);
    if (Math.abs(r.across) > e.width / 2 + 30) return crash([p], 'runway', p.flight + ' skidded off the side of ' + e.name, ['OFF THE SIDE OF RUNWAY ' + e.name]);
    if (p.spd <= TAXI_SPEED + 0.1) {
      if (p.pilot) { cooldown[p.pilot] = time + LANDED_PAUSE; p.lastPilot = p.pilot; p.pilot = null; }
      landed.push(p);
      taxiToGate(p);
    }
  }

  // ---------- collisions ----------

  let crashes = [];    // crashes found this tick, for the replay
  let landed = [];     // player planes that finished rolling out this tick
  let touchdowns = []; // player touchdowns this tick, judged
  // phrases: what each plane in list hit, for its pilot's "YOU CRASHED ..." screen.
  const cooldown = {}; // pilot -> time they get their next plane
  function crash(list, type, text, phrases) {
    const you = {};
    list.forEach((p, i) => {
      p.mode = 'crashed';
      p.doneAt = time;
      p.spd = Math.min(p.spd, 40);
      if (p.pilot) {
        you[p.pilot] = phrases[i];
        cooldown[p.pilot] = time + CRASH_COOLDOWN;
        p.lastPilot = p.pilot;
        p.pilot = null;
      }
    });
    crashes.push({
      type, text, you,
      flights: list.map((p) => p.flight),
      planes: list.map((p) => p.id),
      pilots: Object.keys(you),
      x: Math.round(list[0].x), y: Math.round(list[0].y), alt: Math.round(list[0].alt),
    });
  }

  function checkCollisions() {
    const live = planes.filter((p) => p.doneAt === null && !p.gone && p.mode !== 'crashed');
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const a = live[i], b = live[j];
        if (a.mode === 'crashed' || b.mode === 'crashed') continue;
        if (a.mode === 'holding' && b.mode === 'holding') continue; // the autopilot keeps them apart
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const aAir = a.alt > 0, bAir = b.alt > 0;
        if (aAir && bAir) {
          if (d < AIR_HIT && Math.abs(a.alt - b.alt) < AIR_HIT_ALT) {
            crash([a, b], 'midair', a.flight + ' and ' + b.flight + ' collided in mid-air', ['INTO ' + b.flight, 'INTO ' + a.flight]);
          }
        } else if (d < (aAir || bAir ? GROUND_HIT * 1.3 : GROUND_HIT) && Math.min(a.alt, b.alt) < 60 && Math.max(a.alt, b.alt) < 80) {
          const onRwy = onRunway(a) || onRunway(b);
          const where = onRwy ? ' ON RUNWAY ' + onRwy.name : ' ON THE GROUND';
          crash([a, b], onRwy ? 'runway' : 'ground', a.flight + ' and ' + b.flight + ' collided ' + (onRwy ? 'on runway ' + onRwy.name : 'on the ground'), ['INTO ' + b.flight + where, 'INTO ' + a.flight + where]);
        }
      }
    }
  }

  // ---------- the tick ----------

  // pilots: public ids of the pilots who should be flying, oldest first.
  // Returns { crashes, landed, touchdowns } for anything that happened this tick.
  function tick(dt, pilots) {
    time += dt;
    crashes = [];
    landed = [];
    touchdowns = [];

    // Keep a couple of planes waiting beyond one per pilot, so there's always traffic.
    const waiting = planes.filter((p) => p.kind === 'player' && FLYING[p.mode]).length;
    if (waiting < pilots.length + 2 && time - lastSpawn >= (waiting < pilots.length ? 1 : SPAWN_GAP)) spawnPlayerPlane();
    for (const t of timetable) {
      // Arrivals start early enough to touch down on time.
      const lead = t.kind === 'arrival' ? (AI_APPROACH - 250) / AI_SPEED : 0;
      if (!t.started && time >= t.time - lead) startAi(t);
    }

    // Hand waiting planes to pilots without one, oldest plane first.
    for (const pilot of pilots) {
      if (planes.some((p) => p.pilot === pilot)) continue;
      if (cooldown[pilot] > time) continue; // still reading "YOU CRASHED"
      const free = planes.find((p) => p.kind === 'player' && !p.pilot && p.mode === 'holding' && p.abortedBy.indexOf(pilot) < 0);
      if (free) { free.pilot = pilot; free.lastPilot = pilot; }
    }

    for (const p of planes) {
      if (p.mode === 'crashed') { p.spd = Math.max(0, p.spd - 30 * dt); move(p, dt); p.alt = Math.max(0, p.alt - 400 * dt); continue; }
      if (p.doneAt !== null) continue;
      if (p.kind === 'player' && FLYING[p.mode]) flyPlayer(p, dt);
      else if (p.mode === 'final' || p.mode === 'climb') flyAi(p, dt);
      else if (ON_GROUND[p.mode]) groundMove(p, dt);
    }
    checkCollisions();

    // Clear away finished planes; their pilots get new ones next tick.
    for (let i = planes.length - 1; i >= 0; i--) {
      const p = planes[i];
      if (p.gone || (p.doneAt !== null && time - p.doneAt > (p.mode === 'crashed' ? REMOVE_AFTER : 2))) planes.splice(i, 1);
    }
    // Pilots who left the session give their planes back to the queue.
    // A plane already rolling out just carries on and taxis itself in.
    for (const p of planes) {
      if (!p.pilot || pilots.includes(p.pilot)) continue;
      p.pilot = null;
      if (FLYING[p.mode]) { p.mode = 'holding'; p.runway = null; p.approachEnd = null; }
    }

    history.push({ time, planes: frame() });
    while (history.length && history[0].time < time - REPLAY_SECONDS - 0.5) history.shift();
    return { crashes, landed, touchdowns };
  }

  // ---------- pilot controls ----------

  function planeOf(pilot) {
    return planes.find((p) => p.pilot === pilot) || null;
  }

  // Joystick, throttle and gear from a pilot's phone. turn and pitch are -1..1, throttle 0..1.
  function input(pilot, msg) {
    const p = planeOf(pilot);
    if (!p || !(FLYING[p.mode] || p.mode === 'rollout')) return;
    const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v) ? clamp(v, lo, hi) : 0);
    if (typeof msg.throttle === 'number') p.throttle = num(msg.throttle, 0, 1);
    p.inputAt = time;
    if (p.mode === 'rollout') return; // on the ground only the throttle works: closing it brakes
    p.turn = num(msg.turn, -1, 1);
    p.pitch = num(msg.pitch, -1, 1);
    if (typeof msg.gear === 'boolean') p.gear = msg.gear;
    if (p.mode === 'holding' && (Math.abs(p.turn) > 0.05 || Math.abs(p.pitch) > 0.05)) p.mode = 'manual';
  }

  // A typed runway places the plane on final approach for it.
  function setRunway(pilot, text) {
    const p = planeOf(pilot);
    if (!p) throw new Error('You have no plane yet');
    if (!FLYING[p.mode]) throw new Error('Your plane is already down');
    const name = normaliseRunway(text);
    if (!name) throw new Error('Type a runway, like 27L');
    let end = ends.find((e) => e.name === name);
    if (!end) {
      const sides = ends.filter((e) => e.name.slice(0, 2) === name.slice(0, 2)).map((e) => e.name).sort();
      if (sides.length > 1 && name.length === 2) throw new Error('Which one: ' + sides.join(' or ') + '?');
      throw new Error('There is no runway ' + name + ' here');
    }
    // Never quite lined up: a little to one side, off the slope and askew, with some crosswind.
    const jitter = (n) => (calm ? 0 : (rand() * 2 - 1) * n);
    const h = rad(end.heading);
    const side = jitter(45);
    p.x = end.threshold.x - Math.sin(h) * APPROACH_DIST + Math.cos(h) * side;
    p.y = end.threshold.y + Math.cos(h) * APPROACH_DIST + Math.sin(h) * side;
    p.hdg = wrap(end.heading + jitter(4));
    p.alt = (APPROACH_DIST + AIM) * SLOPE + jitter(60);
    p.drift = jitter(3);
    p.approachEnd = end;
    p.spd = APPROACH_SPEED;
    p.throttle = (APPROACH_SPEED - MIN_SPEED) / (MAX_SPEED - MIN_SPEED);
    p.turn = 0; p.pitch = 0;
    p.mode = 'approach';
    p.runway = name;
    return { runway: name };
  }

  // Gives up: the pilot loses this plane (it climbs back to circle) and gets another.
  function abort(pilot) {
    const p = planeOf(pilot);
    if (!p) throw new Error('You have no plane to abort');
    if (!FLYING[p.mode]) throw new Error('Too late to abort');
    p.abortedBy.push(pilot);
    p.pilot = null;
    p.mode = 'holding';
    p.runway = null;
    p.approachEnd = null;
    p.turn = 0; p.pitch = 0;
    return { flight: p.flight };
  }

  // ---------- what clients see ----------

  // What the TV and phones get 20 times a second. Kept small: short keys, whole numbers.
  function frame() {
    return planes.filter((p) => !p.gone).map((p) => ({
      id: p.id, f: p.flight, s: p.size, k: p.kind === 'ai' ? 'ai' : 'p',
      x: Math.round(p.x), y: Math.round(p.y), h: Math.round(p.hdg),
      a: Math.max(0, Math.round(p.alt)), v: Math.round(p.spd * 1.944), // knots
      c: Math.round(p.vs), b: Math.round(p.bank * 100) / 100,           // climb ft/s, bank -1..1
      t: Math.round(p.throttle * 100) / 100, g: p.gear ? 1 : 0,
      m: p.mode, r: p.runway, p: p.pilot, q: p.grade,
    }));
  }

  // Details controllers can look up, sent when planes come and go.
  function flights() {
    return planes.filter((p) => !p.gone && p.mode !== 'crashed').map((p) => ({
      id: p.id, f: p.flight, s: p.size, k: p.kind === 'ai' ? 'ai' : 'p',
      from: p.from, pax: p.pax, gate: p.gate,
      suggested: p.suggested || p.runway, land: p.land || null, atGate: p.atGate || null,
      fuelEnd: p.fuelEnd || null, spawned: Math.round(p.spawned),
    }));
  }

  function schedule() {
    return timetable.filter((t) => t.time > time - 60).slice(0, 12)
      .map((t) => ({ f: t.flight, kind: t.kind, runway: t.runway, size: t.size, time: t.time }));
  }

  function replay() { return history.slice(); }

  return {
    tick, input, setRunway, abort, frame, flights, schedule, replay, planeOf, planes,
    get time() { return time; },
  };
}

// The approach's shape, for the cockpit's glide slope and centreline needles.
const APPROACH = { aim: AIM, slope: SLOPE, sink: SINK };

module.exports = { createSim, REPLAY_SECONDS, APPROACH };
