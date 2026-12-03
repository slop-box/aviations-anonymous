'use strict';
// Aviations Anonymous: a Slop Box game. Plain Node, no dependencies.
//
// Chaos at an airport: pilots fly planes from their phones, controllers guide them using the TV's
// overhead map and their own phones. Players pick a role in the lobby, about one controller for
// every 2-3 pilots. When a pilot parks the flight a controller pinned, the two swap roles. The lobby
// picks the mode: co-op, two crews sharing one airport (teams), or two crews racing at an airport each.
//
// Slop Box contract (GAME_CONTRACT.md in slop-box/slopboxhub):
//   listens on $PORT · phones at / · TV at /tv · GET /healthz · URLs from location.origin
//   rooms: the TV opens a room with a 4-letter code, phones join it (/?room=CODE), GET /rooms lists them
// Live updates go over a WebSocket at /ws (lib/ws.js, no dependencies): state changes, plane positions
// 20 times a second, and joystick input from pilots. Other actions use POST /action.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QR = require('./qr');
const ws = require('./lib/ws');
const { AIRPORTS, airportView, airportList } = require('./lib/airports');
const { createSim, APPROACH } = require('./lib/sim');
const Score = require('./lib/score');
const PAUSE_SECONDS = 6.5; // how long the game freezes for a crash replay

const PORT = Number(process.env.PORT) || 3000;
// Optional: force the join address shown on the TV. By default the TV uses the address it opened.
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- game state ----------

// Each phone keeps a secret key in localStorage. Other players only ever see a short public id
// derived from it, so nobody can act as someone else.
const publicId = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 10);

const MIN_PLAYERS = 4;
const TEAMS = ['pilot', 'controller'];
const TICK_MS = 50; // the simulation runs 20 times a second while a session is on
// A pilot whose phone drops (locked, out of signal, reloaded) keeps their plane this long, so they
// come back to it. After that it goes back to the queue. PLANE_HOLD (seconds) overrides it for tests.
const PLANE_HOLD_MS = (Number(process.env.PLANE_HOLD) || 60) * 1000;
// Speeds the simulation up for tests (SIM_SPEED=5 runs five times faster). Leave unset to play.
const SIM_SPEED = Number(process.env.SIM_SPEED) || 1;
// Delays the first AI flight (seconds), so tests can land without AI traffic in the way.
const AI_START = Number(process.env.SIM_AI_START) || 20;
// No crosswind or jitter on approach (SIM_CALM=1), so tests can land by script.
const SIM_CALM = process.env.SIM_CALM === '1';
// Session lengths the host can pick, in minutes. SIM_LENGTH (seconds) overrides it for tests.
const LENGTHS = [20, 30];
const SIM_LENGTH = Number(process.env.SIM_LENGTH) || 0;

// Game modes, picked in the lobby:
//   coop   everyone together at one airport (the original game)
//   teams  two crews, Red and Blue, sharing one airport: each crew flies and controls its own planes
//   race   two crews, each at its own copy of the airport, side by side on the TV
const MODES = ['coop', 'teams', 'race'];
const CREWS = ['red', 'blue'];
const CREW_NAME = { red: 'Red crew', blue: 'Blue crew' };

// A new room's game. Everything about one game lives in here, so rooms never share anything.
function newGame() {
  return {
    phase: 'lobby',     // 'lobby', 'playing', or 'over' (the clock ran out: the end screen)
    mode: 'coop',
    minutes: LENGTHS[0], // the session length the host picked
    stats: null,        // what happened this session, for the end screen
    commends: {},       // on the end screen: player id -> the 2 (or fewer) players they commended
    bestCrash: null,    // the most spectacular crash's replay, shown again at the end
    players: new Map(), // public id -> { name, team: 'pilot' | 'controller' | null, crew, streams, gone }
    airport: AIRPORTS.small,
    sims: [],           // while a session is on: [{ crew, sim, flightsKey }], one per airport in play
    pauseLeft: 0,       // seconds left of a crash-replay pause
    crash: null,        // the crash being replayed, for phones that connect mid-pause
    startedAt: null,    // Date.now() when the session started
    elapsed: 0,         // whole seconds since the session started, shown on the TV
  };
}

// The airport a crew plays at: the only one in co-op and teams, its own in a race.
function simFor(g, crew) {
  if (!g.sims.length) return null;
  if (g.mode !== 'race') return g.sims[0];
  return g.sims.find((s) => s.crew === crew) || null;
}

// Players who count for the lobby rules: connected ones. A phone that drops out stays in the list
// (it reconnects on its own) but doesn't hold up the start.
function activePlayers(g) {
  return [...g.players.values()].filter((p) => p.streams > 0 && !p.gone);
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

// About one controller for every 2 or 3 pilots: an even split made controlling too easy.
function controllerRange(n) {
  return [Math.max(1, Math.floor(n / 4)), Math.max(1, Math.ceil(n / 3))];
}

// What's wrong with one group's split of pilots and controllers, or null.
function splitProblem(list, label) {
  const pre = label ? label + ': ' : '';
  const n = list.length;
  const c = list.filter((p) => p.team === 'controller').length;
  const [lo, hi] = controllerRange(n);
  if (c < lo) return `${pre}need ${plural(lo - c, 'more controller')}`;
  if (c > hi) return `${pre}too many controllers: ${hi} at most for ${n} players (about 1 per 2–3 pilots)`;
  if (n - c < 1) return `${pre}need at least one pilot`;
  return null;
}

// Why the session can't start yet, or null when it can. Shown on the TV and on phones.
function startProblem(g) {
  const active = activePlayers(g);
  const undecided = active.filter((p) => !p.team || (g.mode !== 'coop' && !p.crew));
  if (undecided.length) {
    const what = g.mode === 'coop' ? 'a role' : 'a crew and a role';
    return undecided.length === 1 ? `Waiting for ${undecided[0].name} to pick ${what}` : `Waiting for ${undecided.length} players to pick ${what}`;
  }
  if (g.mode === 'coop') {
    if (active.length < MIN_PLAYERS) return `Need ${plural(MIN_PLAYERS - active.length, 'more player')}`;
    return splitProblem(active, null);
  }
  for (const crew of CREWS) {
    const list = active.filter((p) => p.crew === crew);
    if (list.length < 2) return `${CREW_NAME[crew]} needs ${plural(2 - list.length, 'more player')}`;
    const problem = splitProblem(list, CREW_NAME[crew]);
    if (problem) return problem;
  }
  return null;
}

// The parts of the state that come from one airport's simulation.
function simView(entry) {
  const sim = entry && entry.sim;
  return {
    wind: sim ? sim.wind : null,
    flights: sim ? sim.flights() : [],
    schedule: sim ? sim.schedule() : [],
    runways: sim ? sim.runwayStatus() : [],
  };
}

// What one screen sees. crew: the phone's crew (its own airport in a race). tv: a TV, which in a
// race gets both airports in `race`.
function view(room, crew, tv) {
  const g = room.game;
  const playing = g.sims.length > 0;
  const entry = simFor(g, crew) || g.sims[0];
  const sc = playing ? scores(g) : null;
  return Object.assign({
    room: room.code,
    phase: g.phase,
    mode: g.mode,
    modes: MODES,
    crew: crew || null,
    players: [...g.players].filter(([, p]) => !p.gone).map(([id, p]) => ({ id, name: p.name, team: p.team, crew: p.crew || null, connected: p.streams > 0 })),
    problem: g.phase === 'lobby' ? startProblem(g) : null,
    range: controllerRange(activePlayers(g).length),
    elapsed: g.elapsed,
    minutes: g.minutes,
    length: sessionLength(g),
    stats: g.stats,
    scores: sc,
    highlights: g.phase === 'over' ? Score.highlights(sc) : null,
    commends: g.phase === 'over' ? g.commends : null,
    points: g.phase === 'over' ? { values: Score.POINTS, labels: Score.LABELS } : null,
    airport: playing ? Object.assign(airportView(g.airport), { approach: APPROACH }) : null,
    airportId: g.airport.id,
    airports: airportList(),
    race: tv && g.mode === 'race' && playing ? g.sims.map((e) => Object.assign({ crew: e.crew }, simView(e))) : null,
    paused: g.pauseLeft > 0,
    publicUrl: PUBLIC_URL || null,
  }, simView(entry));
}

function sessionLength(g) { return SIM_LENGTH || g.minutes * 60; }

// Everyone who played (has a role), scored from every flight so far plus the commendations.
function scores(g) {
  const players = [...g.players].filter(([, p]) => p.team).map(([id, p]) => ({ id, name: p.name, team: p.team, crew: p.crew }));
  const ledger = [].concat(...g.sims.map((e) => e.sim.ledger()));
  return Score.score(ledger, players, g.commends);
}

// How good a crash is to watch again: more planes, more players, and mid-air beats the ground.
function crashRating(crashes) {
  return crashes.reduce((n, c) => n + c.planes.length * 10 + c.pilots.length * 4 + (c.type === 'midair' ? 6 : c.type === 'runway' ? 3 : 0), 0);
}

function newStats() {
  return { landings: 0, greased: 0, hard: 0, lateLandings: 0, parked: 0, wrongGates: 0, grass: 0, towed: 0, aborts: 0, nearMisses: 0, swaps: 0, crashes: [] };
}

function playerFor(g, key) {
  if (!key) throw new Error('Missing player key');
  const p = g.players.get(publicId(key));
  if (!p || p.gone) throw new Error('Join first');
  return p;
}

// The airport this player is flying or controlling at, during a session.
function playerSim(g, p) {
  const entry = g.phase === 'playing' && simFor(g, p.crew);
  if (!entry) throw new Error('No session on');
  return entry;
}

function handleAction(room, a) {
  const g = room.game;
  const key = typeof a.key === 'string' && a.key.length >= 16 && a.key.length <= 64 ? a.key : null;
  switch (a.type) {
    case 'join': {
      if (!key) throw new Error('Missing player key');
      const name = String(a.name || '').trim().slice(0, 20);
      if (!name) throw new Error('Pick a name');
      const id = publicId(key);
      const existing = g.players.get(id);
      if (existing) { existing.name = name; existing.gone = false; return { id }; } // rejoining keeps the role
      if (g.players.size >= 40) throw new Error('This room is full');
      // The phone usually opened its live-update connection before joining, so count it now.
      let open = 0;
      for (const c of room.conns) if (c.playerId === id) open++;
      g.players.set(id, { name, team: null, crew: null, streams: open });
      return { id };
    }
    case 'leave': { // "Leave room" on a phone. The phone then goes back to the Slop Box page.
      if (!key) throw new Error('Missing player key');
      const id = publicId(key);
      const p = g.players.get(id);
      if (!p) return {};
      // In the lobby they simply go. Mid-session their score stays for the end screen, but their
      // plane goes back to the queue straight away, and their pinned flights are free to pin.
      if (g.phase === 'lobby') g.players.delete(id);
      else p.gone = true;
      for (const e of g.sims) e.sim.releasePins(id);
      return {};
    }
    case 'team': { // the role: pilot or controller
      const p = playerFor(g, key);
      if (!TEAMS.includes(a.team)) throw new Error('Pick pilot or controller');
      // Mid-session, players who already have a role keep it (it swaps by itself); latecomers pick.
      if (g.phase !== 'lobby' && p.team) throw new Error('Roles swap by themselves during a session');
      p.team = a.team;
      return {};
    }
    case 'crew': { // teams and race: Red or Blue
      const p = playerFor(g, key);
      if (!CREWS.includes(a.crew)) throw new Error('Pick Red or Blue');
      if (g.phase !== 'lobby' && p.crew) throw new Error('Crews are locked until the session ends');
      p.crew = a.crew;
      return {};
    }
    case 'mode': { // the host picks co-op, teams or race in the lobby
      if (g.phase !== 'lobby') throw new Error('The session has already started');
      if (!MODES.includes(a.mode)) throw new Error('Pick co-op, teams or race');
      g.mode = a.mode;
      return {};
    }
    case 'length': { // the host picks 20 or 30 minutes in the lobby
      if (g.phase !== 'lobby') throw new Error('The session has already started');
      const m = Number(a.minutes);
      if (!LENGTHS.includes(m)) throw new Error('Pick ' + LENGTHS.join(' or ') + ' minutes');
      g.minutes = m;
      return {};
    }
    case 'airport': { // the host picks the airport in the lobby: small, medium or large
      if (g.phase !== 'lobby') throw new Error('The session has already started');
      if (!Object.prototype.hasOwnProperty.call(AIRPORTS, a.id)) throw new Error('No such airport');
      g.airport = AIRPORTS[a.id];
      return {};
    }
    case 'start': { // from the TV or any phone in the lobby
      if (g.phase !== 'lobby') return {};
      const problem = startProblem(g);
      if (problem) throw new Error(problem);
      g.phase = 'playing';
      const crewOf = (id) => { const p = g.players.get(id); return p ? p.crew : null; };
      const make = (crew) => ({ crew, flightsKey: '', sim: createSim(g.airport, { aiStart: AI_START, calm: SIM_CALM, crewOf: g.mode === 'teams' ? crewOf : null }) });
      g.sims = g.mode === 'race' ? CREWS.map(make) : [make(null)];
      if (g.mode === 'coop') for (const p of g.players.values()) p.crew = null;
      g.pauseLeft = 0;
      g.crash = null;
      g.startedAt = Date.now();
      g.elapsed = 0;
      g.stats = newStats();
      g.commends = {};
      g.bestCrash = null;
      return {};
    }
    case 'commend': { // on the end screen: up to 2 other players, sent as the whole choice each time
      const p = playerFor(g, key);
      if (g.phase !== 'over') throw new Error('Commendations come at the end');
      if (!p.team) throw new Error('Only players in the session can commend');
      const me = publicId(key);
      const ids = Array.isArray(a.ids) ? [...new Set(a.ids.map(String))] : [];
      if (ids.length > 2) throw new Error('Commend 2 players at most');
      for (const id of ids) {
        const q = g.players.get(id);
        if (id === me) throw new Error("You can't commend yourself");
        if (!q || !q.team) throw new Error('Pick someone who played');
      }
      g.commends[me] = ids;
      return {};
    }
    case 'runway': { // a pilot typed a runway: jump to final approach for it
      const p = playerFor(g, key);
      const entry = playerSim(g, p);
      if (p.team !== 'pilot') throw new Error('Only pilots fly planes');
      const out = entry.sim.setRunway(publicId(key), a.runway);
      sendFrame(room, entry);
      return out;
    }
    case 'abort': { // a pilot gives up their plane and gets another
      const p = playerFor(g, key);
      const out = playerSim(g, p).sim.abort(publicId(key));
      if (!out.towed) g.stats.aborts++;
      return out;
    }
    case 'pin': { // a controller takes a flight: theirs alone, until it's over
      const p = playerFor(g, key);
      const entry = playerSim(g, p);
      if (p.team !== 'controller') throw new Error('Only controllers pin flights');
      if (a.on === false) throw new Error("Pins can't be undone: bring it home!");
      return entry.sim.pin(publicId(key), String(a.flight || '').toUpperCase(), g.mode === 'teams' ? p.crew : null);
    }
    case 'ai': { // a controller moves AI traffic: go around, another runway, hold or go
      const p = playerFor(g, key);
      const entry = playerSim(g, p);
      if (p.team !== 'controller') throw new Error('Only controllers give orders');
      const out = entry.sim.aiCommand(String(a.flight || '').toUpperCase(), String(a.cmd || ''), a.runway ? String(a.runway) : null);
      sendFrame(room, entry);
      return out;
    }
    case 'end': // from the TV: back to the lobby (play again), roles and crews kept
      g.phase = 'lobby';
      g.stats = null;
      g.commends = {};
      g.bestCrash = null;
      g.sims = [];
      g.pauseLeft = 0;
      g.crash = null;
      g.startedAt = null;
      g.elapsed = 0;
      // Players who left mid-session are gone for good now that their scores are done with.
      for (const [id, p] of g.players) if (p.gone) g.players.delete(id);
      return {};
    default:
      throw new Error('Unknown action');
  }
}

// Pilots in the order they joined who should have a plane at this airport: connected ones, and ones
// whose phone dropped less than PLANE_HOLD_MS ago (a locked phone comes back to the same plane).
function pilotIds(g, entry) {
  const now = Date.now();
  return [...g.players].filter(([, p]) => p.team === 'pilot' && !p.gone && (g.mode !== 'race' || p.crew === entry.crew) &&
    (p.streams > 0 || !p.leftAt || now - p.leftAt < PLANE_HOLD_MS)).map(([id]) => id);
}

// A pilot parked their plane at the right gate, and a controller had it pinned: they swap roles.
// The pilot takes over the tower, and the controller gets the next plane.
function swapRoles(room, entry, pilotId, controllerId) {
  const g = room.game;
  const a = g.players.get(pilotId), b = g.players.get(controllerId);
  if (!a || !b || a.gone || b.gone || a.team !== 'pilot' || b.team !== 'controller') return;
  entry.sim.releasePins(controllerId);
  a.team = 'controller';
  b.team = 'pilot';
  if (g.stats) g.stats.swaps++;
  sendAll(room, { t: 'event', type: 'swap', pilot: pilotId, controller: controllerId, pilotName: a.name, controllerName: b.name, crew: entry.crew });
}

// The simulation loop: move the planes and send everyone their positions. A crash freezes
// everything (both airports in a race) while the TV replays it in slow motion.
function tick(room) {
  const g = room.game;
  if (g.phase !== 'playing') return;
  const dt = (TICK_MS / 1000) * SIM_SPEED;
  if (g.pauseLeft > 0) {
    g.pauseLeft -= dt;
    if (g.pauseLeft <= 0) { g.pauseLeft = 0; g.crash = null; broadcast(room); }
    return;
  }
  let changed = false;
  for (const entry of g.sims) {
    const out = tickSim(room, entry, dt);
    if (out === 'stop') return;
    if (out) changed = true;
  }
  const time = g.sims[0].sim.time;
  // Time's up: everything stops and the end screen shows until the host goes back to the lobby.
  if (time >= sessionLength(g)) {
    g.elapsed = sessionLength(g);
    g.phase = 'over';
    broadcast(room);
    sendBest(room);
    return;
  }
  if (changed || Math.floor(time) !== g.elapsed) {
    g.elapsed = Math.floor(time);
    broadcast(room);
  }
}
setInterval(() => { for (const room of rooms.values()) tick(room); }, TICK_MS);

// One airport's tick. Returns 'stop' after a crash (the game pauses), true if what controllers see
// changed (planes came or went, a runway changed, roles swapped), or false.
function tickSim(room, entry, dt) {
  const g = room.game;
  let out;
  try {
    out = entry.sim.tick(dt, pilotIds(g, entry));
  } catch (e) {
    // A bug in one tick shouldn't end everyone's game: log it and carry on with the next.
    console.error('tick failed:', e.stack);
    return false;
  }
  sendFrame(room, entry);
  tally(g, entry, out);
  const crew = entry.crew || undefined;
  // Every touchdown is announced: the pilot's phone shows how it went, the TV calls it out.
  for (const td of out.touchdowns) sendAll(room, Object.assign({ t: 'touchdown', crew }, td));
  // So is everything on the ground: the grass, a wrong gate, running late, parking, being towed.
  let swapped = false;
  for (const ev of out.events) {
    sendAll(room, Object.assign({ t: 'event', crew }, ev));
    if (ev.type === 'parked' && ev.controller && ev.pilot) { swapRoles(room, entry, ev.pilot, ev.controller); swapped = true; }
  }
  if (out.crashes.length) {
    g.pauseLeft = PAUSE_SECONDS;
    g.crash = { crashes: out.crashes, frames: entry.sim.replay(), seconds: PAUSE_SECONDS / SIM_SPEED, crew };
    const rating = crashRating(out.crashes);
    if (!g.bestCrash || rating >= g.bestCrash.rating) g.bestCrash = Object.assign({ rating }, g.crash);
    sendAll(room, Object.assign({ t: 'crash' }, g.crash));
    broadcast(room);
    return 'stop';
  }
  const flightsKey = entry.sim.flights().map((f) => f.id + (f.pins[0] || '') + (f.held ? 'h' : '')).join(',') + '|' +
    entry.sim.runwayStatus().map((r) => r.status + r.flights).join(',');
  const changed = flightsKey !== entry.flightsKey || swapped;
  entry.flightsKey = flightsKey;
  return changed;
}

// Counts for the end screen.
function tally(g, entry, out) {
  const st = g.stats;
  if (!st) return;
  for (const td of out.touchdowns) {
    st.landings++;
    if (td.grade === 'good') st.greased++; else st.hard++;
    if (td.late) st.lateLandings++;
  }
  for (const ev of out.events) {
    if (ev.type === 'parked') st.parked++;
    else if (ev.type === 'wrongGate') st.wrongGates++;
    else if (ev.type === 'grass') st.grass++;
    else if (ev.type === 'towed') st.towed++;
    else if (ev.type === 'nearMiss') st.nearMisses++;
  }
  for (const c of out.crashes) st.crashes.push({ type: c.type, text: c.text, at: Math.floor(entry.sim.time) });
}

// ---------- rooms ----------
// Each room is a separate game with a 4-letter code (GAME_CONTRACT.md, Rooms). The TV's title
// screen creates one, and phones join it with the code (the TV's QR code fills it in). A room closes
// when its TV presses "Leave room", or ROOM_GRACE_MS after the last TV watching it goes away.

const ROOM_GRACE_MS = (Number(process.env.ROOM_GRACE_SEC) || 600) * 1000;
const MAX_ROOMS = 20;
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so a code never spells a word

const rooms = new Map(); // code -> { code, host, conns, idleSince, game }

const cleanCode = (c) => String(c || '').trim().toUpperCase();

function createRoom() {
  if (rooms.size >= MAX_ROOMS) throw new Error('Too many rooms are open. Try again in a few minutes.');
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
  } while (rooms.has(code));
  // host: a secret only the TV that created the room gets, so only it can close the room.
  const host = crypto.randomBytes(16).toString('hex');
  const room = { code, host, conns: new Set(), idleSince: Date.now(), game: newGame() };
  rooms.set(code, room);
  return room;
}

// Tells everyone in the room it's gone (phones go back to the join screen, TVs to the title screen).
function closeRoom(room, message) {
  rooms.delete(room.code);
  sendAll(room, { t: 'gone', message });
  const conns = [...room.conns];
  room.conns.clear();
  for (const c of conns) c.conn.close(1000);
}

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if ([...room.conns].some((c) => c.tv)) room.idleSince = 0;
    else if (!room.idleSince) room.idleSince = now;
    else if (now - room.idleSince > ROOM_GRACE_MS) closeRoom(room, 'The TV left this room.');
  }
}, Math.min(30000, Math.max(250, ROOM_GRACE_MS / 4)));

function act(a) {
  if (a.type === 'create') {
    const room = createRoom();
    return { room: room.code, host: room.host };
  }
  const room = rooms.get(cleanCode(a.room));
  if (!room) throw new Error('No room with that code. Check the code on the TV.');
  if (a.type === 'close') { // "Leave room" on the TV: the room ends for everyone, right away
    if (a.host !== room.host) throw new Error('Only the screen that opened this room can close it');
    closeRoom(room, 'The host closed this room.');
    return {};
  }
  const out = handleAction(room, a);
  if (rooms.get(room.code) === room) broadcast(room);
  return out;
}

// ---------- live updates (WebSocket) ----------

function sendAll(room, obj, droppable) {
  const msg = JSON.stringify(obj);
  for (const c of room.conns) c.conn.send(msg, droppable);
}

// A connection's crew: which airport it sees in a race (TVs see both).
function connCrew(room, c) {
  const p = c.playerId && room.game.players.get(c.playerId);
  return p ? p.crew || null : null;
}

// Everyone gets the state, worked out once per kind of screen: TVs, and phones by crew.
function broadcast(room) {
  const cache = {};
  for (const c of room.conns) {
    const crew = connCrew(room, c);
    const k = c.tv ? 'tv' : 'crew:' + crew;
    if (!cache[k]) cache[k] = JSON.stringify(Object.assign({ t: 'state' }, view(room, crew, c.tv)));
    c.conn.send(cache[k]);
  }
}

// The best crash, replayed on the TV's end screen. Sent once, not with every state: it's big.
function sendBest(room, conn) {
  const g = room.game;
  if (g.phase !== 'over' || !g.bestCrash) return;
  const obj = Object.assign({ t: 'best' }, g.bestCrash);
  if (conn) conn.send(JSON.stringify(obj));
  else sendAll(room, obj);
}

// Plane positions, 20 times a second. In a race each airport's frame goes to its own crew and the TVs.
function sendFrame(room, entry) {
  const msg = JSON.stringify({ t: 'frame', crew: entry.crew || undefined, planes: entry.sim.frame() });
  for (const c of room.conns) {
    if (room.game.mode === 'race' && !c.tv && connCrew(room, c) !== entry.crew) continue;
    c.conn.send(msg, true);
  }
}

// /ws?room=CODE&key=<player key> (phones) or /ws?room=CODE&tv=1 (TVs)
function onConnection(conn, url) {
  const room = rooms.get(cleanCode(url.searchParams.get('room')));
  if (!room) {
    // The page stops reconnecting when it sees this, and goes back to its join or title screen.
    conn.send(JSON.stringify({ t: 'gone', message: 'That room has closed.' }));
    return conn.close(1000);
  }
  const g = room.game;
  const key = url.searchParams.get('key');
  const playerId = key && key.length >= 16 && key.length <= 64 ? publicId(key) : null;
  const c = { conn, playerId, tv: url.searchParams.get('tv') === '1' };
  room.conns.add(c);
  const p = playerId && g.players.get(playerId);
  if (p) { p.streams++; p.leftAt = null; }
  broadcast(room);
  // A phone that reconnects mid-pause still gets told about the crash.
  if (g.crash) conn.send(JSON.stringify(Object.assign({ t: 'crash' }, g.crash)));
  sendBest(room, conn);
  conn.on('message', (text) => {
    let m;
    try { m = JSON.parse(text); } catch (e) { return; }
    // Joystick and throttle from a pilot, many times a second.
    if (m && m.t === 'input' && c.playerId) {
      const entry = simFor(g, connCrew(room, c));
      if (entry) entry.sim.input(c.playerId, m);
    }
  });
  conn.on('close', () => {
    if (!room.conns.delete(c)) return; // the room already closed
    const q = playerId && g.players.get(playerId);
    if (q) {
      q.streams = Math.max(0, q.streams - 1);
      if (!q.streams) q.leftAt = Date.now();
    }
    broadcast(room);
  });
}

// A small message every 25 s keeps idle connections open through Cloudflare and Caddy.
setInterval(() => { for (const room of rooms.values()) sendAll(room, { t: 'hi' }); }, 25000);

// ---------- HTTP ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
};
const ROUTES = { '/': 'index.html', '/tv': 'tv.html' }; // delete '/tv' for a phone-only game

function serveStatic(res, pathname) {
  const rel = ROUTES[pathname] || pathname.slice(1);
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return res.writeHead(404).end('Not found');
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function readJson(req, cb) {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (c) => { body += c; if (body.length > 10000) req.destroy(); });
  req.on('end', () => { try { cb(null, JSON.parse(body)); } catch (e) { cb(e); } });
}

const qrCache = new Map();
function serveQr(res, text) {
  if (!/^https?:\/\//.test(text) || text.length > 200) return res.writeHead(400).end('Bad QR text');
  if (!qrCache.has(text)) {
    if (qrCache.size > 20) qrCache.clear();
    qrCache.set(text, QR.toSvg(text));
  }
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=3600' }).end(qrCache.get(text));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/action') {
    return readJson(req, (err, a) => {
      let out;
      try {
        if (err || !a || typeof a !== 'object') throw new Error('Bad request');
        out = Object.assign({ ok: true }, act(a));
      } catch (e) {
        out = { ok: false, error: e.message };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
    });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
  // Slop Box lets /healthz through even while games are closed, so you can check which commit is live.
  if (url.pathname === '/healthz') {
    return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ ok: true, version: process.env.GIT_SHA || 'dev' }));
  }
  // The open room codes, for the Slop Box page's "Join Room" button and the host's admin page.
  if (url.pathname === '/rooms') {
    return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ rooms: [...rooms.keys()] }));
  }
  if (url.pathname === '/qr.svg') return serveQr(res, url.searchParams.get('u') || '');
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return res.writeHead(400).end('Bad request'); }
  serveStatic(res, p);
});

ws.attach(server, '/ws', onConnection);

server.listen(PORT, () => {
  console.log(`Aviations Anonymous is running on :${PORT}`);
  console.log(`  Phones: http://localhost:${PORT}/   TV: http://localhost:${PORT}/tv`);
});

// Node as PID 1 ignores SIGTERM by default, which makes `docker stop` wait 10 s.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { for (const room of rooms.values()) for (const c of room.conns) c.conn.close(1001); server.close(() => process.exit(0)); });
