'use strict';
// Airports as data. Coordinates are metres in a world `w` x `h`, x to the east and y to the south
// (screen-style), so north is up on the TV. Headings are compass degrees: 0 north, 90 east.
//
// A runway is a centreline from `a` to `b`. Each end is named by its landing heading in tens of
// degrees, so a runway running west to east is "09" when landing eastbound (touching down at `a`)
// and "27" landing westbound (touching down at `b`).
//
// Taxiways are polylines; gates are stands beside the terminal. Phase 5 drives on them.

const AIRPORTS = {
  small: {
    id: 'small',
    name: 'Puddle Jump Regional',
    w: 6400,
    h: 3600,
    runways: [
      { a: { x: 2200, y: 1550 }, b: { x: 4200, y: 1550 }, width: 60 },
    ],
    taxiways: [
      { name: 'A', width: 24, points: [[2200, 1750], [4200, 1750]] },
      { name: 'A1', width: 24, points: [[2200, 1550], [2200, 1750]] },
      { name: 'A2', width: 24, points: [[3200, 1550], [3200, 1750]] },
      { name: 'A3', width: 24, points: [[4200, 1550], [4200, 1750]] },
    ],
    terminal: { x: 2700, y: 1940, w: 1000, h: 250 },
    gates: [1, 2, 3, 4, 5, 6].map((n, i) => ({ name: String(n), x: 2800 + i * 160, y: 1880 })),
  },
};

function headingOf(from, to) {
  const deg = (Math.atan2(to.x - from.x, -(to.y - from.y)) * 180) / Math.PI;
  return (deg + 360) % 360;
}

// "Runway 09" for a landing heading of 90°, "36" for 360°.
function endName(heading) {
  let n = Math.round(heading / 10) % 36;
  if (n === 0) n = 36;
  return (n < 10 ? '0' : '') + n;
}

// Every landable runway end: { name, threshold, heading, length, width, far }.
function runwayEnds(airport) {
  const ends = [];
  for (const r of airport.runways) {
    const length = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
    const hAB = headingOf(r.a, r.b);
    const hBA = (hAB + 180) % 360;
    ends.push({ name: endName(hAB), threshold: r.a, far: r.b, heading: hAB, length, width: r.width });
    ends.push({ name: endName(hBA), threshold: r.b, far: r.a, heading: hBA, length, width: r.width });
  }
  return ends;
}

// What a pilot typed ("27", "rwy 9", "09") as a runway end name, or null.
function normaliseRunway(text) {
  const m = String(text || '').toUpperCase().replace(/RWY|RUNWAY|\s/g, '').match(/^(\d{1,2})([LCR]?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1 || n > 36) return null;
  return (n < 10 ? '0' : '') + n + m[2];
}

// The public version of an airport for the TV and phones to draw.
function airportView(airport) {
  return {
    id: airport.id,
    name: airport.name,
    w: airport.w,
    h: airport.h,
    runways: airport.runways,
    ends: runwayEnds(airport).map((e) => ({ name: e.name, x: e.threshold.x, y: e.threshold.y, heading: e.heading })),
    taxiways: airport.taxiways,
    terminal: airport.terminal,
    gates: airport.gates,
  };
}

module.exports = { AIRPORTS, runwayEnds, normaliseRunway, airportView, headingOf };
