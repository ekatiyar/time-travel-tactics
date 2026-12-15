import type { Color, View, ViewBody } from './engine/index.js';

// A gap in personal indices means the joining inversion is beyond the viewer's horizon.
export type Leg = { lane: number; bodies: ViewBody[]; brokenBefore: boolean };
export type PlayerLanes = {
  color: Color; live: ViewBody | null; legs: Leg[]; scrolledOff: number;
};

export const MAX_LANES = 4;

function byColour(view: View): Map<Color, ViewBody[]> {
  const out = new Map<Color, ViewBody[]>();
  for (const c of view.roster) out.set(c, []);
  for (const b of view.bodies) out.get(b.color)?.push(b);
  for (const bodies of out.values()) bodies.sort((a, b) => a.p - b.p);
  return out;
}

function allLanes(view: View): PlayerLanes[] {
  const bodiesOf = byColour(view);
  return view.roster.map(color => {
    const bodies = bodiesOf.get(color)!;
    const legs: Leg[] = [];
    for (const body of bodies) {
      const last = legs.at(-1);
      const prev = last?.bodies.at(-1);
      if (last && prev?.dir === body.dir) last.bodies.push(body);
      else legs.push({ lane: legs.length, bodies: [body], brokenBefore: !!prev && body.p !== prev.p + 1 });
    }
    return { color, live: bodies.find(b => b.live) ?? null, legs, scrolledOff: 0 };
  });
}

// Stack keys use the absolute leg number even after older lanes scroll off the chart.
export function legIndexes(view: View): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of allLanes(view)) {
    for (const leg of row.legs) {
      for (const body of leg.bodies) out.set(body.color + ':' + body.p, leg.lane);
    }
  }
  return out;
}

export function lanesOf(view: View): PlayerLanes[] {
  return allLanes(view).map(row => {
    row.scrolledOff = Math.max(0, row.legs.length - MAX_LANES);
    row.legs = row.legs.slice(row.scrolledOff);
    row.legs.forEach((leg, i) => { leg.lane = i; });
    return row;
  });
}
