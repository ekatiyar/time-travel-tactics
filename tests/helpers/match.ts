import assert from 'node:assert/strict';
import { Match, isAction, isColor } from '../../play/src/engine/index.js';
import type { Action, Color, ConfigInput, TurnEvent } from '../../play/src/engine/index.js';

// At t4, Coral inverts forward and steals from Purple's recorded p4 body at (4,2).
export const RECORDED_BODY_STEAL = { C: 'DDHHDHIASI', P: 'WWAWDDSSSS' };

export function match(overrides: Partial<ConfigInput> = {}): Match {
  return Match.fromConfig({ mode: 'sandbox', w: 7, h: 7, wallPct: 0, seed: 'test', roster: ['C', 'P'], ...overrides });
}

export function step(m: Match, actions: Partial<Record<Color, Action>>): void {
  const turn = m.currentTurn();
  const result = m.resolveTurn(actions);
  assert.ok(result.ok, `turn ${turn} ${JSON.stringify(actions)}: ${result.error}`);
  assert.equal(m.currentTurn(), turn + 1);
}

export function eventsOn(m: Match, color: string, turn: number): TurnEvent[] {
  return m.view(color).events.filter((e) => e.turn === turn);
}

export function script(m: Match, moves: Partial<Record<Color, string>>): void {
  const entries = Object.entries(moves);
  const length = entries[0]?.[1].length ?? 0;
  for (const [color, actions] of entries) {
    assert.equal(actions.length, length, `${color}'s script has a different number of turns`);
  }
  for (let i = 0; i < length; i++) {
    const actions: Partial<Record<Color, Action>> = {};
    for (const [color, moves] of entries) {
      const action = moves[i];
      assert.ok(isColor(color) && isAction(action), `invalid action for ${color} at script index ${i}`);
      actions[color] = action;
    }
    step(m, actions);
  }
}
