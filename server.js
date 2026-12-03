'use strict';
// Aviations Anonymous: a Slop Box game. Plain Node, no dependencies.
//
// Co-op chaos at an airport: pilots fly planes from their phones, controllers guide them using the
// TV's overhead map and their own phones. Players pick a team in the lobby; at least half of them
// (rounded down) must be controllers.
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

// A new room's game. Everything about one game lives in here, so rooms never share anything.
function newGame() {
  return {
    phase: 'lobby',     // 'lobby', 'playing', or 'over' (the clock ran out: the end screen)
    minutes: LENGTHS[0], // the session length the host picked
    stats: null,        // what happened this session, for the end screen
    commends: {},       // on the end screen: player id -> the 2 (or fewer) players they commended
    bestCrash: null,    // the most spectacular crash's replay, shown again at the end
    players: new Map(), // public id -> { name, team: 'pilot' | 'controller' | null, streams, gone }
    airport: AIRPORTS.small,
    sim: null,          // the flight simulation while a session is on
    pauseLeft: 0,       // seconds left of a crash-replay pause
    crash: null,        // the crash being replayed, for phones that connect mid-pause
    flightsKey: '',     // which flights the last state message listed
    startedAt: null,    // Date.now() when the session started
    elapsed: 0,         // whole seconds since the session started, shown on the TV
  };
}

// Players who count for the lobby rules: connected ones. A phone that drops out stays in the list
// (it reconnects on its own) but doesn't hold up the start.
function activePlayers(g) {
  return [...g.players.values()].filter((p) => p.streams > 0 && !p.gone);
}

// Why the session can't start yet, or null when it can. Shown on the TV and on phones.
function startProblem(g) {
  const active = activePlayers(g);
  const undecided = active.filter((p) => !p.team);
  if (undecided.length) {
    return undecided.length === 1 ? `Waiting for ${undecided[0].name} to pick a team` : `Waiting for ${undecided.length} players to pick a team`;
  }
  const n = active.length;
  if (n < MIN_PLAYERS) return `Need ${MIN_PLAYERS - n} more player${MIN_PLAYERS - n === 1 ? '' : 's'}`;
  const controllers = active.filter((p) => p.team === 'controller').length;
  const needed = Math.floor(n / 2);
  if (controllers < needed) {
    const short = needed - controllers;
    return `Need ${short} more controller${short === 1 ? '' : 's'}: at least half the players must be controllers`;
  }
  if (controllers === n) return 'Need at least one pilot';
  return null;
}

function view(room) {
  const g = room.game;
  return {
    room: room.code,
    phase: g.phase,
    players: [...g.players].filter(([, p]) => !p.gone).map(([id, p]) => ({ id, name: p.name, team: p.team, connected: p.streams > 0 })),
    problem: g.phase === 'lobby' ? startProblem(g) : null,
    elapsed: g.elapsed,
    minutes: g.minutes,
    length: sessionLength(g),
    stats: g.stats,
    scores: g.sim ? scores(g) : null,
    highlights: g.phase === 'over' ? Score.highlights(scores(g)) : null,
    commends: g.phase === 'over' ? g.commends : null,
    points: g.phase === 'over' ? { values: Score.POINTS, labels: Score.LABELS } : null,
    airport: g.sim ? Object.assign(airportView(g.airport), { approach: APPROACH }) : null,
    airportId: g.airport.id,
    airports: airportList(),
    wind: g.sim ? g.sim.wind : null,
    flights: g.sim ? g.sim.flights() : [],
    schedule: g.sim ? g.sim.schedule() : [],
    runways: g.sim ? g.sim.runwayStatus() : [],
    paused: g.pauseLeft > 0,
    publicUrl: PUBLIC_URL || null,
  };
}

function sessionLength(g) { return SIM_LENGTH || g.minutes * 60; }

// Everyone who played (has a team), scored from every flight so far plus the commendations.
function scores(g) {
  const players = [...g.players].filter(([, p]) => p.team).map(([id, p]) => ({ id, name: p.name, team: p.team }));
  return Score.score(g.sim.ledger(), players, g.commends);
}

// How good a crash is to watch again: more planes, more players, and mid-air beats the ground.
function crashRating(crashes) {
  return crashes.reduce((n, c) => n + c.planes.length * 10 + c.pilots.length * 4 + (c.type === 'midair' ? 6 : c.type === 'runway' ? 3 : 0), 0);
}

function newStats() {
  return { landings: 0, greased: 0, hard: 0, lateLandings: 0, parked: 0, wrongGates: 0, grass: 0, towed: 0, aborts: 0, nearMisses: 0, crashes: [] };
}

function playerFor(g, key) {
  if (!key) throw new Error('Missing player key');
  const p = g.players.get(publicId(key));
  if (!p || p.gone) throw new Error('Join first');
  return p;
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
      if (existing) { existing.name = name; existing.gone = false; return { id }; } // rejoining keeps the team
      if (g.players.size >= 40) throw new Error('This room is full');
      // The phone usually opened its live-update connection before joining, so count it now.
      let open = 0;
      for (const c of room.conns) if (c.playerId === id) open++;
      g.players.set(id, { name, team: null, streams: open });
      return { id };
    }
    case 'leave': { // "Leave room" on a phone. The phone then goes back to the Slop Box page.
      if (!key) throw new Error('Missing player key');
      const id = publicId(key);
      const p = g.players.get(id);
      if (!p) return {};
      // In the lobby they simply go. Mid-session their score stays for the end screen, but their
      // plane goes back to the queue straight away.
      if (g.phase === 'lobby') g.players.delete(id);
      else p.gone = true;
      return {};
    }
    case 'team': {
      const p = playerFor(g, key);
      if (!TEAMS.includes(a.team)) throw new Error('Pick pilot or controller');
      // Mid-session, players who already have a team keep it; latecomers can pick either.
      if (g.phase !== 'lobby' && p.team) throw new Error('Teams are locked until the session ends');
      p.team = a.team;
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
      g.sim = createSim(g.airport, { aiStart: AI_START, calm: SIM_CALM });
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
      if (!g.sim || g.phase !== 'playing' || p.team !== 'pilot') throw new Error('Only pilots fly planes');
      const out = g.sim.setRunway(publicId(key), a.runway);
      sendFrame(room);
      return out;
    }
    case 'abort': { // a pilot gives up their plane and gets another
      playerFor(g, key);
      if (!g.sim || g.phase !== 'playing') throw new Error('No session on');
      const out = g.sim.abort(publicId(key));
      if (!out.towed) g.stats.aborts++;
      return out;
    }
    case 'pin': { // a controller pins or unpins a flight
      const p = playerFor(g, key);
      if (!g.sim || p.team !== 'controller') throw new Error('Only controllers pin flights');
      return g.sim.pin(publicId(key), String(a.flight || '').toUpperCase(), !!a.on);
    }
    case 'end': // from the TV: back to the lobby (play again), teams kept
      g.phase = 'lobby';
      g.stats = null;
      g.commends = {};
      g.bestCrash = null;
      g.sim = null;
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

// Pilots in the order they joined who should have a plane: connected ones, and ones whose phone
// dropped less than PLANE_HOLD_MS ago (a locked phone comes back to the same plane).
function pilotIds(g) {
  const now = Date.now();
  return [...g.players].filter(([, p]) => p.team === 'pilot' && !p.gone && (p.streams > 0 || !p.leftAt || now - p.leftAt < PLANE_HOLD_MS)).map(([id]) => id);
}

// The simulation loop: move the planes and send everyone their positions. A crash freezes
// everything while the TV replays it in slow motion.
function tick(room) {
  const g = room.game;
  if (g.phase !== 'playing') return;
  const dt = (TICK_MS / 1000) * SIM_SPEED;
  if (g.pauseLeft > 0) {
    g.pauseLeft -= dt;
    if (g.pauseLeft <= 0) { g.pauseLeft = 0; g.crash = null; broadcast(room); }
    return;
  }
  let out;
  try {
    out = g.sim.tick(dt, pilotIds(g));
  } catch (e) {
    // A bug in one tick shouldn't end everyone's game: log it and carry on with the next.
    console.error('tick failed:', e.stack);
    return;
  }
  sendFrame(room);
  tally(g, out);
  // Every touchdown is announced: the pilot's phone shows how it went, the TV calls it out.
  for (const td of out.touchdowns) sendAll(room, Object.assign({ t: 'touchdown' }, td));
  // So is everything on the ground: the grass, a wrong gate, running late, parking, being towed.
  for (const ev of out.events) sendAll(room, Object.assign({ t: 'event' }, ev));
  if (out.crashes.length) {
    g.pauseLeft = PAUSE_SECONDS;
    g.crash = { crashes: out.crashes, frames: g.sim.replay(), seconds: PAUSE_SECONDS / SIM_SPEED };
    const rating = crashRating(out.crashes);
    if (!g.bestCrash || rating >= g.bestCrash.rating) g.bestCrash = Object.assign({ rating }, g.crash);
    sendAll(room, Object.assign({ t: 'crash' }, g.crash));
    broadcast(room);
    return;
  }
  // Tell everyone when planes come or go (controllers' flight lists), a runway changes, or the clock moves on.
  const flightsKey = g.sim.flights().map((f) => f.id).join(',') + '|' + g.sim.runwayStatus().map((r) => r.status + r.flights).join(',');
  const elapsed = Math.floor(g.sim.time);
  // Time's up: everything stops and the end screen shows until the host goes back to the lobby.
  if (g.sim.time >= sessionLength(g)) {
    g.elapsed = sessionLength(g);
    g.phase = 'over';
    broadcast(room);
    sendBest(room);
    return;
  }
  if (flightsKey !== g.flightsKey || elapsed !== g.elapsed) {
    g.flightsKey = flightsKey;
    g.elapsed = elapsed;
    broadcast(room);
  }
}
setInterval(() => { for (const room of rooms.values()) tick(room); }, TICK_MS);

// Counts for the end screen.
function tally(g, out) {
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
  for (const c of out.crashes) st.crashes.push({ type: c.type, text: c.text, at: Math.floor(g.sim.time) });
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

function broadcast(room) {
  sendAll(room, Object.assign({ t: 'state' }, view(room)));
}

// The best crash, replayed on the TV's end screen. Sent once, not with every state: it's big.
function sendBest(room, conn) {
  const g = room.game;
  if (g.phase !== 'over' || !g.bestCrash) return;
  const obj = Object.assign({ t: 'best' }, g.bestCrash);
  if (conn) conn.send(JSON.stringify(obj));
  else sendAll(room, obj);
}

function sendFrame(room) {
  if (!room.game.sim) return;
  sendAll(room, { t: 'frame', planes: room.game.sim.frame() }, true);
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
    if (m && m.t === 'input' && c.playerId && g.sim) g.sim.input(c.playerId, m);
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
