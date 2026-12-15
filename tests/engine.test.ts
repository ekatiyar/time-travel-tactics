import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ACTIONS, Match, ORDER, Wire, spawnFor } from '../play/src/engine/index.js';
import type { Action, Color, Config, ConfigInput, TurnEvent, ViewBody } from '../play/src/engine/index.js';
import { eventsOn, script, step } from './helpers/match.js';

function cfg(over: Partial<ConfigInput> = {}): ConfigInput {
  return { mode: 'sandbox', w: 16, h: 9, wallPct: 0, seed: 'test', roster: ['C', 'P'], ...over };
}

function match(over: Partial<ConfigInput> = {}): Match {
  return Match.fromConfig(cfg(over));
}

function at(m: Match, color: string): [number, number] {
  const me = m.view(color).me;
  return [me.x, me.y];
}

function bodiesAt(m: Match, color: string, t: number): ViewBody[] {
  return m.view(color).bodies.filter((b) => b.color === color && b.t === t);
}

function freeActions(m: Match, color: Color): Action[] {
  const legal = m.legalActions(color);
  const free = ACTIONS.filter((a) => legal[a] === null);
  assert.ok(free.length, `${color} has no legal action`);
  return free;
}

const DELTAS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function mulberry32(a: number): () => number {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('clocks', () => {
  it('advances world turn and personal index together while moving forward', () => {
    const m = match();
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });

    const me = m.view('C').me;
    assert.equal(me.t, 2, 'world turn');
    assert.equal(me.p, 2, 'personal index');
    assert.equal(me.dir, 1, 'direction');
    assert.deepEqual([me.x, me.y], [3, 1]);
    assert.equal(m.currentTurn(), 2);
  });

  it('keeps incrementing the personal index while moving backward', () => {
    const m = match({ w: 8, h: 5 });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'I', P: 'A' });
    step(m, { C: 'S', P: 'A' });

    const me = m.view('C').me;
    assert.equal(me.p, 4, 'personal index');
    assert.equal(me.t, 1, 'world turn');
    assert.equal(me.dir, -1);
    assert.deepEqual([me.x, me.y], [3, 2]);
  });

  it('maps palette order to fixed corners', () => {
    const m = match({ roster: ['C', 'P', 'T', 'A'] });
    assert.deepEqual(at(m, 'C'), [1, 1], 'coral top-left');
    assert.deepEqual(at(m, 'P'), [14, 7], 'purple bottom-right');
    assert.deepEqual(at(m, 'T'), [14, 1], 'teal top-right');
    assert.deepEqual(at(m, 'A'), [1, 7], 'amber bottom-left');
  });

  it('gives every colour its own corner on the smallest legal board', () => {
    const corners = (['C', 'P', 'T', 'A'] as const).map((c) => spawnFor(c, 5, 5).join(','));
    assert.equal(new Set(corners).size, 4);
  });
});

describe('inversion', () => {
  it('records the direction of the initial and forward bodies when they are placed', () => {
    const m = match({ w: 8, h: 5 });
    step(m, { C: 'D', P: 'A' });

    assert.deepEqual(
      m.view('C').bodies
        .sort((a, b) => a.color.localeCompare(b.color) || a.p - b.p)
        .map((b) => [b.color, b.p, b.dir]),
      [['C', 0, 1], ['C', 1, 1], ['P', 0, 1], ['P', 1, 1]],
    );
  });

  it('flips direction and spends no world turn', () => {
    const m = match({ w: 8, h: 5 });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });

    const before = m.view('C').me;
    assert.equal(before.t, 3);
    assert.deepEqual([before.x, before.y], [4, 1]);

    step(m, { C: 'I', P: 'A' });

    const after = m.view('C').me;
    assert.equal(after.dir, -1, 'direction flipped');
    assert.equal(after.t, 3, 'world turn unchanged, the flip costs no world time');
    assert.deepEqual([after.x, after.y], [4, 1], 'position unchanged');
    assert.equal(after.p, 4, 'personal index still incremented');

    const stack = bodiesAt(m, 'C', 3).filter((b) => b.x === 4 && b.y === 1);
    assert.equal(stack.length, 2, 'the turnstile: both instances share one (t,x,y)');
    assert.deepEqual(stack.map((b) => b.p).sort((a, b) => a - b), [3, 4]);
    assert.deepEqual(
      stack.sort((a, b) => a.p - b.p).map((b) => b.dir),
      [1, -1],
      'each body keeps the direction at the moment it was placed',
    );
  });

  it('stacks three bodies when done twice, and is a legal stall', () => {
    const m = match({ w: 8, h: 5 });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'I', P: 'A' });
    step(m, { C: 'I', P: 'A' });

    const me = m.view('C').me;
    assert.equal(me.t, 1, 'world turn never moved');
    assert.equal(me.p, 3);
    assert.equal(me.dir, 1);
    assert.equal(
      bodiesAt(m, 'C', 1).filter((b) => b.x === 2 && b.y === 1).length, 3,
      'p1, p2 and p3 all sit on (2,1) at t1',
    );
    assert.deepEqual(
      bodiesAt(m, 'C', 1).sort((a, b) => a.p - b.p).map((b) => [b.p, b.dir]),
      [[1, 1], [2, -1], [3, 1]],
      'repeated inversions leave a mixed-direction stack',
    );
  });

  it('can never be blocked', () => {
    const m = match({ w: 5, h: 5 });
    step(m, { C: 'D', P: 'W' });
    step(m, { C: 'D', P: 'A' });
    assert.equal(m.legalActions('C').I, null, 'coral');
    assert.equal(m.legalActions('P').I, null, 'purple');
  });

  it('is the only legal action for a backward player at t0', () => {
    const m = match({ w: 8, h: 5 });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'I', P: 'A' });
    step(m, { C: 'S', P: 'A' });

    const me = m.view('C').me;
    assert.equal(me.t, 0);
    assert.equal(me.dir, -1);
    assert.deepEqual(m.legalActions('C'), {
      W: 'that is before the start of time',
      A: 'that is before the start of time',
      S: 'that is before the start of time',
      D: 'that is before the start of time',
      H: 'that is before the start of time',
      I: null,
    });
  });
});

describe('movement and blocking', () => {
  it('advances both clocks and records a body in place on Hold', () => {
    const m = match({ w: 8, h: 5 });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'H', P: 'A' });

    const me = m.view('C').me;
    assert.equal(me.t, 2, 'world turn advanced');
    assert.equal(me.p, 2, 'personal index advanced');
    assert.deepEqual([me.x, me.y], [2, 1], 'position unchanged');
    assert.equal(bodiesAt(m, 'C', 2).length, 1, 'a held turn still records a body');
  });

  it('blocks a move off the board', () => {
    const m = match();
    step(m, { C: 'A', P: 'A' });
    step(m, { C: 'W', P: 'A' });
    const legal = m.legalActions('C');
    assert.equal(legal.W, 'off the board');
    assert.equal(legal.A, 'off the board');
    assert.equal(legal.D, null);
    assert.equal(legal.S, null);
  });

  it('blocks a move into a generated wall', () => {
    let found: string | null = null;
    for (let s = 0; s < 80 && found === null; s++) {
      const m = match({ wallPct: 30, seed: `w${s}` });
      step(m, { C: 'D', P: 'A' });
      const legal = m.legalActions('C');
      found = legal.D === 'wall' || legal.S === 'wall' ? `w${s}` : null;
    }
    assert.ok(found, 'no seed in 0..79 put a wall next to coral one step off spawn at 30% density');
  });

  it('blocks a backward move onto your own earlier instance', () => {
    const m = match({ w: 8, h: 5 });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'I', P: 'A' });
    const legal = m.legalActions('C');
    assert.equal(legal.A, 'occupied', 'the tile you came from holds your own instance');
    assert.equal(legal.S, null, 'down is free');
    assert.equal(legal.D, null, 'right is free');
    assert.equal(legal.H, null, 'nobody recorded (4,1) at t2');
  });

  it('blocks a backward hold onto your own earlier instance', () => {
    const m = match();
    step(m, { C: 'H', P: 'H' });
    step(m, { C: 'I', P: 'H' });

    assert.equal(m.legalActions('C').H, 'occupied', 'holding backward would return to the spawn body');
    const result = m.resolveTurn({ C: 'H', P: 'H' });
    assert.equal(result.ok, false);
    assert.match(result.error, /occupied/);
  });

  it("blocks a backward move onto another colour's recorded body", () => {
    const m = match({ w: 5, h: 5, roster: ['C', 'P', 'T'] });
    step(m, { C: 'D', P: 'A', T: 'A' });
    step(m, { C: 'I', P: 'A', T: 'A' });
    const legal = m.legalActions('C');
    assert.equal(legal.D, 'occupied', "right is where teal's spawn already sits");
    assert.equal(legal.A, 'occupied', "left is coral's own spawn");
    assert.equal(legal.S, null, 'down is free');
  });

  it('refuses a hold when that tile is already written to another colour', () => {
    const m = match({ w: 6, h: 5 });
    step(m, { C: 'D', P: 'W' });
    step(m, { C: 'D', P: 'W' });
    step(m, { C: 'D', P: 'S' });
    step(m, { C: 'I', P: 'H' });
    const legal = m.legalActions('C');
    assert.equal(legal.H, 'occupied', 'holding would walk back onto purple');
    assert.equal(legal.I, null, 'inverting is still available, as it always is');
    assert.equal(legal.S, null, 'down is free');
  });

  it('rejects unknown actions in turns and saves', () => {
    const m = match({ w: 8, h: 5, seed: 'nox' });
    const alphabet: readonly string[] = ACTIONS;
    assert.ok(!alphabet.includes('X'), 'the action alphabet excludes X');
    assert.ok(!Object.hasOwn(m.legalActions('C'), 'X'), 'legal actions exclude X');
    assert.ok(!Match.fromExport('X1:M2:sandbox:8x5:0:nox:CP|CXPA').ok);

    assert.equal(m.resolveTurn({ C: 'X' as Action, P: 'H' }).ok, false);
  });
});

describe('priority and contests', () => {
  it('keeps a bounced mover stuck when its own body occupies the fallback tile', () => {
    const m = match({ w: 5, h: 5, seed: 'abc' });
    script(m, { C: 'HHI', P: 'WAI' });
    const before = m.view('C');

    step(m, { C: 'D', P: 'W' });

    const after = m.view('C');
    assert.deepEqual(after.me, { ...before.me, stuck: true });
    assert.deepEqual(after.bodies.filter((body) => body.color === 'C'),
      before.bodies.filter((body) => body.color === 'C'));
    assert.deepEqual(eventsOn(m, 'C', 3).find((event) => event.color === 'C'), {
      turn: 3, color: 'C', kind: 'stuck', t: before.me.t, x: before.me.x, y: before.me.y,
      by: null, dir: before.me.dir,
    });
  });

  it('derives a deterministic order from the seed, varying by turn and by seed', () => {
    const a = match({ roster: ['C', 'P', 'T', 'A'], seed: 'prio' });
    const b = match({ roster: ['C', 'P', 'T', 'A'], seed: 'prio' });
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(a.view('C').priority, b.view('C').priority, `turn ${i}`);
      step(a, { C: 'D', P: 'A', T: 'A', A: 'D' });
      step(b, { C: 'D', P: 'A', T: 'A', A: 'D' });
    }

    const acrossTurns = new Set<string>();
    const m = match({ roster: ['C', 'P', 'T', 'A'], seed: 'prio' });
    for (let i = 0; i < 12; i++) {
      acrossTurns.add(m.view('C').priority.join(''));
      step(m, { C: 'D', P: 'A', T: 'A', A: 'D' });
    }
    assert.ok(acrossTurns.size > 1, `order should vary across turns, saw ${[...acrossTurns]}`);

    const acrossSeeds = new Set<string>();
    for (const seed of ['s0', 's1', 's2', 's3', 's4', 's5']) {
      acrossSeeds.add(match({ roster: ['C', 'P', 'T', 'A'], seed }).view('C').priority.join(''));
    }
    assert.ok(acrossSeeds.size > 1, 'order should vary across seeds');
  });

  it('gives a contested tile to the priority winner and leaves the loser put', () => {
    const m = match({ w: 5, h: 5, seed: 'collide' });
    step(m, { C: 'D', P: 'W' });

    const prio = m.view('C').priority;
    assert.equal(prio.length, 2);
    const [win, lose] = prio;
    assert.ok(win && lose);
    const stay: Record<string, number[]> = { C: [2, 1], P: [3, 2] };

    step(m, { C: 'D', P: 'W' });

    const w = m.view(win).me;
    const l = m.view(lose).me;
    assert.deepEqual([w.x, w.y], [3, 1], 'winner took the tile');
    assert.deepEqual([l.x, l.y], stay[lose], 'loser did not move');
    assert.equal(w.t, 2, 'winner playhead advanced');
    assert.equal(l.t, 2, 'loser playhead advanced too');
    assert.equal(w.p, 2, 'winner index');
    assert.equal(l.p, 2, 'loser index advanced too');
    assert.ok(
      m.view(lose).events.some((e) => e.color === lose && e.kind === 'blocked'),
      'the loser gets a blocked event',
    );
  });

  it('lets a holder keep its square against a higher-priority mover', () => {
    let m: Match | null = null;
    for (let s = 0; s < 200 && !m; s++) {
      const c = match({ w: 5, h: 5, seed: `hold${s}` });
      step(c, { C: 'H', P: 'W' });
      step(c, { C: 'H', P: 'W' });
      step(c, { C: 'H', P: 'A' });
      if (c.view('C').priority[0] === 'P') m = c;
    }
    assert.ok(m, 'no seed in 0..199 gave purple priority on the contest turn');

    step(m, { C: 'H', P: 'A' });

    const c = m.view('C').me;
    assert.deepEqual([c.x, c.y], [1, 1], 'coral kept its square');
    assert.equal(c.t, 4, 'and still spent the world turn');
    assert.equal(c.p, 4);

    const p = m.view('P').me;
    assert.deepEqual([p.x, p.y], [2, 1], 'purple bounced');
    assert.equal(p.t, 4, 'a bounced mover still travels in time');
    assert.equal(p.p, 4);

    const blocked = m.view('P').events.filter((e) => e.color === 'P' && e.kind === 'blocked');
    assert.equal(blocked.length, 1, 'purple gets one blocked event');
    assert.equal(blocked[0]?.by, 'C', 'blocked by the holder');
  });

  it('lets a lower-priority holder stop a mover returning to explored time', () => {
    const m = match({ w: 5, h: 5, seed: 'hold52', roster: ['C', 'P', 'T', 'A'] });
    script(m, { C: 'HSISSI', P: 'IIAISI', T: 'WDHHHH', A: 'AISIII' });
    const before = m.view('C');
    assert.deepEqual([before.me.t, before.me.x, before.me.y], [0, 1, 4]);
    assert.ok(before.priority.indexOf('C') < before.priority.indexOf('A'));
    assert.ok(!before.bodies.some((body) => body.t === 1 && body.x === 0 && body.y === 4),
      'Amber will hold a tile with no recorded blocker');
    assert.equal(before.actions.find((offer) => offer.action === 'A')?.reason, null);

    step(m, { C: 'A', P: 'D', T: 'H', A: 'H' });

    const coral = m.view('C').me, amber = m.view('A').me;
    assert.deepEqual([coral.t, coral.p, coral.x, coral.y], [1, 7, 1, 4]);
    assert.deepEqual([amber.t, amber.p, amber.x, amber.y], [1, 7, 0, 4]);
    const blocked = eventsOn(m, 'C', 6).find((event) => event.color === 'C');
    assert.deepEqual([blocked?.kind, blocked?.by], ['blocked', 'A']);
    assert.equal(eventsOn(m, 'C', 6).find((event) => event.color === 'A')?.kind, 'held');
  });

  it('bounces the next player in turn when a mover is bounced', () => {
    const m = match({ w: 5, h: 5, roster: ['C', 'P', 'T'] });
    step(m, { C: 'H', T: 'A', P: 'W' });
    step(m, { C: 'H', T: 'H', P: 'W' });

    const lineUp: Array<[string, number[]]> = [['C', [1, 1]], ['T', [2, 1]], ['P', [3, 1]]];
    for (const [color, xy] of lineUp) {
      const me = m.view(color).me;
      assert.deepEqual([me.x, me.y, me.t], [...xy, 2], `${color} lines up at t2`);
    }

    step(m, { P: 'H', T: 'D', C: 'D' });

    const byColor: Record<string, TurnEvent> = {};
    for (const e of eventsOn(m, 'C', 2)) byColor[e.color] = e;
    assert.equal(byColor.P?.kind, 'held', 'purple stood its ground');
    assert.equal(byColor.T?.kind, 'blocked', 'teal lost the contest');
    assert.equal(byColor.T?.by, 'P', 'to purple');
    assert.equal(byColor.C?.kind, 'blocked', 'coral lost too');
    assert.equal(byColor.C?.by, 'T', 'to the player who had just been bounced');

    for (const [color, xy] of lineUp) {
      const me = m.view(color).me;
      assert.deepEqual([me.x, me.y, me.t], [...xy, 3], `${color} spent the world turn without the step`);
      assert.equal(me.p, 3, `${color} personal index still advanced`);
    }
  });
});

describe('the horizon and view()', () => {
  function runPastHorizon(): Match {
    const m = match({ w: 8, h: 5 });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'I', P: 'A' });
    step(m, { C: 'S', P: 'A' });
    return m;
  }

  it('reports the furthest world turn you personally reached', () => {
    const m = runPastHorizon();
    assert.equal(m.view('C').me.horizon, 3, 'coral inverted at t3');
    assert.equal(m.view('P').me.horizon, 5, 'purple stayed forward');
  });

  it('hides every body past your horizon, including your own', () => {
    const m = runPastHorizon();
    step(m, { C: 'A', P: 'A' });

    const v = m.view('C');
    assert.ok(v.bodies.every((b) => b.t <= 3), 'nothing past the coral horizon');
    assert.ok(v.bodies.some((b) => b.color === 'P'), 'the purple trail inside the horizon is visible');
    assert.ok(!v.bodies.some((b) => b.color === 'P' && b.t > 3), 'purple past the horizon is hidden');
    assert.deepEqual(
      v.bodies.filter((b) => b.color === 'C').sort((a, b) => a.p - b.p).map((b) => b.dir),
      [1, 1, 1, 1, -1, -1, -1],
      'visible bodies retain their recorded directions while later bodies stay filtered',
    );

    const vp = m.view('P');
    assert.ok(vp.bodies.some((b) => b.color === 'P' && b.t > 3), 'purple sees its own later turns');
    assert.equal(typeof v.me.horizon, 'number');
    assert.equal(typeof vp.me.horizon, 'number');
    assert.ok(!('opponents' in v), 'opponent horizons are not disclosed');
  });

  it('offers every action with a verdict', () => {
    const v = match({ w: 8, h: 5 }).view('C');
    assert.deepEqual(v.actions.map((a) => a.action), ACTIONS);
    assert.ok(v.actions.some((a) => a.reason === null), 'at least one action is legal');
  });

  it('never names a colour or a world turn in a block reason', () => {
    const allowed = new Set([
      null, 'occupied', 'wall', 'off the board', 'unknown action',
      'that is before the start of time', 'the match is over',
    ]);
    const names = ['Coral', 'Purple', 'Teal', 'Amber'];

    for (let s = 0; s < 60; s++) {
      const roster = ORDER;
      const m = match({ w: 6, h: 5, wallPct: 14, seed: `reason${s}`, roster });
      for (let round = 0; round < 14; round++) {
        const actions: Partial<Record<Color, Action>> = {};
        for (const color of roster) {
          const legal = m.legalActions(color);
          for (const reason of Object.values(legal)) {
            assert.ok(allowed.has(reason), `reason "${reason}" is not in the safe vocabulary`);
            if (reason === null) continue;
            assert.doesNotMatch(reason, /t\d/, `reason "${reason}" leaks a world turn`);
            for (const n of names) assert.ok(!reason.includes(n), `reason "${reason}" leaks a colour`);
          }
          const opts = freeActions(m, color);
          const action = opts[(s + color.charCodeAt(0)) % opts.length];
          assert.ok(action);
          actions[color] = action;
        }
        step(m, actions);
      }
    }
  });

  it('never names a body past your horizon in a blocked direction', () => {
    const m = match({ w: 5, h: 5, seed: 'leak' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'I' });

    const v = m.view('P');
    assert.equal(v.me.horizon, 1, 'purple never reached past t1');
    assert.ok(v.bodies.every((b) => b.t <= 1), 'and sees nothing past it');
    for (const a of v.actions) {
      if (a.reason === null) continue;
      assert.ok(!a.reason.includes('Coral'), `leak via ${a.action}: ${a.reason}`);
      assert.doesNotMatch(a.reason, /t\d/, `leak via ${a.action}: ${a.reason}`);
    }
    assert.equal(v.actions.length, 6, 'every action is offered with a verdict');
    assert.ok(v.actions.some((a) => a.reason === null), 'at least one is legal');
  });

  it('offers a blind move, then bounces it off the hidden recorded body', () => {
    // Amber can reach Coral's target at t1 while Coral's horizon stays at t0.
    const m = match({ w: 5, h: 5, roster: ['C', 'A'], seed: 'blind' });
    step(m, { C: 'I', A: 'W' });
    step(m, { C: 'I', A: 'H' });

    const before = m.view('C');
    assert.equal(before.me.horizon, 0);
    assert.ok(!before.bodies.some((b) => b.color === 'A' && b.t === 1));
    assert.equal(before.actions.find((a) => a.action === 'S')?.reason, null,
      'the hidden body must not disable the move');

    const turn = m.currentTurn();
    step(m, { C: 'S', A: 'H' });

    const after = m.view('C');
    assert.deepEqual([after.me.t, after.me.p, after.me.x, after.me.y], [1, 3, 1, 1]);
    const event = eventsOn(m, 'C', turn).find((e) => e.color === 'C');
    assert.deepEqual([event?.kind, event?.by], ['blocked', 'A']);

    const imported = Match.fromExport(m.export());
    assert.ok(imported.ok);
    assert.equal(imported.value.match.stateHash(), m.stateHash());
  });

  it('sticks a blind mover when its fallback is also recorded', () => {
    // Two inversions give Amber and Teal time to occupy Coral's target and fallback at t2.
    const m = match({ w: 6, h: 5, roster: ['C', 'A', 'T'], seed: 'blind-stuck' });
    step(m, { C: 'D', A: 'D', T: 'A' });
    step(m, { C: 'I', A: 'W', T: 'A' });
    step(m, { C: 'I', A: 'H', T: 'H' });

    const before = m.view('C').me;
    const turn = m.currentTurn();
    assert.equal(m.view('C').actions.find((a) => a.action === 'S')?.reason, null);
    step(m, { C: 'S', A: 'H', T: 'H' });

    const after = m.view('C').me;
    assert.deepEqual(
      [after.t, after.p, after.x, after.y, after.dir, after.horizon],
      [before.t, before.p, before.x, before.y, before.dir, before.horizon],
      'a stuck turn does not advance the player',
    );
    assert.equal(after.stuck, true);
    assert.equal(eventsOn(m, 'C', turn).find((e) => e.color === 'C')?.kind, 'stuck');
  });

  it('never hands out the same event object twice', () => {
    const m = match({ w: 8, h: 5, seed: 'iso' });
    step(m, { C: 'D', P: 'A' });

    const first = m.view('C').events;
    const second = m.view('C').events;
    assert.ok(first.length > 0, 'a resolved turn should have produced events');
    assert.notEqual(first[0], second[0], 'the two views share one event object');
    assert.deepEqual(first[0], second[0], 'but they say the same thing');
  });

  it('rejects a colour that is not in the match', () => {
    const m = match({ w: 8, h: 5 });
    assert.throws(() => m.view('Z'), { message: 'unknown colour Z' });
    assert.throws(() => m.view('T'), { message: 'unknown colour T' }, 'a palette colour outside the roster');
    assert.throws(() => m.legalActions('Z'), { message: 'unknown colour Z' });
  });
});

describe('wall generation', () => {
  it('lays the same walls for the same seed', () => {
    for (let s = 0; s < 40; s++) {
      const c = cfg({ wallPct: 30, seed: `gen${s}`, roster: ['C', 'P', 'T', 'A'] });
      assert.deepEqual(
        Match.fromConfig(c).view('C').walls,
        Match.fromConfig(c).view('C').walls,
        `seed gen${s}`,
      );
    }
  });

  it('leaves every spawn clear and reachable from every other', () => {
    for (let s = 0; s < 40; s++) {
      const roster = ['C', 'P', 'T', 'A'];
      const m = match({ wallPct: 30, seed: `gen${s}`, roster });
      const v = m.view('C');
      const wall = new Set(v.walls.map((p) => p.join(',')));
      const spawns = roster.map((c) => at(m, c));

      for (const sp of spawns) assert.ok(!wall.has(sp.join(',')), `wall on a spawn, seed gen${s}`);

      const start = spawns[0];
      assert.ok(start);
      const seen = new Set([start.join(',')]);
      const queue = [start];
      while (queue.length) {
        const p = queue.pop();
        assert.ok(p);
        const [x, y] = p;
        for (const [dx, dy] of DELTAS) {
          const nx = x + dx;
          const ny = y + dy;
          const k = `${nx},${ny}`;
          if (nx < 0 || ny < 0 || nx >= v.w || ny >= v.h || wall.has(k) || seen.has(k)) continue;
          seen.add(k);
          queue.push([nx, ny]);
        }
      }
      for (const sp of spawns) assert.ok(seen.has(sp.join(',')), `spawn unreachable, seed gen${s}`);
    }
  });
});

describe('config validation', () => {
  it('accepts both edges of every range', () => {
    for (const over of [
      { w: 5, h: 5 }, { w: 64, h: 64 },
      { wallPct: 0 }, { wallPct: 45 },
      { seed: 'a' }, { seed: 'x'.repeat(24) }, { seed: 'A-z_0' },
      { roster: ['C'] }, { roster: ['C', 'P', 'T', 'A'] },
    ]) {
      assert.doesNotThrow(() => match(over), `rejected ${JSON.stringify(over)}`);
    }
  });

  it('rejects one step past every edge', () => {
    const bad: Array<[Partial<Config>, string]> = [
      [{ w: 4 }, 'board must be between 5x5 and 64x64'],
      [{ w: 65 }, 'board must be between 5x5 and 64x64'],
      [{ h: 4 }, 'board must be between 5x5 and 64x64'],
      [{ h: 65 }, 'board must be between 5x5 and 64x64'],
      [{ wallPct: -1 }, 'wall density must be 0-45'],
      [{ wallPct: 46 }, 'wall density must be 0-45'],
    ];
    for (const [over, message] of bad) {
      assert.throws(() => match(over), { message }, `accepted ${JSON.stringify(over)}`);
    }
  });

  it('floors a fractional size rather than rejecting it', () => {
    const v = match({ w: 16.9, h: 9.9 }).view('C');
    assert.deepEqual([v.w, v.h], [16, 9]);
  });

  it('rejects a seed that is empty, too long, or not a word', () => {
    for (const seed of ['', 'x'.repeat(25), 'has space', 'has:colon', 'has|bar', 'has~tilde']) {
      assert.throws(
        () => match({ seed }),
        { message: 'seed must be 1-24 letters, digits, - or _' },
        `accepted seed ${JSON.stringify(seed)}`,
      );
    }
  });

  it('rejects a roster that is empty, oversized, repeated, or off the palette', () => {
    assert.throws(() => match({ roster: [] }), { message: 'need 1-4 players' });
    assert.throws(() => match({ roster: ['C', 'P', 'T', 'A', 'C'] }), { message: 'need 1-4 players' });
    assert.throws(() => match({ roster: ['C', 'C'] }), { message: 'duplicate colour C' });
    assert.throws(() => match({ roster: ['C', 'Z'] }), { message: 'unknown colour Z' });
  });
});

describe('the Wire codec', () => {
  it('round-trips a match code', () => {
    const c: Config = { mode: 'sandbox', w: 16, h: 9, wallPct: 11, seed: '19f4', roster: ['C', 'P', 'T', 'A'] };
    const r = Wire.decodeMatchCode(Wire.encodeMatchCode(c));
    assert.ok(r.value, r.error);
    assert.deepEqual(r.value, c);
  });

  it('rejects a match code that repeats a colour', () => {
    const r = Wire.decodeMatchCode('M2:sandbox:16x9:11:19f4:CPC');
    assert.equal(r.ok, false);
    assert.equal(r.error, 'match code repeats a colour');
  });

  it('rejects a match code naming an unknown mode', () => {
    const r = Wire.decodeMatchCode('M2:chess:7x7:0:t:CP');
    assert.ok(!r.ok && r.error === 'match code names an unknown mode chess');
    assert.throws(() => Match.fromConfig({ ...cfg(), mode: 'chess' }), /unknown mode chess/);
  });

  it('decodes an export that has no name section', () => {
    const r = Wire.decodeExport('X1:M2:sandbox:8x2:0:exp:CP|CDPA');
    assert.ok(r.value, r.error);
    assert.deepEqual(r.value.names, {});
    assert.deepEqual(r.value.log, [
      { turn: 0, color: 'C', action: 'D' },
      { turn: 0, color: 'P', action: 'A' },
    ]);
  });

  it('rejects a spaced name in an export', () => {
    const r = Wire.decodeExport('X1:M2:sandbox:8x2:0:exp:CP|CDPA|C~Bo Vale');
    assert.equal(r.ok, false);
    assert.equal(r.error, 'bad name entry "C~Bo Vale" in export');
  });

  it('rejects a malformed action group', () => {
    const odd = Wire.decodeExport('X1:M2:sandbox:8x2:0:exp:CP|CDP');
    assert.equal(odd.ok, false);
    assert.equal(odd.error, 'malformed action group at turn 0');

    const unknown = Wire.decodeExport('X1:M2:sandbox:8x2:0:exp:CP|CDZA');
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error, 'bad action "ZA" at turn 0');
  });

  it('rejects malformed strings rather than swallowing them', () => {
    for (const bad of ['', 'nonsense', 'M1:bad', 'X1:']) {
      const results = [Wire.decodeMatchCode(bad), Wire.decodeExport(bad)];
      assert.ok(results.every((r) => !r.ok), `something accepted ${JSON.stringify(bad)}`);
      for (const r of results) assert.ok(r.error?.length, `no error text for ${JSON.stringify(bad)}`);
    }
  });
});

describe('whole-turn validation', () => {
  it('rejects incomplete, extra, unknown, and illegal actions without changing the match', () => {
    const m = match({ w: 8, h: 5, seed: 'guard' });
    script(m, { C: 'DD', P: 'DS' });
    const turn = m.currentTurn();
    const hash = m.stateHash();
    const saved = m.export();
    const views = m.config().roster.map((color) => m.view(color));

    const invalid: Array<Partial<Record<Color, Action>>> = [
      { C: 'D' },
      { C: 'D', P: 'H', T: 'I' },
      { C: 'D', P: 'H', Z: 'I' } as Partial<Record<Color, Action>>,
      { C: 'D', P: 'X' as Action },
      { C: 'D', P: 'S' },
    ];
    for (const actions of invalid) {
      assert.equal(m.resolveTurn(actions).ok, false, JSON.stringify(actions));
      assert.equal(m.currentTurn(), turn);
      assert.equal(m.stateHash(), hash);
      assert.equal(m.export(), saved);
      assert.deepEqual(m.config().roster.map((color) => m.view(color)), views);
    }

    step(m, { P: 'H', C: 'S' });
    assert.deepEqual(at(m, 'C'), [3, 2]);
  });
});

describe('export and import', () => {
  it('keeps recorded directions and their stable hash through replay and export/import', () => {
    const config = cfg({ w: 8, h: 5, seed: 'dirhash' });
    const actions = { C: 'DII', P: 'HHH' };
    const m = Match.fromConfig(config);
    script(m, actions);

    assert.equal(
      m.stateHash(),
      'e9a5',
      'the stable hash includes the direction recorded on every body',
    );
    assert.deepEqual(
      bodiesAt(m, 'C', 1).sort((a, b) => a.p - b.p).map((b) => b.dir),
      [1, -1, 1],
    );

    const replay = Match.fromConfig(config);
    script(replay, actions);
    assert.equal(replay.stateHash(), m.stateHash(), 'an action replay produces the same hash');
    assert.deepEqual(replay.view('C').bodies, m.view('C').bodies, 'and the same recorded directions');

    const imported = Match.fromExport(m.export());
    assert.ok(imported.value, imported.error);
    assert.equal(imported.value.match.stateHash(), m.stateHash(), 'the hash survives export/import');
    assert.deepEqual(
      imported.value.match.view('C').bodies,
      m.view('C').bodies,
      'recorded directions survive export/import replay',
    );
  });

  it('round-trips a played match', () => {
    const m = match({ w: 8, h: 5, seed: 'exp' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'D', P: 'A' });
    step(m, { C: 'I', P: 'A' });

    const r = Match.fromExport(m.export());
    assert.ok(r.value, r.error);
    assert.equal(r.value.match.stateHash(), m.stateHash(), 'the hash survives');
    assert.equal(r.value.match.currentTurn(), m.currentTurn());
    assert.deepEqual(r.value.match.view('C'), m.view('C'), 'the whole view survives');
    assert.deepEqual(r.value.match.config(), m.config());
  });

  it('carries the names it is handed, and hands them back beside the match', () => {
    const m = match({ w: 8, h: 5, seed: 'exp2' });
    step(m, { C: 'D', P: 'A' });

    const r = Match.fromExport(m.export({ C: 'Rook', P: 'Vale' }));
    assert.ok(r.value, r.error);
    assert.deepEqual(r.value.names, { C: 'Rook', P: 'Vale' });
    assert.equal(r.value.match.stateHash(), m.stateHash(), 'the hash still survives');
  });

  it('drops a name for a colour outside the roster', () => {
    const m = match({ w: 8, h: 5, seed: 'exp3', roster: ['C', 'P'] });
    const r = Match.fromExport(m.export({ C: 'Rook', T: 'Nim' }));
    assert.ok(r.value, r.error);
    assert.deepEqual(r.value.names, { C: 'Rook' }, 'teal is not in this match');
  });

  it('writes a two-section export when it is handed no names', () => {
    const m = match({ w: 8, h: 5, seed: 'exp4' });
    step(m, { C: 'D', P: 'A' });
    assert.ok(m.export().endsWith('|'), 'the name section is empty');
    const r = Match.fromExport(m.export());
    assert.ok(r.value, r.error);
    assert.deepEqual(r.value.names, {});
  });

  it('rejects incomplete, extra, duplicated, and illegal actions in saved turns', () => {
    const prefix = 'X1:M2:sandbox:8x5:0:exp:CP|';
    for (const history of ['CH', 'CHPH,CW', 'CHPH,', ',CHPH', 'CHPH,CHPH,,CHPH', 'CHPHCH', 'CHPHTh', 'CHPH,CHTH', 'CHCH', 'CHPH,CHCH', 'CAPA,CAPA']) {
      const result = Match.fromExport(prefix + history);
      assert.equal(result.ok, false, history);
      assert.ok(result.error, history);
    }
  });

  it('refuses an export whose config is out of range', () => {
    const r = Match.fromExport('X1:M2:sandbox:1x9:0:exp:CP|');
    assert.equal(r.ok, false);
    assert.ok(r.error?.length, 'a rejection carries error text');
  });
});

describe('soak', () => {
  it('replays 200 random matches identically and holds every invariant', { timeout: 300_000 }, (t) => {
    let stuckSeen = 0;
    let invertSeen = 0;
    let heldSeen = 0;
    let blockedSeen = 0;

    for (let s = 0; s < 200; s++) {
      const rnd = mulberry32(s * 2654435761);
      const roster = ORDER.slice(0, 2 + Math.floor(rnd() * 3));
      const c = cfg({
        mode: s % 2 ? 'bootstrap' : 'sandbox',
        w: 5 + Math.floor(rnd() * 10),
        h: 5 + Math.floor(rnd() * 6),
        wallPct: Math.floor(rnd() * 25),
        seed: `soak${s}`,
        roster,
      });
      const m = Match.fromConfig(c);
      const lead = roster[0];
      assert.ok(lead);

      for (let round = 0; round < 14 && m.outcome().status === 'running'; round++) {
        const turn = m.currentTurn();
        const actions: Partial<Record<Color, Action>> = {};

        for (const color of roster) {
          assert.equal(m.legalActions(color).I, null, `soak ${s}: ${color} cannot invert`);
          const opts = freeActions(m, color);
          const action = opts[Math.floor(rnd() * opts.length)];
          assert.ok(action);
          if (action === 'I') invertSeen++;
          if (action === 'H') heldSeen++;

          actions[color] = action;
        }
        step(m, actions);
        blockedSeen += eventsOn(m, lead, turn).filter((e) => e.kind === 'blocked').length;

        for (const color of roster) {
          if (eventsOn(m, color, turn).some((e) => e.color === color && e.kind === 'stuck')) {
            stuckSeen++;
          }

          const occ = new Map<string, string>();
          for (const b of m.view(color).bodies) {
            const k = `${b.t},${b.x},${b.y}`;
            const held = occ.get(k);
            assert.ok(held === undefined || held === b.color, `soak ${s}: ${held} and ${b.color} share ${k}`);
            occ.set(k, b.color);
          }
        }
      }

      const imported = Match.fromExport(m.export());
      assert.ok(imported.value, `soak ${s} import: ${imported.error}`);
      for (const color of roster) assert.deepEqual(imported.value.match.view(color), m.view(color), 'seed ' + s);
      assert.equal(imported.value.match.stateHash(), m.stateHash(), `soak ${s}: export hash`);
    }

    assert.ok(invertSeen > 0, 'the soak never exercised inversion');
    assert.ok(heldSeen > 0, 'the soak never exercised holding');
    assert.ok(blockedSeen > 0, 'the soak never exercised a tile contest');
    t.diagnostic(
      `${invertSeen} inversions, ${heldSeen} holds, ${blockedSeen} contests, ${stuckSeen} stuck`,
    );
  });
});
