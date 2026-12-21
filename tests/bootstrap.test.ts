import { match as makeMatch, RECORDED_BODY_STEAL, script as run, step as play } from './helpers/match.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Match, metaTurn, personalIndex, worldTurn } from '../play/src/engine/index.js';
import { bootstrap } from '../play/src/engine/modes/bootstrap.js';
import type { Body, Color, ConfigInput, TurnContext, TurnEvent, Vec } from '../play/src/engine/index.js';

type Script = Record<string, string>;
type Key = { color: Color; p: number; side: [number, number] };

function match(overrides: Partial<ConfigInput> = {}): Match {
  return makeMatch({ mode: 'bootstrap', ...overrides });
}

function keys(m: Match, viewer: string): Key[] {
  return m.view(viewer).keys.map((k) => ({ color: k.color, p: k.p, side: [k.side[0], k.side[1]] }));
}

function keysOf(m: Match, viewer: string, color: string): number[] {
  return keys(m, viewer).filter((k) => k.color === color).map((k) => k.p);
}

function events(m: Match, viewer: string, kind: TurnEvent['kind']): TurnEvent[] {
  return m.view(viewer).events.filter((e) => e.kind === kind);
}

function brief(e: TurnEvent): { turn: number; color: Color; t: number; x: number; y: number; by: Color | null } {
  return { turn: e.turn, color: e.color, t: e.t, x: e.x, y: e.y, by: e.by };
}

function fronts(m: Match, viewer: string): { t: number; x: number; y: number; target: Color | null; gap: number }[] {
  return m.view(viewer).fronts.map((f) => ({ t: f.t, x: f.x, y: f.y, target: f.target, gap: f.gap }));
}

function frontsNoGap(m: Match, viewer: string): { t: number; x: number; y: number; target: Color | null }[] {
  return m.view(viewer).fronts.map((f) => ({ t: f.t, x: f.x, y: f.y, target: f.target }));
}

function assertOver(m: Match, color: string): void {
  const r = m.resolveTurn({ C: 'I', P: 'I' });
  assert.equal(r.ok, false, 'resolve after the match ends');
  assert.equal(r.error, 'the match is over');
  assert.deepEqual(m.view(color).actions, [], 'no actions offered');
  assert.deepEqual(m.view(color).priority, [], 'no priority order');
}

const MULTI_INCARNATION_STEAL = { C: 'DSSIIISWIHIA', P: 'WWAAIWHDHIAS' } satisfies Script;

describe('bootstrap: pickup', () => {
  it('picks the key up by walking next to the center', () => {
    const m = match();
    run(m, { C: 'DSS', P: 'HHH' });

    assert.deepEqual(m.view('C').me, { color: 'C', p: 3, t: 3, x: 2, y: 3, dir: 1, horizon: 3, stuck: false });
    assert.deepEqual(keys(m, 'C'), [{ color: 'C', p: 3, side: [1, 0] }], 'side points at the center');
    assert.deepEqual(keys(m, 'P'), keys(m, 'C'), 'purple sees the same key');
    assert.deepEqual(m.view('C').keyAtCenter, [0, 1, 2], 'index 3 no longer reads center');
    assert.deepEqual(events(m, 'C', 'grab').map(brief), [{ turn: 2, color: 'C', t: 3, x: 2, y: 3, by: null }]);

    run(m, { C: 'HH', P: 'HH' });
    assert.equal(m.view('C').me.horizon, 5);
    assert.deepEqual(m.view('C').keyAtCenter, [0, 1, 2], 'the wave covers 3, 4 and 5; earlier turns still read center');
    assert.deepEqual(keysOf(m, 'C', 'C'), [3, 4, 5], 'every body the wave maps to holds');
    assert.equal(events(m, 'C', 'grab').length, 1, 'holding does not grab again');
  });

  it('waits for a forward body beside the center before picking up an earlier incarnation', () => {
    const m = match();
    // Grab at (2,3) t3, invert, step onto the center at t2, then back onto (2,3) at t1.
    run(m, { C: 'DSSID', P: 'HHHHH' });
    assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [2, 3, 3]);
    assert.equal(events(m, 'C', 'grab').length, 1, 'the center tile itself cannot grab');

    play(m, { C: 'A', P: 'H' });
    assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [1, 2, 3]);
    assert.deepEqual(m.view('C').keyAtCenter, [0, 1, 2]);
    assert.equal(events(m, 'C', 'grab').length, 1, 'a backward body beside the center cannot grab');

    play(m, { C: 'I', P: 'H' });
    assert.deepEqual(m.view('C').keyAtCenter, [0], 'the second front covers indices 1 and 2');
    assert.deepEqual(events(m, 'C', 'grab').map(({ by, dir, t }) => [by, dir, t]), [[null, 1, 3], [null, 1, 1]]);
    assert.deepEqual(keysOf(m, 'C', 'C'), [4, 5, 6, 7, 7], 'p7 carries two incarnations');
  });

  it('never picks up in sandbox mode', () => {
    const m = match({ mode: 'sandbox' });
    run(m, { C: 'DSSH', P: 'HHHH' });
    assert.deepEqual(keys(m, 'C'), []);
    assert.deepEqual(m.view('C').keyAtCenter, []);
    assert.deepEqual(m.view('C').fronts, []);
    assert.equal(events(m, 'C', 'grab').length, 0);
  });

  it('grabs an earlier incarnation while a front removes a later one', () => {
    const turn = goalContext();
    const coral = { ...turn.players.C!, x: 7, y: 4, t: worldTurn(1), dir: 1 as const };
    const state = bootstrap.init(turn.cfg, turn.bodies);
    state.tape.record(4, { color: 'C', p: coral.p, side: [0, 1] }, turn.turn);
    state.tape.record(2, { color: 'P', p: personalIndex(0), side: [-1, 0] }, turn.turn);
    turn.players.C = coral;
    turn.actors = [coral];

    bootstrap.afterTurn(state, turn);

    assert.equal(state.tape.at(1)?.event.value.color, 'C', 'coral picks up the earlier incarnation');
    assert.equal(state.tape.at(4)?.event.value.color, 'P', 'purple takes the later incarnation');
    assert.deepEqual(turn.events.filter((event) => event.kind === 'lost' && event.color === 'C'), []);
  });
});

describe('bootstrap: key side and steal', () => {
  it('can steal from an inverted body only after turning backward', () => {
    const m = match();
    run(m, { C: 'DSSHIWWWH', P: 'HWWAIWHIA' });
    assert.equal(m.view('P').me.dir, 1);
    assert.deepEqual(events(m, 'P', 'grab').map(e => e.color), ['C']);
    assert.ok(keysOf(m, 'P', 'C').includes(6));

    // Live Coral turns forward, but the recorded p6 at t3 still travels backward.
    play(m, { C: 'I', P: 'I' });
    assert.equal(m.view('C').me.dir, 1);
    assert.equal(m.view('P').me.dir, -1);
    assert.deepEqual(events(m, 'P', 'grab').map(brief)[1], { turn: 9, color: 'P', t: 3, x: 3, y: 2, by: 'C' });
    assert.ok(!keysOf(m, 'P', 'C').includes(6));
  });

  it('can steal from a forward body only after turning forward', () => {
    const m = match();
    run(m, { C: 'DSSHHHHHH', P: 'HHHWWAHIA' });
    assert.equal(m.view('P').me.dir, -1);
    assert.deepEqual(events(m, 'C', 'grab').map((e) => [e.color, e.by]), [['C', null]]);

    play(m, { C: 'H', P: 'I' });

    assert.equal(m.view('P').me.dir, 1);
    assert.deepEqual(events(m, 'C', 'grab').map((e) => [e.color, e.by, e.t]), [['C', null, 3], ['P', 'C', 6]]);
    assert.deepEqual(keys(m, 'C').find((k) => k.color === 'P'), { color: 'P', p: 10, side: [-1, 0] });
  });

  it('can steal from a lower body when the top body faces the other direction', () => {
    const m = match();
    run(m, { C: 'IIDDSS', P: 'WWAHIS' });
    const stack = m.view('C').bodies.filter((b) => b.color === 'P' && b.t === 4 && b.x === 4 && b.y === 3);
    assert.deepEqual(stack.map(({ p, dir }) => [p, dir]), [[4, 1], [5, -1]]);

    assert.equal(m.view('C').me.dir, 1);
    assert.ok(keysOf(m, 'C', 'C').includes(6));
    assert.ok(!keysOf(m, 'C', 'P').includes(4), 'the eligible lower body lost its key');
  });

  it('steals by stepping onto the key side of the holder at its world turn', () => {
    const m = match();
    // Coral grabs at (2,3) t3 with side [1,0] and holds there; index 6 maps to coral p6 at (2,3),
    // so the grab tile at t6 is the center. Purple arrives there at t6 on turn 5.
    run(m, { C: 'DSSHHH', P: 'HHWWAA' });

    assert.deepEqual([m.view('P').me.t, m.view('P').me.x, m.view('P').me.y], [6, 3, 3]);
    assert.deepEqual(events(m, 'C', 'grab').map(brief), [
      { turn: 2, color: 'C', t: 3, x: 2, y: 3, by: null },
      { turn: 5, color: 'P', t: 6, x: 3, y: 3, by: 'C' }
    ]);
    assert.deepEqual(keys(m, 'C'), [
      { color: 'C', p: 3, side: [1, 0] },
      { color: 'C', p: 4, side: [1, 0] },
      { color: 'C', p: 5, side: [1, 0] },
      { color: 'P', p: 6, side: [-1, 0] }
    ], 'the key on purple faces coral; coral bodies before index 6 still hold');
    assert.deepEqual(events(m, 'C', 'lost').map(brief), [{ turn: 5, color: 'C', t: 6, x: 2, y: 3, by: 'P' }]);
  });

  it('does not steal from any other side', () => {
    const m = match();
    // Purple reaches (2,4) at t6, directly below coral's holding body at (2,3).
    run(m, { C: 'DSSHHH', P: 'HHAAAW' });

    assert.deepEqual([m.view('P').me.t, m.view('P').me.x, m.view('P').me.y], [6, 2, 4]);
    assert.equal(events(m, 'C', 'grab').length, 1);
    assert.deepEqual(keysOf(m, 'C', 'P'), []);
    assert.deepEqual(keysOf(m, 'C', 'C'), [3, 4, 5, 6], 'coral keeps its key');
  });

  it('cannot steal from its own bodies', () => {
    const m = match();
    // Coral holds at (2,3) through t5, inverts, and steps onto its own grab tile (3,3) at t4.
    run(m, { C: 'DSSHHID', P: 'HHHHHHH' });

    assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [4, 3, 3]);
    assert.equal(events(m, 'C', 'grab').length, 1);
    assert.deepEqual(keysOf(m, 'C', 'C'), [3, 4, 5, 6, 7]);
  });

  it('can steal while already holding', () => {
    const m = match();
    run(m, RECORDED_BODY_STEAL);
    assert.equal(events(m, 'P', 'grab').length, 2, 'purple picked up, coral stole');
    // Coral reaches the center at t3 and inverts to match Purple's forward p3.
    run(m, { C: 'IS', P: 'AW' });
    assert.ok(keysOf(m, 'P', 'C').includes(12), 'coral already holds');
    play(m, { C: 'I', P: 'W' });

    assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [3, 3, 3]);
    assert.equal(events(m, 'P', 'grab').length, 3, 'coral records the steal while holding');
    assert.ok(!keysOf(m, 'P', 'P').includes(3), 'coral takes purple p3 on the exposed side');
    assert.ok(keysOf(m, 'P', 'C').includes(13), 'coral still holds');
  });

  it('steals every incarnation exposed on the matching side', () => {
    const m = match({ seed: 's0' });
    run(m, { C: MULTI_INCARNATION_STEAL.C.slice(0, -1), P: MULTI_INCARNATION_STEAL.P.slice(0, -1) });
    assert.equal(keysOf(m, 'C', 'C').filter((p) => p === 10).length, 2,
      'the recorded victim carries two keys on its center-facing side');

    play(m, { C: 'A', P: 'S' });

    assert.deepEqual(events(m, 'C', 'grab').map(brief).filter((e) => e.turn === 11), [
      { turn: 11, color: 'P', t: 2, x: 3, y: 3, by: 'C' }
    ], 'one action produces one player-facing grab');
    assert.equal(keysOf(m, 'C', 'C').filter((p) => p === 10).length, 0,
      'both matching incarnations leave the victim');
    assert.deepEqual(keysOf(m, 'C', 'P'), [12, 12], 'the thief receives both incarnations');
  });

  it('steals one stacked body’s exposed side and leaves its other side', () => {
    const m = match({ seed: 's0' });
    run(m, { C: 'DSSIIISDIHI', P: 'WWAAIWHDHIA' });
    assert.deepEqual(keys(m, 'C').filter((k) => k.color === 'C' && k.p === 10), [
      { color: 'C', p: 10, side: [0, -1] },
      { color: 'C', p: 10, side: [1, 0] }
    ]);

    play(m, { C: 'A', P: 'S' });

    assert.deepEqual(events(m, 'C', 'grab').map(brief).filter((e) => e.turn === 11), [
      { turn: 11, color: 'P', t: 2, x: 3, y: 3, by: 'C' }
    ]);
    assert.deepEqual(keys(m, 'C').filter((k) => k.color === 'C' && k.p === 10), [
      { color: 'C', p: 10, side: [1, 0] }
    ], 'the recorded body keeps its east-side incarnation');
    assert.deepEqual(events(m, 'C', 'lost').filter((e) => e.turn === 11 && e.color === 'C'), []);
  });

  it('replays a multi-incarnation steal with both causal records', () => {
    const m = match({ seed: 's0' });
    run(m, MULTI_INCARNATION_STEAL);

    const imported = Match.fromExport(m.export());
    assert.ok(imported.ok);
    assert.deepEqual(keys(imported.value.match, 'C'), [
      { color: 'C', p: 9, side: [1, 0] },
      { color: 'P', p: 12, side: [-1, 0] },
      { color: 'P', p: 12, side: [-1, 0] }
    ]);
    assert.deepEqual(imported.value.match.view('C'), m.view('C'));
  });
});

describe('bootstrap: steal from a recorded body', () => {
  it('leaves both live bodies holding until the wave reaches the victim', () => {
    const m = match();
    run(m, RECORDED_BODY_STEAL);

    assert.deepEqual(m.view('C').me, { color: 'C', p: 10, t: 4, x: 3, y: 2, dir: 1, horizon: 6, stuck: false });
    assert.deepEqual(events(m, 'P', 'grab').map(brief), [
      { turn: 2, color: 'P', t: 3, x: 4, y: 3, by: null },
      { turn: 9, color: 'C', t: 4, x: 3, y: 2, by: 'P' }
    ]);
    assert.deepEqual(keys(m, 'P'), [
      { color: 'C', p: 10, side: [1, 0] },
      { color: 'P', p: 3, side: [-1, 0] },
      { color: 'P', p: 7, side: [-1, 0] },
      { color: 'P', p: 8, side: [-1, 0] },
      { color: 'P', p: 9, side: [-1, 0] },
      { color: 'P', p: 10, side: [-1, 0] }
    ], 'both live bodies hold and purple p4 through p6 have lost the key');
    assert.deepEqual(keys(m, 'C'), [
      { color: 'C', p: 10, side: [1, 0] },
      { color: 'P', p: 3, side: [-1, 0] }
    ], 'coral only sees bodies within its horizon');
    assert.deepEqual(events(m, 'P', 'lost'), [], 'nothing lost yet');
    assert.deepEqual(fronts(m, 'P'), [{ t: 6, x: 6, y: 2, target: 'P', gap: 4 }]);
    assert.equal(m.view('P').fronts[0]!.color, 'C', 'the wave belongs to the grabber');
    assert.deepEqual(fronts(m, 'C'), [{ t: 6, x: 6, y: 2, target: 'P', gap: 0 }], 'coral measures against the newest purple body it can see');

    play(m, { C: 'H', P: 'A' });
    assert.deepEqual(fronts(m, 'P'), [{ t: 8, x: 6, y: 4, target: 'P', gap: 3 }]);
    assert.ok(keysOf(m, 'P', 'P').includes(11), 'purple live p11 still holds');
    assert.deepEqual(events(m, 'P', 'lost'), []);

    play(m, { C: 'H', P: 'W' });
    assert.deepEqual(fronts(m, 'P'), [{ t: 10, x: 6, y: 6, target: 'P', gap: 2 }]);
    assert.ok(keysOf(m, 'P', 'P').includes(12), 'purple live p12 still holds');
    assert.deepEqual(events(m, 'P', 'lost'), []);

    play(m, { C: 'H', P: 'W' });
    assert.deepEqual(fronts(m, 'P'), [{ t: 12, x: 5, y: 5, target: 'P', gap: 1 }]);
    assert.ok(keysOf(m, 'P', 'P').includes(13), 'purple live p13 still holds');
    assert.deepEqual(events(m, 'P', 'lost'), []);

    play(m, { C: 'H', P: 'W' });
    assert.deepEqual(m.view('P').me, { color: 'P', p: 14, t: 14, x: 5, y: 3, dir: 1, horizon: 14, stuck: false });
    assert.deepEqual(events(m, 'P', 'lost').map(brief), [{ turn: 13, color: 'P', t: 14, x: 5, y: 3, by: 'C' }]);
    assert.deepEqual(keysOf(m, 'P', 'P'), [3], 'only purple p3 holds now');
    assert.deepEqual(keysOf(m, 'P', 'C'), [10, 11, 12, 13, 14]);
  });
});

describe('bootstrap: displaced grabs', () => {
  it('keeps later incarnations until the earlier pickup reaches them', () => {
    const m = match({ w: 9, h: 9 });
    run(m, { C: 'DDSSSS', P: 'WWAAIW' });
    assert.deepEqual(events(m, 'C', 'grab').map(brief), [{ turn: 4, color: 'C', t: 5, x: 3, y: 4, by: null }]);

    play(m, { C: 'H', P: 'I' });
    assert.deepEqual(events(m, 'C', 'grab').map(brief)[1], { turn: 6, color: 'P', t: 3, x: 5, y: 4, by: null });
    assert.deepEqual(keysOf(m, 'C', 'C'), [6, 7]);
    assert.deepEqual(m.view('C').keyAtCenter, [0, 1, 2]);
    assert.deepEqual(fronts(m, 'C'), [{ t: 5, x: 3, y: 4, target: 'C', gap: 2 }]);
    assert.deepEqual(fronts(m, 'P'), [], 'coral p5 at t5 is beyond purple horizon 4');

    play(m, { C: 'H', P: 'H' });
    assert.deepEqual(keysOf(m, 'C', 'C'), [8]);
    assert.deepEqual(events(m, 'C', 'lost'), []);

    play(m, { C: 'H', P: 'H' });
    assert.deepEqual(events(m, 'C', 'lost').map(brief), [{ turn: 8, color: 'C', t: 9, x: 3, y: 5, by: 'P' }]);
    assert.deepEqual(keysOf(m, 'C', 'P'), [7, 8, 9]);
  });

  it('restores only steals that happened when the original victim gets the key back', () => {
    const m = match({ roster: ['C', 'P', 'T', 'A'] });
    run(m, {
      C: 'DSSHHHHHHHHHHHHH',
      P: 'HHHHHHHWWAADHHHH',
      T: 'IIIIIIHHHSSAAHHH',
      A: 'IIIIIIIIIIIIDDWW'
    });
    const grabs = () => events(m, 'C', 'grab').map(e => [e.color, e.t, e.by]);
    assert.deepEqual(grabs(), [['C', 3, null], ['P', 11, 'C'], ['T', 7, 'C'], ['A', 4, 'C']]);
    assert.deepEqual(keysOf(m, 'C', 'P'), []);

    // Amber displaces Teal. Teal stood on the exposed side at t9 but never stole there.
    play(m, { C: 'H', P: 'H', T: 'H', A: 'W' });
    assert.deepEqual(keysOf(m, 'C', 'C'), [3, 9, 10]);
    assert.deepEqual(keysOf(m, 'C', 'T'), []);
    assert.ok(keysOf(m, 'C', 'P').includes(11));
    assert.equal(grabs().length, 4);

    play(m, { C: 'H', P: 'H', T: 'H', A: 'H' });
    assert.ok(keysOf(m, 'C', 'P').includes(18));
    const restored = Match.fromExport(m.export());
    assert.ok(restored.ok);
    assert.equal(restored.value.match.stateHash(), m.stateHash());
    assert.deepEqual(restored.value.match.view('C'), m.view('C'));
  });
});

describe('bootstrap: two grabs on one turn at different world turns', () => {
  it('records both grabs and removes the later incarnation four match turns after pickup', () => {
    const m = match();
    run(m, { C: 'DDHHHHHHS', P: 'WWHHISAIW' });

    assert.deepEqual([m.view('C').me.t, m.view('C').me.p], [9, 9]);
    assert.deepEqual([m.view('P').me.t, m.view('P').me.p], [3, 9]);
    assert.deepEqual(events(m, 'C', 'grab').map(brief).sort((a, b) => a.color.localeCompare(b.color)), [
      { turn: 8, color: 'C', t: 9, x: 3, y: 2, by: null },
      { turn: 8, color: 'P', t: 3, x: 4, y: 3, by: null }
    ]);
    assert.deepEqual(keys(m, 'C'), [{ color: 'C', p: 9, side: [0, 1] }, { color: 'P', p: 9, side: [-1, 0] }]);

    play(m, { C: 'H', P: 'H' });
    assert.ok(keysOf(m, 'C', 'C').includes(10), 'turn 9: purple front 7, coral live p10 holds');
    assert.deepEqual(events(m, 'C', 'lost'), []);

    play(m, { C: 'H', P: 'H' });
    assert.deepEqual(keysOf(m, 'C', 'C'), [10, 11], 'turn 10: purple front 9 breaks coral; frozen coverage still maps p10 and p11');
    assert.deepEqual(fronts(m, 'C'), [{ t: 9, x: 3, y: 2, target: 'C', gap: 2 }]);
    assert.deepEqual(events(m, 'C', 'lost'), []);

    play(m, { C: 'H', P: 'H' });
    assert.deepEqual(keysOf(m, 'C', 'C'), [12], 'turn 11: purple front 11');
    assert.deepEqual(fronts(m, 'C'), [{ t: 11, x: 3, y: 2, target: 'C', gap: 1 }]);
    assert.deepEqual(events(m, 'C', 'lost'), []);

    play(m, { C: 'H', P: 'H' });
    assert.deepEqual(keysOf(m, 'C', 'C'), [], 'turn 12: purple front 13 passes coral live p13');
    assert.deepEqual(events(m, 'C', 'lost').map(brief), [{ turn: 12, color: 'C', t: 13, x: 3, y: 2, by: 'P' }]);
    assert.deepEqual(keysOf(m, 'C', 'P'), [9, 10, 11, 12, 13]);
  });
});

describe('bootstrap: partial key loss', () => {
  it('reports loss only after the final incarnation leaves the live body', () => {
    const turn = goalContext();
    const coral = turn.players.C!;
    const state = bootstrap.init(turn.cfg, turn.bodies);
    state.tape.record(2, { color: 'P', p: personalIndex(0), side: [-1, 0] }, turn.turn);
    state.tape.record(4, { color: 'C', p: coral.p, side: [0, 1] }, turn.turn);
    state.tape.record(6, { color: 'C', p: coral.p, side: [1, 0] }, turn.turn);
    coral.stuck = true;

    bootstrap.afterTurn(state, turn);
    assert.equal(state.tape.at(4)?.event.value.color, 'P');
    assert.equal(state.tape.at(6)?.event.value.color, 'C');
    assert.deepEqual(turn.events.filter((e) => e.kind === 'lost' && e.color === 'C'), []);

    turn.turn = metaTurn(1);
    bootstrap.afterTurn(state, turn);
    assert.equal(state.tape.at(6)?.event.value.color, 'P');
    assert.deepEqual(turn.events.filter((e) => e.kind === 'lost' && e.color === 'C').map(brief), [
      { turn: 1, color: 'C', t: 0, x: 1, y: 2, by: 'P' }
    ], 'the final incarnation produces one loss');
  });
});

describe('bootstrap: same-turn overtaking', () => {
  it('breaks a grab inside the advancing wave in the same sweep', () => {
    const m = match();
    // Purple grabs at t3 on turn 4 (front 5). Coral grabs at t6 on turn 5: purple front moves to 7.
    run(m, { C: 'DDHHHS', P: 'IIWWAH' });

    assert.deepEqual(events(m, 'C', 'grab').map(brief), [
      { turn: 4, color: 'P', t: 3, x: 4, y: 3, by: null },
      { turn: 5, color: 'C', t: 6, x: 3, y: 2, by: null }
    ]);
    assert.deepEqual(keysOf(m, 'C', 'C'), [], 'coral never holds');
    assert.deepEqual(keysOf(m, 'C', 'P'), [5, 6]);

    play(m, { C: 'H', P: 'H' });
    assert.deepEqual(keysOf(m, 'C', 'C'), []);
    assert.deepEqual(keysOf(m, 'C', 'P'), [5, 6, 7]);
  });

  it('lets a grab just ahead of the wave hold for one turn', () => {
    const m = match();
    // Purple grabs at t3 on turn 6 (front 5). Coral grabs at t8 on turn 7: purple front 7.
    run(m, { C: 'DDHHHHHS', P: 'IIIIWWAH' });

    assert.deepEqual(events(m, 'C', 'grab').map(brief)[1], { turn: 7, color: 'C', t: 8, x: 3, y: 2, by: null });
    assert.deepEqual(keysOf(m, 'C', 'C'), [8]);
    assert.deepEqual(fronts(m, 'C'), [{ t: 8, x: 3, y: 2, target: 'C', gap: 1 }], 'marker sits on the body where the grab began');
    assert.deepEqual(events(m, 'C', 'lost'), []);

    play(m, { C: 'H', P: 'H' });
    assert.deepEqual(keysOf(m, 'C', 'C'), [], 'purple front 9 passes origin 8 and coral live p9');
    assert.deepEqual(events(m, 'C', 'lost').map(brief), [{ turn: 8, color: 'C', t: 9, x: 3, y: 2, by: 'P' }]);
  });
});

describe('bootstrap: pickup contest', () => {
  it('records only the priority winner', () => {
    const winners: Color[] = [];
    for (const seed of ['test', 's0']) {
      const m = match({ seed });
      run(m, { C: 'DS', P: 'WW' });
      const prio = m.view('C').priority;
      assert.equal(prio.length, 2);
      const [win, lose] = prio as [Color, Color];
      winners.push(win);

      play(m, { C: 'S', P: 'A' });
      assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [3, 2, 3], seed);
      assert.deepEqual([m.view('P').me.t, m.view('P').me.x, m.view('P').me.y], [3, 4, 3], seed);

      const tile = win === 'C' ? { x: 2, y: 3 } : { x: 4, y: 3 };
      assert.deepEqual(events(m, 'C', 'grab').map(brief), [{ turn: 2, color: win, t: 3, ...tile, by: null }], seed);
      assert.deepEqual(keys(m, 'C'), [{ color: win, p: 3, side: win === 'C' ? [1, 0] : [-1, 0] }], seed);
      assert.deepEqual(keysOf(m, 'C', lose), [], `${seed}: the loser never recorded`);
    }
    assert.equal(new Set(winners).size, 2, 'the two seeds should give different winners');
  });
});

describe('bootstrap: win', () => {
  it('wins by bringing the key to t0 next to your own spawn', () => {
    const m = match();
    // Grab at (2,3) t3, invert, walk (1,3) t2, (1,2) t1, hold to (1,2) t0.
    run(m, { C: 'DSSIAW', P: 'HHHHHH' });
    assert.deepEqual(m.outcome(), { status: 'running' });
    play(m, { C: 'H', P: 'H' });

    assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [0, 1, 2]);
    assert.deepEqual(m.outcome(), { status: 'won', winners: ['C'] });
    assert.deepEqual(m.view('P').outcome, { status: 'won', winners: ['C'] });
    assert.equal(m.currentTurn(), 7);
    assert.ok(keysOf(m, 'C', 'C').includes(7), 'the winning body holds');
    assertOver(m, 'C');
    assertOver(m, 'P');
  });

  it('does not win on the spawn tile itself', () => {
    const m = match();
    // Repeated inversions keep Coral on its spawn at t0 while Purple brings the key back.
    run(m, { C: 'IIIIIIIIIIIII', P: 'WAADWHIAAWHAH' });
    assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [0, 1, 1]);
    assert.ok(keysOf(m, 'C', 'C').includes(13), 'coral holds');
    assert.deepEqual(m.outcome(), { status: 'running' });
  });

  it('does not win at t0 next to spawn without the key', () => {
    const m = match();
    run(m, { C: 'DIH', P: 'HHH' });
    assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [0, 2, 1]);
    assert.deepEqual(keys(m, 'C'), []);
    assert.deepEqual(m.outcome(), { status: 'running' });
  });

  it('awards every simultaneous winner regardless of turn priority', () => {
    // The steal's front has not caught Purple when both players return to t0.
    const script: Script = { C: 'DDHHDHAIHHSIIAAH', P: 'WWAWDDSIIISSHHHH' };
    const firstPriorities: Color[] = [];
    for (const seed of ['test', 's2']) {
      const m = match({ seed });
      run(m, script);
      assert.deepEqual(events(m, 'C', 'grab').map(brief).map((e) => [e.turn, e.color, e.by]), [[2, 'P', null], [11, 'C', 'P']], seed);
      assert.deepEqual(m.outcome(), { status: 'running' }, seed);
      const prio = m.view('C').priority;
      play(m, { C: 'H', P: 'H' });

      assert.deepEqual([m.view('C').me.t, m.view('C').me.x, m.view('C').me.y], [0, 1, 2], seed);
      assert.deepEqual([m.view('P').me.t, m.view('P').me.x, m.view('P').me.y], [0, 6, 5], seed);
      assert.ok(keysOf(m, 'P', 'C').includes(17) && keysOf(m, 'P', 'P').includes(17), `${seed}: both hold`);
      assert.deepEqual(m.outcome(), { status: 'won', winners: ['C', 'P'] }, seed);
      firstPriorities.push(prio[0] as Color);
      assertOver(m, 'C');
      assertOver(m, 'P');
      const restored = Match.fromExport(m.export());
      assert.ok(restored.ok, restored.error);
      assert.deepEqual(restored.value.match.outcome(), m.outcome());
      assert.equal(restored.value.match.stateHash(), m.stateHash());
      for (const color of m.config().roster) {
        assert.deepEqual(restored.value.match.view(color), m.view(color));
        assertOver(restored.value.match, color);
      }
    }
    assert.equal(new Set(firstPriorities).size, 2, 'the two seeds should give different priorities');
  });
});

function goalContext(roster: Color[] = ['C', 'P']): TurnContext {
  const spawns: Record<Color, Vec> = { C: [1, 1], P: [14, 7], T: [14, 1], A: [1, 7] };
  const bodies: Body[] = roster.map((color) => ({
    color, p: personalIndex(1), t: worldTurn(0), x: spawns[color][0],
    y: spawns[color][1] + (color === 'C' || color === 'T' ? 1 : -1), dir: -1
  }));
  return {
    cfg: { mode: 'bootstrap', w: 16, h: 9, wallPct: 0, seed: 'test', roster },
    turn: metaTurn(0), prio: roster.slice(),
    players: Object.fromEntries(bodies.map((body) => [body.color, {
      ...body, horizon: worldTurn(1), stuck: false
    }])),
    bodyAt: (color, p) => bodies.find(b => b.color === color && b.p === p),
    bodies, bodiesAt: (t, x, y) => bodies.filter((b) => b.t === t && b.x === x && b.y === y),
    actors: [], spawns,
    center: [8, 4], events: []
  };
}

describe('bootstrap: shared-win boundaries', () => {
  it('includes four qualifying live players in canonical order', () => {
    const turn = goalContext(['A', 'T', 'P', 'C']);
    const state = bootstrap.init(turn.cfg, turn.bodies);
    for (const [i, color] of turn.cfg.roster.entries()) {
      state.tape.record(i * 10, { color, p: personalIndex(1), side: [1, 0] }, turn.turn);
    }
    assert.deepEqual(bootstrap.outcome(state, turn), { status: 'won', winners: ['C', 'P', 'T', 'A'] });
  });

  it('does not award a recorded goal body after the player has moved on', () => {
    const turn = goalContext();
    const state = bootstrap.init(turn.cfg, turn.bodies);
    state.tape.record(0, { color: 'C', p: personalIndex(1), side: [1, 0] }, turn.turn);
    turn.players.C = { ...turn.players.C!, p: personalIndex(2), t: worldTurn(1) };
    assert.deepEqual(bootstrap.outcome(state, turn), { status: 'running' });
  });

  for (const survives of [false, true]) {
    it(survives ? 'wins with a surviving incarnation after a front removes another' :
      'does not win when the advancing front removes the final incarnation', () => {
      const turn = goalContext();
      const state = bootstrap.init(turn.cfg, turn.bodies);
      state.tape.record(2, { color: 'C', p: personalIndex(1), side: [1, 0] }, turn.turn);
      state.tape.record(0, { color: 'P', p: personalIndex(1), side: [-1, 0] }, turn.turn);
      if (survives) state.tape.record(10, { color: 'C', p: personalIndex(1), side: [0, 1] }, turn.turn);
      turn.players.P = { ...turn.players.P!, t: worldTurn(1) };
      bootstrap.afterTurn(state, turn);
      assert.deepEqual(bootstrap.outcome(state, turn), survives ?
        { status: 'won', winners: ['C'] } : { status: 'running' });
    });
  }

  it('considers a stuck live player when a front brings an incarnation to its present', () => {
    const turn = goalContext();
    const state = bootstrap.init(turn.cfg, turn.bodies);
    turn.players.C!.stuck = true;
    state.tape.record(0, { color: 'C', p: personalIndex(0), side: [1, 0] }, turn.turn);
    assert.deepEqual(bootstrap.outcome(state, turn), { status: 'running' });
    bootstrap.afterTurn(state, turn);
    assert.deepEqual(bootstrap.outcome(state, turn), { status: 'won', winners: ['C'] });
  });
});

describe('bootstrap: determinism', () => {
  it('survives export and import with equal hash and views', () => {
    const m = match();
    run(m, RECORDED_BODY_STEAL);
    const r = Match.fromExport(m.export());
    assert.ok(r.ok, r.error);
    const copy = r.value.match;
    assert.equal(copy.stateHash(), m.stateHash());
    for (const c of ['C', 'P']) assert.deepEqual(copy.view(c), m.view(c), c);
  });

  it('folds the recorded grab into the hash even when bodies are identical', () => {
    // Different contest winners leave identical bodies because the players take the same actions.
    const a = match({ seed: 'test' });
    const b = match({ seed: 's0' });
    run(a, { C: 'DSS', P: 'WWA' });
    run(b, { C: 'DSS', P: 'WWA' });
    const sorted = (m: Match) => m.view('C').bodies.slice()
      .sort((x, y) => x.color.localeCompare(y.color) || x.p - y.p);
    assert.deepEqual(sorted(a), sorted(b), 'identical bodies');
    assert.notEqual(events(a, 'C', 'grab')[0]?.color, events(b, 'C', 'grab')[0]?.color);
    assert.notEqual(a.stateHash(), b.stateHash());

    const before = match();
    run(before, { C: 'DS', P: 'HH' });
    const h2 = before.stateHash();
    play(before, { C: 'S', P: 'H' });
    assert.notEqual(before.stateHash(), h2);
  });

  it('separates the modes in the hash', () => {
    const a = match({ mode: 'sandbox' });
    const b = match({ mode: 'bootstrap' });
    assert.notEqual(a.stateHash(), b.stateHash());
  });
});

describe('bootstrap: horizon', () => {
  it('hides keys, fronts and grab events beyond the viewer horizon', () => {
    const m = match();
    // Purple inverts twice then holds: horizon 1 when coral grabs at t3 on turn 2.
    run(m, { C: 'DSS', P: 'IIH' });
    assert.equal(m.view('P').me.horizon, 1);
    assert.deepEqual(keys(m, 'P'), []);
    assert.deepEqual(m.view('P').fronts, []);
    assert.deepEqual(events(m, 'P', 'grab'), []);
    assert.deepEqual(m.view('P').keyAtCenter, [0, 1]);
    assert.deepEqual(keys(m, 'C'), [{ color: 'C', p: 3, side: [1, 0] }]);
    assert.equal(events(m, 'C', 'grab').length, 1);

    play(m, { C: 'D', P: 'H' });
    assert.equal(m.view('P').me.horizon, 2);
    assert.deepEqual(keys(m, 'P'), []);
    assert.deepEqual(events(m, 'P', 'grab'), []);
    assert.deepEqual(m.view('P').keyAtCenter, [0, 1, 2]);

    play(m, { C: 'D', P: 'H' });
    assert.equal(m.view('P').me.horizon, 3);
    assert.deepEqual(keys(m, 'P'), [{ color: 'C', p: 3, side: [1, 0] }], 'coral p4 and p5 are still beyond purple');
    assert.deepEqual(events(m, 'P', 'grab').map(brief), [{ turn: 2, color: 'C', t: 3, x: 2, y: 3, by: null }]);
    assert.deepEqual(m.view('P').keyAtCenter, [0, 1, 2]);
    assert.deepEqual(keysOf(m, 'C', 'C'), [3, 4, 5]);
  });

  it('shows a wave sitting on the center only when its front is within the horizon', () => {
    // Purple's front is at t5. Coral can see through t9 and Purple can see through t4.
    const m = match();
    run(m, { C: 'DDHHHHHHS', P: 'WWHHISAIW' });
    assert.deepEqual(frontsNoGap(m, 'C'), [{ t: 5, x: 3, y: 3, target: null }]);
    assert.deepEqual(frontsNoGap(m, 'P'), []);
  });
});

describe('bootstrap: stacked victims', () => {
  it('takes from the highest personal index on the victim tile', () => {
    const m = match();
    run(m, { C: 'HDDSSIH', P: 'WWAHIII' });
    const stack = m.view('C').bodies.filter(b => b.t === 4 && b.x === 4 && b.y === 3);
    assert.deepEqual(stack.map(b => [b.p, b.dir]), [[4, 1], [5, -1], [6, 1], [7, -1]]);
    assert.deepEqual(events(m, 'C', 'grab').map(brief)[1], { turn: 6, color: 'C', t: 4, x: 3, y: 3, by: 'P' });
    assert.deepEqual(keysOf(m, 'C', 'C'), [7]);
    assert.deepEqual(keysOf(m, 'C', 'P'), [3, 4, 5, 6], 'p7 lost its key while the other inverted body at p5 kept it');
  });
});

describe('bootstrap: three-way pickup contest', () => {
  it('gives the key to the first of three adjacent colours in priority order', () => {
    const winners = new Set<string>();
    for (const seed of ['tst', 'a', 'd']) {
      const m = match({ seed, roster: ['C', 'P', 'T'] });
      run(m, { C: 'DD', P: 'AA', T: 'AS' });
      const prio = m.view('C').priority;
      play(m, { C: 'S', P: 'W', T: 'S' });
      for (const c of ['C', 'P', 'T']) assert.equal(m.view(c).me.t, 3, c + ' stands next to the center at t3');
      assert.deepEqual(events(m, 'C', 'grab').map((e) => e.color), [prio[0]]);
      assert.deepEqual(keys(m, 'C').map((k) => k.color), [prio[0]]);
      winners.add(prio[0]!);
    }
    assert.equal(winners.size, 3, 'the seeds cover every colour winning');
  });
});
