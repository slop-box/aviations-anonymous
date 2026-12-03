'use strict';
// Scores. Every event on a player's flight scores for the pilot it happened to and for the
// controller who pinned it (one at a time; anyone who had it pinned earlier counts too). The
// controller whose pinned flight parks at the right gate also gets a bonus for bringing it home.
// Scores can go negative. The team total is everyone's added together.
//
// All the point values are here, so tuning after a playtest is one edit.

const POINTS = {
  goodLanding: 100,   // greased it
  hardLanding: -30,   // down, but the passengers felt it
  onTime: 40,         // landed by the flight's scheduled time
  lateLanding: -40,   // landed after it
  wrongRunway: -60,   // landed somewhere other than the runway typed in
  tailwind: -50,      // landed with the wind behind (medium and large airports: work out the wind)
  shortRunway: -60,   // landed on a runway too short for the plane's size
  parked: 100,        // stopped at the right gate
  parkedOnTime: 50,   // ...by the flight's at-gate time (on top of parked)
  wrongGate: -30,     // stopped at someone else's gate
  grass: -15,         // drove onto the grass
  late: -40,          // still taxiing a minute after touchdown
  towed: -80,         // gave up on the ground, or took two minutes
  abort: -50,         // gave the plane back in the air
  nearMiss: -40,      // too close to another plane
  crash: -200,        // any crash: in the air, on landing, on the runway or on the ground
  commendation: 150,  // each one received at the end
  broughtHome: 50,    // controllers: your pinned flight parked at the right gate
};

// What each event is called on the end screens.
const LABELS = {
  goodLanding: 'Good landings', hardLanding: 'Hard landings', onTime: 'Landed on time', lateLanding: 'Landed late',
  wrongRunway: 'Wrong runway', tailwind: 'Landed with a tailwind', shortRunway: 'Runway too short', parked: 'Parked at the right gate', parkedOnTime: 'At the gate on time',
  wrongGate: 'Wrong gate', grass: 'On the grass', late: 'Slow taxi', towed: 'Towed away', abort: 'Aborts',
  nearMiss: 'Near-misses', crash: 'Crashes', commendation: 'Commendations', broughtHome: 'Brought a flight home',
};

// The kinds of thing that count, per event. A parked event can count twice (parked, and on time).
function kinds(e) {
  if (e.type === 'parked') return e.onTime ? ['parked', 'parkedOnTime'] : ['parked'];
  return POINTS[e.type] !== undefined ? [e.type] : [];
}

// ledger: [{ flight, events, helpers }] from sim.ledger(). players: [{ id, name, team, crew }].
// commends: { fromId: [toId, toId] }.
// Returns { players: [{ id, name, team, score, counts, commended, flights }] best first, team }.
function score(ledger, players, commends) {
  const by = {};
  for (const p of players) by[p.id] = { id: p.id, name: p.name, team: p.team, crew: p.crew || null, score: 0, counts: {}, commended: 0, flights: 0 };
  function add(id, kind) {
    const s = by[id];
    if (!s) return;
    s.score += POINTS[kind];
    s.counts[kind] = (s.counts[kind] || 0) + 1;
  }
  for (const f of ledger) {
    const pilots = new Set();
    for (const e of f.events) {
      const who = new Set(f.helpers);
      if (e.pilot) { who.add(e.pilot); pilots.add(e.pilot); }
      for (const k of kinds(e)) for (const id of who) add(id, k);
      if (e.type === 'parked' && e.controller) add(e.controller, 'broughtHome');
    }
    for (const id of new Set(f.helpers.concat([...pilots]))) if (by[id]) by[id].flights++;
  }
  for (const from of Object.keys(commends || {})) {
    for (const to of commends[from]) { add(to, 'commendation'); if (by[to]) by[to].commended++; }
  }
  const list = Object.values(by).sort((a, b) => b.score - a.score);
  // Teams and race modes: each crew's total.
  const crews = {};
  for (const p of list) if (p.crew) crews[p.crew] = (crews[p.crew] || 0) + p.score;
  return { players: list, team: list.reduce((t, p) => t + p.score, 0), crews };
}

// A few headline awards for the TV: who did the most of something. Ties go to whoever's first.
function highlights(scored) {
  const out = [];
  function most(title, team, count, fmt) {
    let best = null;
    for (const p of scored.players) {
      if (team && p.team !== team) continue;
      const n = count(p);
      if (n > 0 && (!best || n > best.n)) best = { name: p.name, n };
    }
    if (best) out.push({ title, name: best.name, detail: fmt(best.n) });
  }
  const c = (k) => (p) => p.counts[k] || 0;
  const plural = (one, many) => (n) => n + ' ' + (n === 1 ? one : many);
  most('Smoothest pilot', 'pilot', c('goodLanding'), plural('good landing', 'good landings'));
  most('Busiest controller', 'controller', (p) => p.flights, plural('flight helped', 'flights helped'));
  most('Most crashes', 'pilot', c('crash'), plural('crash', 'crashes'));
  most('Living dangerously', null, c('nearMiss'), plural('near-miss', 'near-misses'));
  most('Lost on the ground', 'pilot', (p) => c('wrongGate')(p) + c('grass')(p) + c('towed')(p), plural('taxi blunder', 'taxi blunders'));
  most('Most commended', null, (p) => p.commended, plural('commendation', 'commendations'));
  return out;
}

module.exports = { POINTS, LABELS, score, highlights };
