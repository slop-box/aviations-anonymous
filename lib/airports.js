'use strict';
// Airports as data. Coordinates are metres in a world `w` x `h`, x to the east and y to the south
// (screen-style), so north is up on the TV. Headings are compass degrees: 0 north, 90 east.
//
// A runway is a centreline from `a` to `b`. Each end is named by its landing heading in tens of
// degrees, so a runway running west to east is "09" when landing eastbound (touching down at `a`)
// and "27" landing westbound (touching down at `b`). Parallel runways get L and R, as seen by a
// pilot landing on them.
//
// Taxiways are polylines. Together with the runways and the gates' lead-in lines they form a
// graph (taxiGraph) that AI planes route along, and that pilots will drive in phase 5.

const AIRPORTS = {
  small: {
    id: 'small',
    name: 'Puddle Jump Regional',
    w: 6400,
    h: 3600,
    // Which way AI traffic lands and takes off. Players who use the other direction meet them head on.
    activeHeading: 270,
    runways: [
      { a: { x: 2400, y: 1350 }, b: { x: 3900, y: 1350 }, width: 45 }, // north: 09L/27R, short
      { a: { x: 2200, y: 1600 }, b: { x: 4200, y: 1600 }, width: 60 }, // south: 09R/27L
    ],
    taxiways: [
      { name: 'A', width: 24, points: [[2200, 1780], [4200, 1780]] },
      { name: 'A1', width: 24, points: [[2200, 1600], [2200, 1780]] },
      { name: 'A2', width: 24, points: [[3200, 1350], [3200, 1780]] }, // from the north runway, crossing the south one
      { name: 'A3', width: 24, points: [[4200, 1600], [4200, 1780]] },
      // B1 and B2 link the north runway to taxiway A, crossing the south runway on the way.
      { name: 'B1', width: 24, points: [[2400, 1350], [2400, 1780]] },
      { name: 'B2', width: 24, points: [[3900, 1350], [3900, 1780]] },
    ],
    terminal: { x: 2600, y: 1960, w: 1300, h: 300 },
    gates: [1, 2, 3, 4, 5, 6, 7, 8].map((n, i) => ({ name: String(n), x: 2700 + i * 160, y: 1900 })),
  },
};

function headingOf(from, to) {
  const deg = (Math.atan2(to.x - from.x, -(to.y - from.y)) * 180) / Math.PI;
  return (deg + 360) % 360;
}

function endNumber(heading) {
  let n = Math.round(heading / 10) % 36;
  if (n === 0) n = 36;
  return (n < 10 ? '0' : '') + n;
}

// Every landable runway end: { name, threshold, far, heading, length, width, runway }.
function runwayEnds(airport) {
  if (airport._ends) return airport._ends;
  const ends = [];
  airport.runways.forEach((r, i) => {
    const length = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
    const hAB = headingOf(r.a, r.b);
    const hBA = (hAB + 180) % 360;
    ends.push({ name: endNumber(hAB), threshold: r.a, far: r.b, heading: hAB, length, width: r.width, runway: i });
    ends.push({ name: endNumber(hBA), threshold: r.b, far: r.a, heading: hBA, length, width: r.width, runway: i });
  });
  // Parallel runways: the one further right, for a pilot landing on it, is R.
  const byNumber = {};
  for (const e of ends) (byNumber[e.name] = byNumber[e.name] || []).push(e);
  for (const group of Object.values(byNumber)) {
    if (group.length < 2) continue;
    const h = (group[0].heading * Math.PI) / 180;
    const right = (e) => e.threshold.x * Math.cos(h) + e.threshold.y * Math.sin(h);
    group.sort((p, q) => right(p) - right(q));
    const letters = group.length === 2 ? ['L', 'R'] : ['L', 'C', 'R'];
    group.forEach((e, i) => { e.name += letters[i] || ''; });
  }
  Object.defineProperty(airport, '_ends', { value: ends });
  return ends;
}

// What a pilot typed ("27L", "rwy 9r", "09") as a runway end name, or null.
function normaliseRunway(text) {
  const m = String(text || '').toUpperCase().replace(/RWY|RUNWAY|\s/g, '').match(/^(\d{1,2})([LCR]?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1 || n > 36) return null;
  return (n < 10 ? '0' : '') + n + m[2];
}

// ---------- taxi graph ----------

// Nodes are points where pavement meets: ends, junctions, crossings, gates. Edges carry what they
// are (`kind`: runway, taxiway or gate) and their name, so routes can avoid runways.
function taxiGraph(airport) {
  if (airport._graph) return airport._graph;
  const lines = [];
  airport.runways.forEach((r, i) => lines.push({ kind: 'runway', name: 'R' + i, pts: [[r.a.x, r.a.y], [r.b.x, r.b.y]] }));
  airport.taxiways.forEach((t) => lines.push({ kind: 'taxiway', name: t.name, pts: t.points }));
  // Each gate's lead-in runs straight up to the main taxiway.
  const parallel = airport.taxiways.find((t) => t.name === 'A');
  airport.gates.forEach((g) => lines.push({ kind: 'gate', name: 'G' + g.name, pts: [[g.x, parallel.points[0][1]], [g.x, g.y]] }));

  // Split every segment at every point where another segment touches or crosses it.
  const segs = [];
  lines.forEach((l) => { for (let i = 0; i < l.pts.length - 1; i++) segs.push({ l, a: l.pts[i], b: l.pts[i + 1] }); });
  const cuts = segs.map((s) => [s.a, s.b]);
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const p = intersect(segs[i].a, segs[i].b, segs[j].a, segs[j].b);
      if (p) { cuts[i].push(p); cuts[j].push(p); }
    }
  }
  const nodes = new Map(); // "x,y" -> { key, x, y, edges: [{ to, kind, name, len }] }
  const node = (p) => {
    const k = Math.round(p[0]) + ',' + Math.round(p[1]);
    if (!nodes.has(k)) nodes.set(k, { key: k, x: Math.round(p[0]), y: Math.round(p[1]), edges: [] });
    return nodes.get(k);
  };
  segs.forEach((s, i) => {
    const pts = cuts[i].slice().sort((p, q) => dist2(p, s.a) - dist2(q, s.a));
    for (let k = 0; k < pts.length - 1; k++) {
      const n1 = node(pts[k]), n2 = node(pts[k + 1]);
      if (n1 === n2) continue;
      const len = Math.hypot(n2.x - n1.x, n2.y - n1.y);
      n1.edges.push({ to: n2, kind: s.l.kind, name: s.l.name, len });
      n2.edges.push({ to: n1, kind: s.l.kind, name: s.l.name, len });
    }
  });
  const graph = { nodes, node: (x, y) => nodes.get(Math.round(x) + ',' + Math.round(y)) };
  Object.defineProperty(airport, '_graph', { value: graph });
  return graph;
}

function dist2(p, q) { return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; }

// Where segments ab and cd meet (including one ending on the other), or null.
function intersect(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null; // parallel
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  const eps = 1e-6;
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;
  return [a[0] + t * r[0], a[1] + t * r[1]];
}

// Shortest route between two nodes, as a list of nodes. Runway edges are only used if allowRunway
// (crossing a runway on a taxiway is always allowed: that's the taxiway's own edge).
function route(graph, from, to, allowRunway) {
  const dist = new Map([[from, 0]]);
  const prev = new Map();
  const open = new Set([from]);
  while (open.size) {
    let cur = null;
    for (const n of open) if (cur === null || dist.get(n) < dist.get(cur)) cur = n;
    open.delete(cur);
    if (cur === to) break;
    for (const e of cur.edges) {
      if (e.kind === 'runway' && !allowRunway) continue;
      const d = dist.get(cur) + e.len;
      if (!dist.has(e.to) || d < dist.get(e.to)) { dist.set(e.to, d); prev.set(e.to, cur); open.add(e.to); }
    }
  }
  if (!dist.has(to)) return null;
  const path = [to];
  while (path[0] !== from) path.unshift(prev.get(path[0]));
  return path;
}

// The public version of an airport for the TV and phones to draw.
function airportView(airport) {
  return {
    id: airport.id,
    name: airport.name,
    w: airport.w,
    h: airport.h,
    activeHeading: airport.activeHeading,
    runways: airport.runways,
    ends: runwayEnds(airport).map((e) => ({ name: e.name, x: e.threshold.x, y: e.threshold.y, heading: e.heading, length: Math.round(e.length), width: e.width })),
    taxiways: airport.taxiways,
    terminal: airport.terminal,
    gates: airport.gates,
  };
}

module.exports = { AIRPORTS, runwayEnds, normaliseRunway, airportView, headingOf, taxiGraph, route };
