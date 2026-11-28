'use strict';
// Aviations Anonymous: a Slop Box game. Plain Node, no dependencies.
//
// Co-op chaos at an airport: pilots fly planes from their phones, controllers guide them using the
// TV's overhead map and their own phones. Players pick a team in the lobby; at least half of them
// (rounded down) must be controllers.
//
// Slop Box contract (GAME_CONTRACT.md in slop-box/slopboxhub):
//   listens on $PORT · phones at / · TV at /tv (optional) · GET /healthz · URLs from location.origin
// Live updates use server-sent events (GET /events) and actions use POST /action. Both are "background
// requests", so the party gate never cuts them off mid-round.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QR = require('./qr');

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

const state = {
  phase: 'lobby',     // 'lobby' or 'playing'
  players: new Map(), // public id -> { name, team: 'pilot' | 'controller' | null, streams }
  startedAt: null,    // Date.now() when the session started
  elapsed: 0,         // whole seconds since the session started, shown on the TV
};

// Players who count for the lobby rules: connected ones. A phone that drops out stays in the list
// (it reconnects on its own) but doesn't hold up the start.
function activePlayers() {
  return [...state.players.values()].filter((p) => p.streams > 0);
}

// Why the session can't start yet, or null when it can. Shown on the TV and on phones.
function startProblem() {
  const active = activePlayers();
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

function view() {
  return {
    phase: state.phase,
    players: [...state.players].map(([id, p]) => ({ id, name: p.name, team: p.team, connected: p.streams > 0 })),
    problem: state.phase === 'lobby' ? startProblem() : null,
    elapsed: state.elapsed,
    publicUrl: PUBLIC_URL || null,
  };
}

function playerFor(key) {
  if (!key) throw new Error('Missing player key');
  const p = state.players.get(publicId(key));
  if (!p) throw new Error('Join first');
  return p;
}

function handleAction(a) {
  const key = typeof a.key === 'string' && a.key.length >= 16 && a.key.length <= 64 ? a.key : null;
  switch (a.type) {
    case 'join': {
      if (!key) throw new Error('Missing player key');
      const name = String(a.name || '').trim().slice(0, 20);
      if (!name) throw new Error('Pick a name');
      const id = publicId(key);
      const existing = state.players.get(id);
      if (existing) { existing.name = name; return { id }; } // rejoining keeps the team
      // The phone usually opened its live-update stream before joining, so count it now.
      let open = 0;
      for (const s of streams) if (s.playerId === id) open++;
      state.players.set(id, { name, team: null, streams: open });
      return { id };
    }
    case 'team': {
      const p = playerFor(key);
      if (!TEAMS.includes(a.team)) throw new Error('Pick pilot or controller');
      // Mid-session, players who already have a team keep it; latecomers can pick either.
      if (state.phase !== 'lobby' && p.team) throw new Error('Teams are locked until the session ends');
      p.team = a.team;
      return {};
    }
    case 'start': { // from the TV or any phone in the lobby
      if (state.phase !== 'lobby') return {};
      const problem = startProblem();
      if (problem) throw new Error(problem);
      state.phase = 'playing';
      state.startedAt = Date.now();
      state.elapsed = 0;
      return {};
    }
    case 'end': // from the TV: back to the lobby, teams kept
      state.phase = 'lobby';
      state.startedAt = null;
      state.elapsed = 0;
      return {};
    default:
      throw new Error('Unknown action');
  }
}

// The simulation loop. Phase 1 only keeps the session clock; planes arrive in phase 2.
function tick() {
  if (state.phase !== 'playing') return;
  const elapsed = Math.floor((Date.now() - state.startedAt) / 1000);
  if (elapsed !== state.elapsed) {
    state.elapsed = elapsed;
    broadcast();
  }
}
setInterval(tick, TICK_MS);

// ---------- live updates (server-sent events) ----------

const streams = new Set(); // { res, playerId }

function broadcast() {
  const msg = `data: ${JSON.stringify(view())}\n\n`;
  for (const s of streams) s.res.write(msg);
}

function openStream(req, res, url) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no', // tell proxies not to hold events back
    Connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  const key = url.searchParams.get('key');
  const playerId = key ? publicId(key) : null;
  const s = { res, playerId };
  streams.add(s);
  const p = playerId && state.players.get(playerId);
  if (p) p.streams++;
  broadcast();
  req.on('close', () => {
    streams.delete(s);
    const q = playerId && state.players.get(playerId);
    if (q) q.streams = Math.max(0, q.streams - 1);
    broadcast();
  });
}

// Comment lines every 15 s keep idle connections open through Cloudflare and Caddy.
setInterval(() => { for (const s of streams) s.res.write(':\n\n'); }, 15000);

// ---------- HTTP ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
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
        out = Object.assign({ ok: true }, handleAction(a));
        broadcast();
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
  if (url.pathname === '/events') return openStream(req, res, url);
  if (url.pathname === '/qr.svg') return serveQr(res, url.searchParams.get('u') || '');
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return res.writeHead(400).end('Bad request'); }
  serveStatic(res, p);
});

server.listen(PORT, () => {
  console.log(`Aviations Anonymous is running on :${PORT}`);
  console.log(`  Phones: http://localhost:${PORT}/   TV: http://localhost:${PORT}/tv`);
});

// Node as PID 1 ignores SIGTERM by default, which makes `docker stop` wait 10 s.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { for (const s of streams) s.res.end(); server.close(() => process.exit(0)); });
