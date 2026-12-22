import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Match, metaTurn, personalIndex, worldTurn } from '../play/src/engine/index.js';
import type { Body, Color, ConfigInput, Dir, TurnContext } from '../play/src/engine/index.js';
import { tag } from '../play/src/engine/modes/tag.js';
import { script as run, step as play } from './helpers/match.js';

function match(overrides: Partial<ConfigInput> = {}): Match {
  return Match.fromConfig({ mode: 'tag', w: 5, h: 5, wallPct: 0, seed: 'tag1', roster: ['C', 'P'], ...overrides });
}

function body(m: Match, viewer: Color, color: Color, p: number) {
  const result = m.view(viewer).bodies.find((b) => b.color === color && b.p === p);
  assert.ok(result, `expected ${color} p${p} in ${viewer}'s view`);
  return result;
}

function scores(m: Match) {
  const tag = m.view('C').tag;
  assert.ok(tag);
  return tag.scores;
}

function at(color: Color, p: number, t: number, x: number, y: number, dir: Dir = 1): Body {
  return { color, p: personalIndex(p), t: worldTurn(t), x, y, dir };
}

function tagRound(bodies: Body[], actors: Body[]): TurnContext {
  const cfg = match({ roster: ['C', 'P', 'T', 'A'] }).config();
  return {
    cfg, bodies, actors, turn: metaTurn(12), prio: actors.map((a) => a.color),
    players: {}, spawns: {}, center: [2, 2], events: [],
    bodyAt: (color, p) => bodies.find((b) => b.color === color && b.p === p),
    bodiesAt: (t, x, y) => bodies.filter((b) => b.t === t && b.x === x && b.y === y)
  };
}

describe('tag: setup and outcome', () => {
  it('spawns the seeded initial It body at the center and scores it', () => {
    const m = match({ seed: 'tag0', roster: ['C', 'P', 'T', 'A'] });
    const start = m.view('C');
    assert.deepEqual(start.spawns, { C: [1, 1], P: [3, 3], T: [3, 1], A: [2, 2] });
    assert.deepEqual(start.bodies.map(({ color, p, t, x, y, it }) => [color, p, t, x, y, it]), [
      ['C', 0, 0, 1, 1, false], ['P', 0, 0, 3, 3, false],
      ['T', 0, 0, 3, 1, false], ['A', 0, 0, 2, 2, true]
    ]);
    assert.deepEqual(scores(m), { C: 0, P: 0, T: 0, A: 1 });
    assert.deepEqual(match({ seed: 'tag0', roster: ['C', 'P', 'T', 'A'] }).view('C'), start);
  });

  it('counts every It body in a stack and finishes on the meta-turn limit', () => {
    const m = match({ tag: { window: 10, finalTurn: 30, maxRounds: 2 } });
    run(m, { C: 'HI', P: 'HI' });

    assert.deepEqual(m.view('C').bodies.filter((b) => b.it).map((b) => [b.color, b.p, b.t]), [
      ['C', 0, 0], ['C', 1, 1], ['C', 2, 1]
    ]);
    assert.deepEqual(scores(m), { C: 3, P: 0 });
    assert.deepEqual(m.outcome(), { status: 'won', winners: ['P'] });
    assert.equal(m.resolveTurn({ C: 'I', P: 'I' }).ok, false);
    assert.deepEqual(scores(m), { C: 3, P: 0 });
  });

  it('fully resolves the round reaching the final world turn and shares a tied win', () => {
    const m = match({ roster: ['C', 'P', 'T', 'A'], tag: { window: 10, finalTurn: 2, maxRounds: 60 } });
    play(m, { C: 'H', P: 'H', T: 'H', A: 'H' });
    assert.deepEqual(m.outcome(), { status: 'running' });

    play(m, { C: 'H', P: 'W', T: 'H', A: 'H' });

    assert.equal(body(m, 'P', 'P', 2).it, true);
    assert.deepEqual(scores(m), { C: 2, P: 1, T: 0, A: 0 });
    const outcome = m.outcome();
    assert.equal(outcome.status, 'won');
    assert.deepEqual(outcome.winners.slice().sort(), ['A', 'T']);
  });
});

describe('tag: transfers', () => {
  it('leaves earlier bodies It and allows an immediate tag-back on the next round', () => {
    const m = match();
    play(m, { C: 'H', P: 'W' });
    assert.deepEqual([body(m, 'C', 'C', 0).it, body(m, 'C', 'C', 1).it, body(m, 'C', 'P', 1).it],
      [true, false, true]);

    play(m, { C: 'H', P: 'H' });

    assert.deepEqual([body(m, 'C', 'P', 1).it, body(m, 'C', 'P', 2).it, body(m, 'C', 'C', 2).it],
      [true, false, true]);
    assert.deepEqual(scores(m), { C: 2, P: 1 });
  });

  it('uses snapshot eligibility and disallows diagonal tags and same-round chains', () => {
    const diagonal = match();
    play(diagonal, { C: 'H', P: 'H' });
    assert.deepEqual([body(diagonal, 'C', 'C', 1).it, body(diagonal, 'C', 'P', 1).it], [true, false]);

    const m = match({ seed: 'tag13', roster: ['C', 'P', 'T'] });
    assert.deepEqual(m.view('C').priority, ['C', 'P', 'T']);
    play(m, { C: 'H', P: 'W', T: 'H' });

    assert.deepEqual([body(m, 'C', 'C', 1).it, body(m, 'C', 'P', 1).it, body(m, 'C', 'T', 1).it],
      [false, true, false]);
    assert.deepEqual(scores(m), { C: 1, P: 1, T: 0 });
  });

  it('reserves the first contender’s highest-index target and sends the next contender to its fallback', () => {
    const coral = at('C', 0, 0, 2, 1);
    const purple = at('P', 0, 0, 1, 2);
    const actors = [at('P', 1, 1, 1, 2), at('C', 1, 1, 2, 1)];
    const teal = [at('T', 3, 1, 2, 2), at('T', 4, 2, 2, 2), at('T', 5, 3, 2, 2), at('T', 6, 4, 2, 2)];
    const amber = [at('A', 2, 1, 1, 1), at('A', 3, 2, 1, 1), at('A', 4, 3, 1, 1), at('A', 5, 4, 1, 1)];
    const turn = tagRound([coral, purple, ...actors, ...teal, ...amber], actors);
    const state = tag.init(turn.cfg, [coral, purple]);
    purple.it = true;

    tag.afterTurn(state, turn);

    assert.deepEqual(actors.map((a) => a.it), [false, false]);
    assert.deepEqual(state.fronts.map(({ source, body }) => [source, body.color]), [['P', 'T'], ['C', 'A']]);
  });

  it('tags a recorded body of either direction and advances two personal indices through an inversion', () => {
    const m = match();
    run(m, { C: 'SWIH', P: 'WSIH' });

    assert.equal(body(m, 'C', 'C', 4).dir, -1);
    assert.deepEqual([1, 2, 3, 4].map((p) => {
      const b = body(m, 'C', 'P', p);
      return [b.t, b.dir, b.it];
    }), [[1, 1, true], [2, 1, true], [2, -1, true], [1, -1, false]]);
    assert.equal(body(m, 'C', 'C', 4).it, false);
    assert.equal(m.view('C').bodies.filter((b) => b.it && b.live).length, 0);
    assert.deepEqual(m.view('C').fronts.map(({ color, target, gap }) => [color, target, gap]), [['C', 'P', 1]]);
    assert.deepEqual(m.outcome(), { status: 'running' });

    play(m, { C: 'I', P: 'I' });

    assert.equal(body(m, 'C', 'P', 4).it, true);
    assert.equal(body(m, 'C', 'P', 5).it, true);
    assert.deepEqual(scores(m), { C: 4, P: 5 });
  });

  it('freezes pending fronts at the end of the final round', () => {
    const m = match({ tag: { window: 10, finalTurn: 30, maxRounds: 4 } });
    run(m, { C: 'SWIH', P: 'WSIH' });

    assert.deepEqual(scores(m), { C: 4, P: 3 });
    assert.deepEqual(m.outcome(), { status: 'won', winners: ['P'] });
    assert.equal(body(m, 'C', 'P', 4).it, false);
    assert.equal(m.resolveTurn({ C: 'I', P: 'I' }).ok, false);
    assert.equal(body(m, 'C', 'P', 4).it, false);
    assert.deepEqual(scores(m), { C: 4, P: 3 });
  });

  it('merges with existing It history, preserves a previous tag away and ends when It is exhausted', () => {
    const m = match({ seed: 'rnd7', roster: ['C', 'P', 'T', 'A'] });
    run(m, { C: 'HWHI', P: 'HHSI', T: 'AHWI', A: 'HIDI' });
    assert.deepEqual([2, 3, 4].map((p) => body(m, 'T', 'T', p).it), [false, true, false]);
    assert.deepEqual(m.outcome(), { status: 'running' });

    play(m, { C: 'S', P: 'A', T: 'I', A: 'S' });

    assert.deepEqual([2, 3, 4, 5].map((p) => body(m, 'T', 'T', p).it), [true, true, false, false]);
    for (const color of m.config().roster) {
      const view = m.view(color);
      assert.equal(body(m, color, color, view.me.p).it, false);
      assert.deepEqual(view.fronts, []);
    }
    assert.equal(m.currentTurn(), 5);
    assert.deepEqual(scores(m), { C: 3, P: 0, T: 3, A: 0 });
    assert.deepEqual(m.outcome(), { status: 'won', winners: ['P', 'A'] });
    assert.equal(m.resolveTurn({ C: 'I', P: 'I', T: 'I', A: 'I' }).ok, false);
    assert.equal(m.currentTurn(), 5);
    assert.deepEqual(scores(m), { C: 3, P: 0, T: 3, A: 0 });
  });
});

describe('tag: locks and movement', () => {
  it('uses the round-start movement limit and lets an overtaken player turn forward and escape', () => {
    const m = match({ roster: ['C', 'P', 'T'] });
    run(m, { C: 'HHID', P: 'WAIW', T: 'SHHH' });
    assert.equal(m.view('C').me.stuck, true);
    run(m, { C: 'IIIIIIII', P: 'IHHHHHHH', T: 'HHHHHHHH' });
    assert.equal(m.view('C').tag?.lockedBefore, 1);
    assert.equal(m.legalActions('C').S, null);

    play(m, { C: 'S', P: 'H', T: 'H' });
    assert.deepEqual([m.view('C').me.t, m.view('C').me.dir, m.view('C').tag?.lockedBefore], [1, -1, 1]);
    assert.ok(m.legalActions('C').S);
    assert.equal(m.legalActions('C').I, null);

    play(m, { C: 'I', P: 'H', T: 'H' });
    assert.deepEqual([m.view('C').me.t, m.view('C').me.dir, m.view('C').tag?.lockedBefore], [1, 1, 2]);
    assert.ok(m.legalActions('C').I);
    assert.equal(m.legalActions('C').H, null);

    play(m, { C: 'H', P: 'H', T: 'H' });
    assert.deepEqual([m.view('C').me.t, m.view('C').me.dir, m.view('C').tag?.lockedBefore], [2, 1, 2]);
  });

  it('accepts a forced hold when every action is blocked and creates no body', () => {
    const m = match({ seed: 'tag', roster: ['C', 'P', 'T', 'A'], tag: { window: 1, finalTurn: 30, maxRounds: 60 } });
    run(m, { C: 'AHHHIWI', P: 'HHHHHHH', T: 'WAAAHHH', A: 'HWWWHHH' });
    const before = m.view('C');
    assert.ok(before.actions.every((a) => a.reason !== null));
    assert.equal(m.forcedStuck('C'), true);

    play(m, { C: 'H', P: 'H', T: 'H', A: 'H' });

    const after = m.view('C');
    assert.deepEqual(after.me, { ...before.me, stuck: true });
    assert.deepEqual(after.bodies.filter((b) => b.color === 'C'), before.bodies.filter((b) => b.color === 'C'));
    assert.equal(after.tag?.scores.C, before.tag?.scores.C);
  });

  it('resolves a tag at the world turn that locks at the end of the round', () => {
    const m = match({ seed: 'rnd0', roster: ['C', 'P', 'T', 'A'], tag: { window: 2, finalTurn: 30, maxRounds: 60 } });
    run(m, { C: 'AIS', P: 'SWW', T: 'SSA', A: 'AIA' });
    assert.equal(m.view('P').tag?.lockedBefore, 0);
    assert.equal(body(m, 'P', 'C', 3).it, true);

    play(m, { C: 'I', P: 'H', T: 'I', A: 'I' });

    assert.equal(m.view('P').tag?.lockedBefore, 1);
    assert.deepEqual((['C', 'A'] as const).map((c) => {
      const b = body(m, 'P', c, 4);
      return [b.t, b.it];
    }), [[0, false], [0, true]]);
  });

  it('stops a front before a frozen segment even if later bodies are unlocked', () => {
    const coral = at('C', 0, 1, 2, 1);
    const actor = at('C', 1, 2, 2, 1);
    const purple = [at('P', 1, 2, 2, 2, -1), at('P', 2, 1, 2, 2, -1),
      at('P', 3, 1, 2, 2), at('P', 4, 2, 2, 3)];
    for (const b of purple) b.it = false;
    const turn = tagRound([coral, actor, ...purple], [actor]);
    const state = tag.init(turn.cfg, [coral]);
    state.leading = 14;
    state.lockedBefore = 2;

    tag.afterTurn(state, turn);

    assert.deepEqual(purple.map((b) => b.it), [true, false, false, false]);
    assert.deepEqual(state.fronts, []);
  });

  it('retains It during frozen escape and can tag again on reaching unlocked time', () => {
    const m = match({ seed: 'tag3', roster: ['C', 'P', 'T'], tag: { window: 1, finalTurn: 30, maxRounds: 60 } });
    run(m, { C: 'HIIHHHHH', P: 'WAISIHHH', T: 'HHHHHHHH' });
    const frozen = () => m.view('T').bodies.filter(b => b.color === 'C' && b.t < 4).map(b => b.p);
    const before = frozen();
    assert.deepEqual(scores(m), { C: 2, P: 3, T: 0 });

    for (const [action, t] of [['W', 2], ['H', 3]] as const) {
      play(m, { C: action, P: 'H', T: 'H' });
      const me = m.view('C').me;
      assert.deepEqual([me.t, body(m, 'C', 'C', me.p).it], [t, true]);
      assert.deepEqual(scores(m), { C: 2, P: 3, T: 0 });
    }

    play(m, { C: 'H', P: 'H', T: 'H' });
    assert.deepEqual(scores(m), { C: 2, P: 3, T: 3 });
    assert.deepEqual(frozen(), before);
  });
});
