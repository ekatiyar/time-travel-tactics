import { step } from './helpers/match.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Match, Timeline, metaTurn } from '../play/src/engine/index.js';

describe('unlimited turns', () => {
  for (const mode of ['sandbox', 'bootstrap'] as const) {
    it(`${mode} replays a long match`, () => {
      const m = Match.fromConfig({ mode, w: 7, h: 7, wallPct: 0, seed: 'unlimited', roster: ['C', 'P'] });
      for (let turn = 0; turn < 405; turn++) {
        step(m, { C: 'H', P: 'H' });
      }
      assert.equal(m.currentTurn(), 405);
      assert.deepEqual(m.outcome(), { status: 'running' });
      assert.equal(m.view('C').me.horizon, 405);
      assert.equal(m.legalActions('C').H, null);
      assert.ok(!('cap' in m.config()));
      assert.ok(!('cap' in m.view('C')));
      const saved = Match.fromExport(m.export());
      assert.ok(saved.ok, saved.error);
      assert.deepEqual(saved.value.match.view('C'), m.view('C'));
    });
  }

  it('key fronts continue advancing after 400 turns', () => {
    const tape = new Timeline<string>(String);
    const front = tape.record(399, 'key', metaTurn(399));
    tape.advance(2);
    tape.advance(2);
    assert.equal(front.front, 403);
    assert.equal(tape.at(403)?.event, front);
  });
});
