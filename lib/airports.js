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
// graph (taxiGraph) that AI planes route along. Pilots drive it themselves, reading the junction
// signs (signs) in the cockpit; pavementAt says what's under a plane.
//
// Each airport also sets its difficulty:
//   winds      the directions the wind can blow from; one is picked per session. Planes should land
//              into it, and AI traffic always does.
//   rules      false: the flight card names the runway. true: controllers work it out from the
//              plane's size, the runway lengths, the wind and which runways are closed.
//   closures   how often a runway closes for works and for how long, in seconds (or null)
//   traffic    multiplies the gap between AI movements: under 1 is busier
//   driveSpeed m/s flat out on the ground (default 40)
//   taxiLate, taxiTow   seconds after touchdown before a taxi is slow, and towed (default 60, 120)
// A gate's `lead` is where its lead-in line leaves the taxiway; terminals and aprons are lists.

const AIRPORTS = {
  small: {
    id: 'small',
    name: 'Puddle Jump Regional',
    w: 6400,
    h: 3600,
    // Which way AI traffic lands and takes off. Players who use the other direction meet them head on.
    activeHeading: 270,
    blurb: '2 runways, 8 gates. The flight card tells you the runway.',
    winds: [270],
    rules: false,
    closures: null,
    traffic: 1,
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
      // Turn-offs where rollouts end, so the taxi to a gate stays short: C for 09R and 27R
      // (crossing the south runway from the north one), A4 for 27L.
      { name: 'C', width: 24, points: [[2900, 1350], [2900, 1780]] },
      { name: 'A4', width: 24, points: [[3500, 1600], [3500, 1780]] },
    ],
    terminal: { x: 2740, y: 1960, w: 1040, h: 300 },
    // The paved area between taxiway A and the terminal, where the gates are.
    apron: { x: 2680, y: 1780, w: 1160, h: 180 },
    gates: [1, 2, 3, 4, 5, 6, 7, 8].map((n, i) => ({ name: String(n), x: 2840 + i * 120, y: 1900, lead: [2840 + i * 120, 1780] })),
  },

  // Modeled on Phoenix Sky Harbor: a long runway on the north side, two more close together on the
  // south (the southern one too short for heavies), and two terminals in between. Squeezed into a
  // smaller field than the real thing, so the TV map shows it big.
  medium: {
    id: 'medium',
    name: 'Gravy Falls International',
    w: 6400,
    h: 3600,
    activeHeading: 270,
    blurb: '3 runways, 15 gates, two terminals (like Phoenix). Work out the runway: size, wind, closures.',
    winds: [270, 90],
    rules: true,
    closures: { every: [100, 170], last: [60, 100] },
    traffic: 0.8,
    // Gates are on both sides, so a runway near the gate saves a drive across the field.
    driveSpeed: 45, // m/s flat out on the ground (small: 40)
    taxiLate: 90,   // seconds after touchdown before the taxi counts as slow, and before a tow
    taxiTow: 180,
    runways: [
      { a: { x: 1600, y: 1000 }, b: { x: 4400, y: 1000 }, width: 55 }, // north: 09L/27R, 2800 m
      { a: { x: 1800, y: 2500 }, b: { x: 4200, y: 2500 }, width: 50 }, // south inner: 09C/27C, 2400 m
      { a: { x: 2100, y: 2780 }, b: { x: 3800, y: 2780 }, width: 45 }, // south outer: 09R/27L, 1700 m (no heavies)
    ],
    taxiways: [
      { name: 'A', width: 24, points: [[1500, 1200], [4700, 1200]] },
      { name: 'A1', width: 24, points: [[1600, 1000], [1600, 1200]] },
      { name: 'A2', width: 24, points: [[2600, 1000], [2600, 1200]] },
      { name: 'A3', width: 24, points: [[3500, 1000], [3500, 1200]] },
      { name: 'A4', width: 24, points: [[4400, 1000], [4400, 1200]] },
      { name: 'B', width: 24, points: [[1500, 2300], [4700, 2300]] },
      { name: 'B1', width: 24, points: [[1800, 2500], [1800, 2300]] },
      { name: 'B2', width: 24, points: [[3000, 2500], [3000, 2300]] },
      { name: 'B3', width: 24, points: [[4200, 2500], [4200, 2300]] },
      // From the outer south runway, across the inner one (like Phoenix's crossings).
      { name: 'S1', width: 24, points: [[2100, 2780], [2100, 2300]] },
      { name: 'S2', width: 24, points: [[2900, 2780], [2900, 2300]] },
      { name: 'S3', width: 24, points: [[3800, 2780], [3800, 2300]] },
      // Round the ends of the terminal area, and through the middle between the terminals.
      { name: 'W', width: 24, points: [[1500, 1200], [1500, 2300]] },
      { name: 'E', width: 24, points: [[4700, 1200], [4700, 2300]] },
      { name: 'M', width: 24, points: [[2930, 1200], [2930, 2300]] },
    ],
    terminals: [
      { x: 1900, y: 1380, w: 960, h: 240 }, // T3, gates 1-8, facing north onto A
      { x: 3000, y: 1880, w: 840, h: 240 }, // T4, gates 9-15, facing south onto B
    ],
    aprons: [
      { x: 1900, y: 1200, w: 960, h: 180 },
      { x: 3000, y: 2120, w: 840, h: 180 },
    ],
    gates: [].concat(
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ name: String(i + 1), x: 1960 + i * 120, y: 1320, lead: [1960 + i * 120, 1200] })),
      [0, 1, 2, 3, 4, 5, 6].map((i) => ({ name: String(i + 9), x: 3060 + i * 120, y: 2180, lead: [3060 + i * 120, 2300] })),
    ),
    tower: [3400, 1550],
    hangars: [[4250, 1550], [4250, 1700]],
  },

  // Modeled on San Francisco: two pairs of close parallel runways crossing near one end, and a
  // horseshoe of terminals in a maze of taxiways. Which pair is in use depends on the wind.
  large: {
    id: 'large',
    name: 'Fort Biscuit Intercontinental',
    w: 7600,
    h: 4300,
    activeHeading: 270,
    blurb: '4 runways in two crossing pairs (like San Francisco), 32 gates, a taxiway maze, constant traffic.',
    winds: [270, 90, 360],
    rules: true,
    closures: { every: [70, 130], last: [60, 110] },
    traffic: 0.55,
    driveSpeed: 50,
    taxiLate: 110,
    taxiTow: 220,
    runways: [
      { a: { x: 2200, y: 1300 }, b: { x: 5400, y: 1300 }, width: 60 }, // east-west north: 3200 m
      { a: { x: 2200, y: 1530 }, b: { x: 5000, y: 1530 }, width: 60 }, // east-west south: 2800 m
      { a: { x: 2500, y: 3200 }, b: { x: 2500, y: 1100 }, width: 50 }, // north-south west: 2100 m, crossing both
      { a: { x: 2730, y: 2750 }, b: { x: 2730, y: 1150 }, width: 45 }, // north-south east: 1600 m (no heavies)
    ],
    taxiways: [
      // North side: A, with links up to the east-west runways (N2-N4 cross the southern one).
      { name: 'A', width: 24, points: [[2200, 1730], [5700, 1730]] },
      { name: 'N1', width: 24, points: [[2200, 1300], [2200, 1730]] },
      { name: 'N2', width: 24, points: [[3200, 1300], [3200, 1730]] },
      { name: 'N3', width: 24, points: [[4300, 1300], [4300, 1730]] },
      { name: 'N4', width: 24, points: [[5000, 1530], [5000, 1730]] },
      { name: 'N5', width: 24, points: [[5400, 1300], [5400, 1730]] },
      // The maze between the terminals.
      { name: 'W', width: 24, points: [[2200, 1730], [2200, 3000]] },
      { name: 'E', width: 24, points: [[5700, 1730], [5700, 3000]] },
      { name: 'K', width: 24, points: [[2870, 1730], [2870, 3000]] },
      { name: 'L', width: 24, points: [[4300, 1730], [4300, 2400]] },
      { name: 'M', width: 24, points: [[2870, 2400], [5700, 2400]] },
      { name: 'D', width: 24, points: [[5000, 2400], [5000, 3000]] },
      // South side: B, and C up to the short north-south runway's end.
      { name: 'B', width: 24, points: [[2200, 3000], [5700, 3000]] },
      { name: 'C', width: 24, points: [[2730, 2750], [2730, 3000]] },
    ],
    terminals: [
      { x: 3000, y: 1910, w: 1200, h: 240 }, // T1, gates 1-10, facing north onto A
      { x: 4400, y: 1910, w: 1200, h: 240 }, // T2, gates 11-20, facing north onto A
      { x: 3100, y: 2580, w: 1440, h: 240 }, // International, gates 21-32, facing south onto B
    ],
    aprons: [
      { x: 3000, y: 1730, w: 1200, h: 180 },
      { x: 4400, y: 1730, w: 1200, h: 180 },
      { x: 3100, y: 2820, w: 1440, h: 180 },
    ],
    gates: [].concat(
      Array.from({ length: 10 }, (_, i) => ({ name: String(i + 1), x: 3060 + i * 120, y: 1850, lead: [3060 + i * 120, 1730] })),
      Array.from({ length: 10 }, (_, i) => ({ name: String(i + 11), x: 4460 + i * 120, y: 1850, lead: [4460 + i * 120, 1730] })),
      Array.from({ length: 12 }, (_, i) => ({ name: String(i + 21), x: 3160 + i * 120, y: 2880, lead: [3160 + i * 120, 3000] })),
    ),
    tower: [4700, 2650],
    hangars: [[5300, 2600], [5300, 2750]],
  },
};

// The shortest runway each size can use, in metres. Heavies need a long one; lights land anywhere.
const MIN_LENGTH = { light: 0, medium: 1300, heavy: 1900 };

// Older single-terminal airports (small) keep `terminal` and `apron`; everything else reads the lists.
for (const a of Object.values(AIRPORTS)) {
  if (!a.terminals) a.terminals = [a.terminal];
  if (!a.aprons) a.aprons = a.apron ? [a.apron] : [];
  if (!a.terminal) a.terminal = a.terminals[0];
}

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
  // Each gate's lead-in runs straight from its taxiway to the stand.
  airport.gates.forEach((g) => lines.push({ kind: 'gate', name: 'G' + g.name, pts: [g.lead, [g.x, g.y]] }));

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

// ---------- driving on the ground ----------

const PAVE_MARGIN = 8; // metres of shoulder past the painted edge that still count as pavement
const GATE_RADIUS = 30; // metres from a gate's stand that count as being at that gate

function segDist(x, y, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2)) : 0;
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
}

// The name of each runway as a pair, like "09L/27R".
function runwayName(airport, i) {
  return runwayEnds(airport).filter((e) => e.runway === i).map((e) => e.name).sort().join('/');
}

// What's under a plane on the ground: { kind, name } with kind runway, gate, taxiway or apron,
// or null for grass. Gates first, so a plane on its stand knows which gate it's at.
function pavementAt(airport, x, y) {
  for (const g of airport.gates) if (Math.hypot(x - g.x, y - g.y) <= GATE_RADIUS) return { kind: 'gate', name: g.name };
  for (let i = 0; i < airport.runways.length; i++) {
    const r = airport.runways[i];
    if (segDist(x, y, [r.a.x, r.a.y], [r.b.x, r.b.y]) <= r.width / 2 + PAVE_MARGIN) return { kind: 'runway', name: runwayName(airport, i) };
  }
  for (const t of airport.taxiways) {
    for (let k = 0; k < t.points.length - 1; k++) {
      if (segDist(x, y, t.points[k], t.points[k + 1]) <= t.width / 2 + PAVE_MARGIN) return { kind: 'taxiway', name: t.name };
    }
  }
  for (const a of airport.aprons) {
    if (x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h) return { kind: 'apron', name: 'APRON' };
  }
  return null;
}

// A sign at every junction: where it is and each way leading out of it, with the heading to take
// it. The cockpit shows the ones ahead, like the yellow signs at a real airport.
function signs(airport) {
  const graph = taxiGraph(airport);
  const label = (e) => e.kind === 'runway' ? runwayName(airport, Number(e.name.slice(1))) : e.kind === 'gate' ? 'GATE ' + e.name.slice(1) : e.name;
  const out = [];
  for (const n of graph.nodes.values()) {
    const ways = n.edges.map((e) => ({ name: label(e), kind: e.kind, hdg: Math.round(headingOf(n, e.to)) }));
    if (new Set(ways.map((w) => w.name)).size < 2) continue; // a bend or a dead end, not a junction
    out.push({ x: n.x, y: n.y, ways });
  }
  return out;
}

// The public version of an airport for the TV and phones to draw.
function airportView(airport) {
  return {
    id: airport.id,
    name: airport.name,
    w: airport.w,
    h: airport.h,
    activeHeading: airport.activeHeading,
    rules: airport.rules,
    minLength: MIN_LENGTH,
    runways: airport.runways,
    ends: runwayEnds(airport).map((e) => ({ name: e.name, x: e.threshold.x, y: e.threshold.y, heading: e.heading, length: Math.round(e.length), width: e.width })),
    taxiways: airport.taxiways,
    terminal: airport.terminal,
    terminals: airport.terminals,
    tower: airport.tower || null,
    hangars: airport.hangars || null,
    aprons: airport.aprons,
    gates: airport.gates,
    signs: signs(airport),
  };
}

// The airports to pick from in the lobby, easiest first.
function airportList() {
  return Object.values(AIRPORTS).map((a) => ({ id: a.id, name: a.name, blurb: a.blurb }));
}

module.exports = { AIRPORTS, MIN_LENGTH, runwayEnds, normaliseRunway, airportView, airportList, headingOf, taxiGraph, route, pavementAt, runwayName, GATE_RADIUS };
