import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../play/src/engine/index.js';
import { decode } from '../play/src/protocol.js';

test('a saved room must contain complete legal turns', () => {
  const load = (actions: string) => Match.fromExport('X1:M2:sandbox:5x5:0:test:CP|' + actions + '|');
  assert.ok(load('CHPH').ok);
  for (const actions of ['CH', 'CHCHPH', 'CWPH,CWPH', 'CHPH,,CHPH']) assert.equal(load(actions).ok, false);
});

test('invalid packets cannot claim seats or submit actions', () => {
  for (const text of ['{', 'null', '{"type":"seat"}', '{"type":"submit","action":"X"}', '{"type":"state","seats":null}'])
    assert.equal(decode(text), null);
});
