import assert from 'node:assert/strict';
import { it } from 'node:test';
import { isAction, Match, previewBoard, Wire } from '../play/src/engine/index.js';
import type { Color } from '../play/src/engine/index.js';
import type { Session } from '../play/src/session.js';
import { decoded, fixture, playTurn, view } from './helpers/queued-channel.js';

const BOARD = { mode: 'tag', w: 5, h: 5, wallPct: 0, seed: 'tag' };
const SETTINGS = { window: 5, finalTurn: 11, maxRounds: 8 };

function assertReplayedPeers(players: readonly Session[]) {
  const save = players[0]!.export();
  const replay = Match.fromExport(save);
  assert.ok(replay.ok, replay.error);
  for (const player of players) {
    const color = player.color();
    assert.ok(color);
    const actual = view(player), expected = replay.value.match.view(color);
    assert.equal(player.export(), save);
    assert.equal(actual.hash, expected.hash);
    assert.deepEqual(actual.me, expected.me);
    assert.deepEqual(actual.tag, expected.tag);
    assert.deepEqual(actual.bodies, expected.bodies);
    assert.deepEqual(actual.fronts, expected.fronts);
    assert.deepEqual(actual.outcome, expected.outcome);
    assert.ok(actual.bodies.every(({ t, it }) => t <= actual.me.horizon && typeof it === 'boolean'));
    assert.ok(actual.fronts.every(({ t }) => t <= actual.me.horizon));
  }
}

it('validates and preserves Tag settings in preview, match codes, and replay', () => {
  const board = { ...BOARD, roster: ['C', 'P'] };
  const defaults = Match.fromConfig(board);
  assert.deepEqual(defaults.config().tag, { window: 10, finalTurn: 30, maxRounds: 60 });

  const input = { ...board, tag: SETTINGS };
  const match = Match.fromConfig(input);
  const preview = previewBoard(input);
  assert.deepEqual(preview.spawns, match.view('C').spawns);
  assert.deepEqual(preview.spawns, { C: [1, 1], P: [2, 2] });
  assert.equal(preview.keyAtCenter, false);

  const decoded = Wire.decodeMatchCode(Wire.encodeMatchCode(match.config()));
  assert.ok(decoded.ok, decoded.error);
  assert.deepEqual(decoded.value, match.config());
  const replay = Match.fromExport(match.export());
  assert.ok(replay.ok, replay.error);
  assert.deepEqual(replay.value.match.config(), match.config());
  assert.deepEqual(replay.value.match.view('C'), match.view('C'));

  for (const [key, value] of Object.entries(SETTINGS)) {
    const changed = Match.fromConfig({ ...input, tag: { ...SETTINGS, [key]: value + 1 } });
    assert.notEqual(changed.stateHash(), match.stateHash(), key);
    for (const invalid of [0, 1000, 1.5]) {
      const config = { ...input, tag: { ...SETTINGS, [key]: invalid } };
      assert.throws(() => Match.fromConfig(config));
      assert.throws(() => previewBoard(config));
    }
  }
  assert.throws(() => Match.fromConfig({ ...input, roster: ['C'] }));
});

it('two Tag peers agree on a transfer and reconnect with their own visible history', async (t) => {
  const f = fixture(['C', 'P'], undefined, { ...BOARD, tag: SETTINGS });
  t.after(f.close);
  const [host, guest] = await f.start();
  assert.ok(host && guest);
  assert.deepEqual(view(host).tag?.scores, { C: 0, P: 1 });
  assertReplayedPeers([host, guest]);

  await playTurn(f.network, [host, guest], ['D', 'H']);
  assert.ok(view(host).bodies.find((b) => b.color === 'C' && b.p === 1)?.it);
  assert.equal(view(guest).bodies.find((b) => b.color === 'P' && b.p === 1)?.it, false);
  for (const action of ['W', 'I', 'H', 'I', 'S'] as const) {
    await playTurn(f.network, [host, guest], [action, 'H']);
  }
  assert.equal(view(host).me.horizon, 2);
  assert.ok(view(guest).bodies.some((b) => b.color === 'P' && b.t === 6));
  assert.deepEqual(view(guest).fronts, [{ color: 'C', target: 'P', t: 4, x: 2, y: 2, gap: 2 }]);
  assert.deepEqual(view(host).fronts, []);
  assertReplayedPeers([host, guest]);

  const save = host.export();
  const purple = view(guest);
  guest.close();
  await f.network.pump();
  const returned = f.join('returned');
  await f.network.pump();
  assert.equal(returned.export(), save);
  assert.ok(returned.requestSeat('P').ok);
  await f.network.pump();
  assert.deepEqual(view(returned).bodies, purple.bodies);
  assert.deepEqual(view(returned).fronts, purple.fronts);
  assert.deepEqual(view(returned).tag, purple.tag);
  assertReplayedPeers([host, returned]);

  await playTurn(f.network, [host, returned]);
  await playTurn(f.network, [host, returned]);
  assert.equal(view(host).turn, SETTINGS.maxRounds);
  assert.deepEqual(view(host).outcome, { status: 'won', winners: ['C'] });
  assertReplayedPeers([host, returned]);
});

it('four Tag peers resolve a forced stuck turn and resume the saved match', async (t) => {
  const roster: Color[] = ['C', 'P', 'T', 'A'];
  const settings = { window: 1, finalTurn: 30, maxRounds: 9 };
  const original = fixture(roster, undefined, { ...BOARD, tag: settings });
  const restored = fixture(roster);
  t.after(original.close);
  t.after(restored.close);
  const players = await original.start();
  const [coral, ...others] = players;
  assert.ok(coral);

  // At t4, Teal, Amber and Coral occupy the corner and its two exits.
  const moves = ['AHHHIWI', 'HHHHHHH', 'WAAAHHH', 'HWWWHHH'];
  for (let round = 0; round < moves[0]!.length; round++) {
    const actions = moves.map((actions) => actions[round]);
    assert.ok(actions.every(isAction));
    await playTurn(original.network, players, actions);
  }
  const before = view(coral);
  assert.equal(before.tag?.lockedBefore, 3);
  assert.deepEqual([before.me.x, before.me.y, before.me.t, before.me.dir], [0, 0, 3, 1]);
  assert.equal(before.actions.length, 6);
  assert.ok(before.actions.every(({ reason }) => reason !== null));
  assert.equal(before.canCommit, false);
  assert.deepEqual(before.uncommitted, ['P', 'T', 'A']);

  await playTurn(original.network, others);
  const forced = view(coral);
  assert.equal(forced.turn, 8);
  assert.deepEqual(forced.me, { ...before.me, stuck: true });
  assert.ok(forced.events.some((e) => e.turn === 7 && e.color === 'C' && e.kind === 'stuck'));
  const completed = decoded(coral);
  assert.deepEqual(completed.config.tag, settings);
  assert.deepEqual(completed.log.find((e) => e.turn === 7 && e.color === 'C'), { turn: 7, color: 'C', action: 'H' });
  assertReplayedPeers(players);

  const save = coral.export();
  const resumed = [restored.resume('new-host', save), ...roster.slice(1).map((c) => restored.join(c))];
  await restored.network.pump();
  resumed.forEach((player, i) => assert.ok(player.requestSeat(roster[i]!).ok));
  await restored.network.pump();
  assertReplayedPeers(resumed);
  resumed.forEach((player, i) => {
    assert.equal(player.export(), save);
    assert.equal(view(player).hash, view(players[i]!).hash);
    assert.deepEqual(view(player).names, completed.names);
  });

  await playTurn(restored.network, resumed.filter((player) => view(player).canCommit));
  assert.equal(view(resumed[0]!).turn, settings.maxRounds);
  assert.equal(view(resumed[0]!).outcome.status, 'won');
  assertReplayedPeers(resumed);
});
