'use strict';
// Phase 9: a phone that locks or drops comes back to the same team and plane. A pilot keeps their
// plane while their phone is away for up to PLANE_HOLD seconds (2 here, 60 for real); after that
// the plane goes back to the queue and they get a new one when they return.
// Run: node test-rejoin.js (npm test runs it too).

const assert = require('assert');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const PORT = 3989;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ROOM = null; // the room the test plays in, created once the server is up

function act(type, data = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(BASE + '/action', { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(JSON.parse(body)));
    });
    req.on('error', reject);
    req.end(JSON.stringify(Object.assign({ type, room: ROOM }, data)));
  });
}

function open(key) {
  const w = { latest: null, planes: [] };
  w.sock = new WebSocket(BASE.replace('http', 'ws') + '/ws?room=' + ROOM + (key ? '&key=' + key : '&tv=1'));
  w.sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') w.latest = m;
    if (m.t === 'frame') w.planes = m.planes;
  };
  w.ready = new Promise((r) => { w.sock.onopen = r; });
  return w;
}

async function until(fn, what, ms = 5000) {
  for (let i = 0; i < ms / 50; i++) { if (fn()) return; await sleep(50); }
  throw new Error('Timed out waiting for ' + what);
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), PLANE_HOLD: '2', SIM_AI_START: '9999' }),
    stdio: 'ignore',
  });
  const socks = [];
  try {
    for (let i = 0; i < 40; i++) { try { await act('nothing'); break; } catch (e) { await sleep(100); } }
    ROOM = (await act('create', { tv: true })).room;
    const tv = open();
    socks.push(tv);
    const keys = ['r1', 'r2', 'r3', 'r4'].map((k) => k.padEnd(20, 'y'));
    const phones = [];
    for (let i = 0; i < 4; i++) {
      const w = open(keys[i]);
      socks.push(w);
      phones.push(w);
      await w.ready;
      await act('join', { key: keys[i], name: 'R' + i });
      await act('team', { key: keys[i], team: i < 2 ? 'pilot' : 'controller' });
    }
    assert.ok((await act('start')).ok);
    await until(() => tv.latest && tv.latest.phase === 'playing', 'start');
    const id = tv.latest.players.find((p) => p.name === 'R0').id;
    await until(() => tv.planes.some((p) => p.p === id), 'R0 to get a plane');
    const plane = tv.planes.find((p) => p.p === id).id;

    // The phone locks for a second and comes back: same team, same plane.
    phones[0].sock.close();
    await until(() => tv.latest.players.find((p) => p.id === id).connected === false, 'R0 to show as away');
    await sleep(800);
    assert.equal(tv.planes.find((p) => p.id === plane).p, id, 'plane kept while the phone is away');
    const back = open(keys[0]);
    socks.push(back);
    await back.ready;
    assert.ok((await act('join', { key: keys[0], name: 'R0' })).ok, 'rejoins with the saved name');
    await until(() => back.latest && back.latest.players.find((p) => p.id === id).connected, 'R0 back');
    assert.equal(back.latest.players.find((p) => p.id === id).team, 'pilot', 'same team');
    await until(() => back.planes.length, 'frames on the new connection');
    assert.equal(back.planes.find((p) => p.id === plane).p, id, 'same plane after coming back');

    // Gone longer than the hold: the plane goes back to the queue.
    back.sock.close();
    await sleep(2600);
    const p = tv.planes.find((q) => q.id === plane);
    assert.ok(!p || p.p !== id, 'plane handed back after the hold');
    console.log('PASS rejoin');
  } finally {
    socks.forEach((w) => { try { w.sock.close(); } catch (e) { /* closed */ } });
    server.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
